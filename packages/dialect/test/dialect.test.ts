import test from "node:test";
import assert from "node:assert/strict";
import {
  applyDiagnosticFixes,
  applyFixes,
  applyPatches,
  checkDeck,
  connectorGeometry,
  resolveFlowchart,
  fixableErrors,
  subschemaErrors,
  DEFAULT_LAYOUTS,
  DEFAULT_THEME,
  THEME_PRESETS,
  effectiveBackground,
  layoutPlaceholderElements,
  type Deck,
  type DeckBundle,
  type Diagnostic,
  type FlowchartElement,
  type SequenceDiagramElement,
  type Slide,
} from "../src/index.js";

const text = (over: Partial<Slide["elements"][number]> = {}): Slide => ({
  id: "s1",
  elements: [
    {
      id: "s1.body",
      type: "text",
      box: { x: 60, y: 160, w: 560, h: 420 },
      paragraphs: [{ runs: [{ text: "Hello" }] }],
      ...over,
    } as Slide["elements"][number],
  ],
});

function bundleOf(slides: Slide[]): DeckBundle {
  const manifest: Deck = { version: 1, slides };
  return { manifest, slideDocs: slides.map((doc) => ({ doc })) };
}

test("schema: a valid deck is clean", () => {
  assert.deepEqual(checkDeck(bundleOf([text()])), []);
});

test("schema: unknown properties are rejected", () => {
  const bad = text();
  (bad.elements[0] as unknown as Record<string, unknown>).zIndex = 3;
  const diags = checkDeck(bundleOf([bad]));
  assert.ok(diags.length > 0);
  assert.ok(diags.every((d) => d.code === "SCHEMA" && d.level === "error"));
  assert.ok(diags.some((d) => d.message.includes("additional properties")));
});

test("schema: subschemaErrors reports human-readable messages", () => {
  const errs = subschemaErrors("slide", { id: "Bad Id", elements: [] });
  assert.ok(errs.some((e) => e.includes("pattern")));
});

test("schema: connectors accept exactly one zero span and preserve directed endpoints", () => {
  const geometry = connectorGeometry({ x: 200.5, y: 720 }, { x: 100.25, y: 720 });
  assert.deepEqual(geometry, { box: { x: 100.25, y: 720, w: 100.25, h: 0 }, flipH: true });
  const line = { id: "arrow", type: "shape", shape: "arrow", ...geometry };
  assert.deepEqual(subschemaErrors("shapeElement", line), []);
  assert.ok(subschemaErrors("shapeElement", { ...line, shape: "rect" }).length > 0);
  assert.ok(subschemaErrors("shapeElement", { ...line, box: { ...line.box, w: 0 } }).length > 0);
  assert.ok(subschemaErrors("shapeElement", { ...line, box: { ...line.box, h: -1 } }).length > 0);
});

test("sequence validation rejects duplicate participants, missing references, and undersized boxes", () => {
  const diagram: SequenceDiagramElement = {
    id: "seq", type: "sequenceDiagram", box: { x: 30, y: 50, w: 400, h: 250 },
    sequence: {
      participants: [{ id: "a", label: "Client" }, { id: "b", label: "Server" }],
      messages: [{ from: "a", to: "b", label: "Request" }],
    },
  };
  const check = (el: SequenceDiagramElement) => checkDeck(bundleOf([{ id: "s1", elements: [el] }]));
  assert.deepEqual(check(diagram), []);
  const duplicate = structuredClone(diagram);
  duplicate.sequence.participants[1]!.id = "a";
  assert.match(check(duplicate)[0]!.message, /duplicate participant 'a'/);
  const missing = structuredClone(diagram);
  missing.sequence.messages[0]!.to = "missing";
  assert.match(check(missing)[0]!.message, /unknown participant 'missing'/);
  assert.match(check({ ...diagram, box: { ...diagram.box, w: 100 } })[0]!.message, /px wide/);
  assert.match(check({ ...diagram, box: { ...diagram.box, h: 50 } })[0]!.message, /px high/);
});

