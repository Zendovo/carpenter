import type { Box, Deck, ImageElement, Paragraph, Run, ShapeElement, Slide, SlotStyle, TextElement, Theme } from "@carpenter/dialect";
import {
  CANVAS, deckTheme, effectiveBackground, effectiveTextColor, findSlot, furnitureElements,
  isConnectorShape, resolveColor, shapeGeometryKind, slideLayout,
} from "@carpenter/dialect";
import { fontFamilyCss } from "@carpenter/fonts";

interface TextStyle {
  font: string;
  family: string;
  size: number;
  bold: boolean;
  italic: boolean;
  color: string;
  underline: boolean;
}

interface TextPart { text: string; style: TextStyle }

export interface CanvasTextLine {
  width: number;
  baseline: number;
  top: number;
  height: number;
  segments: (TextStyle & { text: string; x: number; width: number })[];
}

type TextContext = Pick<CanvasRenderingContext2D, "font" | "measureText">;

function textStyle(run: Run | undefined, theme: Theme, color: string, slot?: SlotStyle): TextStyle {
  const ref = run?.font ?? slot?.font ?? "minor";
  const family = fontFamilyCss(ref === "major" ? theme.fonts.major : ref === "minor" ? theme.fonts.minor : ref);
  const size = run?.size ?? slot?.size ?? 20;
  const bold = run?.bold ?? slot?.bold ?? false;
  const italic = run?.italic ?? slot?.italic ?? false;
  return {
    font: `${italic ? "italic " : ""}${bold ? "700" : "400"} ${size}px ${family}`,
    family,
    size,
    bold,
    italic,
    color: resolveColor(run?.color ?? slot?.color, theme, color),
    underline: run?.underline ?? false,
  };
}

function addPart(parts: TextPart[], part: TextPart): void {
  const previous = parts.at(-1);
  if (previous && part.style.font === previous.style.font && part.style.color === previous.style.color &&
      part.style.underline === previous.style.underline) {
    previous.text += part.text;
  } else {
    parts.push({ ...part });
  }
}

/** Collapse HTML whitespace while keeping words whole across adjacent styled runs. */
function paragraphWords(paragraph: Paragraph, theme: Theme, color: string, slot?: SlotStyle): TextPart[][] {
  const words: TextPart[][] = [];
  let word: TextPart[] = [];
  let space: TextPart | undefined;
  for (const run of paragraph.runs) {
    const style = textStyle(run, theme, color, slot);
    for (const token of run.text.match(/[ \t\n\r\f]+|[^ \t\n\r\f]+/gu) ?? []) {
      if (/^[ \t\n\r\f]/u.test(token)) {
        if (word.length) {
          words.push(word);
          word = [];
        }
        if (words.length) space ??= { text: " ", style };
        continue;
      }
      if (space) {
        word.push(space);
        space = undefined;
      }
      addPart(word, { text: token, style });
    }
  }
  if (word.length) words.push(word);
  return words;
}

function withoutLeadingSpace(parts: TextPart[]): TextPart[] {
  const first = parts[0];
  if (!first?.text.startsWith(" ")) return parts;
  const remainder = first.text.slice(1);
  return remainder ? [{ ...first, text: remainder }, ...parts.slice(1)] : parts.slice(1);
}

