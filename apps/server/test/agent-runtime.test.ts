import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider } from "../src/agent/provider.js";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-runtime-"));
process.env.AGENT_LOG = "off";
const { createProject } = await import("../src/state/store.js");
const { runAgent } = await import("../src/agent/loop.js");
const { hash, loadRun, newRunId, parseTrace, runDir, saveRun } = await import("../src/agent/run-store.js");
const { metrics } = await import("../src/agent/eval/assess.js");

test("runtime: approval survives a new graph and completed calls are not replayed", async () => {
  const p = createProject("Durable");
  p.session.messages.push({ role: "user", content: "Add two slides." });
  let calls = 0;
  const provider: AgentProvider = {
    async complete() {
      calls++;
      if (calls <= 2) return { toolCalls: [{ id: `add-${calls}`, name: "add_slide", args: { layout: "title", title: `Slide ${calls}` } }] };
      return { text: "Finished." };
    },
  };
  const first = await runAgent({ p, provider, emit() {}, approvalTools: ["add_slide"] });
  assert.equal(first.status, "paused");
  assert.equal(p.manifest.slides.length, 1);
  assert.equal(calls, 1);
  // A fresh invocation opens a new SQLite connection, reconstructs the graph,
  // and restores the conversation without relying on the session object.
  p.session.messages = [];
  const second = await runAgent({ p, provider, emit() {}, runId: first.runId, approved: true });
  assert.equal(second.status, "paused");
  assert.equal(p.manifest.slides.length, 2);
  assert.equal(calls, 2);
  p.session.messages = [];
  const third = await runAgent({ p, provider, emit() {}, runId: first.runId, approved: true });
  assert.equal(third.status, "completed");
  assert.equal(p.manifest.slides.length, 3, "each add_slide applies exactly once");
  assert.equal(calls, 3, "both earlier model results come from the checkpoint");
  assert.equal(p.session.messages.at(-1)?.content, "Finished.");
  assert.equal(loadRun(p.id, first.runId).stopReason, "completed");
});

test("runtime: rejection returns a tool result without applying the edit", async () => {
  const p = createProject("Reject");
  let calls = 0;
  const provider: AgentProvider = { async complete(messages) {
    if (++calls === 1) return { toolCalls: [{ id: "reject", name: "add_slide", args: { layout: "title" } }] };
    assert.match(messages.find((m) => m.role === "tool")!.content, /APPROVAL_DENIED/);
    return { text: "The edit was rejected." };
  } };
  const first = await runAgent({ p, provider, emit() {}, approvalTools: ["add_slide"] });
  const second = await runAgent({ p, provider, emit() {}, runId: first.runId, approved: false });
  assert.equal(second.status, "completed");
  assert.equal(p.manifest.slides.length, 1);
  assert.equal(calls, 2);
});

test("runtime: resumes a failed model call without repeating a completed mutation", async () => {
  const p = createProject("Recovery");
  let calls = 0;
  const provider: AgentProvider = { async complete() {
    if (++calls === 1) return {
      toolCalls: [{ id: "once", name: "add_slide", args: { layout: "title" } }],
      usage: { inputTokens: 7, outputTokens: 5, totalTokens: 12 },
    };
    throw new Error("gateway unavailable");
  } };
  await assert.rejects(runAgent({ p, provider, emit() {} }), /gateway unavailable/);
  const { listRuns } = await import("../src/agent/run-store.js");
  const run = listRuns(p.id)[0]!;
  assert.equal(run.status, "failed");
  const traceMetrics = () => metrics(parseTrace(readFileSync(join(runDir(p.id, run.id), "events.jsonl"), "utf8")).events);
  assert.equal(traceMetrics().totalTokens, 12);
  const resumed = await runAgent({ p, provider: { async complete() {
    return { text: "Recovered.", usage: { inputTokens: 11, outputTokens: 3 } };
  } }, emit() {}, runId: run.id });
  assert.equal(resumed.status, "completed");
  assert.equal(p.manifest.slides.length, 2);
  const usage = traceMetrics();
  assert.equal(usage.modelCalls, 2);
  assert.equal(usage.failedModelCalls, 1);
  assert.equal(usage.usageReportedCalls, 2);
  assert.equal(usage.inputTokens, 18);
  assert.equal(usage.outputTokens, 8);
  assert.equal(usage.totalTokens, 12);
  assert.deepEqual(usage.usageCoverage, { inputTokens: 2, outputTokens: 2, totalTokens: 1, cacheReadTokens: 0 });
});

