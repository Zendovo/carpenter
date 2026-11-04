import { renderSlide } from "./render.js";
import { measureStage } from "./measure.js";
import { effectiveBackground } from "@carpenter/dialect";
import { applyPatches, type DeckBundle, type Diagnostic, type PatchOp, type Slide } from "@carpenter/dialect";

declare const window: Window & { __BUNDLE__: string };

const bundle: DeckBundle = JSON.parse(window.__BUNDLE__);
let slideDocs = bundle.slideDocs.map((s) => ({ ...s }));
let iterations = 0;

function $(sel: string): HTMLElement {
  return document.querySelector(sel)!;
}

function mount() {
  $("#stages").innerHTML = slideDocs
    .map((sd, i) => renderSlide(sd.doc, i, { deck: bundle.manifest }))
    .join("");
  $("#stages").addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest(".el") as HTMLElement | null;
    document.querySelectorAll(".el.selected").forEach((x) => x.classList.remove("selected"));
    if (t) {
      t.classList.add("selected");
      console.log("selected", t.dataset.id, t.dataset.slideIdx, t.dataset.elIdx);
    }
  });
}

function measure(): Diagnostic[] {
  const out: Diagnostic[] = [];
  document.querySelectorAll<HTMLElement>(".stage").forEach((stage) => {
    const slideIdx = Number(stage.dataset.slideIdx);
    const slide = slideDocs[slideIdx]!.doc;
    const bg = effectiveBackground(bundle.manifest, slide);
    out.push(...measureStage(stage, slide, {
      slideIdx,
      defaultBgColor: bg.image ? null : bg.color,
    }));
  });
  return out;
}

function hasFixes(d: Diagnostic): boolean {
  return d.level === "error" && d.fixes.length > 0;
}

function runChecks(autoFix: boolean) {
  const diags = measure();
  const fixable = diags.filter(hasFixes);
  if (autoFix && fixable.length > 0 && iterations < 5) {
    slideDocs = slideDocs.map((sd) => ({ ...sd }));
    fixable.forEach((d) => {
      slideDocs[d.slide!]!.doc = applyPatches(slideDocs[d.slide!]!.doc, d.fixes) as Slide;
    });
    iterations++;
    mount();
    runChecks(true);
    return;
  }
  const byLevel = (l: string) => diags.filter((d) => d.level === l).length;
  $("#diags").innerHTML =
    (diags.length === 0 ? `<div class="ok">no issues — converged in ${iterations} iteration(s)</div>` : "") +
    diags.map((d) =>
      `<div class="diag ${d.level}" data-target="${d.target}">` +
      `<b>${d.code}</b> <code>${d.target}</code><br>${d.message}` +
      (hasFixes(d) ? "<br><small>suggested fix available</small>" : "") +
      `</div>`).join("");
  $("#iter").innerHTML = iterations > 0 ? `<span class="ok">${iterations} fix iteration(s)</span>` : "";
  document.querySelectorAll<HTMLElement>(".diag").forEach((d) => {
    d.addEventListener("click", () => {
      document.querySelectorAll(".el.selected").forEach((x) => x.classList.remove("selected"));
      document.querySelector(`[data-id="${d.dataset.target}"]`)?.classList.add("selected");
    });
  });
}

window.addEventListener("load", () => {
  mount();
  document.fonts.ready.then(() => runChecks(true));
  $("#fix").addEventListener("click", () => runChecks(true));
});

export type { PatchOp };
