import { connectorGeometry } from "./connector.js";
import { diagramLabel, labelHeight, wrapLabel, type DiagramLayout, type DiagramPrimitive } from "./diagram-label.js";
import { makeFlowchartRouter, type RoutePoint } from "./flowchart-route.js";
import type { Box, FlowchartElement, ShapeElement, ShapeKind, TextElement } from "./types.js";

const NODE_SIZE = 16;
const EDGE_SIZE = 14;

function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function fits(box: Box, width: number, height: number): boolean {
  return box.x >= 0 && box.y >= 0 && box.x + box.w <= width && box.y + box.h <= height;
}

function labelAlongRoute(
  id: string, text: string, path: RoutePoint[],
  width: number, height: number, taken: Box[],
): TextElement | undefined {
  const lines = wrapLabel(text, 168, EDGE_SIZE);
  const w = Math.max(20, Math.max(...lines.map((s) => [...s].length)) * EDGE_SIZE);
  const h = labelHeight(lines, EDGE_SIZE);
  const segments = path.slice(1).map((to, index) => {
    const from = path[index]!;
    return { from, to, length: Math.abs(to.x - from.x) + Math.abs(to.y - from.y) };
  }).sort((a, b) => b.length - a.length);

  for (const { from, to } of segments) {
    for (const t of [0.5, 0.33, 0.67]) {
      const x = from.x + t * (to.x - from.x);
      const y = from.y + t * (to.y - from.y);
      const gap = 4;
      const candidates = from.y === to.y
        ? [{ x: x - w / 2, y: y - h - gap, w, h }, { x: x - w / 2, y: y + gap, w, h }]
        : [{ x: x + gap, y: y - h / 2, w, h }, { x: x - w - gap, y: y - h / 2, w, h }];
      const box = candidates.find((candidate) => fits(candidate, width, height) && taken.every((other) => !intersects(candidate, other)));
      if (box) return diagramLabel(id, box, lines, EDGE_SIZE);
    }
  }
  return undefined;
}

/** Resolve node shapes, obstacle-aware routes and labels into editable slide objects. */
export function resolveFlowchart(el: FlowchartElement): DiagramLayout {
  const { nodes, edges } = el.flowchart;
  const { x, y, w, h } = el.box;
  const boxes = new Map<string, Box>();
  const nodeElements: DiagramPrimitive[] = [];

  for (const node of nodes) {
    if (boxes.has(node.id)) return { error: `duplicate node '${node.id}'` };
    const b = node.box;
    if (b.x + b.w > 1 || b.y + b.h > 1) return { error: `node '${node.id}' exceeds the diagram box` };
    const box = { x: b.x * w, y: b.y * h, w: b.w * w, h: b.h * h };
    for (const [other, bounds] of boxes) {
      if (intersects(box, bounds)) return { error: `nodes '${node.id}' and '${other}' overlap` };
    }
    boxes.set(node.id, box);

    const kind: ShapeKind = node.kind === "decision" ? "diamond" : node.kind === "terminator" ? "roundRect" : "rect";
    const labelWidth = kind === "diamond" ? box.w * 0.58 : box.w - 16;
    const labelRoom = kind === "diamond" ? box.h * 0.42 : box.h - 12;
    const lines = wrapLabel(node.label, labelWidth, NODE_SIZE);
    const labelBox = {
      x: box.x + (box.w - labelWidth) / 2, y: box.y + (box.h - labelRoom) / 2, w: labelWidth, h: labelRoom,
    };
    if (labelWidth < 2 * NODE_SIZE || labelHeight(lines, NODE_SIZE) > labelRoom) {
      return { error: `node '${node.id}' needs a larger box to fit its label` };
    }
    const id = `${el.id}.node-${node.id}`;
    nodeElements.push({ id, type: "shape", shape: kind, box, fill: "none", stroke: { color: "accent1", width: 1.5 } });
    nodeElements.push(diagramLabel(`${id}-label`, labelBox, lines, NODE_SIZE, true));
  }

  const route = makeFlowchartRouter(w, h, boxes);
  const connectors: ShapeElement[] = [];
  const edgeLabels: { number: number; text: string; path: RoutePoint[] }[] = [];
  for (const [index, edge] of edges.entries()) {
    const number = index + 1;
    if (!boxes.has(edge.from)) return { error: `edge ${number} refers to unknown node '${edge.from}'` };
    if (!boxes.has(edge.to)) return { error: `edge ${number} refers to unknown node '${edge.to}'` };
    const path = route(edge);
    if (!path || path.length < 2) return { error: `edge ${number} from '${edge.from}' to '${edge.to}' has no clear route` };
    const id = `${el.id}.edge-${number}`;
    for (let i = 1; i < path.length; i++) {
      connectors.push({
        id: `${id}-${i}`, type: "shape", shape: "line", fill: "none",
        ...connectorGeometry(path[i - 1]!, path[i]!), stroke: { color: "dk1", width: 1.5 },
        ...(i === path.length - 1 ? { arrow: "end" } : {}),
      });
    }
    if (edge.label) edgeLabels.push({ number, text: edge.label, path });
  }

  const taken = [...boxes.values(), ...connectors.map(({ box }) => ({
    x: box.x - 1, y: box.y - 1, w: box.w + 2, h: box.h + 2,
  }))];
  const labels: TextElement[] = [];
  for (const { number, text, path } of edgeLabels) {
    const label = labelAlongRoute(`${el.id}.edge-${number}-label`, text, path, w, h, taken);
    if (!label) return { error: `edge ${number} needs more room for its label` };
    taken.push(label.box);
    labels.push(label);
  }

  const elements = [...connectors, ...nodeElements, ...labels].map((child) => ({
    ...child, box: { ...child.box, x: x + child.box.x, y: y + child.box.y },
  }));
  return { elements };
}
