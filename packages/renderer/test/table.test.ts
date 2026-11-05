import test from "node:test";
import assert from "node:assert/strict";
import { renderSlide } from "../src/index.js";
import type { Deck, Slide, TableElement } from "@carpenter/dialect";

const table: TableElement = {
  id: "s1.table",
  type: "table",
  box: { x: 80, y: 160, w: 800, h: 240 },
  columns: [2, 1, 1],
  rows: [
    [{ text: "Model" }, { text: "nDCG" }, { text: "Memory" }],
    [{ text: "Sparse" }, { text: "42.1" }, { text: "38%" }],
    [{ text: "Dense" }, { text: "37.4" }, { text: "61%" }],
  ],
  header: true,
};

test("renderer: tables render as HTML tables with header styling", () => {
  const slide: Slide = { id: "s1", elements: [table] };
  const deck: Deck = { version: 1, slides: [slide] };
  const html = renderSlide(slide, 0, { deck });
  assert.match(html, /class="el el-table"/);
  assert.match(html, /<table class="tbl"/);
  assert.match(html, /data-row="0" data-col="0"/);
  assert.match(html, /Model/);
  assert.match(html, /Sparse/);
  assert.match(html, /font-weight:700/);
});

test("renderer: table cell fonts resolve through the theme or a custom family", () => {
  const slide: Slide = {
    id: "s1",
    elements: [{
      ...table,
      style: { font: "Inter" },
      rows: [[{ text: "Inter", font: "major" }, { text: "Custom", font: "Lora" }]],
    }],
  };
  const deck: Deck = { version: 1, slides: [slide] };
  const html = renderSlide(slide, 0, { deck });
  assert.match(html, /font-family:'Arial', Arial/);
  assert.match(html, /font-family:'Lora'/);
});