/** Width-constrained CSS-like text layout for the benchmark's supported scripts. */
export function createCanvasTextLayout(context: TextContext) {
  function lineMetrics(style: TextStyle, metrics: TextMetrics): { ascent: number; descent: number } {
    const ascent = metrics.fontBoundingBoxAscent ?? style.size * 0.8;
    const descent = metrics.fontBoundingBoxDescent ?? style.size * 0.2;
    const leading = (style.size * 1.25 - ascent - descent) / 2;
    return { ascent: ascent + leading, descent: descent + leading };
  }

  return (
    element: TextElement,
    theme: Theme,
    color: string,
    slot?: SlotStyle,
  ): CanvasTextLine[] => {
    const lines: CanvasTextLine[] = [];
    let currentFont: string | undefined;
    function measure(part: TextPart): TextMetrics {
      if (part.style.font !== currentFont) {
        currentFont = part.style.font;
        context.font = currentFont;
      }
      return context.measureText(part.text);
    }
    const defaultStyle = textStyle(undefined, theme, color);
    const strut = lineMetrics(defaultStyle, measure({ text: "Mg", style: defaultStyle }));
    let top = 0;

    for (const paragraph of element.paragraphs) {
      const indent = (paragraph.level ?? 0) * 36;
      const marker = paragraph.bullet === "dot" ? "•" : paragraph.bullet === "dash" ? "-" :
        paragraph.bullet === "number" ? "1." : "";
      const left = element.box.x + indent + (marker ? 24 : 0);
      const available = Math.max(0, element.box.w - (left - element.box.x));
      const align = paragraph.align ?? slot?.align ?? "left";
      const rows: TextPart[][] = [];
      let row: TextPart[] = [];
      let width = 0;
      top += paragraph.spaceBefore ?? 0;

      const run = paragraph.runs.length === 1 ? paragraph.runs[0] : undefined;
      const single = run && { text: run.text.replace(/[ \t\n\r\f]+/gu, " ").replace(/^ | $/gu, ""), style: textStyle(run, theme, color, slot) };
      const singleMetrics = single && measure(single);
      const fitsSingle = single && singleMetrics && singleMetrics.width <= available;
      if (fitsSingle) {
        if (single.text) row.push(single);
      } else {
        for (const word of paragraphWords(paragraph, theme, color, slot)) {
          let candidate = row.length ? word : withoutLeadingSpace(word);
          let wordWidth = candidate.reduce((sum, part) => sum + measure(part).width, 0);
          if (row.length && width + wordWidth > available) {
            rows.push(row);
            row = [];
            width = 0;
            candidate = withoutLeadingSpace(word);
            wordWidth = candidate.reduce((sum, part) => sum + measure(part).width, 0);
          }
          for (const part of candidate) addPart(row, part);
          width += wordWidth;
        }
      }
      rows.push(row);

      for (const [rowIndex, parts] of rows.entries()) {
        const itemMetrics = parts.map((part) => fitsSingle ? singleMetrics : measure(part));
        const lineWidth = itemMetrics.reduce((sum, metrics) => sum + metrics.width, 0);
        let x = left + (align === "center" ? (available - lineWidth) / 2 : align === "right" ? available - lineWidth : 0);
        let { ascent, descent } = strut;
        for (const [index, part] of parts.entries()) {
          const metrics = lineMetrics(part.style, itemMetrics[index]!);
          ascent = Math.max(ascent, metrics.ascent);
          descent = Math.max(descent, metrics.descent);
        }
        const segments: CanvasTextLine["segments"] = [];
        if (marker && rowIndex === 0) {
          const markerWidth = measure({ text: marker, style: defaultStyle }).width;
          segments.push({ ...defaultStyle, text: marker, width: markerWidth, x: left - markerWidth - 4 });
        }
        const gaps = align === "justify" && rowIndex < rows.length - 1
          ? parts.reduce((count, part) => count + (part.text.match(/ /gu)?.length ?? 0), 0)
          : 0;
        for (const [index, part] of parts.entries()) {
          if (gaps) {
            for (const token of part.text.match(/[^ ]+| /gu) ?? []) {
              const advance = measure({ text: token, style: part.style }).width;
              if (token !== " ") segments.push({ ...part.style, text: token, x, width: advance });
              x += advance + (token === " " ? (available - lineWidth) / gaps : 0);
            }
          } else {
            const advance = itemMetrics[index]!.width;
            segments.push({ ...part.style, text: part.text, x, width: advance });
            x += advance;
          }
        }
        lines.push({ width: lineWidth, baseline: top + ascent, top, height: ascent + descent, segments });
        top += ascent + descent;
      }
      top += paragraph.spaceAfter ?? 0;
    }

    const valign = element.vAlign ?? slot?.vAlign;
    const offset = element.box.y + (valign === "middle" ? (element.box.h - top) / 2 : valign === "bottom" ? element.box.h - top : 0);
    for (const line of lines) {
      line.top += offset;
      line.baseline += offset;
    }
    return lines;
  };
}

