import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunTrace, parseTrace, type RunRecord } from "../src/agent/run-store.js";

const record: RunRecord = { schemaVersion: 1, id: "trace-test", projectId: "test", model: "stub", status: "running",
  createdAt: "2026-11-22", updatedAt: "2026-11-22", approvalTools: [], review: false,
  deckHash: "hash", limits: { maxIter: 10, maxToolCalls: 10, maxWallMs: 1000 } };

test("trace: torn final record is preserved separately and recovered before append", () => {
  const dir = mkdtempSync(join(tmpdir(), "carpenter-trace-"));
  const path = join(dir, "events.jsonl");
  new RunTrace(dir, record).event("run.started", { text: "Unicode ✓" });
  const first = readFileSync(path, "utf8");
  const tail = '{"seq":2,"type":"model.completed","data":';
  appendFileSync(path, tail);
  assert.equal(parseTrace(readFileSync(path, "utf8")).integrity, "truncated_tail");
  new RunTrace(dir, record).event("run.resumed", {});
  const parsed = parseTrace(readFileSync(path, "utf8"));
  assert.equal(parsed.integrity, "valid");
  assert.deepEqual(parsed.events.map((e) => [e.seq, e.type]), [[1, "run.started"], [2, "trace.recovered"], [3, "run.resumed"]]);
  assert.ok(readFileSync(path, "utf8").startsWith(first));
  const damaged = readdirSync(dir).find((name) => name.startsWith("events-damaged-"))!;
  assert.equal(readFileSync(join(dir, damaged), "utf8"), tail);
});

test("trace: valid newline-free final records are retained, and interior corruption refuses append", () => {
  const dir = mkdtempSync(join(tmpdir(), "carpenter-trace-"));
  const path = join(dir, "events.jsonl");
  new RunTrace(dir, record).event("run.started", {});
  writeFileSync(path, readFileSync(path, "utf8").trimEnd());
  new RunTrace(dir, record).event("run.resumed", {});
  assert.deepEqual(parseTrace(readFileSync(path, "utf8")).events.map((e) => e.seq), [1, 2]);
  appendFileSync(path, 'broken\n{"seq":3,"type":"run.completed","data":{}}\n');
  const corrupt = readFileSync(path, "utf8");
  assert.equal(parseTrace(corrupt).integrity, "corrupt");
  assert.throws(() => new RunTrace(dir, record), /Trace is corrupt/);
  assert.equal(readFileSync(path, "utf8"), corrupt);
});
