import test from "node:test";
import assert from "node:assert/strict";
import { checkDeck, maskError, maskRing, pictureMaskPaths, resolveMap, resolveMaskedShape, ringContains, type MapElement, type ShapeElement, type Slide } from "../src/index.js";
import { createMapView } from "../src/map-projection.js";

const box = { x: 50, y: 100, w: 1080, h: 510 };
const ny = { longitude: -74, latitude: 40.7 };
const tokyo = { longitude: 139.74946, latitude: 35.68696 };

test("regional pins use the base projection and honor country and dateline bounds", () => {
  const us = createMapView({ region: "us" }, box);
  assert.ok(!("error" in us));
  const point = us.project(ny);
  assert.ok(point);
  assert.ok(Math.abs(point[0] - (us.frame.x + us.frame.w * 51 / 59)) < 1e-8);
  assert.ok(Math.abs(point[1] - (us.frame.y + us.frame.h * (50 - ny.latitude) / 26)) < 1e-8);
  assert.equal(us.project(tokyo), undefined);
  assert.equal(us.project({ longitude: -79.38, latitude: 43.65 }), undefined);

  const japan = createMapView({ region: { country: "Japan" } }, box);
  assert.ok(!("error" in japan));
  assert.ok(japan.project(tokyo));
  const pacific = createMapView({ region: { bounds: { west: 170, east: -160, south: -50, north: 60 } } }, box);
  assert.ok(!("error" in pacific));
  const west = pacific.project({ longitude: 178, latitude: 0 });
  const east = pacific.project({ longitude: -170, latitude: 0 });
  assert.ok(west && east && west[0] < east[0]);
  assert.equal(pacific.project({ longitude: 0, latitude: 0 }), undefined);
});

test("fitting data chooses the short span across the dateline and a globe hides its far hemisphere", () => {
  const pins = [{ longitude: 179, latitude: -10 }, { longitude: -179, latitude: -10 }];
  const result = createMapView({ region: "pins", pins }, box);
  assert.ok(!("error" in result));
  assert.ok(pins.every((point) => result.project(point)));
  assert.equal(result.project(tokyo), undefined);
  const globe = createMapView({ projection: "orthographic", center: tokyo }, box);
  assert.ok(!("error" in globe));
  const center = globe.project(tokyo);
  assert.ok(center);
  assert.ok(Math.hypot(center[0] - box.x - box.w / 2, center[1] - box.y - box.h / 2) < 1e-8);
  assert.equal(globe.project({ longitude: -40.25054, latitude: -35.68696 }), undefined);
});

test("map styles produce editable contour paths and remove country borders independently", () => {
  const el: MapElement = { id: "world", type: "map", box, map: { region: "northAmerica", pins: [ny] } };
  const political = resolveMap(el);
  assert.ok("elements" in political);
  assert.ok(political.elements.some((part) => part.id === "world.borders"));
  const terrain = resolveMap({ ...el, map: { ...el.map, style: "elevation", borders: false } });
  assert.ok("elements" in terrain);
  assert.ok(terrain.elements.some((part) => part.id === "world.band-1"));
  assert.ok(!terrain.elements.some((part) => part.id === "world.borders"));

  const heat = resolveMap({ ...el, mask: { kind: "ellipse" }, map: { style: "heat", region: "northAmerica",
    heat: { points: [{ ...ny, weight: 4 }, { longitude: -119, latitude: 35, weight: 1 }] } } });
  assert.ok("elements" in heat);
  const hot = heat.elements.find((part) => part.id === "world.band-5");
  assert.equal(hot?.type, "shape");
  const ring = maskRing({ kind: "ellipse" });
  assert.ok(hot.paths?.every((path) => path.closed && path.points.every(({ x, y }) => ringContains(ring, [x, y]))));
});

test("the checker warns about cropped pins and rejects invalid bounds and zero-area masks", () => {
  function check(element: MapElement) {
    const doc: Slide = { id: "slide", elements: [element] };
    return checkDeck({ manifest: { version: 1, slides: [doc] }, slideDocs: [{ doc }] });
  }
  const el: MapElement = { id: "map", type: "map", box, map: { region: "japac", pins: [ny, tokyo] } };
  assert.ok(check(el).some((d) => d.code === "MAP_PINS_HIDDEN" && d.level === "warning"));
  const crowded = { ...el, map: { region: "pins" as const, pins: Array.from({ length: 6 }, (_, i) => ({ ...tokyo, label: `Office ${i + 1}` })) } };
  assert.ok(check(crowded).some((d) => d.code === "MAP_LABELS_HIDDEN" && d.level === "warning"));
  assert.ok(check({ ...el, map: { region: { bounds: { west: 10, east: 10, south: -20, north: 30 } } } }).some((d) => d.code === "MAP_LAYOUT"));
  assert.ok(check({ ...el, map: { style: "heat" } }).some((d) => d.code === "MAP_LAYOUT"));
  assert.ok(check({ ...el, mask: { kind: "polygon", points: [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }] } }).some((d) => d.code === "MASK_GEOMETRY"));
});

test("a silhouette clips picture geometry and shape fills without creating cut-edge strokes", () => {
  const mask = { kind: "diamond" } as const;
  const rectangle: ShapeElement = { id: "shape", type: "shape", shape: "rect", box, fill: "accent1", stroke: { width: 0 }, mask };
  const shapes = resolveMaskedShape(rectangle);
  assert.equal(shapes.length, 1);
  assert.equal(shapes[0]?.stroke?.width, 0);
  assert.equal(shapes[0]?.paths?.[0]?.closed, true);
  const withStroke = resolveMaskedShape({ ...rectangle, stroke: { width: 20, color: "accent2" } });
  assert.equal(withStroke[1]?.fill, "accent2");
  assert.ok(withStroke[1]?.paths?.every((path) => path.points.every(({ x, y }) => ringContains(maskRing(mask), [x, y]))));
  const picture = { ...box, x: box.x + box.w / 4, w: box.w / 2 };
  const paths = pictureMaskPaths(mask, box, picture);
  assert.equal(paths.length, 1);
  assert.ok(paths[0]?.points.some((p) => p.x === 0 && p.y === 0.25));
  assert.equal(maskError({ kind: "polygon", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 1, y: 0 }] }) !== undefined, true);
});
