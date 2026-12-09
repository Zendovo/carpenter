import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Deck, Slide } from "@carpenter/dialect";
import type { TraceEvent } from "../src/agent/eval/assess.js";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-assessment-"));
const { createProject } = await import("../src/state/store.js");
const { assess, metrics } = await import("../src/agent/eval/assess.js");
const { EVAL_CASES, revisionFixture } = await import("../src/agent/eval/cases.js");
const { outcome, verification } = await import("../src/agent/eval/outcome.js");
const narrative = EVAL_CASES.find((c) => c.id === "narrative")!;

function narrativeFixture(before: Deck): Deck {
  return { ...before, slides: Array.from({ length: 6 }, (_, i): Slide => ({ id: `s${i + 1}`, elements: [
    { id: `s${i + 1}.title`, type: "text", role: "title", box: { x: 60, y: 40, w: 1160, h: 90 }, paragraphs: [{ runs: [{ text: `Pilot plan ${i + 1}`, size: 40 }] }] },
    { id: `s${i + 1}.body`, type: "text", role: "body", box: { x: 60, y: 170, w: 1160, h: 420 }, paragraphs: [{ runs: [{ text: "Planning assumptions: one city; 12 weeks; 4 couriers; $24,000 budget; 600 deliveries; 95% on-time delivery.", size: 24 }] }] },
  ] })) };
}

test("assessment: six valid placeholder slides cannot pass narrative fact checks", () => {
  const before = createProject("Seed").manifest;
  const after = narrativeFixture(before);
  for (const slide of after.slides as Slide[]) slide.elements = slide.elements.filter((e) => e.role === "title");
  const result = assess(narrative, before, after);
  assert.equal(result.checks.find((c) => c.id === "slide_count")?.pass, true);
  assert.equal(result.checks.find((c) => c.id === "no_dialect_errors")?.pass, true);
  assert.equal(result.automatedPass, false);
  assert.equal(result.checks.filter((c) => c.id.startsWith("fact_mention_") && !c.pass).length, 6);
});

test("assessment: each missing planning fact fails independently, and notes do not count as visible content", () => {
  const before = createProject("Seed").manifest;
  const complete = narrativeFixture(before);
  assert.equal(assess(narrative, before, complete).automatedPass, true);
  for (const [id, text] of [["city", "one city"], ["duration", "12 weeks"], ["couriers", "4 couriers"], ["budget", "$24,000"], ["deliveries", "600 deliveries"], ["on_time", "95% on-time delivery"]]) {
    const after = JSON.parse(JSON.stringify(complete).replaceAll(text!, "omitted"));
    for (const slide of after.slides) slide.notes = text;
    const result = assess(narrative, before, after);
    assert.equal(result.checks.find((c) => c.id === `fact_mention_${id}`)?.pass, false, id);
  }
});

test("metrics: unavailable usage is null, partial reporting has coverage, and measured zero stays zero", () => {
  const event = (seq: number, usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number }): TraceEvent => ({ seq, type: "model.completed", data: { response: { usage } } });
  const absent = metrics([event(1)]);
  assert.equal(absent.inputTokens, null);
  assert.equal(absent.totalTokens, null);
  assert.equal(absent.usageCoverage.inputTokens, 0);
  const partial = metrics([event(1), event(2, { inputTokens: 0, outputTokens: 12 })]);
  assert.equal(partial.inputTokens, 0);
  assert.equal(partial.outputTokens, 12);
  assert.equal(partial.totalTokens, null);
  assert.equal(partial.usageCoverage.outputTokens, 1);
});

test("metrics: failed provider and tool attempts contribute to explicit and total duration", () => {
  const result = metrics([
    { seq: 1, type: "model.failed", data: { durationMs: 697 } },
    { seq: 2, type: "model.completed", data: { durationMs: 10 } },
    { seq: 3, type: "tool.failed", data: { durationMs: 50 } },
    { seq: 4, type: "tool.completed", data: { durationMs: 5, ok: true } },
  ]);
  assert.equal(result.modelCalls, 1);
  assert.equal(result.failedModelCalls, 1);
  assert.equal(result.modelDurationMs, 707);
  assert.equal(result.completedModelDurationMs, 10);
  assert.equal(result.failedModelDurationMs, 697);
  assert.equal(result.toolDurationMs, 55);
  assert.equal(result.failedToolDurationMs, 50);
  assert.equal(result.totalTokens, null);
});

const tool = (seq: number, name: string, args: Record<string, unknown>, ok = true, images: unknown[] = []): TraceEvent =>
  ({ seq, type: "tool.completed", data: { toolCall: { id: `call-${seq}`, name, args }, ok, images } });

