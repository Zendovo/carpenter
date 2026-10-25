import type { DeckBundle, Diagnostic, SlideDoc } from "./check.js";
import { checkDeck } from "./check.js";
import { applyPatches, type PatchOp } from "./patch.js";

/** Errors that carry structured repairs — the only diagnostics the fix loop may apply. */
export function fixableErrors(diags: Diagnostic[]): Diagnostic[] {
  return diags.filter((d) => d.level === "error" && d.fixes.length > 0 && d.slide !== undefined);
}

export interface FixApplyResult {
  bundle: DeckBundle;
  applied: number;
  /** Diagnostics whose fix ops could not be applied (bad path, malformed doc…). */
  failed: { diagnostic: Diagnostic; error: string }[];
}

/**
 * Apply the `fixes` carried by diagnostics to their slide documents. Fixes are
 * JSON Patch ops against the slide doc (diagnostic paths are slide-scoped), so
 * this is the repair half of the spec's emit → check → fix → re-check loop.
 */
export function applyDiagnosticFixes(bundle: DeckBundle, diags: Diagnostic[]): FixApplyResult {
  const next = structuredClone(bundle);
  const failed: FixApplyResult["failed"] = [];
  let applied = 0;

  for (const d of fixableErrors(diags)) {
    const sd: SlideDoc | undefined = next.slideDocs[d.slide!];
    if (!sd) {
      failed.push({ diagnostic: d, error: `no slide at index ${d.slide}` });
      continue;
    }
    try {
      sd.doc = applyPatches(structuredClone(sd.doc), d.fixes) as SlideDoc["doc"];
      applied += d.fixes.length;
    } catch (e) {
      failed.push({ diagnostic: d, error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (applied > 0) syncInlineSlides(next);
  return { bundle: next, applied, failed };
}

export interface FixLoopOptions {
  maxIterations?: number;
  check?: (bundle: DeckBundle) => Diagnostic[];
}

export interface FixLoopResult extends FixApplyResult {
  iterations: number;
  diagnostics: Diagnostic[];
  log: { iteration: number; code: string; target: string; ops: PatchOp[] }[];
}

/**
 * Bounded repair loop: check → apply fixes → check … until no fixable errors
 * remain or progress stops. Termination is guaranteed: each pass either applies
 * at least one op or exits.
 */
export function applyFixes(bundle: DeckBundle, opts: FixLoopOptions = {}): FixLoopResult {
  const check = opts.check ?? ((b: DeckBundle) => checkDeck(b));
  const maxIterations = opts.maxIterations ?? 8;

  let current = structuredClone(bundle);
  let applied = 0;
  let iterations = 0;
  const failed: FixApplyResult["failed"] = [];
  const log: FixLoopResult["log"] = [];

  for (; iterations < maxIterations; iterations++) {
    const diags = check(current);
    const fixable = fixableErrors(diags);
    if (fixable.length === 0) break;

    const pass = applyDiagnosticFixes(current, fixable);
    failed.push(...pass.failed);
    if (pass.applied === 0) break;

    for (const d of fixable) {
      log.push({ iteration: iterations + 1, code: d.code, target: d.target, ops: d.fixes });
    }
    applied += pass.applied;
    current = pass.bundle;
  }

  return { bundle: current, applied, iterations, diagnostics: check(current), failed, log };
}

/**
 * The server store keeps slides inline in the manifest; diagnostics address
 * slide docs. Keep the two views consistent after a fix pass.
 */
export function syncInlineSlides(bundle: DeckBundle): DeckBundle {
  if (bundle.manifest.slides.every((s) => typeof s === "object" && s !== null)) {
    bundle.manifest.slides = bundle.slideDocs.map((sd) => sd.doc);
  }
  return bundle;
}
