import test from "node:test";
import assert from "node:assert/strict";
import type { DrawMark } from "@carpenter/dialect";
import { MARK_COLORS, renderMarkupSvg } from "../src/index.js";

const marks: DrawMark[] = [
  {
    id: "m1",
    n: 1,
    slide: 1,
    slideId: "s1",
    intent: "destructive",
    tool: "pen",
    box: { x: 100, y: 200, w: 180, h: 80 },
    points: [{ x: 100, y: 200 }, { x: 280, y: 280 }],
    label: "delete <this> card",
  },
  {
    id: "m2",
    n: 2,
    slide: 1,
    slideId: "s1",
    intent: "change",
    tool: "arrow",
    box: { x: 400, y: 300, w: 200, h: 100 },
    from: { x: 400, y: 300 },
    to: { x: 600, y: 400 },
    action: "move",
  },
  {
    id: "m3",
    n: 3,
    slide: 1,
    slideId: "s1",
    intent: "change",
    tool: "pin",
    box: { x: 700, y: 200, w: 1, h: 1 },
    from: { x: 700, y: 200 },
    to: { x: 700, y: 200 },
  },
];

test("markup: renders both intent colors, numbers and labels", () => {
  const svg = renderMarkupSvg(marks);
  assert.match(svg, /class="markup-overlay"/);
  assert.ok(svg.includes(MARK_COLORS.destructive));
  assert.ok(svg.includes(MARK_COLORS.change));
  assert.match(svg, />1</);
  assert.match(svg, />2</);
  assert.match(svg, />3</);
  assert.match(svg, /delete &lt;this&gt; card/);
  // The arrow head and the pin are both drawn as native SVG.
  assert.match(svg, /<polygon/);
  assert.match(svg, /<circle/);
});

test("markup: labels can be suppressed", () => {
  const svg = renderMarkupSvg(marks, { showLabels: false });
  assert.doesNotMatch(svg, /delete &lt;this&gt; card/);
});

test("markup: an empty slide still produces a harmless overlay", () => {
  const svg = renderMarkupSvg([]);
  assert.match(svg, /^<svg/);
  assert.match(svg, /<\/svg>$/);
});
