import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LAYOUTS,
  DEFAULT_THEME,
  connectorGeometry,
  layoutPlaceholderElements,
  resolveFlowchart,
  resolveSequence,
  type ChartElement,
  type DeckBundle,
  type CompositionElement,
  type FlowchartElement,
  type SequenceDiagramElement,
  type ShapeElement,
  type TimelineElement,
  type Slide,
} from "@carpenter/dialect";
import { renderSlide } from "@carpenter/renderer";
import { writeDeck } from "@carpenter/writer";
import { strFromU8, unzipSync } from "fflate";
import { importPptx } from "../src/import/pptx.js";

test("pptx import: theme, slides, names, text and native charts round-trip", () => {
  const layout = DEFAULT_LAYOUTS.find((l) => l.id === "title-body")!;
  const slide: Slide = {
    id: "s1",
    name: "Opening",
    layout: layout.id,
    elements: layoutPlaceholderElements(layout, "s1"),
  };
  const title = slide.elements[0]!;
  if (title.type === "text") {
    title.paragraphs = [{ runs: [{ text: "Imported title", size: 40, bold: true, color: "dk1" }] }];
  }
  const chart: ChartElement = {
    id: "s1.chart",
    type: "chart",
    box: { x: 80, y: 180, w: 800, h: 400 },
    chart: {
      kind: "column",
      title: "Revenue",
      categories: ["Q1", "Q2"],
      series: [{ name: "Rev", values: [3, 7] }],
    },
  };
  slide.elements.push(chart);
  slide.transition = { type: "wipe", duration: 500, direction: "up" };
  slide.elements.push(
    {
      id: "s1.box",
      type: "shape",
      shape: "roundRect",
      box: { x: 900, y: 80, w: 240, h: 120 },
      fill: "accent1",
      stroke: { color: "dk1", width: 2, dash: "solid" },
    },
    {
      id: "s1.arrow",
      type: "shape",
      shape: "arrow",
      box: { x: 900, y: 220, w: 240, h: 80 },
      fill: "none",
      stroke: { color: "accent2", width: 3 },
      arrow: "end",
      flipH: true,
    },
    {
      id: "s1.line",
      type: "shape",
      shape: "polyline",
      box: { x: 900, y: 340, w: 240, h: 100 },
      points: [{ x: 0, y: 0.8 }, { x: 0.5, y: 0.2 }, { x: 1, y: 0.6 }],
    },
    {
      id: "s1.elbow",
      type: "shape",
      shape: "elbow",
      box: { x: 900, y: 460, w: 240, h: 80 },
      stroke: { color: "accent3", width: 3 },
    },
    {
      id: "s1.curve",
      type: "shape",
      shape: "curve",
      box: { x: 900, y: 560, w: 240, h: 80 },
      stroke: { color: "accent4", width: 3, dash: "dash" },
    },
  );

  const bundle: DeckBundle = {
    manifest: {
      version: 1,
      title: "Import roundtrip",
      theme: DEFAULT_THEME,
      layouts: DEFAULT_LAYOUTS,
      slides: [slide],
    },
    slideDocs: [{ doc: slide }],
  };
  const bytes = writeDeck(bundle, new Map());
  const imported = importPptx(bytes, "roundtrip.pptx");

  assert.equal(imported.warnings.length, 0);
  assert.equal(imported.manifest.title, "Import roundtrip");
  assert.equal(imported.manifest.theme?.name, "Studio Light");
  assert.equal(imported.manifest.slides.length, 1);
  const s = imported.manifest.slides[0] as Slide;
  assert.equal(s.name, "Opening");
  assert.equal(s.layout, "blank");
  const text = s.elements.find((e) => e.type === "text");
  assert.ok(text);
  assert.equal(text!.type === "text" ? text!.paragraphs[0]?.runs[0]?.text : "", "Imported title");
  const importedChart = s.elements.find((e) => e.type === "chart");
  assert.ok(importedChart);
  assert.equal(importedChart!.type === "chart" ? importedChart!.chart.kind : "", "column");
  assert.deepEqual(
    importedChart!.type === "chart" ? importedChart!.chart.categories : [],
    ["Q1", "Q2"],
  );
  const shapes = s.elements.filter((e) => e.type === "shape");
  assert.deepEqual(
    shapes.map((e) => (e.type === "shape" ? e.shape : "")).sort(),
    ["arrow", "curve", "elbow", "polyline", "roundRect"],
  );
  const arrow = shapes.find((e) => e.type === "shape" && e.shape === "arrow");
  assert.ok(arrow);
  assert.equal(arrow!.type === "shape" ? arrow!.arrow : "", "end");
  assert.equal(arrow!.type === "shape" ? arrow!.flipH : false, true);
  const poly = shapes.find((e) => e.type === "shape" && e.shape === "polyline");
  assert.ok(poly);
  assert.equal(poly!.type === "shape" ? poly!.points?.length : 0, 3);
  assert.deepEqual(s.transition, { type: "wipe", duration: 500, direction: "up" });
});