test("flowchart validation rejects unsafe placement and invalid or blocked edge endpoints", () => {
  const flowchart: FlowchartElement = {
    id: "flow", type: "flowchart", box: { x: 100, y: 130, w: 800, h: 480 },
    flowchart: {
      nodes: [
        { id: "a", label: "Start", box: { x: 0, y: 0.2, w: 0.2, h: 0.2 } },
        { id: "b", label: "Done", box: { x: 0.6, y: 0.2, w: 0.2, h: 0.2 } },
      ],
      edges: [{ from: "a", to: "b" }],
    },
  };
  const check = (el: FlowchartElement) => checkDeck(bundleOf([{ id: "s1", elements: [el] }]));
  assert.deepEqual(check(flowchart), []);
  const missing = structuredClone(flowchart);
  missing.flowchart.edges[0]!.to = "missing";
  assert.match(check(missing)[0]!.message, /unknown node 'missing'/);
  const overlap = structuredClone(flowchart);
  overlap.flowchart.nodes[1]!.box.x = 0.1;
  assert.match(check(overlap)[0]!.message, /nodes 'b' and 'a' overlap/);
  const outside = structuredClone(flowchart);
  outside.flowchart.nodes[1]!.box.x = 0.9;
  assert.match(check(outside)[0]!.message, /exceeds the diagram box/);
  const blocked = structuredClone(flowchart);
  blocked.flowchart.edges[0]!.fromSide = "left";
  assert.match(check(blocked)[0]!.message, /has no clear route/);

  const cycle = structuredClone(flowchart);
  cycle.flowchart.edges = [{ from: "b", to: "b", fromSide: "top", toSide: "right" }];
  const layout = resolveFlowchart(cycle);
  assert.ok("elements" in layout);
  const segments = layout.elements.filter((el) => el.type === "shape" && el.shape === "line");
  assert.ok(segments.length >= 4);
  assert.equal(segments.filter((el) => el.arrow === "end").length, 1);
});

test("ID_DUP: ids must be unique across the deck", () => {
  const diags = checkDeck(bundleOf([text(), text()]));
  assert.equal(diags.filter((d) => d.code === "ID_DUP").length, 1);
});

test("GEOM_OFF_CANVAS: emits repair ops that clear the error", () => {
  const slide = text();
  slide.elements[0]!.box = { x: -10, y: 700, w: 100, h: 100 };
  const diags = checkDeck(bundleOf([slide]));
  const d = diags.find((x) => x.code === "GEOM_OFF_CANVAS");
  assert.ok(d);
  assert.equal(d!.level, "error");
  assert.ok(d!.fixes.length > 0);

  const fixed = applyDiagnosticFixes(bundleOf([slide]), diags);
  assert.ok(fixed.applied > 0);
  assert.equal(checkDeck(fixed.bundle).filter((x) => x.level === "error").length, 0);
});

test("TEXT_EMPTY: whitespace-only paragraphs are errors", () => {
  const slide = text() as Slide;
  slide.elements[0]!.paragraphs = [{ runs: [{ text: "   " }] }];
  const d = checkDeck(bundleOf([slide])).find((x) => x.code === "TEXT_EMPTY");
  assert.ok(d);
  assert.equal(d!.fixes[0]!.path, "/elements/0/paragraphs/0/runs/0/text");
});

test("IMAGE_UNREADABLE: missing assets are reported when assetExists is supplied", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "hero",
        type: "image",
        box: { x: 0, y: 0, w: 100, h: 100 },
        src: "assets/missing.png",
      },
    ],
  };
  const diags = checkDeck(bundleOf([slide]), { assetExists: () => false });
  const d = diags.find((x) => x.code === "IMAGE_UNREADABLE");
  assert.ok(d);
  assert.equal(d!.target, "hero");
});

test("GEOM_OVERLAP: advisory warning above the threshold", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      { id: "a", type: "text", box: { x: 0, y: 0, w: 200, h: 200 }, paragraphs: [{ runs: [{ text: "a" }] }] },
      { id: "b", type: "text", box: { x: 50, y: 50, w: 200, h: 200 }, paragraphs: [{ runs: [{ text: "b" }] }] },
    ],
  };
  const diags = checkDeck(bundleOf([slide]));
  const d = diags.find((x) => x.code === "GEOM_OVERLAP");
  assert.equal(d?.level, "warning");
  assert.equal(fixableErrors(diags).length, 0);
});

test("applyFixes: bounded loop converges to zero errors", () => {
  const slide = text();
  slide.elements[0]!.box = { x: 1200, y: 700, w: 200, h: 100 };
  slide.elements[0]!.paragraphs = [{ runs: [{ text: " " }] }];
  const res = applyFixes(bundleOf([slide]));
  assert.equal(res.diagnostics.filter((d) => d.level === "error").length, 0);
  assert.ok(res.iterations >= 1);
  assert.ok(res.applied >= 2);
  assert.ok(res.log.length >= 2);
});

