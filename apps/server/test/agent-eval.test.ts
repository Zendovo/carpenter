import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";

test("eval CLI: all three offline fixtures produce traces, decks and honest assessments", () => {
  const out = mkdtempSync(join(tmpdir(), "carpenter-eval-"));
  const result = spawnSync(process.execPath, ["--import", "tsx", new URL("../src/agent/eval/run.ts", import.meta.url).pathname,
    "--demo", "--no-render", "--out", out], {
    env: { ...process.env, CARPENTER_HOME: join(out, "profile"), AGENT_LOG: "off" }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(readFileSync(join(out, "summary.json"), "utf8"));
  assert.equal(summary.mode, "demo-smoke");
  assert.equal(summary.results.length, 3);
  for (const item of summary.results) {
    assert.equal(item.status, "completed");
    assert.equal(item.automatedPass, item.caseId === "revision", item.caseId);
    assert.equal(item.smokePass, true, item.caseId);
    assert.equal(item.success, null);
    assert.equal(item.generationPass, null);
    assert.equal(item.metrics.totalTokens, null);
    assert.equal(item.qualityScore, null);
    const dir = join(out, `${item.caseId}-1`);
    const completion = result.stdout.split("\n").find((line) => line.startsWith(`${item.caseId}/1: completed`));
    assert.ok(completion?.includes("reported tokens input=n/a (0/2), output=n/a (0/2), total=n/a (0/2); model calls 2 completed, 0 failed, 0 with usage"), completion);
    assert.equal(readFileSync(join(dir, "presentation.pptx")).subarray(0, 2).toString(), "PK");
    assert.match(readFileSync(join(dir, "events.jsonl"), "utf8"), /model.completed/);
    assert.match(readFileSync(join(dir, "review-prompt.txt"), "utf8"), /untrusted evidence/);
  }
  const suite = JSON.parse(readFileSync(join(out, "suite.json"), "utf8"));
  assert.equal(suite.cases.length, 3);
  assert.match(suite.lockfileHash, /^[a-f0-9]{64}$/);
  const original = readFileSync(join(out, "suite.json"), "utf8");
  const overwrite = spawnSync(process.execPath, ["--import", "tsx", new URL("../src/agent/eval/run.ts", import.meta.url).pathname,
    "--demo", "--no-render", "--out", out], { env: { ...process.env, CARPENTER_HOME: join(out, "profile") }, encoding: "utf8" });
  assert.notEqual(overwrite.status, 0);
  assert.match(overwrite.stderr, /Output directory is not empty/);
  assert.equal(readFileSync(join(out, "suite.json"), "utf8"), original);
});

async function checkCompletionUsage(t: TestContext, model: string, responsesApi: boolean) {
  const out = mkdtempSync(join(tmpdir(), "carpenter-eval-usage-"));
  const budgetSummary = "Budget summary.";
  const review = '{"verdict":"needs_work","findings":[],"limitations":[]}';
  const responses = [
    { text: budgetSummary, input: 7, output: 5, total: 12 },
    { text: review, input: 11, total: 14 },
    { text: budgetSummary, input: 0, output: 0, total: 0 },
    null, // failed reviewer
    { text: budgetSummary },
    { text: review },
  ];
  let calls = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const reply = responses[calls++];
      if (!reply) {
        response.writeHead(403, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: { message: "Reviewer unavailable" } }));
        return;
      }
      const id = `mock-${calls}`;
      const usage = reply.input === undefined ? undefined : {
        [responsesApi ? "input_tokens" : "prompt_tokens"]: reply.input,
        [responsesApi ? "output_tokens" : "completion_tokens"]: reply.output,
        total_tokens: reply.total,
      };
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (data: object) => response.write(`data: ${JSON.stringify(data)}\n\n`);
      if (responsesApi) {
        send({ type: "response.output_text.delta", delta: reply.text, content_index: 0 });
        send({ type: "response.completed", response: { id, model, object: "response", status: "completed", output: [], usage } });
      } else {
        const chunk = { id, object: "chat.completion.chunk", model };
        send({ ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: reply.text }, finish_reason: "stop" }] });
        if (usage) send({ ...chunk, choices: [], usage });
      }
      response.end("data: [DONE]\n\n");
    });
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  await assert.rejects(promisify(execFile)(process.execPath, [
    "--import", "tsx", new URL("../src/agent/eval/run.ts", import.meta.url).pathname,
    "--case", "revision", "--repeat", "3", "--model", model, "--max-iter", "1", "--review", "--no-render", "--out", out,
  ], { env: { ...process.env, CARPENTER_HOME: join(out, "profile"), AGENT_LOG: "off",
    AGENT_PROVIDER: "openai", AGENT_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
    OPENCODE_API_KEY: "eval-mock-key", AGENT_LANGCHAIN_STREAM_USAGE: "on" }, timeout: 15000 }), (error: unknown) => {
    const failure = error as { code: number; stdout: string; stderr: string };
    assert.equal(failure.code, 1, failure.stderr);
    assert.match(failure.stdout, /^revision\/1: completed, .*; reported tokens input=18 \(2\/2\), output=5 \(1\/2\), total=26 \(2\/2\); model calls 2 completed, 0 failed, 2 with usage;/m);
    assert.match(failure.stdout, /^revision\/2: failed, .*; reported tokens input=0 \(1\/1\), output=0 \(1\/1\), total=0 \(1\/1\); model calls 1 completed, 1 failed, 1 with usage;/m);
    assert.match(failure.stdout, /^revision\/3: completed, .*; reported tokens input=n\/a \(0\/2\), output=n\/a \(0\/2\), total=n\/a \(0\/2\); model calls 2 completed, 0 failed, 0 with usage;/m);
    return true;
  });
  assert.equal(calls, 6);
  const { results: [budget, failed, missing] } = JSON.parse(readFileSync(join(out, "summary.json"), "utf8"));
  assert.match(budget.stopReason, /iteration budget reached/);
  assert.equal(budget.pipelinePass, true);
  assert.equal(budget.generationPass, false);
  assert.equal(budget.metrics.totalTokens, 26);
  assert.equal(failed.evaluationStatus, "failed");
  assert.equal(failed.pipelinePass, false);
  assert.equal(failed.metrics.totalTokens, 0);
  assert.equal(failed.metrics.failedModelCalls, 1);
  assert.equal(missing.metrics.totalTokens, null);
  for (const result of [budget, failed, missing]) {
    const assessment = JSON.parse(readFileSync(join(out, `revision-${result.repetition}`, "assessment.json"), "utf8"));
    assert.deepEqual(assessment.metrics, result.metrics);
  }
}

test("eval CLI: Chat Completions reports budget and reviewer usage across repetitions", (t) =>
  checkCompletionUsage(t, "eval-mock", false));
test("eval CLI: Responses preserves missing and zero usage across repetitions", (t) =>
  checkCompletionUsage(t, "muse-spark-1.3-contributor", true));
