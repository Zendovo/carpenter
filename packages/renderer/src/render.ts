import type {
  DeckBundle,
  Deck,
  Element,
  Slide,
  Paragraph,
  Run,
  Background,
  SlotStyle,
  Theme,
} from "@carpenter/dialect";
import {
  CANVAS,
  deckTheme,
  effectiveBackground,
  effectiveTextColor,
  findSlot,
  furnitureElements,
  isDiagram,
  maskRing,
  resolveColor,
  resolveComposition,
  resolveDiagram,
  resolveMaskedShape,
  slideLayout,
  type TextElement,
} from "@carpenter/dialect";
import { fontFamilyCss } from "@carpenter/fonts";
import { chartTheme, renderChart } from "./chart.js";
import { renderShape } from "./shape.js";
import { renderTable } from "./table.js";

const ALIGN: Record<string, string> = { left: "left", center: "center", right: "right", justify: "justify" };
const VALIGN: Record<string, string> = { top: "flex-start", middle: "center", bottom: "flex-end" };
const DIAGRAM_LABEL = { sequenceDiagram: "Sequence diagram", flowchart: "Flowchart", timeline: "Timeline", map: "Map" };

function runHtml(r: Run, slot: SlotStyle | undefined, theme: Theme): string {
  const size = r.size ?? slot?.size;
  const colorRef = r.color ?? slot?.color;
  const font = r.font ?? slot?.font;
  const bold = r.bold ?? slot?.bold;
  const italic = r.italic ?? slot?.italic;
  const s = [
    bold ? "font-weight:700" : "",
    italic ? "font-style:italic" : "",
    r.underline ? "text-decoration:underline" : "",
    size !== undefined ? `font-size:${size}px` : "",
    colorRef ? `color:${resolveColor(colorRef, theme)}` : "",
    font === "major"
      ? "font-family:var(--font-major)"
      : font === "minor"
        ? "font-family:var(--font-minor)"
        : font
          ? `font-family:${fontFamilyCss(font)}`
          : "",
  ].filter(Boolean).join(";");
  return `<span style="${s}">${esc(r.text)}</span>`;
}