test("applyDiagnosticFixes: measured-style overflow fixes resize the box", () => {
  const b = bundleOf([text()]);
  const diag: Diagnostic = {
    level: "error",
    code: "TEXT_OVERFLOW",
    slide: 0,
    target: "s1.body",
    message: "needs 470px",
    fixes: [{ op: "replace", path: "/elements/0/box/h", value: 470 }],
  };
  const r = applyDiagnosticFixes(b, [diag]);
  assert.equal(r.applied, 1);
  assert.equal(r.bundle.slideDocs[0]!.doc.elements[0]!.box.h, 470);
  // inline manifests stay in sync with slide docs
  assert.equal((r.bundle.manifest.slides[0] as Slide).elements[0]!.box.h, 470);
});

test("patch: add/replace/remove, append, and escaped tokens", () => {
  const doc = { a: { b: 1 }, arr: [1, 2], "a/b": 9 };
  const out = applyPatches(doc, [
    { op: "replace", path: "/a/b", value: 2 },
    { op: "add", path: "/arr/-", value: 3 },
    { op: "add", path: "/a/c", value: true },
    { op: "replace", path: "/a~1b", value: 10 },
    { op: "remove", path: "/a/c" },
  ]) as typeof doc;
  assert.deepEqual(out, { a: { b: 2 }, arr: [1, 2, 3], "a/b": 10 });
});

test("patch: invalid descent throws", () => {
  assert.throws(() => applyPatches({ a: 1 }, [{ op: "add", path: "/a/b", value: 2 }]));
});

const chartSlide: Slide = {
  id: "s1",
  elements: [
    {
      id: "c1",
      type: "chart",
      box: { x: 80, y: 120, w: 800, h: 400 },
      chart: {
        kind: "column",
        title: "Revenue",
        categories: ["Q1", "Q2"],
        series: [{ name: "Revenue", values: [3, 7] }],
      },
    },
  ],
};

test("charts: a valid chart passes the schema and checker", () => {
  assert.deepEqual(checkDeck(bundleOf([chartSlide])), []);
});

test("charts: unknown kinds are schema errors", () => {
  const bad = structuredClone(chartSlide);
  (bad.elements[0] as { chart: { kind: string } }).chart.kind = "radar";
  const diags = checkDeck(bundleOf([bad]));
  assert.ok(diags.some((d) => d.code === "SCHEMA"));
});

test("charts: series length must match categories", () => {
  const bad = structuredClone(chartSlide);
  (bad.elements[0] as { chart: { series: { values: number[] }[] } }).chart.series[0]!.values = [3];
  const diags = checkDeck(bundleOf([bad]));
  const d = diags.find((x) => x.code === "CHART_DATA_MISMATCH");
  assert.ok(d);
  assert.equal(d!.level, "error");
});

test("charts: multi-series pie is an advisory warning", () => {
  const pie = structuredClone(chartSlide);
  (pie.elements[0] as { chart: Record<string, unknown> }).chart = {
    kind: "pie",
    categories: ["A", "B"],
    series: [
      { name: "One", values: [1, 2] },
      { name: "Two", values: [2, 1] },
    ],
  };
  const diags = checkDeck(bundleOf([pie]));
  const d = diags.find((x) => x.code === "CHART_MULTI_SERIES");
  assert.equal(d?.level, "warning");
});

const titleBody = DEFAULT_LAYOUTS.find((l) => l.id === "title-body")!;

function themedBundle(slide: Slide): DeckBundle {
  const manifest: Deck = {
    version: 1,
    theme: DEFAULT_THEME,
    layouts: DEFAULT_LAYOUTS,
    slides: [slide],
  };
  return { manifest, slideDocs: [{ doc: slide }] };
}

test("layouts: empty placeholders are valid and carry slot refs", () => {
  const slide: Slide = {
    id: "s1",
    layout: titleBody.id,
    elements: layoutPlaceholderElements(titleBody, "s1"),
  };
  assert.equal(slide.elements.length, 2);
  assert.deepEqual(
    slide.elements.map((e) => ("slot" in e ? e.slot : null)),
    ["title", "body"],
  );
  assert.deepEqual(checkDeck(themedBundle(slide)), []);
});

test("layouts: unknown layout and slot are errors", () => {
  const unknownLayout: Slide = {
    id: "s1",
    layout: "nope",
    elements: [],
  };
  const badLayout = checkDeck(themedBundle(unknownLayout));
  assert.ok(badLayout.some((d) => d.code === "LAYOUT_UNKNOWN"));

  const badSlot: Slide = {
    id: "s2",
    layout: titleBody.id,
    elements: [{ id: "s2.t", type: "text", slot: "ghost", box: { x: 0, y: 0, w: 100, h: 50 }, paragraphs: [] }],
  };
  const badSlotDiags = checkDeck(themedBundle(badSlot));
  assert.ok(badSlotDiags.some((d) => d.code === "SLOT_UNKNOWN"));
});

