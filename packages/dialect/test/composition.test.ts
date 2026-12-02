import test from "node:test";
import assert from "node:assert/strict";
import { checkDeck, resolveComposition, slideImageSources, type CompositionElement, type ShapeElement, type Slide } from "../src/index.js";

function rect(id: string, w: number, h: number): ShapeElement {
  return { id, type: "shape", shape: "rect", box: { x: 0, y: 0, w, h } };
}

test("rows and columns wrap with gaps and keep a flat connector flat when stretched", () => {
  const row: CompositionElement = {
    id: "row", type: "composition", box: { x: 20, y: 30, w: 240, h: 140 }, padding: 10,
    layout: { kind: "row", gap: 10, wrap: true, align: "center", justify: "space-between" },
    children: [rect("a", 100, 30), rect("b", 80, 50), rect("c", 100, 20)],
  };
  const layout = resolveComposition(row);
  assert.ok("children" in layout);
  assert.deepEqual(layout.children.map((e) => e.box), [
    { x: 30, y: 50, w: 100, h: 30 }, { x: 170, y: 40, w: 80, h: 50 }, { x: 30, y: 100, w: 100, h: 20 },
  ]);
  const column: CompositionElement = {
    ...row, layout: { kind: "column", gap: 10, wrap: true, align: "stretch" },
    children: [rect("a", 40, 80), { ...rect("line", 0, 20), shape: "line" }, rect("b", 60, 80)],
  };
  const stacked = resolveComposition(column);
  assert.ok("children" in stacked);
  assert.deepEqual(stacked.children.map((e) => e.box), [
    { x: 30, y: 40, w: 40, h: 80 }, { x: 50, y: 130, w: 0, h: 20 }, { x: 80, y: 40, w: 60, h: 80 },
  ]);
});

test("compositions validate fit, descendants, and deck-wide ids", () => {
  const composition: CompositionElement = {
    id: "panel", type: "composition", box: { x: 10, y: 10, w: 200, h: 150 },
    layout: { kind: "group" }, children: [rect("a", 80, 80)],
  };
  const check = (...elements: Slide["elements"]) => {
    const doc: Slide = { id: "s1", elements };
    return checkDeck({ manifest: { version: 1, slides: [doc] }, slideDocs: [{ doc }] }, { assetExists: () => false });
  };
  assert.deepEqual(check(composition), []);
  assert.ok(check(composition, rect("a", 5, 5)).some((d) => d.code === "ID_DUP"));
  assert.ok(check({ ...composition, padding: 70 }).some((d) => d.code === "COMPOSITION_LAYOUT"));
  assert.ok(check({ ...composition, layout: { kind: "container" }, children: [rect("a", 10, 10), rect("b", 10, 10)] }).some((d) => d.code === "SCHEMA"));
  const withImage: CompositionElement = {
    ...composition,
    children: [{ id: "photo", type: "image", src: "assets/one.png", box: { x: 0, y: 0, w: 120, h: 100 } }],
  };
  assert.ok(check(withImage).some((d) => d.code === "IMAGE_UNREADABLE" && d.target === "photo"));
  assert.deepEqual([...slideImageSources({ id: "s1", elements: [withImage] })], ["assets/one.png"]);
  const withChart: CompositionElement = {
    ...composition,
    children: [{ id: "chart", type: "chart", box: { x: 0, y: 0, w: 120, h: 100 }, chart: {
      kind: "bar", categories: ["A", "B"], series: [{ name: "metric", values: [2] }],
    } }],
  };
  assert.ok(check(withChart).some((d) => d.code === "CHART_DATA_MISMATCH"));
});
