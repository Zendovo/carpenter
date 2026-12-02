import { resolveFlowchart } from "./flowchart.js";
import { resolveSequence } from "./sequence.js";
import type { DiagramLayout } from "./diagram-label.js";
import type { DiagramElement, Element } from "./types.js";

export function isDiagram(el: Element): el is DiagramElement {
  return el.type === "sequenceDiagram" || el.type === "flowchart";
}

export function resolveDiagram(el: DiagramElement): DiagramLayout {
  return el.type === "flowchart" ? resolveFlowchart(el) : resolveSequence(el);
}
