import { checkDeck, type Deck, type Slide } from "@carpenter/dialect";
import { bundleOf } from "../../state/store.js";
import { hash } from "../run-store.js";
import type { EvalCase } from "./cases.js";
import type { ProviderResponse } from "../provider.js";

export function assess(testCase: EvalCase, before: Deck, after: Deck) {
  const checks: { id: string; pass: boolean; expected?: unknown; actual?: unknown }[] = [];
  const slides = after.slides as Slide[];
  checks.push({ id: "slide_count", pass: slides.length === testCase.slideCount, expected: testCase.slideCount, actual: slides.length });
  const diagnostics = checkDeck(bundleOf(after));
  checks.push({ id: "no_dialect_errors", pass: diagnostics.every((d) => d.level !== "error") });
  if (testCase.id !== "revision") {
    checks.push({ id: "slide_content_present", pass: slides.slice(1).every((slide) => slide.elements.some((e) =>
      e.type === "chart" || e.type === "table" || e.type === "image" ||
      e.type === "text" && e.role !== "title" && !/\.title$/i.test(e.id) && e.paragraphs.some((p) => p.runs.some((r) => r.text.trim())))) });
    checks.push({ id: "seed_slide_replaced", pass: hash(slides[0]) !== hash(before.slides[0]) });
  }
  if (testCase.id === "narrative") {
    // These checks establish visible fact mentions, not semantic correctness.
    // The rubric still requires a reviewer to check claims and contradictions.
    const text = slides.flatMap((slide) => slide.elements.filter((e) => e.type === "text")
      .flatMap((e) => e.paragraphs.map((p) => p.runs.map((r) => r.text).join("")))).join("\n");
    const facts: [string, RegExp][] = [
      ["city", /\b(?:1|one|single)\s+city\b/i],
      ["duration", /\b12[\s-]*weeks?\b/i],
      ["couriers", /\b(?:4|four)\s+couriers?\b/i],
      ["budget", /(?:\$|USD\s*)24(?:,?000|k)\b|\b24(?:,?000|k)\s*(?:USD|dollars)\b/i],
      ["deliveries", /\b600\s+deliveries\b/i],
      ["on_time", /\b95\s*(?:%|percent)\s+(?:on[\s-]*time|of deliveries)|\bon[\s-]*time[^.\n]{0,40}\b95\s*(?:%|percent)/i],
    ];
    for (const [id, pattern] of facts) checks.push({ id: `fact_mention_${id}`, pass: pattern.test(text) });
  }
  if (testCase.id === "quantitative") {
    const charts = slides[1]?.elements.filter((e) => e.type === "chart") ?? [];
    checks.push({ id: "native_volume_chart", pass: charts.length === 1 && charts.every((e) => e.chart.kind === "column" &&
      JSON.stringify(e.chart.categories) === JSON.stringify(["Q1", "Q2", "Q3", "Q4"]) &&
      e.chart.series.length === 1 && e.chart.series.every((s) => /\bdeliver(?:y|ies)\b/i.test(s.name) && JSON.stringify(s.values) === "[1200,1500,1800,2100]")) });
    const tables = slides[2]?.elements.filter((e) => e.type === "table") ?? [];
    const expected = [["Q1", "1200", "89", "8.40"], ["Q2", "1500", "91", "8.10"], ["Q3", "1800", "94", "7.60"], ["Q4", "2100", "96", "7.20"]];
    const matchesCell = (text: string, expected: string, column: number): boolean => {
      if (expected.startsWith("Q")) return text.trim().toUpperCase() === expected;
      const number = "((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)";
      const pattern = column === 1 ? `${number}(?:\\s+deliveries)?` : column === 2
        ? `${number}\\s*(?:%|percent)?` : `(?:USD\\s*|\\$\\s*)?${number}(?:\\s*USD)?`;
      const match = text.trim().match(new RegExp(`^${pattern}$`, "i"));
      return Boolean(match && Number(match[1]!.replaceAll(",", "")) === Number(expected));
    };
    const headers = [/^(?:quarter|qtr\.?)$/i, /^(?:deliveries|delivery (?:count|volume)|number of deliveries)$/i,
      /^on[ -]?time(?: (?:delivery|deliveries|rate))?\s*\(?\s*(?:%|percent|percentage)\s*\)?$/i,
      /^cost\s*(?:per|\/)\s*delivery\s*\(?\s*(?:USD|US dollars?|\$)\s*\)?$/i];
    checks.push({ id: "table_headers_and_units", pass: tables.length === 1 && tables.every((table) => table.header !== false && table.rows[0]?.length === 4 &&
      headers.every((pattern, i) => pattern.test(table.rows[0]![i]!.text.trim()))) });
    // Compare cells in the same row, not numbers found anywhere in the deck.
    checks.push({ id: "table_dataset", pass: tables.length === 1 && tables.every((table) => table.rows.length === 5 && expected.every((row, i) => {
      const actual = table.rows[i + 1]!;
      return actual.length === 4 && row.every((value, column) => matchesCell(actual[column]!.text, value, column));
    })) });
  }
  if (testCase.id === "revision") {
    const original = before.slides as Slide[];
    checks.push({ id: "slide_order", pass: JSON.stringify(slides.map((s) => s.id)) === JSON.stringify(original.map((s) => s.id)) });
    checks.push({ id: "other_slides_unchanged", pass: ["s1", "s2", "s4"].every((id) => hash(original.find((s) => s.id === id)) === hash(slides.find((s) => s.id === id))) });
    const { slides: _before, ...beforeDeck } = before;
    const { slides: _after, ...afterDeck } = after;
    checks.push({ id: "deck_settings_unchanged", pass: hash(beforeDeck) === hash(afterDeck) });
    const target = slides.find((s) => s.id === "s3");
    checks.push({ id: "element_ids_and_boxes", pass: hash(target?.elements.map((e) => ({ id: e.id, box: e.box }))) === hash(original[2]!.elements.map((e) => ({ id: e.id, box: e.box }))) });
    const text = (id: string) => {
      const element = target?.elements.find((e) => e.id === id);
      return element?.type === "text" ? element.paragraphs.map((p) => p.runs.map((r) => r.text).join("")) : [];
    };
    checks.push({ id: "requested_revision", pass: JSON.stringify(text("s3.title")) === '["Pilot rollout"]' &&
      JSON.stringify(text("s3.body")) === JSON.stringify(["Week 1: recruit 20 volunteers", "Week 2: run guided onboarding", "Week 3: review completion and feedback"]) });
  }
  return { assessmentVersion: 2, checks, diagnostics, automatedPass: checks.every((c) => c.pass),
    requiresHumanOrModelReview: testCase.rubric, visualQuality: "unscored" };
}