test("exact connectors share endpoints and arrow direction across preview, export and import", () => {
  const horizontal: ShapeElement = {
    id: "horizontal", type: "shape", shape: "arrow",
    ...connectorGeometry({ x: 500.125, y: 200.25 }, { x: 120.375, y: 200.25 }),
  };
  const vertical: ShapeElement = {
    id: "vertical", type: "shape", shape: "line", arrow: "start",
    ...connectorGeometry({ x: 800, y: 501.5 }, { x: 800, y: 89.125 }),
  };
  const slide: Slide = { id: "s1", elements: [horizontal, vertical] };
  const html = renderSlide(slide, 0);
  assert.match(html, /width:379\.75px;height:1px.*?<g transform="translate\(379\.75,0\) scale\(-1,1\)"><line x1="0" y1="0" x2="379\.75" y2="0".*?marker-end=/);
  assert.match(html, /width:1px;height:412\.375px.*?<g transform="translate\(0,412\.375\) scale\(1,-1\)"><line x1="0" y1="0" x2="0" y2="412\.375".*?marker-start=/);
  const bytes = writeDeck({ manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] }, new Map());
  const xml = strFromU8(unzipSync(bytes)["ppt/slides/slide1.xml"]!);
  assert.match(xml, /<a:xfrm flipH="1"><a:off x="1146572" y="1907381"\/><a:ext cx="3617119" cy="0"\/>/);
  assert.match(xml, /<a:xfrm flipV="1"><a:off x="7620000" y="848916"\/><a:ext cx="0" cy="3927872"\/>/);
  const imported = importPptx(bytes, "connectors.pptx").manifest.slides[0] as Slide;
  for (const [index, source] of [horizontal, vertical].entries()) {
    const target = imported.elements[index];
    assert.equal(target?.type, "shape");
    for (const axis of ["x", "y", "w", "h"] as const) {
      assert.ok(Math.abs(target.box[axis] - source.box[axis]) < 1 / 9525);
    }
    assert.equal(target.flipH, source.flipH);
    assert.equal(target.flipV, source.flipV);
    assert.equal(target.arrow, index === 0 ? "end" : "start");
  }
});

