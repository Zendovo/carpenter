import { contours } from "d3-contour";
import type { MultiPolygon, Pair, Ring } from "polygon-clipping";
import reliefData from "../data/earth-relief-1deg.json";
import { diagramLabel, labelHeight, wrapLabel, type DiagramLayout, type DiagramPrimitive } from "./diagram-label.js";
import { createMapView, projectPaths, type MapView } from "./map-projection.js";
import { clipLines, clipPolygons, maskRing, rectangle, ringContains, signedArea, vectorPaths } from "./mask.js";
import type { Box, ColorRef, MapElement, MapSpec } from "./types.js";

const terrainCutoffs = [200, 500, 1000, 2000, 3200];
const terrainColors = ["#ADD3A1", "#C5CB91", "#CEB088", "#A8846C", "#EBE1D8"];
const heatColors = ["#FEEBC0", "#FFC86D", "#F99049", "#D84432", "#982C42"];
const pinRadius = 4;

let relief: DataView | undefined;

function elevation(longitude: number, latitude: number): number {
  if (!relief) {
    const bytes = Uint8Array.from(atob(reliefData), (symbol) => symbol.charCodeAt(0));
    relief = new DataView(bytes.buffer);
  }
  const x = ((longitude + 180) % 360 + 360) % 360;
  const y = Math.max(0, Math.min(180, latitude + 90));
  const col = Math.floor(x);
  const row = Math.min(179, Math.floor(y));
  const fx = x - col;
  const fy = y - row;
  const sample = (i: number, j: number) => relief!.getInt16((j * 361 + i) * 2, true);
  return (sample(col, row) * (1 - fx) + sample(col + 1, row) * fx) * (1 - fy)
    + (sample(col, row + 1) * (1 - fx) + sample(col + 1, row + 1) * fx) * fy;
}

function thematicBands(view: MapView, spec: MapSpec, land: MultiPolygon, surface: MultiPolygon): { geometry: MultiPolygon; color: string }[] {
  const terrain = spec.style === "elevation";
  const frame = view.frame;
  const width = Math.max(2, Math.ceil(frame.w / 8));
  const height = Math.max(2, Math.ceil(frame.h / 8));
  const radius = spec.heat?.radius ?? 28;
  const maxWeight = Math.max(1, ...(spec.heat?.points ?? []).map((point) => point.weight ?? 1));
  const heat = terrain ? [] : (spec.heat?.points ?? []).flatMap((point) => {
    const anchor = view.project(point);
    return anchor ? [{ anchor, weight: (point.weight ?? 1) / maxWeight }] : [];
  });
  if (!terrain && heat.length === 0) return [];

  const values: number[] = [];
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const x = frame.x + (i + 0.5) * frame.w / width;
      const y = frame.y + (j + 0.5) * frame.h / height;
      if (terrain) {
        const location = view.projection.invert?.([x, y]);
        values.push(location?.every(Number.isFinite) ? elevation(...location) : -10000);
      } else {
        let value = 0;
        for (const { anchor: [px, py], weight } of heat) {
          const distance = ((px - x) ** 2 + (py - y) ** 2) / (radius ** 2);
          if (distance < 9) value += weight * Math.exp(-distance / 2);
        }
        values.push(value);
      }
    }
  }
  const max = terrain ? 1 : Math.max(...values);
  if (max === 0) return [];
  const thresholds = terrain ? terrainCutoffs : [0.12, 0.25, 0.43, 0.62, 0.82].map((level) => level * max);
  const clip = terrain || spec.heat?.landOnly ? land : surface;
  return contours().size([width, height]).thresholds(thresholds)(values).map((band, index) => {
    const projected = band.coordinates.map((polygon) => polygon.map((ring) => ring.map(([x, y]): Pair => [
      frame.x + x! * frame.w / width,
      frame.y + y! * frame.h / height,
    ])));
    return { geometry: clipPolygons(projected, clip), color: (terrain ? terrainColors : heatColors)[index]! };
  });
}

