import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@carpenter/dialect";
import type { AgentProvider, ProviderResponse, ToolSpec } from "../src/agent/provider.js";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-loop-"));
const store = await import("../src/state/store.js");
const { runAgent } = await import("../src/agent/loop.js");

function collector() {
  const events: AgentEvent[] = [];
  return { events, emit: (e: AgentEvent) => void events.push(e) };
}

test("agent loop: reserves the tail of the budget for a tool-free summary", async () => {
  const p = store.createProject("Wrap-up");
  let calls = 0;
  let emptyTools = 0;
  const provider: AgentProvider = {
    async complete(_messages, tools: ToolSpec[]): Promise<ProviderResponse> {
      calls++;
      if (tools.length === 0) {
        emptyTools++;
        return { text: "Summary: finished the requested edits." };
      }
      return { toolCalls: [{ id: `call-${calls}`, name: "read_deck", args: {} }] };
    },
  };
  const { events, emit } = collector();

  await runAgent({ p, provider, emit, maxIter: 4, maxToolCalls: 100, maxWallMs: 60_000 });

  assert.equal(calls, 3, "two tool rounds + one summary call");
  assert.equal(emptyTools, 1, "summary disables tools");
  assert.equal(events.filter((e) => e.type === "tool_call").length, 2);
  assert.equal(events.filter((e) => e.type === "error").length, 0);
  assert.equal(p.session.messages.at(-1)?.role, "assistant");
  assert.match(String(p.session.messages.at(-1)?.content), /Summary/);
});

test("agent loop: stops a repeated identical tool call and summarizes", async () => {
  const p = store.createProject("Loop guard");
  let calls = 0;
  const provider: AgentProvider = {
    async complete(_messages, tools: ToolSpec[]): Promise<ProviderResponse> {
      calls++;
      if (tools.length === 0) return { text: "Stopped: the same call repeated." };
      return { toolCalls: [{ id: `loop-${calls}`, name: "read_deck", args: {} }] };
    },
  };
  const { events, emit } = collector();

  await runAgent({ p, provider, emit, maxIter: 20, maxToolCalls: 100, maxWallMs: 60_000 });

  assert.equal(events.filter((e) => e.type === "tool_call").length, 2, "third repeat is not executed");
  assert.equal(calls, 4, "three model rounds (the third is stopped) + summary");
  assert.equal(events.filter((e) => e.type === "error").length, 0);
  assert.match(String(p.session.messages.at(-1)?.content), /Stopped/);
});

test("agent loop: tool-call budget triggers the summary path", async () => {
  const p = store.createProject("Tool budget");
  let calls = 0;
  const provider: AgentProvider = {
    async complete(_messages, tools: ToolSpec[]): Promise<ProviderResponse> {
      calls++;
      if (tools.length === 0) return { text: "Budget reached; summary follows." };
      return { toolCalls: [{ id: `budget-${calls}`, name: "read_deck", args: { n: calls } }] };
    },
  };
  const { events, emit } = collector();

  await runAgent({ p, provider, emit, maxIter: 20, maxToolCalls: 1, maxWallMs: 60_000 });

  assert.equal(events.filter((e) => e.type === "tool_call").length, 1);
  assert.equal(calls, 2, "one tool round + summary");
  assert.match(String(p.session.messages.at(-1)?.content), /Budget reached/);
});

test("agent loop: empty provider turns are retried, not treated as final", async () => {
  const p = store.createProject("Empty response");
  let calls = 0;
  const provider: AgentProvider = {
    async complete(): Promise<ProviderResponse> {
      calls++;
      return calls === 1 ? { text: "" } : { text: "Finished after the retry." };
    },
  };
  const { events, emit } = collector();

  await runAgent({ p, provider, emit, maxIter: 10, maxToolCalls: 10, maxWallMs: 60_000 });

  assert.equal(calls, 2);
  assert.equal(events.filter((e) => e.type === "error").length, 0);
  assert.match(String(p.session.messages.at(-1)?.content), /Finished after the retry/);
});

