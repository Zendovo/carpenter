import { extractText, extractTextItems, getDocumentProxy, getMeta } from "unpdf";
import type {
  DocumentChunk,
  DocumentPage,
  DocumentSection,
  DocumentStatus,
  DocumentTable,
  ProjectDocument,
} from "./types.js";
import { extractTables } from "./tables.js";

const MAX_PAGES = 300;
const MAX_CHARS = 2_000_000;
const CHUNK_CHARS = 1_200;
const CHUNK_OVERLAP = 180;

const KNOWN_SECTIONS = new Set([
  "abstract",
  "introduction",
  "related work",
  "background",
  "method",
  "methods",
  "approach",
  "experiments",
  "evaluation",
  "results",
  "discussion",
  "limitations",
  "conclusion",
  "references",
  "appendix",
  "acknowledgements",
  "acknowledgments",
]);

function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "section"
  );
}

function headingOf(line: string): { title: string; level: number } | null {
  const text = line.trim();
  if (text.length < 3 || text.length > 100) return null;
  if (/[.!?]$/.test(text)) return null;
  if (/^page\s+\d+/i.test(text)) return null;
  if (/^\d+$/.test(text)) return null;

  const numbered = text.match(/^(\d+(?:\.\d+)*)\.?\s+(.{3,90})$/);
  if (numbered) {
    const title = numbered[2]!.trim();
    if (!/^[A-Z]/.test(title)) return null;
    return { title, level: numbered[1]!.split(".").length };
  }

  const lower = text.toLowerCase();
  if (KNOWN_SECTIONS.has(lower)) return { title: text, level: 1 };
  if (text === text.toUpperCase() && /[A-Z]/.test(text) && text.split(/\s+/).length <= 8) {
    return { title: text, level: 1 };
  }
  return null;
}

function splitChunk(text: string): string[] {
  const normalized = text.trim();
  if (!normalized) return [];
  if (normalized.length <= CHUNK_CHARS) return [normalized];

  const out: string[] = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(start + CHUNK_CHARS, normalized.length);
    if (end < normalized.length) {
      const window = normalized.slice(start, end);
      const boundary = Math.max(
        window.lastIndexOf("\n\n"),
        window.lastIndexOf(". "),
        window.lastIndexOf("\n"),
      );
      if (boundary > CHUNK_CHARS * 0.45) end = start + boundary + 1;
    }
    const piece = normalized.slice(start, end).trim();
    if (piece.length >= 40) out.push(piece);
    if (end >= normalized.length) break;
    start = Math.max(end - CHUNK_OVERLAP, start + 1);
  }
  return out;
}

function buildChunks(docId: string, pages: DocumentPage[], sections: DocumentSection[]): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  let active: DocumentSection | undefined;
  let index = 0;

  for (const page of pages) {
    const lines = page.text.split("\n");
    let buffer: string[] = [];
    const flush = () => {
      const text = buffer.join("\n").trim();
      buffer = [];
      if (!text) return;
      for (const piece of splitChunk(text)) {
        chunks.push({
          id: `${docId}:p${page.page}:c${index++}`,
          page: page.page,
          ...(active ? { sectionId: active.id, sectionTitle: active.title } : {}),
          text: piece,
        });
      }
    };

    for (const line of lines) {
      const heading = headingOf(line);
      if (heading) {
        flush();
        const existing = sections.find(
          (s) => s.page === page.page && s.title === heading.title,
        );
        active = existing ?? {
          id: `s${sections.length + 1}-${slug(heading.title)}`,
          title: heading.title,
          page: page.page,
          level: heading.level,
        };
        continue;
      }
      if (!line.trim()) {
        if (buffer.length > 0) buffer.push("");
        continue;
      }
      buffer.push(line);
      if (buffer.join("\n").length >= CHUNK_CHARS) flush();
    }
    flush();
  }

  return chunks;
}

function extractAbstract(pages: DocumentPage[]): string | undefined {
  const text = pages.slice(0, 3).map((p) => p.text).join("\n\n");
  const match = text.match(
    /(?:^|\n)\s*Abstract\s*\n([\s\S]{80,4000}?)(?=\n\s*(?:\d+(?:\.\d+)*\.?\s+)?(?:Introduction|1\s+Introduction|Related Work|Background)\b)/i,
  );
  if (match?.[1]) return match[1].trim().slice(0, 2200);
  const first = pages[0]?.text?.trim();
  if (!first) return undefined;
  return first.slice(0, 1600);
}

function mergeSections(
  detected: DocumentSection[],
  pages: DocumentPage[],
): DocumentSection[] {
  const out: DocumentSection[] = [];
  for (const section of detected) {
    const previous = out.at(-1);
    if (previous && previous.page === section.page && previous.title === section.title) continue;
    out.push(section);
  }
  // Ensure every page has a best-effort nearest section for chunk attribution.
  for (const page of pages) {
    if (!out.some((s) => s.page <= page.page)) {
      out.unshift({ id: "s0-document", title: "Document", page: page.page, level: 1 });
      break;
    }
  }
  return out;
}

