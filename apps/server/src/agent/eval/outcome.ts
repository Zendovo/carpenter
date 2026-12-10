import type { Slide } from "@carpenter/dialect";
import type { ToolCall } from "../provider.js";
import type { TraceEvent } from "./assess.js";

const MUTATIONS = new Set(["patch_slide", "add_slide", "delete_slide", "reorder_slides", "set_bg", "set_furniture", "add_chart", "add_table", "add_shape", "add_sequence_diagram", "add_flowchart", "add_composition", "add_timeline", "add_map", "set_transition"]);

/** Inspection means successful screenshot evidence, never the final prose claim. */
export function verification(events: TraceEvent[], slides: Slide[], requiredIds = slides.map((s) => s.id)) {
  let deckMutation = 0;
  const mutated = new Map<string, number>();
  const inspected = new Map<string, number>();
  const slideId = (ref: unknown) => typeof ref === "number" ? slides[ref - 1]?.id
    : typeof ref === "string" && slides.some((s) => s.id === ref) ? ref : undefined;
  for (const event of events) {
    if (event.type !== "tool.completed" || event.data.ok !== true) continue;
    const call = event.data.toolCall as ToolCall | undefined;
    if (!call) continue;
    if (MUTATIONS.has(call.name)) {
      const id = slideId(call.args.slide);
      if (id && !["add_slide", "delete_slide", "reorder_slides", "set_furniture"].includes(call.name)) mutated.set(id, event.seq);
      else deckMutation = event.seq;
    }
    if (!Array.isArray(event.data.images) || !event.data.images.length) continue;
    if (call.name === "inspect_deck") for (const slide of slides) inspected.set(slide.id, event.seq);
    if (call.name === "inspect_slide") {
      const id = slideId(call.args.slide);
      if (id) inspected.set(id, event.seq);
    }
  }
  const evidence = requiredIds.map((id) => ({ slideId: id, inspectedAtSeq: inspected.get(id) ?? null,
    lastMutationSeq: Math.max(deckMutation, mutated.get(id) ?? 0) }));
  const missing = evidence.filter((e) => e.inspectedAtSeq === null).map((e) => e.slideId);
  const stale = evidence.filter((e) => e.inspectedAtSeq !== null && e.inspectedAtSeq <= e.lastMutationSeq).map((e) => e.slideId);
  return { status: missing.length ? "missing" : stale.length ? "stale" : "verified", evidence, missing, stale };
}

export function outcome(input: { demo: boolean; status?: string; stopReason?: string;
  checks: { id: string; pass: boolean }[]; artifactFailure: boolean; verified: boolean }) {
  const pipelinePass = input.status === "completed" && !input.artifactFailure;
  // Offline fixtures exercise the pipeline and known structural invariants.
  // They intentionally do not satisfy the presentation-generation rubric.
  const smokeChecks = input.checks.filter((c) => !c.id.startsWith("fact_mention_") && !["seed_slide_replaced", "slide_content_present"].includes(c.id));
  const smokePass = input.demo ? pipelinePass && smokeChecks.length > 0 && smokeChecks.every((c) => c.pass) : null;
  const generationPass = input.demo ? null : pipelinePass && input.stopReason === "completed" && input.checks.every((c) => c.pass) && input.verified;
  return { pipelinePass, smokePass, smokeCheckIds: input.demo ? smokeChecks.map((c) => c.id) : null, generationPass, success: generationPass,
    exitFailure: input.demo ? !smokePass : !generationPass };
}