test("agent loop: output-length truncation continues instead of ending the run", async () => {
  const p = store.createProject("Truncated");
  let calls = 0;
  const provider: AgentProvider = {
    async complete(): Promise<ProviderResponse> {
      calls++;
      return calls === 1
        ? { text: "Partial plan", finishReason: "length" }
        : { text: "Finished after continuation." };
    },
  };
  const { events, emit } = collector();

  await runAgent({ p, provider, emit, maxIter: 10, maxToolCalls: 10, maxWallMs: 60_000 });

  assert.equal(calls, 2);
  assert.equal(events.filter((e) => e.type === "error").length, 0);
  assert.ok(events.some((e) => e.type === "notice" && /output limit/i.test(e.message)));
  assert.match(String(p.session.messages.at(-1)?.content), /Finished after continuation/);
});

test("agent loop: nudges a premature stop when the requested deck is incomplete", async () => {
  const p = store.createProject("Incomplete deck");
  p.session.messages.push({ role: "user", content: "make a 3-slide deck about testing" });
  let calls = 0;
  const provider: AgentProvider = {
    async complete(): Promise<ProviderResponse> {
      calls++;
      return { text: "I'll start on the first slide." };
    },
  };
  const { events, emit } = collector();

  await runAgent({ p, provider, emit, maxIter: 10, maxToolCalls: 10, maxWallMs: 60_000 });

  assert.equal(calls, 3, "initial stop + two nudges");
  assert.equal(events.filter((e) => e.type === "notice").length, 2);
  assert.equal(p.manifest.slides.length, 1);
});

test("agent loop: forwards provider reasoning as a separate event", async () => {
  const p = store.createProject("Reasoning");
  const provider: AgentProvider = {
    async complete(_messages, _tools, opts): Promise<ProviderResponse> {
      opts?.onReasoning?.("Plan the deck.");
      return { text: "Done." };
    },
  };
  const { events, emit } = collector();

  await runAgent({ p, provider, emit, maxIter: 5, maxToolCalls: 5, maxWallMs: 60_000 });

  assert.ok(events.some((e) => e.type === "reasoning_delta" && e.text === "Plan the deck."));
});

test("agent loop: read-only instructions do not trigger the mutation nudge", async () => {
  const p = store.createProject("Read only");
  p.session.messages.push({
    role: "user",
    content: "Do not edit the deck. Inspect slide 1 and tell me what you see.",
  });
  let calls = 0;
  const provider: AgentProvider = {
    async complete(): Promise<ProviderResponse> {
      calls++;
      return { text: "The slide has a centered title on white." };
    },
  };
  const { events, emit } = collector();

  await runAgent({ p, provider, emit, maxIter: 5, maxToolCalls: 5, maxWallMs: 60_000 });

  assert.equal(calls, 1);
  assert.equal(events.filter((e) => e.type === "notice").length, 0);
});

test("agent loop distinguishes rejected inspection images from measured diagnostics", async () => {
  const { driveLoop } = await import("../src/agent/loop.js");
  const p = store.createProject("Inspect this deck");
  p.session.messages.push({ role: "user", content: "Inspect slide 1." });
  let calls = 0;
  await driveLoop({
    p,
    emit() {},
    provider: {
      async complete(messages) {
        if (++calls === 1) return { toolCalls: [{ id: "inspect", name: "inspect_slide", args: { slide: 1 } }] };
        if (calls === 2) {
          assert.equal(messages.at(-1)?.images?.length, 1);
          throw new Error("image inputs unsupported");
        }
        assert.equal(messages.some((message) => message.images?.length), false);
        assert.match(messages.at(-1)!.content, /images as visually unverified/);
        assert.match(messages.find((message) => message.role === "tool")!.content, /Rendered layout findings/);
        return { text: "The rendered measurement shows overflow. Visual review is unverified." };
      },
    },
    async execute() {
      return {
        ok: true,
        summary: "Rendered layout findings: title overflows.",
        images: [{ mime: "image/png", data: "test", url: "/visual.png", width: 1280, height: 720 }],
      };
    },
  });
  assert.equal(calls, 3);
});