test("a sequence diagram renders once and exports as editable participants, labels, and message connectors", () => {
  const diagram: SequenceDiagramElement = {
    id: "seq", type: "sequenceDiagram", box: { x: 80, y: 140, w: 600, h: 300 },
    sequence: {
      participants: [{ id: "api", label: "API" }, { id: "cache", label: "Cache" }, { id: "worker", label: "Worker" }],
      messages: [
        { from: "api", to: "worker", label: "Read <jobs>" },
        { from: "worker", to: "api", label: "OK", kind: "return" },
        { from: "worker", to: "worker", label: "Commit" },
      ],
    },
  };
  const resolved = resolveSequence(diagram);
  assert.ok("elements" in resolved);
  const returnLine = resolved.elements.find((el) => el.id === "seq.message-2");
  assert.equal(returnLine?.type, "shape");
  assert.deepEqual(returnLine.box, { x: 180, y: 247, w: 400, h: 0 });
  assert.equal(returnLine.flipH, true);
  assert.equal(returnLine.stroke?.dash, "dash");
  const slide: Slide = { id: "s1", elements: [diagram] };
  const html = renderSlide(slide, 0);
  assert.equal((html.match(/data-el-idx=/g) ?? []).length, 1);
  assert.match(html, /data-type="sequenceDiagram"/);
  assert.match(html, /Read &lt;jobs&gt;/);
  assert.match(html, /left:100px;top:107px;width:400px;height:1px/);
  const bytes = writeDeck({ manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] }, new Map());
  const xml = strFromU8(unzipSync(bytes)["ppt/slides/slide1.xml"]!);
  assert.equal((xml.match(/<p:cxnSp>/g) ?? []).length, resolved.elements.filter((el) => el.type === "shape" && el.shape === "line").length);
  assert.match(xml, /<a:t>Read &lt;jobs&gt;<\/a:t>/);
  assert.match(xml, /<a:xfrm flipH="1"><a:off x="1714500" y="2352675"\/><a:ext cx="3810000" cy="0"\/>.*?<a:prstDash val="dash"\/>.*?<a:tailEnd type="triangle"/);
  assert.doesNotMatch(xml, /<p:pic>/);
});

test("a flowchart attaches an orthogonal route at both node edges, avoiding obstacles in both outputs", () => {
  const flowchart: FlowchartElement = {
    id: "flow", type: "flowchart", box: { x: 100, y: 140, w: 800, h: 480 },
    flowchart: {
      nodes: [
        { id: "start", label: "Ready?", kind: "decision", box: { x: 0.05, y: 0.4, w: 0.25, h: 0.2 } },
        { id: "block", label: "Other step", box: { x: 0.4, y: 0.35, w: 0.2, h: 0.3 } },
        { id: "end", label: "Done", kind: "terminator", box: { x: 0.8, y: 0.4, w: 0.15, h: 0.2 } },
      ],
      edges: [{ from: "start", to: "end", fromSide: "right", toSide: "left", label: "Yes" }],
    },
  };
  const layout = resolveFlowchart(flowchart);
  assert.ok("elements" in layout, "error" in layout && layout.error);
  const segments = layout.elements.filter((el) => el.type === "shape" && el.shape === "line");
  assert.ok(segments.length > 1);
  const ends = (line: ShapeElement) => {
    const { x, y, w, h } = line.box;
    return [
      { x: x + (line.flipH ? w : 0), y: y + (line.flipV ? h : 0) },
      { x: x + (line.flipH ? 0 : w), y: y + (line.flipV ? 0 : h) },
    ];
  };
  assert.deepEqual(ends(segments[0]!)[0], { x: 340, y: 380 });
  assert.deepEqual(ends(segments.at(-1)!)[1], { x: 740, y: 380 });
  assert.equal(segments.at(-1)?.arrow, "end");
  for (const [index, line] of segments.entries()) {
    const { x, y, w, h } = line.box;
    assert.ok(w === 0 || h === 0);
    assert.ok(x + w <= 420 || x >= 580 || y + h <= 308 || y >= 452, "crossed the middle node");
    if (index) assert.deepEqual(ends(segments[index - 1]!)[1], ends(line)[0]);
  }
  const slide: Slide = { id: "s1", elements: [flowchart] };
  const html = renderSlide(slide, 0);
  assert.match(html, /data-type="flowchart"/);
  assert.match(html, />Yes<\/span>/);
  assert.equal((html.match(/<line /g) ?? []).length, segments.length);
  const bytes = writeDeck({ manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] }, new Map());
  const xml = strFromU8(unzipSync(bytes)["ppt/slides/slide1.xml"]!);
  assert.match(xml, /<a:prstGeom prst="diamond"/);
  assert.match(xml, /<a:t>Yes<\/a:t>/);
  assert.equal((xml.match(/<p:cxnSp>/g) ?? []).length, segments.length);
  assert.equal((xml.match(/<a:tailEnd type="triangle"/g) ?? []).length, 1);
});

