import type { Diagnostic, Slide } from "@carpenter/dialect";
import { CANVAS } from "@carpenter/dialect";

export interface MeasureOpts {
  slideIdx: number;
  defaultBgColor?: string | null;
}

function luminance(rgb: number[]): number {
  const f = (c: number) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(rgb[0]!) + 0.7152 * f(rgb[1]!) + 0.0722 * f(rgb[2]!);
}

function contrastRatio(a: string, b: string): number {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const l1 = luminance(p(a));
  const l2 = luminance(p(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const toHex = (rgb: string) =>
  "#" + rgb.match(/\d+/g)!.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0")).join("");

/**
 * Stage-3 measurement against a rendered .stage element (1280×720 layout box).
 * Transform-scaling the stage does not affect scrollHeight/clientHeight — layout is unaffected —
 * so thumbnails and offscreen stages are valid measurement subjects.
 */
export function measureStage(stage: HTMLElement, slide: Slide, opts: MeasureOpts): Diagnostic[] {
  const out: Diagnostic[] = [];
  const bgc = slide.bg?.image ? null : slide.bg?.color ?? opts.defaultBgColor ?? "#FFFFFF";
  stage.querySelectorAll<HTMLElement>(".el").forEach((el) => {
    const elIdx = Number(el.dataset.elIdx);
    const id = el.dataset.id!;
    const diagram = slide.elements[elIdx]!;
    if (el.dataset.type === "text") {
      const overH = el.scrollHeight - el.clientHeight;
      const overW = el.scrollWidth - el.clientWidth;
      if (overH > 1 || overW > 1) {
        const fixes = [];
        const parts: string[] = [];
        if (overH > 1) {
          const needed = Math.min(el.scrollHeight, CANVAS.h - diagram.box.y);
          fixes.push({ op: "replace" as const, path: `/elements/${elIdx}/box/h`, value: needed });
          parts.push(`height needs ~${el.scrollHeight}px, box is ${diagram.box.h}px`);
        }
        if (overW > 1) {
          const needed = Math.min(
            Math.ceil(diagram.box.w + overW),
            CANVAS.w - diagram.box.x,
          );
          fixes.push({ op: "replace" as const, path: `/elements/${elIdx}/box/w`, value: needed });
          parts.push(`width needs ~${el.scrollWidth}px, box is ${diagram.box.w}px`);
        }
        out.push({
          level: "error", code: "TEXT_OVERFLOW", slide: opts.slideIdx, target: id,
          message: `text ${parts.join("; ")}`,
          fixes,
        });
      }
      const run = el.querySelector(".tx span");
      if (run && bgc) {
        const ratio = contrastRatio(toHex(getComputedStyle(run).color), bgc);
        if (ratio < 4.5) {
          out.push({ level: "warning", code: "CONTRAST_LOW", slide: opts.slideIdx, target: id, message: `contrast ${ratio.toFixed(2)}:1 < 4.5:1`, fixes: [] });
        }
      }
    }
    if (el.dataset.type === "image") {
      const img = el.querySelector("img")!;
      if (diagram.type === "image" && diagram.fit === "fill" && img.naturalWidth) {
        const ba = diagram.box.w / diagram.box.h;
        const ia = img.naturalWidth / img.naturalHeight;
        if (Math.abs(ba - ia) / ia > 0.05) {
          out.push({ level: "warning", code: "IMAGE_ASPECT", slide: opts.slideIdx, target: id, message: `fit:"fill" distorts ${img.naturalWidth}x${img.naturalHeight} asset`, fixes: [] });
        }
      }
    }
    if (el.dataset.type === "composition") {
      el.querySelectorAll<HTMLElement>("[data-composed-text]").forEach((child) => {
        const overflow = Math.max(child.scrollHeight - child.clientHeight, child.scrollWidth - child.clientWidth);
        if (overflow > 1) {
          out.push({
            level: "error", code: "TEXT_OVERFLOW", slide: opts.slideIdx, target: id,
            message: `child '${child.dataset.composedText}' overflows by ~${overflow}px`, fixes: [],
          });
        }
      });
    }
    if (el.dataset.type === "table" && diagram.type === "table") {
      el.querySelectorAll<HTMLElement>("td").forEach((cell) => {
        const over = cell.scrollHeight - cell.clientHeight;
        if (over > 1) {
          const row = Number(cell.dataset.row) + 1;
          const col = Number(cell.dataset.col) + 1;
          out.push({
            level: "warning",
            code: "TABLE_CELL_OVERFLOW",
            slide: opts.slideIdx,
            target: `${diagram.id}:r${row}c${col}`,
            message: `cell text overflows by ~${over}px`,
            fixes: [],
          });
        }
      });
    }
  });
  return out;
}
