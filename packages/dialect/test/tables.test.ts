import test from "node:test";
import assert from "node:assert/strict";
import { checkDeck, type DeckBundle, type Slide, type TableElement } from "../src/index.js";

const table = (rows: string[][]): TableElement => ({
  id: "s1.table",
  type: "table",
  box: { x: 80, y: 160, w: 800, h: 240 },
  columns: [2, 1, 1],
  rowHeights: [1, 1, 1],
  rows: rows.map((row) => row.map((text) => ({ text }))),
  header: true,
  style: { borderColor: "dk2", headerFill: "accent1" },
});

function bundle(slide: Slide): DeckBundle {
  return { manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] };
}

test("tables: a valid native table passes the schema and checker", () => {
  const slide: Slide = {
    id: "s1",
    elements: [table([["Model", "nDCG", "Memory"], ["Sparse", "42.1", "38%"], ["Dense", "37.4", "61%"]])],
  };
  assert.equal(checkDeck(bundle(slide), { assetExists: () => true }).filter((d) => d.level === "error").length, 0);
});

test("tables: uneven rows are rejected with TABLE_SHAPE", () => {
  const slide: Slide = {
    id: "s1",
    elements: [table([["A", "B"], ["1", "2", "3"]])],
  };
  assert.ok(checkDeck(bundle(slide), { assetExists: () => true }).some((d) => d.code === "TABLE_SHAPE"));
});
