import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StructuredTextItem } from "unpdf";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-tables-"));

const store = await import("../src/state/store.js");
const { extractTables } = await import("../src/documents/tables.js");
const { parsePdf, withDocumentId } = await import("../src/documents/pdf.js");
const { readDocumentPages, searchDocumentTables } = await import("../src/documents/search.js");
const { executeTool } = await import("../src/agent/tools.js");

function item(str: string, x: number, y: number, width = str.length * 5.5, fontSize = 11): StructuredTextItem {
  return {
    str,
    x,
    y,
    width,
    height: fontSize,
    fontSize,
    fontFamily: "Helvetica",
    dir: "ltr",
    hasEOL: false,
  };
}

test("tables: reconstructs aligned header and numeric rows", () => {
  const items: StructuredTextItem[] = [
    item("Table 1: Main results.", 60, 700),
    item("Model", 60, 670),
    item("nDCG@10", 240, 670),
    item("Memory", 380, 670),
    item("Sparse-1B", 60, 646),
    item("42.1", 240, 646),
    item("38%", 380, 646),
    item("Dense-1B", 60, 622),
    item("37.4", 240, 622),
    item("61%", 380, 622),
    item("BM25", 60, 598),
    item("31.2", 240, 598),
    item("12%", 380, 598),
    item("Sparse-500M", 60, 574),
    item("40.3", 240, 574),
    item("21%", 380, 574),
  ];

  const tables = extractTables([items], "doc-test");
  assert.equal(tables.length, 1);
  const table = tables[0]!;
  assert.equal(table.caption, "Table 1: Main results.");
  assert.deepEqual(table.headers, ["Model", "nDCG@10", "Memory"]);
  assert.deepEqual(table.rows[0], ["Sparse-1B", "42.1", "38%"]);
  assert.equal(table.rows.length, 4);
  assert.equal(table.confidence, "high");
});

test("tables: rejects two-column prose", () => {
  const items: StructuredTextItem[] = [
    item("Sparse retrieval improves with scale and reranking.", 60, 700, 250),
    item("Dense retrieval uses vector indexes and more memory.", 340, 700, 250),
    item("We train the encoder with hard negatives and refresh.", 60, 676, 250),
    item("The reranker is distilled from a larger teacher model.", 340, 676, 250),
    item("Results show a log-linear improvement on BEIR.", 60, 652, 250),
    item("Memory is lower than the dense baseline in all cases.", 340, 652, 250),
  ];
  assert.equal(extractTables([items], "doc-test").length, 0);
});

test("tables: parsePdf extracts a table from a real PDF", async () => {
  const fixture = readFileSync(join(import.meta.dirname, "fixtures", "table-paper.pdf"));
  const parsed = await parsePdf(fixture, "table-paper.pdf");
  assert.equal(parsed.title, "Table Extraction Study");
  assert.ok(parsed.tables.length >= 1);
  const table = parsed.tables[0]!;
  assert.match(table.caption ?? "", /^Table 1/);
  assert.deepEqual(table.headers, ["Model", "nDCG@10", "Memory"]);
  assert.equal(table.rows.length, 4);
  assert.match(parsed.pages[0]!.text, /Sparse-1B/);
});

test("tables: add_table inserts a native table element", async () => {
  const p = store.createProject("Table insert");
  const emit = () => {};
  const result = await executeTool(
    "add_table",
    {
      slide: "s1",
      headers: ["Model", "nDCG"],
      rows: [["Sparse", "42.1"], ["Dense", "37.4"]],
      box: { x: 100, y: 160, w: 800, h: 240 },
    },
    { p, emit },
  );
  assert.equal(result.ok, true);
  const table = (p.manifest.slides[0] as { elements: { type: string; rows?: unknown }[] }).elements.find(
    (el) => el.type === "table",
  );
  assert.ok(table);
  assert.equal((table as { rows: unknown[] }).rows.length, 3);
});

test("tables: tools list, read and search table rows", async () => {
  const p = store.createProject("Table tools");
  const parsed = await parsePdf(readFileSync(join(import.meta.dirname, "fixtures", "table-paper.pdf")), "table-paper.pdf");
  const id = store.newDocumentId(p, "table-paper.pdf");
  const doc = {
    ...withDocumentId(parsed, id),
    id,
    name: "table-paper.pdf",
    mime: "application/pdf" as const,
    createdAt: new Date().toISOString(),
  };
  store.addDocument(p, doc);
  const emit = () => {};

  const list = await executeTool("list_document_tables", { document: id }, { p, emit });
  assert.equal(list.ok, true);
  assert.match(list.summary, /Table 1/);
  assert.match(list.summary, /high/);

  const tableId = doc.tables[0]!.id;
  const read = await executeTool("read_document_table", { document: id, table: tableId }, { p, emit });
  assert.equal(read.ok, true);
  assert.match(read.summary, /nDCG@10/);
  assert.match(read.summary, /42\.1/);

  const search = await executeTool(
    "search_document_tables",
    { document: id, query: "memory sparse" },
    { p, emit },
  );
  assert.equal(search.ok, true);
  assert.match(search.summary, /Sparse-1B/);
  assert.match(search.summary, /38%/);

  const hits = searchDocumentTables(doc, "nDCG", 2);
  assert.ok(hits.length > 0);
  assert.ok(hits[0]!.rows.length > 0);
  assert.match(readDocumentPages(doc, 1, 1).text, /Sparse-1B/);
});
