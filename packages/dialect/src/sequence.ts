import { connectorGeometry } from "./connector.js";
import type { Box, SequenceDiagramElement, ShapeElement, TextElement } from "./types.js";

type SequencePrimitive = ShapeElement | TextElement;
type SequenceLayout = { elements: SequencePrimitive[] } | { error: string };

const PARTICIPANT_SIZE = 16;
const MESSAGE_SIZE = 15;
const MIN_COLUMN_WIDTH = 72;
const LABEL_GAP = 6;
const LOOP_HEIGHT = 18;
const BOTTOM_GAP = 16;

function wrapLabel(text: string, width: number, size: number): string[] {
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

function labelHeight(lines: string[], size: number): number {
  return Math.ceil(lines.length * size * 1.3) + 4;
}

/** Expand a sequence into editable slide primitives within its box. */
export function resolveSequence(el: SequenceDiagramElement): SequenceLayout {
  const { participants, messages } = el.sequence;
  const { x, y, w, h } = el.box;
  const column = w / participants.length;
  const centers = new Map<string, number>();
  for (const [index, participant] of participants.entries()) {
    if (centers.has(participant.id)) return { error: `duplicate participant '${participant.id}'` };
    centers.set(participant.id, x + (index + 0.5) * column);
  }
  if (column < MIN_COLUMN_WIDTH) {
    return { error: `participants need a box at least ${participants.length * MIN_COLUMN_WIDTH}px wide` };
  }

  const headerWidth = column - 2 * LABEL_GAP;
  const headers = participants.map(({ label }) => wrapLabel(label, headerWidth - 2 * LABEL_GAP, PARTICIPANT_SIZE));
  const headerHeight = Math.max(...headers.map((lines) => labelHeight(lines, PARTICIPANT_SIZE))) + 12;
  const headerBottom = y + headerHeight;
  let rowTop = headerBottom + 12;
  const rows = [];
  for (const [index, message] of messages.entries()) {
    const from = centers.get(message.from);
    const to = centers.get(message.to);
    if (from === undefined) return { error: `message ${index + 1} refers to unknown participant '${message.from}'` };
    if (to === undefined) return { error: `message ${index + 1} refers to unknown participant '${message.to}'` };

    const self = from === to;
    const labelX = self ? from - headerWidth / 2 : Math.min(from, to) + LABEL_GAP;
    const labelWidth = self ? headerWidth : Math.abs(to - from) - 2 * LABEL_GAP;
    const lines = wrapLabel(message.label, labelWidth, MESSAGE_SIZE);
    const labelBox = { x: labelX, y: rowTop, w: labelWidth, h: labelHeight(lines, MESSAGE_SIZE) };
    const lineY = rowTop + labelBox.h + 2;
    rows.push({ from, to, self, lines, labelBox, lineY, kind: message.kind });
    rowTop = lineY + (self ? LOOP_HEIGHT : 0) + 6;
  }
  const requiredHeight = rowTop - y + BOTTOM_GAP;
  if (h < requiredHeight) return { error: `participants and messages need a box at least ${Math.ceil(requiredHeight)}px high` };

  const elements: SequencePrimitive[] = [];
  function label(id: string, box: Box, lines: string[], size: number, bold = false): void {
    elements.push({
      id: `${el.id}.${id}`, type: "text", box, vAlign: "middle",
      paragraphs: lines.map((text) => ({ align: "center", runs: [{ text, size, bold }] })),
    });
  }
  function line(id: string, x1: number, y1: number, x2: number, y2: number, dash: "solid" | "dash" | "dot", arrow?: "end"): void {
    if (x1 === x2 && y1 === y2) return;
    elements.push({
      id: `${el.id}.${id}`, type: "shape", shape: "line", fill: "none",
      ...connectorGeometry({ x: x1, y: y1 }, { x: x2, y: y2 }),
      stroke: { color: "dk1", width: dash === "dot" ? 1 : 1.5, dash },
      ...(arrow ? { arrow } : {}),
    });
  }

  for (const [index, center] of [...centers.values()].entries()) {
    const id = `participant-${index + 1}`;
    const box = { x: center - headerWidth / 2, y, w: headerWidth, h: headerHeight };
    elements.push({
      id: `${el.id}.${id}`, type: "shape", shape: "roundRect", box, fill: "none",
      stroke: { color: "accent1", width: 1.5 },
    });
    label(`${id}-label`, { ...box, x: box.x + LABEL_GAP, w: box.w - 2 * LABEL_GAP }, headers[index]!, PARTICIPANT_SIZE, true);

    // Leave room for labels that span intermediate lifelines.
    let start = headerBottom;
    rows.forEach(({ labelBox }, row) => {
      if (center <= labelBox.x || center >= labelBox.x + labelBox.w) return;
      line(`${id}-lifeline-${row + 1}`, center, start, center, labelBox.y, "dot");
      start = labelBox.y + labelBox.h;
    });
    line(`${id}-lifeline`, center, start, center, y + h, "dot");
  }

  rows.forEach(({ from, to, self, lines, labelBox, lineY, kind }, index) => {
    const id = `message-${index + 1}`;
    const dash = kind === "return" ? "dash" : "solid";
    if (self) {
      const turnX = from + column / 3;
      line(`${id}-out`, from, lineY, turnX, lineY, dash);
      line(`${id}-turn`, turnX, lineY, turnX, lineY + LOOP_HEIGHT, dash);
      line(id, turnX, lineY + LOOP_HEIGHT, to, lineY + LOOP_HEIGHT, dash, "end");
    } else {
      line(id, from, lineY, to, lineY, dash, "end");
    }
    label(`${id}-label`, labelBox, lines, MESSAGE_SIZE);
  });

  return { elements };
}
