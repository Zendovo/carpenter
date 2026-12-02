import type { Box, ShapeElement, TextElement } from "./types.js";

export type DiagramPrimitive = ShapeElement | TextElement;
export type DiagramLayout = { elements: DiagramPrimitive[] } | { error: string };

export function wrapLabel(text: string, width: number, size: number): string[] {
  // Reserve a full em per character so the layout can run without font measurement.
  const capacity = Math.max(1, Math.floor(width / size));
  const lines: string[] = [];
  let remaining = [...text.trim().replace(/\s+/gu, " ")];
  while (remaining.length > capacity) {
    const space = remaining.lastIndexOf(" ", capacity);
    const end = space > 0 ? space : capacity;
    lines.push(remaining.slice(0, end).join(""));
    remaining = remaining.slice(end);
    if (remaining[0] === " ") remaining.shift();
  }
  lines.push(remaining.join(""));
  return lines;
}

export function labelHeight(lines: string[], size: number): number {
  return Math.ceil(lines.length * size * 1.3) + 4;
}

export function diagramLabel(id: string, box: Box, lines: string[], size: number, bold = false): TextElement {
  return {
    id, type: "text", box, vAlign: "middle",
    paragraphs: lines.map((text) => ({ align: "center", runs: [{ text, size, bold }] })),
  };
}