type PaintContext = Pick<CanvasRenderingContext2D,
  "save" | "restore" | "fillRect" | "translate" | "scale" | "rotate" | "beginPath" | "closePath" |
  "moveTo" | "lineTo" | "bezierCurveTo" | "rect" | "roundRect" | "ellipse" | "setLineDash" | "fill" | "stroke" |
  "fillStyle" | "strokeStyle" | "lineWidth" | "lineCap" | "lineJoin" | "textAlign" | "textBaseline" | "fillText"
> & TextContext;

export type CanvasPainterContext<Source> = PaintContext & {
  drawImage(image: Source, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
};

export interface CanvasPainterImage<Source> {
  source: Source;
  width: number;
  height: number;
}

function drawImage<Source>(
  context: CanvasPainterContext<Source>, image: CanvasPainterImage<Source>, box: Box, fit: ImageElement["fit"],
): void {
  const { source, width, height } = image;
  if (width <= 0 || height <= 0 || box.w <= 0 || box.h <= 0) return;
  if (fit === "contain") {
    const scale = Math.min(box.w / width, box.h / height);
    const w = width * scale;
    const h = height * scale;
    context.drawImage(source, 0, 0, width, height, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
  } else if (fit === "cover") {
    const scale = Math.max(box.w / width, box.h / height);
    const w = box.w / scale;
    const h = box.h / scale;
    context.drawImage(source, (width - w) / 2, (height - h) / 2, w, h, box.x, box.y, box.w, box.h);
  } else {
    context.drawImage(source, 0, 0, width, height, box.x, box.y, box.w, box.h);
  }
}

function polygon(context: PaintContext, points: [number, number][]): void {
  context.moveTo(...points[0]!);
  for (const point of points.slice(1)) context.lineTo(...point);
  context.closePath();
}

function drawShape(context: PaintContext, element: ShapeElement, theme: Theme): void {
  const { x, y, w, h } = element.box;
  const kind = shapeGeometryKind(element);
  const connector = isConnectorShape(element.shape) || kind === "polyline" || kind === "scribble";
  const fill = element.fill ?? (connector ? "none" : "accent1");
  const stroke = resolveColor(element.stroke?.color ?? "dk1", theme);
  const lineWidth = Math.max(0, element.stroke?.width ?? 2);
  const dashes = element.stroke?.dash === "dash" ? [Math.max(4, lineWidth * 3), Math.max(3, lineWidth * 2)] :
    element.stroke?.dash === "dot" ? [Math.max(1, lineWidth), Math.max(3, lineWidth * 2)] : [];
  const arrow = element.arrow ?? (element.shape === "arrow" ? "end" : undefined);
  let path: [number, number][] | undefined;
  context.save();
  context.translate(x + (element.flipH ? w : 0), y + (element.flipV ? h : 0));
  context.scale(element.flipH ? -1 : 1, element.flipV ? -1 : 1);
  context.beginPath();
  switch (kind) {
    case "rect": context.rect(0, 0, w, h); break;
    case "roundRect": context.roundRect(0, 0, w, h, Math.min(w, h) * 0.08); break;
    case "ellipse": context.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); break;
    case "triangle": polygon(context, [[w / 2, 0], [w, h], [0, h]]); break;
    case "diamond": polygon(context, [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]); break;
    case "hexagon": polygon(context, [[w / 4, 0], [w * 0.75, 0], [w, h / 2], [w * 0.75, h], [w / 4, h], [0, h / 2]]); break;
    case "star5": {
      const points = Array.from({ length: 10 }, (_, index): [number, number] => {
        const angle = -Math.PI / 2 + index * Math.PI / 5;
        const radius = index % 2 ? 0.21 : 0.5;
        return [w / 2 + Math.cos(angle) * w * radius, h / 2 + Math.sin(angle) * h * radius];
      });
      polygon(context, points);
      break;
    }
    case "line":
    case "arrow": path = [[0, 0], [w, h]]; break;
    case "elbow": path = [[0, 0], [w / 2, 0], [w / 2, h], [w, h]]; break;
    case "curve":
      context.moveTo(0, 0);
      context.bezierCurveTo(w * 0.35, 0, w * 0.65, h, w, h);
      break;
    case "polyline":
    case "scribble": {
      const points = element.points?.length ? element.points : [{ x: 0, y: 0 }, { x: 1, y: 1 }];
      path = points.map((point) => [point.x * w, point.y * h]);
      break;
    }
  }
  if (path) {
    context.moveTo(...path[0]!);
    for (const point of path.slice(1)) context.lineTo(...point);
  }
  if (fill !== "none" && kind !== "polyline" && kind !== "scribble") {
    context.fillStyle = resolveColor(fill, theme);
    context.fill();
  }
  if (lineWidth) {
    context.lineWidth = lineWidth;
    context.strokeStyle = stroke;
    context.lineCap = connector ? "round" : "butt";
    context.lineJoin = connector ? "round" : "miter";
    context.setLineDash(dashes);
    context.stroke();
  }

  function arrowHead(tip: [number, number], neighbor: [number, number]): void {
    const angle = Math.atan2(tip[1] - neighbor[1], tip[0] - neighbor[0]);
    context.save();
    context.translate(...tip);
    context.rotate(angle);
    context.fillStyle = stroke;
    context.beginPath();
    polygon(context, [[0, 0], [-8 * lineWidth, -4 * lineWidth], [-8 * lineWidth, 4 * lineWidth]]);
    context.fill();
    context.restore();
  }

  if (arrow && lineWidth && connector) {
    const ends = path ?? [[0, 0], [w * 0.35, 0], [w * 0.65, h], [w, h]];
    const first = ends[0]!;
    const last = ends.at(-1)!;
    const second = ends.find((point) => point[0] !== first[0] || point[1] !== first[1]);
    const penultimate = ends.slice().reverse().find((point) => point[0] !== last[0] || point[1] !== last[1]);
    if ((arrow === "start" || arrow === "both") && second) arrowHead(first, second);
    if ((arrow === "end" || arrow === "both") && penultimate) arrowHead(last, penultimate);
  }
  context.restore();
}

export function createCanvasPainter<Source>(context: CanvasPainterContext<Source>, images: ReadonlyMap<string, CanvasPainterImage<Source>>) {
  const layoutText = createCanvasTextLayout(context);
  const canvasBox = { x: 0, y: 0, w: CANVAS.w, h: CANVAS.h };

  function drawText(element: TextElement, theme: Theme, color: string, slot?: SlotStyle): void {
    const lines = layoutText(element, theme, color, slot);
    for (const line of lines) {
      for (const segment of line.segments) {
        context.font = segment.font;
        context.fillStyle = segment.color;
        context.fillText(segment.text, segment.x, line.baseline);
        if (segment.underline) {
          context.fillRect(segment.x, line.baseline + segment.size * 0.1, segment.width, Math.max(1, segment.size * 0.06));
        }
      }
    }
  }

  return {
    draw(deck: Deck, slide: Slide, index: number): void {
      context.textAlign = "left";
      context.textBaseline = "alphabetic";
      const theme = deckTheme(deck);
      const layout = slideLayout(deck, slide);
      const background = effectiveBackground(deck, slide);
      const color = effectiveTextColor(deck);
      context.fillStyle = background.color;
      context.fillRect(0, 0, CANVAS.w, CANVAS.h);
      const backgroundImage = background.image && images.get(background.image);
      if (backgroundImage) drawImage(context, backgroundImage, canvasBox, background.fit);
      for (const element of slide.elements) {
        if (element.type === "text") {
          drawText(element, theme, color, findSlot(layout, element.slot)?.style);
        } else if (element.type === "image") {
          const image = images.get(element.src);
          if (image) drawImage(context, image, element.box, element.fit);
        } else if (element.type === "shape") {
          drawShape(context, element, theme);
        } else {
          throw new Error(`Canvas benchmark does not paint ${element.type}`);
        }
      }
      for (const furniture of furnitureElements(deck, slide, index)) drawText(furniture, theme, color);
    },
  };
}

export async function createCanvas(host: HTMLElement, assets: ReadonlyMap<string, string>) {
  const canvas = document.createElement("canvas");
  canvas.width = CANVAS.w;
  canvas.height = CANVAS.h;
  host.replaceChildren(canvas);
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Canvas 2D unavailable");
  const images = new Map<string, CanvasPainterImage<HTMLImageElement>>();
  await Promise.all([...assets].map(async ([src, url]) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    images.set(src, { source: image, width: image.naturalWidth, height: image.naturalHeight });
  }));
  return createCanvasPainter<HTMLImageElement>(context, images);
}
