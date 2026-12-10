import clipping from "polygon-clipping";
import type { MultiPolygon, Pair, Polygon, Ring } from "polygon-clipping";
import type { Box, GeometryMask, Point, ShapeElement, VectorPath } from "./types.js";

function ellipse(cx: number, cy: number, rx: number, ry: number, start = 0, end = 2 * Math.PI, count = 96): Ring {
  return Array.from({ length: count }, (_, i) => {
    const angle = start + (end - start) * i / count;
    return [cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry];
  });
}

export function maskRing(mask: GeometryMask): Ring {
  if (mask.kind === "polygon") return mask.points.map(({ x, y }) => [x, y]);
  if (mask.kind === "ellipse") return ellipse(0.5, 0.5, 0.5, 0.5);
  return [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];
}

function cross(a: Pair, b: Pair): number {
  return a[0] * b[1] - a[1] * b[0];
}

function delta(a: Pair, b: Pair): Pair {
  return [a[0] - b[0], a[1] - b[1]];
}

export function signedArea(ring: Ring): number {
  return ring.reduce((sum, p, i) => sum + cross(p, ring[(i + 1) % ring.length]!), 0) / 2;
}

function intersections(a: Pair, b: Pair, c: Pair, d: Pair): [number, number] | undefined {
  const r = delta(b, a);
  const s = delta(d, c);
  const denominator = cross(r, s);
  if (Math.abs(denominator) < 1e-12) return undefined;
  const v = delta(c, a);
  return [cross(v, s) / denominator, cross(v, r) / denominator];
}

export function maskError(mask: GeometryMask): string | undefined {
  if (mask.kind !== "polygon") return undefined;
  const ring = maskRing(mask);
  if (Math.abs(signedArea(ring)) < 1e-8) return "mask polygon needs a nonzero area";
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    if (a[0] === b[0] && a[1] === b[1]) return "mask polygon has a repeated adjacent point";
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) continue;
      const t = intersections(a, b, ring[j]!, ring[(j + 1) % ring.length]!);
      if (t?.every((value) => value >= 0 && value <= 1)) return "mask polygon crosses itself";
    }
  }
  return undefined;
}

export function ringContains(ring: Ring, [x, y]: Pair): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[j]!;
    if (x >= Math.min(ax, bx) - 1e-10 && x <= Math.max(ax, bx) + 1e-10 &&
      y >= Math.min(ay, by) - 1e-10 && y <= Math.max(ay, by) + 1e-10 &&
      Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) < 1e-10) return true;
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

export function clipLines(lines: Ring[], mask: Ring): Ring[] {
  const parts: Ring[] = [];
  for (const line of lines) {
    let current: Ring | undefined;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!;
      const b = line[i]!;
      const cuts = [0, 1];
      for (let j = 0; j < mask.length; j++) {
        const t = intersections(a, b, mask[j]!, mask[(j + 1) % mask.length]!);
        if (t && t[0] > 0 && t[0] < 1 && t[1] >= 0 && t[1] <= 1) cuts.push(t[0]);
      }
      cuts.sort((a, b) => a - b);
      const at = (t: number): Pair => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      for (let j = 1; j < cuts.length; j++) {
        const lo = cuts[j - 1]!;
        const hi = cuts[j]!;
        if (hi - lo < 1e-10) continue;
        if (!ringContains(mask, at((lo + hi) / 2))) {
          current = undefined;
          continue;
        }
        if (current) current.push(at(hi));
        else {
          current = [at(lo), at(hi)];
          parts.push(current);
        }
      }
    }
  }
  return parts;
}

export function clipPolygons(polygons: MultiPolygon, clip: Polygon | MultiPolygon): MultiPolygon {
  return polygons.length && clip.length ? clipping.intersection(polygons, clip) : [];
}

export function rectangle(x: number, y: number, w: number, h: number): Ring {
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
}

const unitBox: Box = { x: 0, y: 0, w: 1, h: 1 };
const clampUnit = (n: number) => Math.max(0, Math.min(1, n));

export function vectorPaths(rings: Ring[], box: Box, closed: boolean): VectorPath[] {
  return rings.filter((ring) => ring.length >= (closed ? 3 : 2)).map((ring) => ({
    ...(closed ? { closed: true } : {}),
    points: ring.map(([x, y]): Point => ({ x: clampUnit((x - box.x) / box.w), y: clampUnit((y - box.y) / box.h) })),
  }));
}

