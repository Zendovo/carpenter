import type { Box, Element, Slide } from "./types.js";
import { CANVAS } from "./types.js";
import type { DrawMark, MarkPoint, MarkTarget } from "./protocol.js";

export interface SpatialQuery {
  point?: MarkPoint;
  box?: Box;
  /** Point queries only; px around the point to search. Default 40. */
  radius?: number;
}

export interface ElementHit {
  elementId: string;
  type: Element["type"];
  role?: string;
  box: Box;
  /** Element array index; later entries paint above earlier ones. */
  index: number;
  /** The query point (or box centre) is inside the element box. */
  inside: boolean;
  /** Distance from the query point/centre to the element box, px. */
  distance: number;
  /** Fraction of the element covered by a box query, 0..1. */
  coverage: number;
  preview: string;
  /** Shape kind when the element is a shape. */
  shape?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const round = (n: number) => Math.round(n * 10) / 10;

export function pointInBox(p: MarkPoint, box: Box): boolean {
  return p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
}

export function distanceToBox(p: MarkPoint, box: Box): number {
  const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.w));
  const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.h));
  return Math.hypot(dx, dy);
}

export function boxArea(box: Box): number {
  return Math.max(0, box.w) * Math.max(0, box.h);
}

export function boxIntersection(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  if (right <= x || bottom <= y) return null;
  return { x, y, w: right - x, h: bottom - y };
}

