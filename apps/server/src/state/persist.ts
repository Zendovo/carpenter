import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { carpenterHome } from "./home.js";
import { imageSize } from "@carpenter/writer";
import { agentRuntime, slideImageSources, type Deck, type Slide } from "@carpenter/dialect";
import type { ProjectDocument } from "../documents/types.js";
import type { ProjectAsset, ProjectState } from "./store.js";

export const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
};

export const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
};

/** `CARPENTER_HOME` keeps tests (and alternate profiles) away from the real store. */
export function projectsRoot(): string {
  return join(carpenterHome(), "projects");
}

export function projectDir(id: string): string {
  return join(projectsRoot(), id);
}

/**
 * Resolve a deck-relative asset path inside the project directory, refusing
 * traversal outside it.
 */
function assetPath(id: string, src: string): string {
  const root = projectDir(id);
  const abs = join(root, src);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`unsafe asset path: ${src}`);
  }
  return abs;
}

export function saveProject(p: ProjectState): void {
  const dir = projectDir(p.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "deck.json"), JSON.stringify(p.manifest, null, 2) + "\n");
  saveProjectSettings(p);
}

function writeAtomic(path: string, value: string): void {
  const temporary = join(dirname(path), `.carpenter-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, value, { mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

export function saveProjectSettings(p: ProjectState): void {
  const dir = projectDir(p.id);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, "settings.json"), json({ model: p.model, modelsByRuntime: p.modelsByRuntime }));
}

export function saveAsset(p: ProjectState, src: string, asset: ProjectAsset): void {
  const abs = assetPath(p.id, src);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, asset.bytes);
}

export function documentsDir(id: string): string {
  return join(projectDir(id), "documents");
}

function safeDocId(docId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(docId)) throw new Error(`unsafe document id: ${docId}`);
  return docId;
}

export function documentPdfPath(id: string, docId: string): string {
  return join(documentsDir(id), `${safeDocId(docId)}.pdf`);
}

export function saveDocument(
  p: ProjectState,
  doc: ProjectDocument,
  bytes: Uint8Array<ArrayBuffer>,
): void {
  const dir = documentsDir(p.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(documentPdfPath(p.id, doc.id), bytes);
  saveDocumentIndex(p);
}

export function saveDocumentIndex(p: ProjectState): void {
  const dir = documentsDir(p.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "index.json"),
    JSON.stringify({ version: 1, documents: [...p.documents.values()] }, null, 2) + "\n",
  );
}

export function loadDocuments(id: string): Map<string, ProjectDocument> {
  const documents = new Map<string, ProjectDocument>();
  try {
    const raw = JSON.parse(
      readFileSync(join(documentsDir(id), "index.json"), "utf8"),
    ) as { version?: number; documents?: ProjectDocument[] };
    for (const doc of raw.documents ?? []) {
      if (!doc || typeof doc.id !== "string") continue;
      documents.set(doc.id, {
        ...doc,
        // Projects indexed before table extraction have no tables array.
        tables: Array.isArray(doc.tables) ? doc.tables : [],
      });
    }
  } catch {
    /* older projects have no document index */
  }
  return documents;
}

export function readDocumentBytes(id: string, docId: string): Uint8Array<ArrayBuffer> | null {
  try {
    const buf = readFileSync(documentPdfPath(id, docId));
    const bytes = new Uint8Array(buf.byteLength);
    bytes.set(buf);
    return bytes;
  } catch {
    return null;
  }
}

export function deleteDocumentFiles(id: string, docId: string): void {
  try {
    unlinkSync(documentPdfPath(id, docId));
  } catch {
    /* already missing */
  }
}

export interface LoadedProject {
  id: string;
  manifest: Deck;
  assets: Map<string, ProjectAsset>;
  documents: Map<string, ProjectDocument>;
  model?: string;
  modelsByRuntime?: ProjectState["modelsByRuntime"];
  messages: ProjectState["session"]["messages"];
  codexThread?: ProjectState["session"]["codexThread"];
}

export function saveProjectSession(p: ProjectState): void {
  const dir = projectDir(p.id);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, "session.json"), json({
    messages: p.session.messages.map(({ images: _images, ...message }) => message),
    codexThread: p.session.codexThread,
  }));
}

function loadAssets(id: string, manifest: Deck): Map<string, ProjectAsset> {
  const assets = new Map<string, ProjectAsset>();
  const srcs = new Set<string>();
  for (const s of manifest.slides) {
    if (typeof s === "string") continue;
    for (const src of slideImageSources(s)) srcs.add(src);
  }

  for (const src of srcs) {
    if (src.startsWith("data:")) continue;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      const buf = readFileSync(assetPath(id, src));
      bytes = new Uint8Array(buf.byteLength);
      bytes.set(buf);
    } catch {
      continue; // checker reports the dangling reference
    }
    const ext = src.split(".").pop()?.toLowerCase() ?? "";
    const mime = EXT_MIME[ext] ?? "application/octet-stream";
    assets.set(src, { bytes, mime, ...(imageSize(bytes) ?? {}) });
  }
  return assets;
}

/** CLI-format decks keep slides in files; inline them for the server's model. */
function inlineSlides(dir: string, manifest: Deck): Deck {
  const slides = manifest.slides.map((s) => {
    if (typeof s !== "string") return s;
    const p = join(dir, s);
    return JSON.parse(readFileSync(p, "utf8")) as Slide;
  });
  return { ...manifest, slides };
}

export function loadProject(id: string): LoadedProject | null {
  const dir = projectDir(id);
  try {
    const raw = JSON.parse(readFileSync(join(dir, "deck.json"), "utf8")) as Deck;
    const manifest = inlineSlides(dir, raw);
    let model: string | undefined;
    let modelsByRuntime: LoadedProject["modelsByRuntime"];
    let messages: ProjectState["session"]["messages"] = [];
    let codexThread: LoadedProject["codexThread"];
    try {
      const session = JSON.parse(readFileSync(join(dir, "session.json"), "utf8"));
      if (Array.isArray(session.messages)) messages = session.messages;
      const thread = session.codexThread;
      if (typeof thread?.id === "string" && thread.id && Number.isInteger(thread.messageCount) &&
          thread.messageCount > 0 && thread.messageCount <= messages.length) {
        codexThread = { id: thread.id, messageCount: thread.messageCount };
      }
    } catch { /* projects can have no session */ }
    try {
      const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as {
        model?: unknown; modelsByRuntime?: { api?: unknown; codex?: unknown };
      };
      if (typeof settings.model === "string" && settings.model.trim()) model = settings.model.trim();
      const { api, codex } = settings.modelsByRuntime ?? {};
      modelsByRuntime = {
        ...(typeof api === "string" && api && agentRuntime(api) === "api" ? { api } : {}),
        ...(typeof codex === "string" && agentRuntime(codex) === "codex" ? { codex } : {}),
      };
    } catch { /* projects can have no saved model */ }
    return {
      id,
      manifest,
      assets: loadAssets(id, manifest),
      documents: loadDocuments(id),
      model,
      modelsByRuntime,
      messages,
      codexThread,
    };
  } catch {
    return null;
  }
}

export function loadAllProjects(): LoadedProject[] {
  const root = projectsRoot();
  if (!existsSync(root)) return [];
  const out: LoadedProject[] = [];
  for (const entry of readdirSync(root)) {
    try {
      if (!statSync(join(root, entry)).isDirectory()) continue;
    } catch {
      continue;
    }
    const p = loadProject(entry);
    if (p) out.push(p);
  }
  return out;
}