function paragraphHtml(p: Paragraph, idx: number, slot: SlotStyle | undefined, theme: Theme): string {
  const bullet = p.bullet ?? "none";
  const lvl = p.level ?? 0;
  const align = p.align ?? slot?.align;
  const s = [
    align ? `text-align:${ALIGN[align]}` : "",
    p.level ? `margin-left:${lvl * 36}px` : "",
    p.spaceBefore !== undefined ? `margin-top:${p.spaceBefore}px` : "",
    p.spaceAfter !== undefined ? `margin-bottom:${p.spaceAfter}px` : "",
  ].filter(Boolean).join(";");
  const content = p.runs.map((r) => runHtml(r, slot, theme)).join("");
  if (bullet === "dot" || bullet === "dash" || bullet === "number") {
    const tag = bullet === "number" ? "ol" : "ul";
    const type = bullet === "number" ? 'type="1"' : "";
    const style = bullet === "dash" ? ' style="list-style-type:\'- \'"' : "";
    return `<${tag} class="bl" ${type}${style} data-p="${idx}"><li style="${s}">${content}</li></${tag}>`;
  }
  return `<p style="${s}" data-p="${idx}">${content || "&nbsp;"}</p>`;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function textElementHtml(
  el: TextElement,
  className: string,
  attrs: string,
  theme: Theme,
  slot?: SlotStyle,
): string {
  const pos = `position:absolute;left:${el.box.x}px;top:${el.box.y}px;width:${el.box.w}px;height:${el.box.h}px`;
  const valign = VALIGN[el.vAlign ?? slot?.vAlign ?? "top"];
  const empty = el.paragraphs.length === 0;
  return (
    `<div class="${className}" ${attrs}${empty ? ' data-empty="1"' : ""} style="${pos};display:flex;align-items:${valign}">` +
    `<div class="tx">${el.paragraphs.map((p, i) => paragraphHtml(p, i, slot, theme)).join("")}</div></div>`
  );
}

export interface RenderOpts {
  /**
   * Maps a dialect `src` to a URL the host can load. The default is identity —
   * file-based decks resolve relative paths against the page, while the web app
   * maps `assets/*` to its project asset endpoint.
   */
  srcResolver?: (src: string) => string;
  /** Full manifest: theme, layouts and default background. */
  deck?: Deck;
  /** Backwards-compatible fallback when no manifest is supplied. */
  defaultBackground?: Background;
}

export function renderSlide(slide: Slide, slideIdx: number, opts: RenderOpts = {}): string {
  const resolve = opts.srcResolver ?? ((s: string) => s);
  const deck: Deck = opts.deck ?? {
    version: 1,
    defaultBackground: opts.defaultBackground,
    slides: [slide],
  };
  const theme = deckTheme(deck);
  const layout = slideLayout(deck, slide);
  const bg = effectiveBackground(deck, slide);
  const bgColor = bg.color;
  const textColor = effectiveTextColor(deck);
  const bgLayer = bg.image
    ? `<img class="bgimg" src="${esc(resolve(bg.image))}" style="object-fit:${bg.fit ?? "fill"}">`
    : "";

  function elementHtml(el: Element, attrs: string, markerId: string, part = false): string {
    const { x, y, w, h } = el.box;
    // A zero-span connector still needs an SVG viewport on both axes.
    const width = el.type === "shape" && w === 0 ? 1 : w;
    const height = el.type === "shape" && h === 0 ? 1 : h;
    const pos = `position:absolute;left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
    const slot = "slot" in el ? findSlot(layout, el.slot) : undefined;
    const cls = part ? "" : "el ";

    if (el.type === "image") {
      const mask = el.mask ? `;clip-path:polygon(${maskRing(el.mask).map(([x, y]) => `${x * 100}% ${y * 100}%`).join(",")})` : "";
      return `<div class="${cls.trim()}" ${attrs} style="${pos}"><img src="${esc(resolve(el.src))}" alt="${esc(el.alt ?? "")}" style="width:100%;height:100%;object-fit:${el.fit ?? "fill"}${mask}"></div>`;
    }
    if (el.type === "chart") {
      return `<div class="${cls.trim()}" ${attrs} style="${pos}"><div class="chartwrap">${renderChart(
        el,
        chartTheme(bgColor),
        theme,
      )}</div></div>`;
    }
    if (el.type === "shape") {
      const parts = resolveMaskedShape(el).map((shape) => renderShape(shape, theme, markerId)).join("");
      return `<div class="${cls}el-shape" ${attrs} style="${pos}${el.mask ? ";display:grid" : ""}">${parts}</div>`;
    }
    if (el.type === "table") {
      return `<div class="${cls}el-table" ${attrs} style="${pos}">${renderTable(el, theme)}</div>`;
    }
    if (el.type === "composition") {
      const composition = resolveComposition({ ...el, box: { ...el.box, x: 0, y: 0 } });
      const children = "children" in composition
        ? (composition.backdrop ? [composition.backdrop, ...composition.children] : composition.children)
        : [];
      const content = children.map((child, index) => elementHtml(child, "", `${markerId}-${index}`, true)).join("");
      return `<div class="${cls.trim()}" ${attrs} style="${pos}" role="group" aria-label="${esc(el.alt ?? el.layout.kind)}">${content}</div>`;
    }
    if (isDiagram(el)) {
      const diagram = resolveDiagram({ ...el, box: { ...el.box, x: 0, y: 0 } });
      const sequence = el.type === "sequenceDiagram";
      const content = "elements" in diagram
        ? diagram.elements.map((child, index) => {
          const participant = sequence && /\.participant-\d+$/.test(child.id);
          return elementHtml(child, participant ? "data-sequence-participant" : "", `${markerId}-${index}`, true);
        }).join("")
        : "";
      const label = el.alt ?? DIAGRAM_LABEL[el.type];
      return `<div class="${cls.trim()}" ${attrs}${sequence ? ' data-sequence-diagram' : ''} style="${pos}" role="group" aria-label="${esc(label)}">${content}</div>`;
    }
    const textAttrs = part ? `data-composed-text="${esc(el.id)}"` : attrs;
    return textElementHtml(el, `${cls}el-text`, textAttrs, theme, slot?.style);
  }

  const els = slide.elements.map((el, elIdx) => {
    const attrs =
      `data-id="${esc(el.id)}" data-type="${el.type}" data-slide-idx="${slideIdx}" data-el-idx="${elIdx}"` +
      ("slot" in el && el.slot ? ` data-slot="${esc(el.slot)}"` : "");
    return elementHtml(el, attrs, `${slideIdx}-${elIdx}`);
  }).join("");

  const furniture = furnitureElements(deck, slide, slideIdx)
    .map((el) =>
      textElementHtml(
        el,
        "furniture",
        `data-furniture="${esc(el.role ?? "")}" data-id="${esc(el.id)}"`,
        theme,
      ),
    )
    .join("");

  const stageStyle = `width:${CANVAS.w}px;height:${CANVAS.h}px;` +
    `background-color:${bgColor};color:${textColor};` +
    `--font-major:${fontFamilyCss(theme.fonts.major)};--font-minor:${fontFamilyCss(theme.fonts.minor)}`;
  return `<div class="stage" data-slide-idx="${slideIdx}" data-slide-id="${esc(slide.id)}" style="${stageStyle}">${bgLayer}${els}${furniture}</div>`;
}

/**
 * The renderer's DOM contract: any host that mounts renderSlide output must inject this CSS once
 * (a <style> tag or stylesheet). Font vars, resets, and layout helpers included — the rendered
 * tree must measure identically in every host, or stage-3 checks lie.
 */
export const stageCss = `
:root{--font-major:"Calibri Light","Segoe UI Light",Arial,sans-serif;--font-minor:Calibri,"Segoe UI",Arial,sans-serif}
.stage{position:relative;overflow:hidden;font-family:var(--font-minor);font-size:20px;line-height:1.25;color:#000000}
.stage,.stage *{box-sizing:border-box;margin:0}
.bgimg{position:absolute;inset:0;width:100%;height:100%}
.tx{width:100%}
.bl{padding-left:24px}
.chartwrap{width:100%;height:100%}
.chartwrap svg{display:block;width:100%;height:100%}
.el-shape svg{display:block;width:100%;height:100%;overflow:visible;pointer-events:none;grid-area:1/1}
.furniture{position:absolute;pointer-events:none;z-index:2}
`;

export function renderPage(bundle: DeckBundle, clientSrc = "client.js"): string {
  const stages = bundle.slideDocs
    .map((sd, i) => renderSlide(sd.doc, i, { deck: bundle.manifest }))
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(bundle.manifest.title ?? "deck")} | Carpenter preview</title>
<style>${stageCss}
  body{margin:0;background:#1a1d23;font-family:var(--font-minor);display:flex;gap:24px;padding:24px}
  #stages{display:flex;flex-direction:column;gap:24px}
  .stage{flex:none;box-shadow:0 4px 24px rgba(0,0,0,.5)}
  .el.selected{outline:2px solid #38bdf8;outline-offset:-2px}
  #panel{position:sticky;top:24px;align-self:flex-start;width:380px;color:#e5e7eb;background:#23262e;border-radius:10px;padding:14px;font:13px/1.5 ui-monospace,monospace;max-height:90vh;overflow:auto}
  .diag{padding:6px 8px;border-radius:6px;margin:6px 0;cursor:pointer}
  .error{background:#7f1d1d55;border-left:3px solid #ef4444}
  .warning{background:#78350f55;border-left:3px solid #f59e0b}
  button{background:#38bdf8;border:0;border-radius:6px;color:#06202e;font:600 13px ui-monospace,monospace;padding:8px 12px;cursor:pointer}
  .ok{color:#4ade80}
  code{color:#93c5fd}
</style></head><body>
<div id="stages">${stages}</div>
<div id="panel"><h3 style="margin:0 0 8px;font-size:14px">checker</h3><div id="diags"></div>
<button id="fix">apply fixes &amp; re-check</button> <span id="iter"></span></div>
<script>window.__BUNDLE__=${JSON.stringify(JSON.stringify(bundle))};</script>
<script src="${esc(clientSrc)}"></script></body></html>`;
}
