import { Hono } from "hono";
import { parsePdf, withDocumentId } from "../documents/pdf.js";
import { documentCard, type ProjectDocument } from "../documents/types.js";
import { getProject, newDocumentId, removeDocument, addDocument } from "../state/store.js";
import {
  deleteDocumentFiles,
  readDocumentBytes,
  saveDocument,
  saveDocumentIndex,
} from "../state/persist.js";

export const documentRoutes = new Hono();

const MAX_PDF_BYTES = 25 * 1024 * 1024;

function isPdf(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

function hasPdfMagic(bytes: Uint8Array): boolean {
  return new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";
}

/** Upload a PDF, extract page text and structure, and persist both. */
documentRoutes.post("/projects/:id/documents", async (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);

  let body: Record<string, unknown>;
  try {
    body = (await c.req.parseBody()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "expected multipart/form-data with a 'file' field" }, 400);
  }

  const raw = body["file"];
  const file = Array.isArray(raw) ? raw[0] : raw;
  if (!(file instanceof File)) {
    return c.json({ error: "multipart field 'file' is required" }, 400);
  }
  if (!isPdf(file)) {
    return c.json({ error: "only PDF files are supported (application/pdf)" }, 415);
  }
  if (file.size > MAX_PDF_BYTES) {
    return c.json({ error: `PDF too large (max ${MAX_PDF_BYTES / 1024 / 1024} MB)` }, 413);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasPdfMagic(bytes)) return c.json({ error: "file is not a valid PDF" }, 415);

  let parsed;
  try {
    parsed = await parsePdf(bytes, file.name || "document.pdf");
  } catch (e) {
    return c.json(
      { error: `could not read PDF: ${e instanceof Error ? e.message : String(e)}` },
      422,
    );
  }

  const id = newDocumentId(p, file.name || "document.pdf");
  const doc: ProjectDocument = {
    ...withDocumentId(parsed, id),
    id,
    name: file.name || `${id}.pdf`,
    mime: "application/pdf",
    createdAt: new Date().toISOString(),
  };
  addDocument(p, doc);
  saveDocument(p, doc, bytes);

  return c.json(documentCard(doc), 201);
});

documentRoutes.get("/projects/:id/documents", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  return c.json([...p.documents.values()].map(documentCard));
});

documentRoutes.get("/projects/:id/documents/:docId", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  const doc = p.documents.get(c.req.param("docId"));
  if (!doc) return c.json({ error: "document not found" }, 404);
  return c.json({
    ...documentCard(doc),
    abstract: doc.abstract ?? null,
    outline: doc.outline,
  });
});

/** The original PDF, for opening in the browser's viewer. */
documentRoutes.get("/projects/:id/documents/:docId/file", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  const doc = p.documents.get(c.req.param("docId"));
  if (!doc) return c.json({ error: "document not found" }, 404);
  const bytes = readDocumentBytes(p.id, doc.id);
  if (!bytes) return c.json({ error: "PDF bytes not found" }, 404);
  return c.body(bytes, 200, {
    "content-type": "application/pdf",
    "content-disposition": `inline; filename="${doc.name.replace(/["\\\r\n]/g, "_")}"`,
    "cache-control": "private, max-age=3600",
  });
});

documentRoutes.delete("/projects/:id/documents/:docId", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  const docId = c.req.param("docId");
  if (!removeDocument(p, docId)) return c.json({ error: "document not found" }, 404);
  saveDocumentIndex(p);
  deleteDocumentFiles(p.id, docId);
  return c.json({ ok: true });
});
