import { connectorGeometry } from "./connector.js";
import { diagramLabel, labelHeight, wrapLabel, type DiagramLayout, type DiagramPrimitive } from "./diagram-label.js";
import type { Box, TimelineElement } from "./types.js";

interface DateLabel {
  x: number;
  box: Box;
  lines: string[];
}

const FONT_SIZE = 15;
const INSET = 12;
const LABEL_GAP = 12;
const MARKER_RADIUS = 4;

/** Resolve dated milestones onto a chronological axis with collision-free label lanes. */
export function resolveTimeline(el: TimelineElement): DiagramLayout {
  const { x, y, w, h } = el.box;
  const groups = new Map<string, { time: number; labels: string[] }>();
  for (const { date, label } of el.milestones) {
    const utc = new Date(`${date}T00:00:00Z`);
    const time = utc.valueOf();
    if (!Number.isFinite(time) || utc.toISOString().slice(0, 10) !== date) {
      return { error: `invalid calendar date '${date}'` };
    }
    const existing = groups.get(date);
    if (existing) existing.labels.push(label);
    else groups.set(date, { time, labels: [label] });
  }
  const dates = [...groups.entries()].sort(([, a], [, b]) => a.time - b.time);
  const first = dates[0]?.[1].time;
  const last = dates.at(-1)?.[1].time;
  if (first === undefined || last === undefined) return { error: "timeline needs at least one milestone" };

  const labelWidth = Math.min(180, w - 2 * INSET);
  if (labelWidth < 10 * FONT_SIZE) return { error: `timeline needs a box at least ${10 * FONT_SIZE + 2 * INSET}px wide` };
  const left = x + INSET;
  const right = x + w - INSET;
  const axisY = y + h / 2;
  const items = dates.map(([date, { time, labels }]) => {
    const anchor = first === last ? x + w / 2 : left + (right - left) * ((time - first) / (last - first));
    const lines = [date, ...labels.flatMap((text) => wrapLabel(text, labelWidth, FONT_SIZE))];
    const width = Math.max(...lines.map((line) => [...line].length)) * FONT_SIZE;
    const labelX = Math.min(right - width, Math.max(left, anchor - width / 2));
    return { date, anchor, lines, labelX, width, height: labelHeight(lines, FONT_SIZE) };
  });
  const pitch = Math.max(...items.map((item) => item.height)) + LABEL_GAP;
  const lanes: DateLabel[][] = [];
  const labels: DateLabel[] = [];
  for (const item of items) {
    let lane = 0;
    while (lanes[lane]?.some(({ box }) => item.labelX < box.x + box.w + LABEL_GAP && item.labelX + item.width + LABEL_GAP > box.x)) lane++;
    const distance = LABEL_GAP + Math.floor(lane / 2) * pitch;
    const labelY = lane % 2 === 0 ? axisY - distance - item.height : axisY + distance;
    if (labelY < y || labelY + item.height > y + h) {
      return { error: `timeline needs more vertical space for the label on ${item.date}` };
    }
    const label = { x: item.anchor, lines: item.lines, box: { x: item.labelX, y: labelY, w: item.width, h: item.height } };
    (lanes[lane] ??= []).push(label);
    labels.push(label);
  }

  const elements: DiagramPrimitive[] = [];
  function line(id: string, x1: number, y1: number, x2: number, y2: number, width: number): void {
    if (x1 === x2 && y1 === y2) return;
    elements.push({
      id: `${el.id}.${id}`, type: "shape", shape: "line", fill: "none",
      stroke: { color: "accent1", width }, ...connectorGeometry({ x: x1, y: y1 }, { x: x2, y: y2 }),
    });
  }

  line("axis", left, axisY, right, axisY, 2);
  for (const [index, label] of labels.entries()) {
    const id = `milestone-${index + 1}`;
    const edge = label.box.y < axisY ? label.box.y + label.box.h : label.box.y;
    const start = Math.min(edge, axisY);
    const end = Math.max(edge, axisY);
    let current = start;
    // Reserve clear space where a leader crosses another label's box.
    const obstacles = labels.filter((other) => other !== label && label.x >= other.box.x && label.x <= other.box.x + other.box.w)
      .map(({ box }) => box).sort((a, b) => a.y - b.y);
    for (const [i, box] of obstacles.entries()) {
      if (box.y + box.h <= current || box.y >= end) continue;
      if (box.y > current) line(`${id}-leader-${i + 1}`, label.x, current, label.x, box.y, 1);
      current = Math.min(end, box.y + box.h);
    }
    line(`${id}-leader`, label.x, current, label.x, end, 1);
    elements.push({
      id: `${el.id}.${id}`, type: "shape", shape: "ellipse", fill: "accent1", stroke: { width: 0 },
      box: { x: label.x - MARKER_RADIUS, y: axisY - MARKER_RADIUS, w: MARKER_RADIUS * 2, h: MARKER_RADIUS * 2 },
    });
    elements.push(diagramLabel(`${el.id}.${id}-label`, label.box, label.lines, FONT_SIZE));
  }
  return { elements };
}