function containsBox(mask: Ring | undefined, bounds: Box, box: Box): boolean {
  if (box.x < bounds.x || box.y < bounds.y || box.x + box.w > bounds.x + bounds.w || box.y + box.h > bounds.y + bounds.h) return false;
  if (!mask) return true;
  const corners = rectangle(box.x, box.y, box.w, box.h);
  if (!corners.every((point) => ringContains(mask, point))) return false;
  const clipped = clipPolygons([[corners]], [mask]);
  const area = clipped.reduce((sum, [outer, ...holes]) => sum + Math.abs(signedArea(outer!)) -
    holes.reduce((total, hole) => total + Math.abs(signedArea(hole)), 0), 0);
  return Math.abs(area - box.w * box.h) < 1e-5;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function placePins(view: MapView, el: MapElement, mask: Ring | undefined) {
  const font = 12;
  const markers = (el.map.pins ?? []).flatMap((pin, index) => {
    const anchor = view.project(pin);
    if (!anchor || (mask && !ringContains(mask, anchor))) return [];
    const [x, y] = anchor;
    const footprint = { x: x - pinRadius, y: y - pinRadius, w: pinRadius * 2, h: pinRadius * 2 };
    return [{ pin, index, anchor, footprint }];
  });
  const taken = markers.map(({ footprint }) => footprint);
  return markers.map((marker) => {
    if (!marker.pin.label) return { ...marker, label: undefined };
    const [x, y] = marker.anchor;
    const text = wrapLabel(marker.pin.label, 144, font);
    const w = Math.max(...text.map((s) => [...s].length)) * font + 4;
    const h = labelHeight(text, font);
    const gap = 7;
    const boxes = [
      { x: x + gap, y: y - h / 2, w, h }, { x: x - gap - w, y: y - h / 2, w, h },
      { x: x - w / 2, y: y - gap - h, w, h }, { x: x - w / 2, y: y + gap, w, h },
    ];
    const box = boxes.find((candidate) => containsBox(mask, el.box, candidate) && taken.every((other) => !overlaps(candidate, other)));
    if (box) taken.push(box);
    return { ...marker, label: box ? { box, text, font } : undefined };
  });
}

export function validateMap(el: MapElement): { error?: string; hiddenPins?: number; hiddenLabels?: number } {
  if (el.map.style === "heat" && !el.map.heat?.points.length) return { error: "A heatmap needs weighted or unweighted heat points" };
  const view = createMapView(el.map, el.box);
  if ("error" in view) return view;
  const mask = el.mask && maskRing(el.mask).map(([x, y]): Pair => [el.box.x + x * el.box.w, el.box.y + y * el.box.h]);
  const pins = placePins(view, el, mask);
  return {
    hiddenPins: (el.map.pins?.length ?? 0) - pins.length,
    hiddenLabels: pins.filter(({ pin, label }) => pin.label && !label).length,
  };
}

export function resolveMap(el: MapElement): DiagramLayout {
  const { map, box } = el;
  const view = createMapView(map, box);
  if ("error" in view) return view;
  const mask = el.mask && maskRing(el.mask).map(([x, y]): Pair => [box.x + x * box.w, box.y + y * box.h]);
  const elements: DiagramPrimitive[] = [];

  function area(id: string, polygons: MultiPolygon, fill: ColorRef): void {
    const paths = vectorPaths(polygons.flat(), box, true);
    if (paths.length) elements.push({ id: `${el.id}.${id}`, type: "shape", shape: "path", box, paths, fill, stroke: { width: 0 } });
  }
  function lines(id: string, rings: Ring[], color: ColorRef, width: number): void {
    const paths = vectorPaths(mask ? clipLines(rings, mask) : rings, box, false);
    if (paths.length) elements.push({ id: `${el.id}.${id}`, type: "shape", shape: "path", box, paths, fill: "none", stroke: { color, width } });
  }

  const crop = (polygons: MultiPolygon) => mask ? clipPolygons(polygons, [mask]) : polygons;
  const surface = crop(projectPaths(view.projection, view.surface).polygons);
  const projectedLand = crop(projectPaths(view.projection, view.land).polygons);
  const land = view.curvedRegion ? clipPolygons(projectedLand, surface) : projectedLand;
  const water = map.waterColor ?? (view.borders ? "#E9F3F7" : "none");
  if (water !== "none") area("water", surface, water);
  area("land", land, map.landColor ?? (map.style === "elevation" ? "#D2E5BD" : "#C1D6CC"));

  if (map.style === "heat" || map.style === "elevation") {
    for (const [index, band] of thematicBands(view, map, land, surface).entries()) {
      area(`band-${index + 1}`, band.geometry, band.color);
    }
  }
  if ((map.borders ?? (map.style === undefined || map.style === "political")) && view.borders) {
    const projected = projectPaths(view.projection, view.borders).lines;
    // Keep borders within the same curved regional footprint.
    const visible = view.curvedRegion ? surface.flatMap(([outer]) => clipLines(projected, outer!)) : projected;
    lines("borders", visible, map.borderColor ?? "#68837A", 0.65);
  }

  for (const { pin, index, footprint, label } of placePins(view, el, mask)) {
    const id = `${el.id}.pin-${index + 1}`;
    const color = map.pinColor ?? "accent2";
    if (containsBox(mask, box, footprint)) {
      elements.push({ id, type: "shape", shape: "ellipse", box: footprint, fill: color, stroke: { color: "#FFFFFF", width: 1 }, alt: pin.label });
    } else {
      const circle = maskRing({ kind: "ellipse" }).map(([px, py]): Pair => [footprint.x + px * footprint.w, footprint.y + py * footprint.h]);
      area(`pin-${index + 1}`, clipPolygons([[circle]], [mask ?? rectangle(box.x, box.y, box.w, box.h)]), color);
    }
    if (label) elements.push(diagramLabel(`${id}-label`, label.box, label.text, label.font, true));
  }
  return { elements };
}
