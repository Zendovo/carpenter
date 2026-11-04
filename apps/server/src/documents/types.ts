export type DocumentStatus = "ready" | "partial" | "needs_ocr" | "failed";

export interface DocumentPage {
  page: number;
  text: string;
  /** No extractable text, mostly image coverage. OCR is not available yet. */
  scanned: boolean;
}

export interface DocumentSection {
  id: string;
  title: string;
  page: number;
  level: number;
}

export interface DocumentChunk {
  id: string;
  page: number;
  sectionId?: string;
  sectionTitle?: string;
  text: string;
}

export interface DocumentTable {
  id: string;
  page: number;
  caption?: string;
  headers: string[];
  rows: string[][];
  confidence: "high" | "medium" | "low";
}

export interface ProjectDocument {
  id: string;
  name: string;
  title: string;
  author?: string;
  mime: "application/pdf";
  totalPages: number;
  charCount: number;
  abstract?: string;
  outline: DocumentSection[];
  pages: DocumentPage[];
  chunks: DocumentChunk[];
  tables: DocumentTable[];
  status: DocumentStatus;
  warnings: string[];
  createdAt: string;
}

/** Compact card returned to the UI and injected into the agent context. */
export interface DocumentCard {
  id: string;
  name: string;
  title: string;
  author?: string;
  pages: number;
  chars: number;
  status: DocumentStatus;
  warnings: string[];
  sections: { id: string; title: string; page: number; level: number }[];
  tables: number;
  createdAt: string;
}

export function documentCard(doc: ProjectDocument): DocumentCard {
  return {
    id: doc.id,
    name: doc.name,
    title: doc.title,
    ...(doc.author ? { author: doc.author } : {}),
    pages: doc.totalPages,
    chars: doc.charCount,
    status: doc.status,
    warnings: doc.warnings,
    sections: doc.outline.map((s) => ({ id: s.id, title: s.title, page: s.page, level: s.level })),
    tables: doc.tables.length,
    createdAt: doc.createdAt,
  };
}