test("runtime: protects intervening user edits and requires explicit approval", async () => {
  const p = createProject("Conflict");
  const provider: AgentProvider = { async complete() { return { toolCalls: [{ id: "conflict", name: "read_deck", args: {} }] }; } };
  const first = await runAgent({ p, provider, emit() {}, approvalTools: ["read_deck"] });
  await assert.rejects(runAgent({ p, provider, emit() {}, runId: first.runId }), /explicit approved boolean/);
  p.manifest.title = "Manual edit";
  await assert.rejects(runAgent({ p, provider, emit() {}, runId: first.runId, approved: true }), /Deck changed/);
  assert.equal(p.manifest.title, "Manual edit");
});

test("runtime: trace records structured requests, outcomes, usage, and redacts secrets", async () => {
  const p = createProject("Logs");
  const old = process.env.AGENT_API_KEY;
  process.env.AGENT_API_KEY = "test-private-key-12345";
  p.session.messages.push({ role: "user", content: "Inspect; test-private-key-12345", images: [{ mime: "image/png", data: "YmluYXJ5" }] });
  try {
    const result = await runAgent({ p, emit() {}, provider: { async complete(_m, _t, opts) {
      opts?.onReasoning?.("Inspecting.");
      return { text: "Done.", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
    } } });
    const raw = readFileSync(join(runDir(p.id, result.runId), "events.jsonl"), "utf8");
    assert.doesNotMatch(raw, /test-private-key-12345|YmluYXJ5/);
    const events = raw.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events[0].schemaVersion, 1);
    assert.ok(events.some((e) => e.type === "model.started" && e.data.messages.length > 0));
    const completed = events.find((e) => e.type === "model.completed");
    assert.equal(completed.data.response.usage.totalTokens, 15);
    assert.equal(completed.data.reasoningSummary, "Inspecting.");
    assert.equal(events.at(-1).type, "run.completed");
  } finally { if (old === undefined) delete process.env.AGENT_API_KEY; else process.env.AGENT_API_KEY = old; }
});

test("runtime: independent reviewer receives no tools and cannot change the deck", async () => {
  const p = createProject("Review");
  const before = JSON.stringify(p.manifest);
  let reviews = 0;
  const result = await runAgent({ p, emit() {}, review: true,
    provider: { async complete() { return { text: "Done." }; } },
    reviewProvider: { async complete(messages, tools) {
      reviews++;
      assert.equal(tools.length, 0);
      assert.match(messages[0]!.content, /independent/);
      return { text: '{"verdict":"pass","findings":[],"limitations":["No images"]}' };
    } },
  });
  assert.equal(reviews, 1);
  assert.equal(JSON.stringify(p.manifest), before);
  assert.match(readFileSync(join(runDir(p.id, result.runId), "review.json"), "utf8"), /No images/);
});

