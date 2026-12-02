import type { Box, CompositionElement, Element, LayoutAlignment, ShapeElement, Slide } from "./types.js";

type CompositionGeometry = { children: Element[]; backdrop?: ShapeElement } | { error: string };

const EPSILON = 1e-9;

function alignSpan(size: number, available: number, align: LayoutAlignment): [offset: number, size: number] {
  if (align === "stretch" && size !== 0) return [0, available];
  if (align === "center" || align === "stretch") return [(available - size) / 2, size];
  return [align === "end" ? available - size : 0, size];
}

/** Resolve a single composition to positioned children, preserving nested layout data. */
export function resolveComposition(el: CompositionElement): CompositionGeometry {
  const { layout, children } = el;
  const padding = el.padding ?? 0;
  const width = el.box.w - padding * 2;
  const height = el.box.h - padding * 2;
  if (width <= 0 || height <= 0) return { error: "padding leaves no content area" };

  let boxes: Box[];
  if (layout.kind === "group") {
    boxes = children.map((child) => child.box);
  } else if (layout.kind === "container" || layout.kind === "grid") {
    const columns = layout.kind === "grid" ? layout.columns : 1;
    const gap = layout.kind === "grid" ? layout.gap ?? 0 : 0;
    const rows = Math.ceil(children.length / columns);
    const cellWidth = (width - (columns - 1) * gap) / columns;
    const cellHeight = (height - (rows - 1) * gap) / rows;
    if (cellWidth <= 0 || cellHeight <= 0) return { error: "gap leaves no room for grid cells" };
    const align = layout.align ?? "stretch";
    boxes = [];
    for (const [i, child] of children.entries()) {
      const [x, w] = alignSpan(child.box.w, cellWidth, align);
      const [y, h] = alignSpan(child.box.h, cellHeight, align);
      if (w > cellWidth + EPSILON || h > cellHeight + EPSILON) return { error: `child '${child.id}' exceeds its cell` };
      boxes.push({ x: (i % columns) * (cellWidth + gap) + x, y: Math.floor(i / columns) * (cellHeight + gap) + y, w, h });
    }
  } else {
    const row = layout.kind === "row";
    const main = row ? "w" : "h";
    const cross = row ? "h" : "w";
    const limit = row ? width : height;
    const crossLimit = row ? height : width;
    const gap = layout.gap ?? 0;
    const lines: { children: Element[]; span: number; crossSpan: number }[] = [];
    let line = { children: [] as Element[], span: 0, crossSpan: 0 };
    lines.push(line);
    for (const child of children) {
      const size = child.box[main];
      if (size > limit + EPSILON) return { error: `child '${child.id}' exceeds the ${layout.kind} length` };
      if (line.children.length && line.span + gap + size > limit + EPSILON) {
        if (!layout.wrap) return { error: `children exceed the ${layout.kind} length` };
        line = { children: [], span: 0, crossSpan: 0 };
        lines.push(line);
      }
      line.span += (line.children.length ? gap : 0) + size;
      line.crossSpan = Math.max(line.crossSpan, child.box[cross]);
      line.children.push(child);
    }
    boxes = [];
    let crossStart = 0;
    for (const track of lines) {
      const available = lines.length === 1 ? crossLimit : track.crossSpan;
      const extra = limit - track.span;
      const justify = layout.justify ?? "start";
      let offset = justify === "end" ? extra : justify === "center" ? extra / 2 : 0;
      const separation = justify === "space-between" && track.children.length > 1
        ? gap + extra / (track.children.length - 1) : gap;
      for (const child of track.children) {
        const [shift, size] = alignSpan(child.box[cross], available, layout.align ?? "start");
        const c = crossStart + shift;
        const m = child.box[main];
        boxes.push(row ? { x: offset, y: c, w: m, h: size } : { x: c, y: offset, w: size, h: m });
        offset += m + separation;
      }
      crossStart += available + gap;
    }
  }

  const positioned: Element[] = [];
  for (const [i, child] of children.entries()) {
    const box = boxes[i]!;
    if (box.x < -EPSILON || box.y < -EPSILON || box.x + box.w > width + EPSILON || box.y + box.h > height + EPSILON) {
      return { error: `child '${child.id}' exceeds the content area` };
    }
    positioned.push({ ...child, box: { ...box, x: el.box.x + padding + Math.max(0, box.x), y: el.box.y + padding + Math.max(0, box.y) } });
  }

  const backdrop: ShapeElement | undefined = el.fill !== undefined || el.stroke !== undefined ? {
    id: `${el.id}.background`, type: "shape", shape: "rect", box: el.box,
    fill: el.fill ?? "none", stroke: el.stroke ?? { width: 0 },
  } : undefined;
  return { children: positioned, ...(backdrop ? { backdrop } : {}) };
}

/** Walk authored elements in document order, including composition contents. */
export function* walkElements(elements: readonly Element[]): IterableIterator<Element> {
  for (const element of elements) {
    if (!element) continue;
    yield element;
    if (element.type === "composition" && Array.isArray(element.children)) yield* walkElements(element.children);
  }
}

export function* slideImageSources(slide: Slide): IterableIterator<string> {
  if (slide.bg?.image) yield slide.bg.image;
  for (const element of walkElements(slide.elements)) {
    if (element.type === "image") yield element.src;
  }
}