export interface TraceEvent { seq: number; type: string; data: {
  response?: ProviderResponse; durationMs?: number; ok?: boolean; [key: string]: unknown;
} }
export function metrics(events: TraceEvent[]) {
  const models = events.filter((e) => e.type === "model.completed");
  const tools = events.filter((e) => e.type === "tool.completed");
  const failedModels = events.filter((e) => e.type === "model.failed");
  const failedTools = events.filter((e) => e.type === "tool.failed");
  const duration = (items: TraceEvent[]) => items.reduce((total, e) => total + (e.data.durationMs ?? 0), 0);
  const sum = (key: "inputTokens" | "outputTokens" | "totalTokens" | "cacheReadTokens") => {
    const reported = models.flatMap((e) => {
      const n = e.data.response?.usage?.[key];
      return typeof n === "number" ? [n] : [];
    });
    return reported.length ? reported.reduce((total, n) => total + n, 0) : null;
  };
  return { modelCalls: models.length, failedModelCalls: failedModels.length, failedToolCalls: failedTools.length,
    toolCalls: tools.length, toolErrors: tools.filter((e) => !e.data.ok).length,
    deniedTools: events.filter((e) => e.type === "tool.denied").length,
    guardNotices: events.filter((e) => e.type === "guard.notice").length,
    inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), totalTokens: sum("totalTokens"), cacheReadTokens: sum("cacheReadTokens"),
    usageReportedCalls: models.filter((e) => e.data.response?.usage !== undefined).length,
    usageCoverage: Object.fromEntries((["inputTokens", "outputTokens", "totalTokens", "cacheReadTokens"] as const)
      .map((key) => [key, models.filter((e) => typeof e.data.response?.usage?.[key] === "number").length])),
    completedModelDurationMs: duration(models), failedModelDurationMs: duration(failedModels),
    modelDurationMs: duration(models) + duration(failedModels),
    completedToolDurationMs: duration(tools), failedToolDurationMs: duration(failedTools),
    toolDurationMs: duration(tools) + duration(failedTools) };
}
