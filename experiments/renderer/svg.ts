import type { Box, Deck, Element, Slide, TextElement } from "@carpenter/dialect";
import {
  CANVAS,
  deckTheme,
  effectiveBackground,
  effectiveTextColor,
  findSlot,
  furnitureElements,
  isDiagram,
  resolveComposition,
  resolveDiagram,
  slideLayout,
} from "@carpenter/dialect";
import { fontFamilyCss } from "@carpenter/fonts";
import { chartTheme, renderChart } from "../../packages/renderer/src/chart.js";
import { renderShape } from "../../packages/renderer/src/shape.js";
import { createCanvasTextLayout } from "./canvas.js";

type LayoutText = ReturnType<typeof createCanvasTextLayout>;

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function svgImage(box: Box, uri: string, fit: "fill" | "contain" | "cover" = "fill"): string {
  const aspect = { fill: "none", contain: "xMidYMid meet", cover: "xMidYMid slice" }[fit];
  return `<image x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" href="${xml(uri)}" preserveAspectRatio="${aspect}" overflow="hidden"/>`;
}

export function renderSvg(
  deck: Deck,
  slide: Slide,
  index: number,
  assets: ReadonlyMap<string, string>,
  layoutText: LayoutText,
): string {
  const theme = deckTheme(deck);
  const layout = slideLayout(deck, slide);
  const background = effectiveBackground(deck, slide);
  const textColor = effectiveTextColor(deck);
  const frame = { x: 0, y: 0, ...CANVAS };

  function uri(src: string): string {
    return assets.get(src) ?? src;
  }

  function text(el: TextElement): string {
    const style = findSlot(layout, el.slot)?.style;
    return layoutText(el, theme, textColor, style).map((line) => line.segments.map((segment) => {
      const weight = segment.bold ? 700 : 400;
      const italic = segment.italic ? ' font-style="italic"' : "";
      const underline = segment.underline ? ' text-decoration="underline"' : "";
      return `<text x="${segment.x}" y="${line.baseline}" font-family="${xml(segment.family)}" ` +
        `font-size="${segment.size}" font-weight="${weight}" fill="${xml(segment.color)}"` +
        `${italic}${underline} xml:space="preserve">${xml(segment.text)}</text>`;
    }).join("")).join("");
  }

  function element(el: Element, key: string): string {
    const { box } = el;
    let content: string;
    if (el.type === "text") {
      content = text(el);
    } else if (el.type === "image") {
      content = svgImage(box, uri(el.src), el.fit);
    } else if (el.type === "shape") {
      content = renderShape(el, theme, key).replace(
        "<svg ",
        `<svg x="${box.x}" y="${box.y}" width="${box.w || 1}" height="${box.h || 1}" overflow="visible" `,
      );
    } else if (el.type === "chart") {
      content = renderChart(el, chartTheme(background.color), theme)
        .replace('<svg ', `<svg x="${box.x}" y="${box.y}" `)
        .replace('width="100%" height="100%"', `width="${box.w}" height="${box.h}"`)
        .replaceAll("var(--font-minor)", xml(fontFamilyCss(theme.fonts.minor)));
    } else if (el.type === "composition") {
      const result = resolveComposition(el);
      if ("error" in result) throw new Error(result.error);
      const children = result.backdrop ? [result.backdrop, ...result.children] : result.children;
      content = children.map((child, i) => element(child, `${key}-${i}`)).join("");
    } else if (isDiagram(el)) {
      const result = resolveDiagram(el);
      if ("error" in result) throw new Error(result.error);
      content = result.elements.map((child, i) => element(child, `${key}-${i}`)).join("");
    } else {
      throw new Error(`Unsupported experimental SVG element: ${el.type}`);
    }
    return `<g data-id="${xml(el.id)}">${content}</g>`;
  }

  const bg = `<rect width="${frame.w}" height="${frame.h}" fill="${xml(background.color)}"/>` +
    (background.image ? svgImage(frame, uri(background.image), background.fit) : "");
  const shapes = slide.elements.map((el, i) => element(el, `bench-svg-${index}-${i}`)).join("");
  const furniture = furnitureElements(deck, slide, index).map((el) =>
    `<g pointer-events="none">${text(el)}</g>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.w}" height="${frame.h}" ` +
    `viewBox="0 0 ${frame.w} ${frame.h}" overflow="hidden" style="display:block">${bg}${shapes}${furniture}</svg>`;
}

export async function createSvg(host: HTMLElement, assets: ReadonlyMap<string, string>) {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("Canvas text measurement is unavailable");
  const layoutText = createCanvasTextLayout(context);
  return {
    draw(deck: Deck, slide: Slide, index: number) {
      host.innerHTML = renderSvg(deck, slide, index, assets, layoutText);
    },
  };
}