/** Path geometry in the picture's actual box, including any contain-fit inset. */
export function pictureMaskPaths(mask: GeometryMask, outer: Box, picture: Box): VectorPath[] {
  const outline = maskRing(mask).map(([x, y]): Pair => [outer.x + x * outer.w, outer.y + y * outer.h]);
  return vectorPaths(clipPolygons([[outline]], [rectangle(picture.x, picture.y, picture.w, picture.h)]).flat(), picture, true);
}

function shapeRing(el: ShapeElement): Ring {
  if (el.shape === "ellipse" || el.shape === "diamond") return maskRing({ kind: el.shape });
  if (el.shape === "triangle") return [[0.5, 0], [1, 1], [0, 1]];
  if (el.shape === "hexagon") return [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]];
  if (el.shape === "star5") {
    return Array.from({ length: 10 }, (_, i) => {
      const angle = -Math.PI / 2 + i * Math.PI / 5;
      const radius = i % 2 ? 0.21 : 0.5;
      return [0.5 + radius * Math.cos(angle), 0.5 + radius * Math.sin(angle)];
    });
  }
  if (el.shape === "roundRect") {
    const r = Math.min(el.box.w, el.box.h) * 0.08;
    const rx = r / el.box.w;
    const ry = r / el.box.h;
    return [[1 - rx, ry], [1 - rx, 1 - ry], [rx, 1 - ry], [rx, ry]].flatMap(([x, y], i) =>
      ellipse(x!, y!, rx, ry, (i - 1) * Math.PI / 2, i * Math.PI / 2, 20));
  }
  return rectangle(0, 0, 1, 1);
}

function strokePolygons(ring: Ring, box: Box, width: number, dash: ShapeElement["stroke"]): MultiPolygon {
  const path = ring.map(([x, y]): Pair => [x * box.w, y * box.h]);
  const parts: Polygon[] = [];
  const radius = width / 2;
  const pattern = dash?.dash === "dash" ? [Math.max(4, width * 3), Math.max(3, width * 2)]
    : dash?.dash === "dot" ? [Math.max(1, width), Math.max(3, width * 2)] : undefined;
  let patternIndex = 0;
  let remaining = pattern?.[0] ?? Infinity;
  for (const [i, start] of path.entries()) {
    const end = path[(i + 1) % path.length]!;
    const [dx, dy] = delta(end, start);
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const nx = -dy / length * radius;
    const ny = dx / length * radius;
    const at = (distance: number): Pair => [start[0] + dx * distance / length, start[1] + dy * distance / length];
    for (let offset = 0; offset < length - 1e-10;) {
      const take = Math.min(remaining, length - offset);
      if (patternIndex === 0) {
        const [ax, ay] = at(offset);
        const [bx, by] = at(offset + take);
        parts.push([[[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]]);
        if (!pattern || offset + take < length - 1e-10) parts.push([ellipse(bx, by, radius, radius, 0, 2 * Math.PI, 16)]);
        if (pattern && offset > 1e-10) parts.push([ellipse(ax, ay, radius, radius, 0, 2 * Math.PI, 16)]);
      }
      offset += take;
      remaining -= take;
      if (pattern && remaining < 1e-10) {
        patternIndex = 1 - patternIndex;
        remaining = pattern[patternIndex]!;
      }
    }
  }
  return parts;
}

export function resolveMaskedShape(el: ShapeElement): ShapeElement[] {
  if (!el.mask) return [el];
  const outline = shapeRing(el).map(([x, y]): Pair => [el.flipH ? 1 - x : x, el.flipV ? 1 - y : y]);
  const mask = maskRing(el.mask);
  const base: ShapeElement = { ...el, mask: undefined, flipH: false, flipV: false, shape: "path" };
  const paths = el.fill === "none" ? [] : vectorPaths(clipPolygons([[outline]], [mask]).flat(), unitBox, true);
  const width = el.stroke?.width ?? 2;
  const pixelBox = { x: 0, y: 0, w: el.box.w, h: el.box.h };
  const pixelMask = mask.map(([x, y]): Pair => [x * pixelBox.w, y * pixelBox.h]);
  const clippedStroke = width > 0
    ? strokePolygons(outline, pixelBox, width, el.stroke).flatMap((part) => clipPolygons([part], [pixelMask]).flat())
    : [];
  const stroke = vectorPaths(clippedStroke, pixelBox, true);
  return [
    ...(paths.length ? [{ ...base, paths, stroke: { width: 0 } }] : []),
    ...(stroke.length ? [{ ...base, paths: stroke, fill: el.stroke?.color ?? "dk1", stroke: { width: 0 } }] : []),
  ];
}