test("runtime: approval and conversation recover across three separate Node processes", () => {
  const home = mkdtempSync(join(tmpdir(), "carpenter-process-"));
  const invoke = (projectId?: string, runId?: string) => {
    const result = spawnSync(process.execPath, ["--import", "tsx", new URL("./fixtures/durable-run.ts", import.meta.url).pathname,
      ...projectId ? [projectId, runId!] : []], {
      env: { ...process.env, CARPENTER_HOME: home, AGENT_LOG: "off", AGENT_REVIEW: "0" }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim());
  };
  const first = invoke();
  assert.equal(first.status, "paused");
  const second = invoke(first.projectId, first.runId);
  assert.equal(second.status, "paused");
  assert.equal(second.slides, 2);
  const third = invoke(first.projectId, first.runId);
  assert.equal(third.status, "completed");
  assert.equal(third.slides, 3);
});

test("runtime: a tool with an uncertain crash outcome is never automatically re-executed", async () => {
  const p = createProject("Ambiguous");
  const tc = { id: "ambiguous", name: "add_slide", args: { layout: "title" } };
  const provider: AgentProvider = { async complete() { return { toolCalls: [tc] }; } };
  const first = await runAgent({ p, provider, emit() {}, approvalTools: ["add_slide"] });
  const { hash } = await import("../src/agent/run-store.js");
  writeFileSync(join(runDir(p.id, first.runId), "tool-1.json"), JSON.stringify({ status: "started", signature: hash(tc) }));
  await assert.rejects(runAgent({ p, provider, emit() {}, runId: first.runId, approved: true }), /interrupted during execution/);
  assert.equal(p.manifest.slides.length, 1);
});

test("runtime: a batched response cannot exceed the tool budget or leave dangling results", async () => {
  const p = createProject("Batch");
  const result = await runAgent({ p, emit() {}, maxToolCalls: 1, provider: { async complete(messages, tools) {
    if (!tools.length) {
      assert.equal(messages.filter((m) => m.role === "tool").length, 3);
      return { text: "Stopped at budget." };
    }
    return { toolCalls: [1, 2, 3].map((n) => ({ id: `batch-${n}`, name: "add_slide", args: { layout: "title", title: `Slide ${n}` } })) };
  } } });
  assert.equal(p.manifest.slides.length, 2);
  const events = readFileSync(join(runDir(p.id, result.runId), "events.jsonl"), "utf8").trim().split("\n").map((s) => JSON.parse(s));
  assert.equal(events.filter((e) => e.type === "tool.skipped").length, 2);
});

test("runtime: a disconnected SSE client does not lose an applied edit", async () => {
  const p = createProject("Disconnected");
  let calls = 0;
  const result = await runAgent({ p, emit: async () => { throw new Error("socket closed"); }, provider: { async complete() {
    return ++calls === 1 ? { toolCalls: [{ id: "disconnect", name: "add_slide", args: { layout: "title" } }] } : { text: "Finished." };
  } } });
  assert.equal(result.status, "completed");
  assert.equal(p.manifest.slides.length, 2);
});

test("runtime: crash after journal completion recovers without replaying mutation and still protects manual edits", () => {
  const prepare = () => {
    const home = mkdtempSync(join(tmpdir(), "carpenter-journal-crash-"));
    const invoke = (phase: string, id?: string) => spawnSync(process.execPath,
      ["--import", "tsx", new URL("./fixtures/crash-journal-run.ts", import.meta.url).pathname, phase, ...(id ? [id] : [])],
      { env: { ...process.env, CARPENTER_HOME: home, AGENT_LOG: "off", AGENT_REVIEW: "0" }, encoding: "utf8" });
    const crash = invoke("crash");
    assert.equal(crash.status, 86, crash.stderr);
    const id = JSON.parse(crash.stdout.trim()).projectId;
    return { invoke, id, home };
  };
  const recoverable = prepare();
  const resumed = recoverable.invoke("resume", recoverable.id);
  assert.equal(resumed.status, 0, resumed.stderr);
  const result = JSON.parse(resumed.stdout.trim());
  assert.equal(result.status, "completed");
  assert.equal(result.slides, 2);
  const edited = prepare();
  const conflict = edited.invoke("edit", edited.id);
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Deck changed/);
  const repeat = edited.invoke("resume", edited.id);
  assert.notEqual(repeat.status, 0, "a failed reconciliation must not bless the manual edit for the next resume");
  const persisted = JSON.parse(readFileSync(join(edited.home, "projects", edited.id, "deck.json"), "utf8"));
  assert.equal(persisted.title, "Intervening manual edit");
});

test("runtime: failed model duration is included in run activity telemetry", async () => {
  const p = createProject("Failure timing");
  const now = Date.now;
  let time = now();
  Date.now = () => time;
  try {
    await assert.rejects(runAgent({ p, emit() {}, provider: { async complete() {
      time += 697;
      throw new Error("Deterministic provider failure");
    } } }), /Deterministic provider failure/);
  } finally { Date.now = now; }
  const { listRuns } = await import("../src/agent/run-store.js");
  const run = listRuns(p.id)[0]!;
  const events = readFileSync(join(runDir(p.id, run.id), "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events.find((e) => e.type === "model.failed").data.durationMs, 697);
  assert.equal(events.find((e) => e.type === "run.failed").data.activeMs, 697);
});

test("runtime: recovers the chat on either side of the graph checkpoint", async () => {
  const p = createProject("Interrupted");
  const message = { role: "user" as const, content: "Inspect the presentation." };
  p.session.messages = [message];
  p.session.history = [{ kind: "user", text: message.content }];
  p.session.turnId = "submitted-turn";
  const id = newRunId();
  const now = new Date().toISOString();
  saveRun({
    schemaVersion: 1, id, projectId: p.id, chatId: p.session.chatId, turnId: p.session.turnId,
    model: p.model, status: "running", createdAt: now, updatedAt: now,
    approvalTools: [], review: false, limits: { maxIter: 20, maxToolCalls: 30, maxWallMs: 30_000 },
    deckHash: hash(p.manifest),
  });

  let calls = 0;
  const provider: AgentProvider = {
    async complete() {
      calls++;
      return { text: "Recovered response." };
    },
  };
  const started = await runAgent({ p, runId: id, provider, emit() {} });
  assert.equal(started.status, "completed");
  assert.equal(calls, 1);
  assert.equal(p.session.messages.at(-1)?.content, "Recovered response.");

  // Simulate a stop after the graph saved its output but before the chat and
  // final run record were published.
  saveRun({ ...loadRun(p.id, id), status: "running" });
  p.session.messages = [message];
  p.session.completedRunId = undefined;
  const recovered = await runAgent({ p, runId: id, provider, emit() {} });
  assert.equal(recovered.status, "completed");
  assert.equal(calls, 1);
  assert.equal(p.session.messages.at(-1)?.content, "Recovered response.");
  assert.deepEqual(p.session.history.at(-1), { kind: "assistant", text: "Recovered response." });
});