export interface ParsedPdf {
  title: string;
  author?: string;
  totalPages: number;
  charCount: number;
  abstract?: string;
  outline: DocumentSection[];
  pages: DocumentPage[];
  chunks: DocumentChunk[];
  tables: DocumentTable[];
  status: DocumentStatus;
  warnings: string[];
}

/**
 * Extract text and structure from a PDF entirely server-side. The model never
 * receives the PDF bytes; it gets a compact card plus outline/search/page tools.
 */
export async function parsePdf(bytes: Uint8Array, filename = "document.pdf"): Promise<ParsedPdf> {
  type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;
  let doc: PdfDocument | undefined;
  try {
    // unpdf rejects Node Buffers; normalize even when callers pass one.
    const input = new Uint8Array(bytes);
    doc = await getDocumentProxy(input, {
      // PDF.js can evaluate some embedded font programs with `new Function`.
      // This option is supported at runtime but missing from the bundled type.
      isEvalSupported: false,
      useSystemFonts: true,
    } as unknown as Parameters<typeof getDocumentProxy>[1]);

    const [extracted, itemPages, meta] = await Promise.all([
      extractText(doc, { mergePages: false }),
      extractTextItems(doc).catch(() => ({ totalPages: 0, items: [] })),
      getMeta(doc, { parseDates: false }).catch(() => null),
    ]);

    const rawPages = extracted.text as string[];
    const warnings: string[] = [];
    const pages: DocumentPage[] = [];
    let charCount = 0;

    for (let i = 0; i < rawPages.length; i++) {
      if (i >= MAX_PAGES || charCount >= MAX_CHARS) {
        warnings.push(
          `Indexed ${pages.length} of ${rawPages.length} pages due to the ${MAX_PAGES}-page / ${Math.round(MAX_CHARS / 1_000_000)}M-character limit.`,
        );
        break;
      }
      const text = cleanText(rawPages[i] ?? "");
      // No image-coverage API on the Node 22-compatible unpdf build. A page
      // with almost no text is either scanned or blank; either way it needs
      // OCR/visual handling before the agent can rely on it.
      const scanned = text.replace(/\s/g, "").length < 40;
      pages.push({ page: i + 1, text, scanned });
      charCount += text.length;
    }

    const detected: DocumentSection[] = [];
    for (const page of pages) {
      for (const line of page.text.split("\n")) {
        const heading = headingOf(line);
        if (!heading) continue;
        if (detected.some((s) => s.page === page.page && s.title === heading.title)) continue;
        detected.push({
          id: `s${detected.length + 1}-${slug(heading.title)}`,
          title: heading.title,
          page: page.page,
          level: heading.level,
        });
      }
    }

    const outline = mergeSections(detected, pages);
    const docId = "preview";
    const chunks = buildChunks(docId, pages, outline);
    const tables = extractTables(itemPages.items.slice(0, pages.length), docId);
    const metaTitle =
      typeof meta?.info?.Title === "string" ? meta.info.Title.trim() : "";
    const firstLine = pages[0]?.text.split("\n").find((l) => l.trim().length > 3)?.trim() ?? "";
    const title = (
      metaTitle.length > 2
        ? metaTitle
        : firstLine.length > 3
          ? firstLine.slice(0, 180)
          : filename.replace(/\.pdf$/i, "")
    )
      .replace(/\s+/g, " ")
      .trim();
    const author =
      typeof meta?.info?.Author === "string" && meta.info.Author.trim()
        ? meta.info.Author.replace(/\s+/g, " ").trim().slice(0, 300)
        : undefined;

    const lowTextPages = pages.filter((p) => p.scanned).length;
    if (lowTextPages > 0) {
      warnings.push(
        `${lowTextPages} page(s) have little extractable text (possibly scanned); OCR is not enabled.`,
      );
    }
    if (charCount < 40) {
      warnings.push("No extractable text was found; OCR is not enabled for this PDF.");
    }
    const status: DocumentStatus =
      charCount < 200 && (lowTextPages > 0 || charCount < 40)
        ? "needs_ocr"
        : lowTextPages > 0
          ? "partial"
          : "ready";

    if (pages.length === 0) {
      warnings.push("No pages could be extracted from this PDF.");
    }

    const abstract = extractAbstract(pages);
    return {
      title: title.slice(0, 240),
      ...(author ? { author } : {}),
      totalPages: extracted.totalPages,
      charCount,
      ...(abstract ? { abstract } : {}),
      outline,
      pages,
      chunks,
      tables,
      status,
      warnings,
    };
  } finally {
    const destroy = (doc as unknown as { destroy?: () => Promise<void> } | undefined)?.destroy;
    await destroy?.().catch(() => undefined);
  }
}

/** Re-key chunks and sections with the persisted document id. */
export function withDocumentId(
  parsed: ParsedPdf,
  id: string,
): Omit<ProjectDocument, "name" | "createdAt" | "mime"> {
  return {
    ...parsed,
    id,
    chunks: parsed.chunks.map((c) => ({
      ...c,
      id: c.id.replace(/^preview/, id),
    })),
    tables: parsed.tables.map((t) => ({
      ...t,
      id: t.id.replace(/^preview/, id),
    })),
  };
}
