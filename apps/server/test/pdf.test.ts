import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-pdf-"));

const store = await import("../src/state/store.js");
const { parsePdf, withDocumentId } = await import("../src/documents/pdf.js");
const {
  outlineText,
  readDocumentPages,
  searchDocument,
} = await import("../src/documents/search.js");
const { executeTool } = await import("../src/agent/tools.js");
const { documentRoutes } = await import("../src/routes/documents.js");
const { loadProject } = await import("../src/state/persist.js");
const { contextBlock } = await import("../src/routes/chat.js");

const FIXTURE = readFileSync(
  join(import.meta.dirname, "fixtures", "research-paper.pdf"),
);

function attachParsed(p: ReturnType<typeof store.createProject>, parsed: Awaited<ReturnType<typeof parsePdf>>) {
  const id = store.newDocumentId(p, "research-paper.pdf");
  const doc = {
    ...withDocumentId(parsed, id),
    id,
    name: "research-paper.pdf",
    mime: "application/pdf" as const,
    createdAt: new Date().toISOString(),
  };
  store.addDocument(p, doc);
  return doc;
}

test("pdf: extracts title, metadata, sections, pages and chunks", async () => {
  const parsed = await parsePdf(FIXTURE, "research-paper.pdf");

  assert.equal(parsed.title, "Scaling Laws for Sparse Retrieval");
  assert.match(parsed.author ?? "", /Ada Chen/);
  assert.equal(parsed.totalPages, 4);
  assert.equal(parsed.status, "ready");
  assert.ok(parsed.charCount > 2000);
  assert.ok(parsed.pages.length === 4);
  assert.match(parsed.abstract ?? "", /12\.4%/);
  assert.ok(parsed.outline.some((s) => s.title === "Method"));
  assert.ok(parsed.outline.some((s) => s.title === "Results"));
  assert.ok(parsed.chunks.length >= 8);
  assert.ok(parsed.chunks.every((c) => c.page >= 1 && c.page <= 4));
});

test("pdf: search returns page-anchored evidence", async () => {
  const p = store.createProject("PDF search");
  const parsed = await parsePdf(FIXTURE, "research-paper.pdf");
  const doc = attachParsed(p, parsed);

  const hits = searchDocument(doc, "nDCG improvement reranker", 4);
  assert.ok(hits.length > 0);
  assert.ok(hits.some((h) => h.page === 3 || h.page === 1));
  assert.ok(hits[0]!.snippet.length > 40);
  assert.match(JSON.stringify(hits), /12\.4|nDCG/);

  const text = readDocumentPages(doc, 1, 2, 2000);
  assert.match(text.text, /--- page 1 ---/);
  assert.match(text.text, /--- page 2 ---/);
  assert.equal(text.from, 1);
  assert.equal(text.to, 2);
});

test("pdf: document tools expose list, outline, search and pages", async () => {
  const p = store.createProject("PDF tools");
  const parsed = await parsePdf(FIXTURE, "research-paper.pdf");
  const doc = attachParsed(p, parsed);
  const emit = () => {};

  const list = await executeTool("list_documents", {}, { p, emit });
  assert.equal(list.ok, true);
  assert.match(list.summary, /Scaling Laws/);
  assert.match(list.summary, new RegExp(doc.id));

  const outline = await executeTool(
    "read_document_outline",
    { document: doc.id },
    { p, emit },
  );
  assert.equal(outline.ok, true);
  assert.match(outline.summary, /Sections:/);
  assert.match(outline.summary, /Method/);

  const search = await executeTool(
    "search_document",
    { document: doc.id, query: "index memory baseline" },
    { p, emit },
  );
  assert.equal(search.ok, true);
  assert.match(search.summary, /SOURCE EXCERPTS/);
  assert.match(search.summary, /p\.3/);

  const pages = await executeTool(
    "read_document_pages",
    { document: doc.id, from: 1, to: 1 },
    { p, emit },
  );
  assert.equal(pages.ok, true);
  assert.match(pages.summary, /--- page 1 ---/);
  assert.match(pages.summary, /Abstract/);
});

test("pdf: uploads through the document route and persists the index", async () => {
  const p = store.createProject("PDF upload");
  const form = new FormData();
  form.append(
    "file",
    new File([FIXTURE], "research-paper.pdf", { type: "application/pdf" }),
  );

  const res = await documentRoutes.request(
    `http://localhost/projects/${p.id}/documents`,
    { method: "POST", body: form },
  );
  assert.equal(res.status, 201);
  const card = (await res.json()) as { id: string; pages: number; title: string };
  assert.equal(card.pages, 4);
  assert.match(card.title, /Scaling Laws/);

  const project = store.getProject(p.id)!;
  assert.equal(project.documents.size, 1);
  assert.match(contextBlock(project), /documents: .*Scaling Laws/);

  const loaded = loadProject(p.id);
  assert.ok(loaded);
  assert.equal(loaded!.documents.size, 1);
  assert.equal(loaded!.documents.get(card.id)!.title, "Scaling Laws for Sparse Retrieval");
});