test("a grid with a styled container shares boxes across HTML and native PowerPoint", () => {
  const grid: CompositionElement = {
    id: "grid", type: "composition", box: { x: 100, y: 80, w: 420, h: 200 }, padding: 10,
    layout: { kind: "grid", columns: 2, gap: 20 },
    children: [
      { id: "card", type: "composition", box: { x: 0, y: 0, w: 100, h: 90 }, padding: 8,
        layout: { kind: "container" }, fill: "accent1",
        children: [{ id: "label", type: "text", box: { x: 0, y: 0, w: 60, h: 30 }, paragraphs: [{ runs: [{ text: "Inside" }] }] }] },
      { id: "photo", type: "image", src: "assets/picture.png", box: { x: 0, y: 0, w: 100, h: 80 } },
    ],
  };
  const slide: Slide = { id: "s1", elements: [grid] };
  const html = renderSlide(slide, 0);
  assert.equal((html.match(/data-el-idx=/g) ?? []).length, 1);
  assert.match(html, /left:220px;top:10px;width:190px;height:180px.*?src="assets\/picture.png"/);
  assert.match(html, /data-composed-text="label".*?left:8px;top:8px;width:174px;height:164px/);

  const asset = { mime: "image/png", bytes: Uint8Array.from([1, 2, 3, 4]) };
  const bundle: DeckBundle = { manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] };
  const files = unzipSync(writeDeck(bundle, new Map([["assets/picture.png", asset]])));
  assert.deepEqual(files["ppt/media/image1.png"], asset.bytes);
  const xml = strFromU8(files["ppt/slides/slide1.xml"]!);
  assert.match(xml, /<a:off x="1047750" y="857250"\/><a:ext cx="1809750" cy="1714500"\/>.*?<a:schemeClr val="accent1"/);
  assert.match(xml, /<a:off x="1123950" y="933450"\/><a:ext cx="1657350" cy="1562100"\/>.*?<a:t>Inside<\/a:t>/);
  assert.match(xml, /<p:pic>.*?<a:off x="3048000" y="857250"\/><a:ext cx="1809750" cy="1714500"\/>/);
});

test("timeline preview and native PowerPoint put milestones at the same elapsed-date positions", () => {
  const timeline: TimelineElement = {
    id: "timeline", type: "timeline", box: { x: 100, y: 120, w: 624, h: 400 },
    milestones: [
      { date: "2026-04-11", label: "Launch" },
      { date: "2026-04-03", label: "Review <2>" },
      { date: "2026-04-01", label: "Kickoff" },
    ],
  };
  const slide: Slide = { id: "s1", elements: [timeline] };
  const html = renderSlide(slide, 0);
  assert.match(html, /role="group" aria-label="Timeline"/);
  assert.match(html, /left:128px;top:196px;width:8px;height:8px/);
  assert.match(html, /Review &lt;2&gt;/);
  const bytes = writeDeck({ manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] }, new Map());
  const xml = strFromU8(unzipSync(bytes)["ppt/slides/slide1.xml"]!);
  assert.match(xml, /<p:cxnSp>/);
  assert.match(xml, /<a:off x="2171700" y="3009900"\/><a:ext cx="76200" cy="76200"\/>.*?<a:prstGeom prst="ellipse"/);
  assert.match(xml, /<a:t>Review &lt;2&gt;<\/a:t>/);
  const imported = importPptx(bytes, "timeline.pptx").manifest.slides[0] as Slide;
  assert.equal(imported.elements.filter((el) => el.type === "shape" && el.shape === "ellipse").length, 3);
  assert.equal(imported.elements.filter((el) => el.type === "text").length, 3);
});