test("layouts: duplicate ids and off-canvas slots are rejected", () => {
  const bad = structuredClone(DEFAULT_LAYOUTS);
  bad.push(structuredClone(bad[0]!));
  bad[1]!.slots[0]!.box = { x: -20, y: 0, w: 100, h: 50 };
  const slide: Slide = { id: "s1", layout: titleBody.id, elements: [] };
  const diags = checkDeck({
    manifest: { version: 1, theme: DEFAULT_THEME, layouts: bad, slides: [slide] },
    slideDocs: [{ doc: slide }],
  });
  assert.ok(diags.some((d) => d.code === "LAYOUT_DUP"));
  assert.ok(diags.some((d) => d.code === "LAYOUT_OFF_CANVAS"));
});

test("theme: effective backgrounds resolve slide → layout → default → theme", () => {
  const slide: Slide = { id: "s1", layout: titleBody.id, elements: [] };
  const deck: Deck = { version: 1, theme: DEFAULT_THEME, layouts: DEFAULT_LAYOUTS, slides: [slide] };
  assert.deepEqual(effectiveBackground(deck, slide), {
    color: "#FFFFFF",
    themeColor: "lt1",
    themeDefault: true,
  });

  const withLayoutBg: Deck = {
    ...deck,
    layouts: DEFAULT_LAYOUTS.map((l) =>
      l.id === titleBody.id ? { ...l, background: { color: "lt2" } } : l,
    ),
  };
  assert.equal(effectiveBackground(withLayoutBg, slide).color, "#F1F5F9");
  assert.equal(effectiveBackground(withLayoutBg, slide).themeColor, "lt2");

  const explicit: Slide = { ...slide, bg: { color: "#123456" } };
  assert.equal(effectiveBackground(withLayoutBg, explicit).color, "#123456");
  assert.equal(effectiveBackground(withLayoutBg, explicit).themeColor, undefined);
});

test("theme: color refs are schema-validated", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "s1.t",
        type: "text",
        box: { x: 0, y: 0, w: 100, h: 50 },
        paragraphs: [{ runs: [{ text: "x", color: "not-a-theme-color" }] }],
      },
    ],
  };
  assert.ok(checkDeck(bundleOf([slide])).some((d) => d.code === "SCHEMA"));
});

test("theme: presets are schema-valid and include No theme", () => {
  for (const preset of THEME_PRESETS) {
    assert.deepEqual(subschemaErrors("theme", preset), [], preset.name);
  }
  assert.ok(THEME_PRESETS.some((t) => t.name === "No theme"));
});

test("shapes: filled, connector and freeform elements validate", () => {
  const slide: Slide = {
    id: "s1",
    transition: { type: "fade", duration: 600, direction: "left" },
    elements: [
      {
        id: "s1.box",
        type: "shape",
        shape: "roundRect",
        box: { x: 80, y: 120, w: 320, h: 200 },
        fill: "accent1",
        stroke: { color: "dk1", width: 2, dash: "solid" },
      },
      {
        id: "s1.arrow",
        type: "shape",
        shape: "arrow",
        box: { x: 440, y: 200, w: 360, h: 160 },
        fill: "none",
        stroke: { color: "accent2", width: 4, dash: "dash" },
        arrow: "end",
        flipH: true,
      },
      {
        id: "s1.line",
        type: "shape",
        shape: "polyline",
        box: { x: 200, y: 400, w: 500, h: 180 },
        points: [{ x: 0, y: 0.8 }, { x: 0.4, y: 0.1 }, { x: 1, y: 0.5 }],
      },
    ],
  };
  const diags = checkDeck(bundleOf([slide])).filter((d) => d.level === "error");
  assert.deepEqual(diags, []);
});

test("shapes: polyline/scribble require two points and transitions are validated", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "s1.line",
        type: "shape",
        shape: "polyline",
        box: { x: 200, y: 400, w: 500, h: 180 },
      },
    ],
  };
  assert.ok(checkDeck(bundleOf([slide])).some((d) => d.code === "SHAPE_POINTS"));
  assert.ok(subschemaErrors("transition", { type: "fade", duration: 20 }).length > 0);
  assert.deepEqual(subschemaErrors("transition", { type: "push", direction: "left", duration: 500 }), []);
});
