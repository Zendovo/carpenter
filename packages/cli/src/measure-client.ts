import { effectiveBackground } from "@carpenter/dialect";
import { measureStage } from "@carpenter/renderer";
import type { DeckBundle, Diagnostic } from "@carpenter/dialect";

declare const window: Window & {
  __BUNDLE__: string;
  __runMeasure?: () => Promise<string>;
};

const bundle: DeckBundle = JSON.parse(window.__BUNDLE__);

async function imagesReady(): Promise<void> {
  await document.fonts.ready;
  await Promise.all(
    [...document.images].map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.addEventListener("load", () => resolve(), { once: true });
            img.addEventListener("error", () => resolve(), { once: true });
          }),
    ),
  );
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

/** Called by the CDP host once the page is live. */
window.__runMeasure = async (): Promise<string> => {
  await imagesReady();
  const diags: Diagnostic[] = [];
  document.querySelectorAll<HTMLElement>(".stage").forEach((stage) => {
    const idx = Number(stage.dataset.slideIdx);
    const doc = bundle.slideDocs[idx]?.doc;
    if (!doc) return;
    const bg = effectiveBackground(bundle.manifest, doc);
    diags.push(
      ...measureStage(stage, doc, {
        slideIdx: idx,
        defaultBgColor: bg.image ? null : bg.color,
      }),
    );
  });
  return JSON.stringify(diags);
};