export function centerOfBox(box: Box): MarkPoint {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

export function clampPoint(p: MarkPoint): MarkPoint {
  return { x: round(clamp(p.x, 0, CANVAS.w)), y: round(clamp(p.y, 0, CANVAS.h)) };
}

export function clampBox(box: Box): Box {
  const x = round(clamp(box.x, 0, CANVAS.w - 1));
  const y = round(clamp(box.y, 0, CANVAS.h - 1));
  return {
    x,
    y,
    w: round(clamp(box.w, 1, CANVAS.w - x)),
    h: round(clamp(box.h, 1, CANVAS.h - y)),
  };
}

export function bboxOfPoints(points: MarkPoint[]): Box {
  if (points.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  return clampBox({ x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) });
}

export function previewOfElement(el: Element): string {
  if (el.type === "text") {
    return el.paragraphs[0]?.runs.map((r) => r.text).join("").trim().slice(0, 80) ?? "";
  }
  if (el.type === "chart") return (el.chart.title ?? el.chart.kind).slice(0, 80);
  if (el.type === "table") {
    return el.rows[0]?.map((c) => c.text).join(" · ").slice(0, 80) ?? "";
  }
  if (el.type === "image") return (el.alt ?? el.src).slice(0, 80);
  if (el.type === "composition") return (el.alt ?? `${el.layout.kind} (${el.children.length} elements)`).slice(0, 80);
  if (el.type === "timeline") return (el.alt ?? el.milestones.map(({ label }) => label).join(" · ")).slice(0, 80);
  if (el.type === "map") return (el.alt ?? el.map.pins?.map(({ label }) => label ?? "").filter(Boolean).join(" · ") ?? "Map").slice(0, 80);
  if (el.type === "flowchart") {
    return (el.alt ?? el.flowchart.nodes.map((node) => node.label).join(" · ")).slice(0, 80);
  }
  if (el.type === "sequenceDiagram") {
    return (el.alt ?? el.sequence.participants.map((participant) => participant.label).join(" · ")).slice(0, 80);
  }
  return (el.alt ?? el.shape).slice(0, 80);
}

/** Elements a point/box query touches, ranked by containment and proximity/coverage. */
export function elementsNear(slide: Slide, query: SpatialQuery, limit = 8): ElementHit[] {
  const max = clamp(Math.round(limit), 1, 32);
  const radius = query.radius ?? 40;
  const hits: ElementHit[] = [];

  slide.elements.forEach((el, index) => {
    if (el.box.w < 0 || el.box.h < 0 || (el.box.w === 0 && el.box.h === 0)) return;
    const base = {
      elementId: el.id,
      type: el.type,
      ...(el.role ? { role: el.role } : {}),
      box: { ...el.box },
      index,
      preview: previewOfElement(el),
      ...(el.type === "shape" ? { shape: el.shape } : {}),
    };

    if (query.point) {
      const distance = distanceToBox(query.point, el.box);
      const inside = distance === 0;
      if (!inside && distance > radius) return;
      hits.push({
        ...base,
        inside,
        distance: round(distance),
        coverage: inside ? 1 : 0,
      });
      return;
    }

    if (!query.box) return;
    // Give a zero-span connector a one-pixel footprint for area queries.
    const areaBox = {
      x: el.box.x - (el.box.w === 0 ? 0.5 : 0),
      y: el.box.y - (el.box.h === 0 ? 0.5 : 0),
      w: el.box.w || 1,
      h: el.box.h || 1,
    };
    const inter = boxIntersection(query.box, areaBox);
    if (!inter) return;
    const area = boxArea(areaBox);
    const coverage = area > 0 ? boxArea(inter) / area : 0;
    const centre = centerOfBox(query.box);
    hits.push({
      ...base,
      inside: pointInBox(centre, el.box),
      distance: round(distanceToBox(centre, el.box)),
      coverage: round(coverage * 1000) / 1000,
    });
  });

  if (query.point) {
    hits.sort((a, b) => Number(b.inside) - Number(a.inside) || a.distance - b.distance || b.index - a.index);
  } else {
    hits.sort((a, b) => b.coverage - a.coverage || Number(b.inside) - Number(a.inside) || b.index - a.index);
  }
  return hits.slice(0, max);
}

/** Resolve a drawn mark to the elements it most plausibly refers to. */
export function resolveMarkTargets(slide: Slide, mark: DrawMark, limit = 3): MarkTarget[] {
  const max = clamp(Math.round(limit), 1, 8);
  const targets: MarkTarget[] = [];
  const seen = new Set<string>();
  const add = (hit: ElementHit, relation: MarkTarget["relation"]) => {
    if (seen.has(hit.elementId)) return;
    seen.add(hit.elementId);
    targets.push({
      elementId: hit.elementId,
      index: hit.index,
      relation,
      ...(relation === "inside" ? { coverage: hit.coverage } : { distance: hit.distance }),
    });
  };

  if (mark.tool === "arrow") {
    const points = mark.points ?? [];
    const from = mark.from ?? points[0];
    const to = mark.to ?? points[points.length - 1];
    if (from) {
      const [hit] = elementsNear(slide, { point: from, radius: 12 }, 1);
      if (hit) add(hit, "source");
    }
    if (to) {
      const [hit] = elementsNear(slide, { point: to, radius: 12 }, 1);
      if (hit) add(hit, "target");
    }
    return targets.slice(0, max);
  }

  if (mark.tool === "pin") {
    const point = mark.to ?? mark.from ?? centerOfBox(mark.box);
    for (const hit of elementsNear(slide, { point, radius: 10 }, 2)) add(hit, "target");
    return targets.slice(0, max);
  }

  for (const hit of elementsNear(slide, { box: mark.box }, max)) add(hit, "inside");
  return targets.slice(0, max);
}

/** Ramer–Douglas–Peucker, capped so a long scribble stays cheap to send and render. */
export function simplifyPath(points: MarkPoint[], tolerance = 1.5, maxPoints = 200): MarkPoint[] {
  const source = points.length > 600 ? sample(points, 300) : points;
  if (source.length <= 2) return source.slice();
  let out = rdp(source, tolerance);
  if (out.length > maxPoints) out = sample(out, maxPoints);
  return out;
}

function rdp(points: MarkPoint[], tolerance: number): MarkPoint[] {
  if (points.length <= 2) return points.slice();
  const first = points[0]!;
  const last = points[points.length - 1]!;
  let maxDistance = -1;
  let maxIndex = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i]!, first, last);
    if (d > maxDistance) {
      maxDistance = d;
      maxIndex = i;
    }
  }
  if (maxDistance <= tolerance) return [first, last];
  const left = rdp(points.slice(0, maxIndex + 1), tolerance);
  const right = rdp(points.slice(maxIndex), tolerance);
  return [...left.slice(0, -1), ...right];
}

function perpendicularDistance(p: MarkPoint, a: MarkPoint, b: MarkPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / length;
}

function sample(points: MarkPoint[], count: number): MarkPoint[] {
  const n = Math.max(2, Math.round(count));
  if (points.length <= n) return points.slice();
  const out: MarkPoint[] = [];
  for (let i = 0; i < n; i++) {
    const idx = Math.round((i * (points.length - 1)) / (n - 1));
    out.push(points[idx]!);
  }
  return out;
}
