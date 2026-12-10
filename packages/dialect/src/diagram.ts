import { resolveFlowchart } from "./flowchart.js";
import { resolveSequence } from "./sequence.js";
import { resolveTimeline } from "./timeline.js";
import { resolveMap } from "./map.js";
import type { DiagramLayout } from "./diagram-label.js";
import type { DiagramElement, Element } from "./types.js";

export function isDiagram(el: Element): el is DiagramElement {
  return el.type === "sequenceDiagram" || el.type === "flowchart" || el.type === "timeline" || el.type === "map";
}

export function resolveDiagram(el: DiagramElement): DiagramLayout {
  if (el.type === "flowchart") return resolveFlowchart(el);
  if (el.type === "timeline") return resolveTimeline(el);
  if (el.type === "map") return resolveMap(el);
  return resolveSequence(el);
}
