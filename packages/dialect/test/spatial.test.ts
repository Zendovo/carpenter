import test from "node:test";
import assert from "node:assert/strict";
import type { DrawMark, Slide } from "../src/index.js";
import {
  bboxOfPoints,
  elementsNear,
  resolveMarkTargets,
  simplifyPath,
} from "../src/index.js";

const slide: Slide = {
  id: "s1",
  elements: [
    {
      id: "title",
      type: "text",
      box: { x: 80, y: 40, w: 1120, h: 80 },
      paragraphs: [{ runs: [{ text: "Q3 Results" }] }],
    },
    {
      id: "chart",
      type: "chart",
      box: { x: 700, y: 180, w: 420, h: 300 },
      chart: { kind: "column", categories: ["A"], series: [{ name: "S", values: [1] }] },
    },
    {
      id: "card",
      type: "shape",
      box: { x: 100, y: 300, w: 300, h: 180 },
      shape: "roundRect",
    },
  ],
};

const mark = (over: Partial<DrawMark>): DrawMark => ({
  id: "m1",
  n: 1,
  slide: 1,
  slideId: "s1",
  intent: "change",
  tool: "pen",
  box: { x: 0, y: 0, w: 10, h: 10 },
  ...over,
});

test("spatial: point queries rank containing elements above nearby ones", () => {
  const hits = elementsNear(slide, { point: { x: 750, y: 220 }, radius: 40 });
  assert.equal(hits[0]?.elementId, "chart");
  assert.equal(hits[0]?.inside, true);
});

test("spatial: box queries report coverage", () => {
  const hits = elementsNear(slide, { box: { x: 80, y: 280, w: 340, h: 220 } });
  const card = hits.find((h) => h.elementId === "card");
  assert.ok(card);
  assert.equal(card.coverage, 1);
});

test("spatial: pen marks resolve to covered elements", () => {
  const targets = resolveMarkTargets(
    slide,
    mark({ box: { x: 90, y: 290, w: 320, h: 200 }, points: [{ x: 90, y: 290 }, { x: 410, y: 490 }] }),
  );
  assert.equal(targets[0]?.elementId, "card");
  assert.equal(targets[0]?.relation, "inside");
});

test("spatial: arrows resolve source and target separately", () => {
  const targets = resolveMarkTargets(
    slide,
    mark({
      tool: "arrow",
      box: { x: 200, y: 300, w: 600, h: 100 },
      from: { x: 200, y: 350 },
      to: { x: 800, y: 300 },
      points: [{ x: 200, y: 350 }, { x: 800, y: 300 }],
    }),
  );
  assert.deepEqual(
    targets.map((t) => [t.elementId, t.relation]),
    [["card", "source"], ["chart", "target"]],
  );
});

test("spatial: pins resolve the element under the point", () => {
  const targets = resolveMarkTargets(
    slide,
    mark({ tool: "pin", from: { x: 640, y: 70 }, to: { x: 640, y: 70 }, box: { x: 640, y: 70, w: 1, h: 1 } }),
  );
  assert.equal(targets[0]?.elementId, "title");
  assert.equal(targets[0]?.relation, "target");
});

test("spatial: marks on empty canvas have no targets", () => {
  const targets = resolveMarkTargets(
    slide,
    mark({ box: { x: 500, y: 600, w: 80, h: 40 }, points: [{ x: 500, y: 600 }, { x: 580, y: 640 }] }),
  );
  assert.deepEqual(targets, []);
});

test("spatial: path simplification keeps the endpoints", () => {
  const points = Array.from({ length: 50 }, (_, i) => ({ x: i * 2, y: 100 }));
  const simplified = simplifyPath(points, 1, 200);
  assert.ok(simplified.length <= 3);
  assert.deepEqual(simplified[0], points[0]);
  assert.deepEqual(simplified[simplified.length - 1], points[points.length - 1]);
});

test("spatial: bboxOfPoints clamps to the canvas", () => {
  const box = bboxOfPoints([{ x: -10, y: -10 }, { x: 2000, y: 1000 }]);
  assert.deepEqual(box, { x: 0, y: 0, w: 1280, h: 720 });
});
