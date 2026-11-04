import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LAYOUTS,
  DEFAULT_THEME,
  layoutPlaceholderElements,
  type ChartElement,
  type DeckBundle,
  type Slide,
} from "@carpenter/dialect";
import { writeDeck } from "@carpenter/writer";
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