test("verification: only fresh successful inspection images count; later edits invalidate affected slides", () => {
  const slides = narrativeFixture(createProject("Seed").manifest).slides as Slide[];
  assert.equal(verification([], slides).status, "missing");
  assert.equal(verification([tool(1, "inspect_deck", {}, false, ["image"])], slides).status, "missing");
  assert.equal(verification([tool(1, "inspect_deck", {})], slides).status, "missing");
  const events = [tool(1, "inspect_deck", {}, true, ["image"]), tool(2, "patch_slide", { slide: 3 })];
  assert.equal(verification(events, slides).status, "stale");
  assert.deepEqual(verification(events, slides).stale, ["s3"]);
  events.push(tool(3, "inspect_slide", { slide: "s3" }, true, ["image"]));
  assert.equal(verification(events, slides).status, "verified");
  assert.equal(verification([tool(1, "inspect_slide", { slide: 3 }, true, ["image"])], slides, ["s3"]).status, "verified");
});

test("outcome: smoke enforces structural checks and never supplies a generation pass", () => {
  const base = { demo: true, status: "completed", stopReason: "completed", checks: [{ id: "slide_count", pass: true }, { id: "fact_mention_city", pass: false }], artifactFailure: false, verified: false };
  assert.equal(outcome(base).smokePass, true);
  assert.equal(outcome(base).generationPass, null);
  assert.equal(outcome(base).success, null);
  assert.equal(outcome({ ...base, checks: [{ id: "slide_count", pass: false }] }).exitFailure, true);
  assert.equal(outcome({ ...base, artifactFailure: true }).exitFailure, true);
  const live = { ...base, demo: false, checks: [{ id: "slide_count", pass: true }] };
  assert.equal(outcome(live).generationPass, false);
  assert.equal(outcome({ ...live, verified: true }).generationPass, true);
});

test("assessment: quantitative data rejects incorrect units, missing/swapped headers and extra chart series", () => {
  const before = createProject("Seed").manifest;
  const after = narrativeFixture(before);
  after.slides = after.slides.slice(0, 5);
  const slides = after.slides as Slide[];
  slides[1]!.elements.push({ id: "chart-1", type: "chart", box: { x: 80, y: 170, w: 1000, h: 460 },
    chart: { kind: "column", categories: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "Deliveries", values: [1200, 1500, 1800, 2100] }] } });
  slides[2]!.elements.push({ id: "table-1", type: "table", box: { x: 80, y: 170, w: 1000, h: 460 },
    rows: [["Quarter", "Deliveries", "On-time (%)", "Cost per delivery (USD)"],
      ["Q1", "1,200", "89%", "$8.40"], ["Q2", "1,500", "91%", "$8.10"],
      ["Q3", "1,800", "94%", "$7.60"], ["Q4", "2,100", "96%", "$7.20"]].map((row) => row.map((text) => ({ text }))) });
  const testCase = EVAL_CASES.find((c) => c.id === "quantitative")!;
  assert.equal(assess(testCase, before, after).automatedPass, true);
  for (const mutation of ["wrong_percent_unit", "wrong_currency_unit", "negation", "missing_headers", "missing_percent_unit", "wrong_currency_header", "extra_series", "chart_on_wrong_slide"]) {
    const deck = structuredClone(after);
    const ss = deck.slides as Slide[];
    const table = ss[2]!.elements.find((e) => e.type === "table")!;
    const chart = ss[1]!.elements.find((e) => e.type === "chart")!;
    if (mutation === "wrong_percent_unit") table.rows[1]![2]!.text = "89 EUR";
    if (mutation === "wrong_currency_unit") table.rows[1]![3]!.text = "8.40%";
    if (mutation === "negation") table.rows[1]![2]!.text = "not 89%";
    if (mutation === "missing_headers") table.rows[0] = table.rows[0]!.map(() => ({ text: "Unrelated" }));
    if (mutation === "missing_percent_unit") table.rows[0]![2]!.text = "On time";
    if (mutation === "wrong_currency_header") table.rows[0]![3]!.text = "Cost per delivery (EUR)";
    if (mutation === "extra_series") chart.chart.series.push({ name: "Deliveries", values: [9999, 9999, 9999, 9999] });
    if (mutation === "chart_on_wrong_slide") { ss[1]!.elements = ss[1]!.elements.filter((e) => e.id !== chart.id); ss[4]!.elements.push(chart); }
    assert.equal(assess(testCase, before, deck).automatedPass, false, mutation);
  }
});

test("assessment: revision text must remain in its intended title/body element", () => {
  const before = revisionFixture(createProject("Seed").manifest);
  const after = structuredClone(before);
  const target = (after.slides as Slide[])[2]!;
  const title = target.elements.find((e) => e.type === "text" && e.id === "s3.title")!;
  const body = target.elements.find((e) => e.type === "text" && e.id === "s3.body")!;
  title.paragraphs = [{ runs: [{ text: "Pilot rollout", size: 44 }] }];
  body.paragraphs = ["Week 1: recruit 20 volunteers", "Week 2: run guided onboarding", "Week 3: review completion and feedback"].map((text) => ({ runs: [{ text, size: 28 }] }));
  const testCase = EVAL_CASES.find((c) => c.id === "revision")!;
  assert.equal(assess(testCase, before, after).automatedPass, true);
  title.paragraphs.push(body.paragraphs.shift()!);
  assert.equal(assess(testCase, before, after).checks.find((c) => c.id === "requested_revision")?.pass, false);
});
