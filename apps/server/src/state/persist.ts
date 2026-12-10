import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { carpenterHome } from "./home.js";
import { missingFile, projectPath, ProjectFileError, writeAtomic } from "./project-files.js";
import { imageSize } from "@carpenter/writer";
import { agentRuntime, deckSchemaDiagnostics, slideImageSources, type Deck, type Slide } from "@carpenter/dialect";
import type { ProjectDocument } from "../documents/types.js";
import type { ProjectAsset, ProjectState, SessionState } from "./store.js";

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

export function projectsRoot(): string {
  return join(carpenterHome(), "projects");
}

/** Private app state, including existing managed projects and agent run data. */
export function projectDir(id: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new ProjectFileError("Invalid project ID.");
  return join(projectsRoot(), id);
}

export function deckFolder(p: Pick<ProjectState, "id" | "folder" | "deleted">): string {
  if (p.deleted) throw new ProjectFileError("The project was deleted.", 404);
  return p.folder ?? privateProjectDir(p.id);
}

export function readProjectFile(dir: string, path: string, maxBytes = Infinity): Buffer {
  const file = projectPath(dir, path);
  const stat = lstatSync(file);
  if (!stat.isFile()) throw new ProjectFileError("Select a regular file.");
  if (stat.size > maxBytes) throw new ProjectFileError("The selected file is too large.", 422);
  return readFileSync(file);
}

const revision = (raw: string) => createHash("sha256").update(raw).digest("hex");
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

/** Persist deck changes before publishing them to the editor or the agent. */
export function writeDeckFile(p: ProjectState, candidate: Deck): void {
  if (p.deleted) throw new ProjectFileError("The project was deleted.", 404);
  if (!p.folder) mkdirSync(projectDir(p.id), { recursive: true });
  const dir = deckFolder(p);
  const path = projectPath(dir, "deck.json", true);
  const serialized = json(candidate);
  const checkRevision = () => {
    let current: string | undefined;
    try {
      current = revision(readProjectFile(dir, "deck.json").toString("utf8"));
    } catch (error) {
      if (!missingFile(error)) throw error;
    }
    if (current !== p.diskRevision) {
      throw new ProjectFileError("deck.json changed on disk. Reload it or save your edit to a copy.", 409);
    }
  };
  checkRevision();
  if (p.diskRevision !== revision(serialized)) {
    writeAtomic(path, serialized, checkRevision);
    p.diskRevision = revision(serialized);
  }
}

/** Retained for callers explicitly saving a project snapshot. */
export function saveProject(p: ProjectState): void {
  saveProjectSettings(p);
  writeDeckFile(p, p.manifest);
}

export function saveProjectSettings(p: ProjectState): void {
  if (p.deleted) throw new ProjectFileError("The project was deleted.", 404);
  const dir = projectDir(p.id);
  mkdirSync(dir, { recursive: true });
  writeAtomic(privateProjectPath(p.id, "settings.json"), json({ model: p.model, modelsByRuntime: p.modelsByRuntime }));
}

export interface ProjectLocation {
  folder: string;
  title: string;
  slides: number;
  openedAt?: number;
}

export function readDeckSummary(folder: string): { title: string; slides: number } | undefined {
  try {
    const deck = JSON.parse(readProjectFile(folder, "deck.json").toString("utf8")) as Deck;
    if (!Array.isArray(deck.slides)) return;
    return { title: typeof deck.title === "string" ? deck.title : "Untitled deck", slides: deck.slides.length };
  } catch { /* unavailable or invalid deck */ }
}

export function saveProjectLocation(id: string, location: ProjectLocation): void {
  const dir = projectDir(id);
  mkdirSync(dir, { recursive: true });
  writeAtomic(privateProjectPath(id, "location.json"), json(location));
}

export function loadProjectLocation(id: string): ProjectLocation | undefined {
  try {
    const location = JSON.parse(readFileSync(privateProjectPath(id, "location.json"), "utf8")) as ProjectLocation;
    if (typeof location.folder === "string" && isAbsolute(location.folder)) return location;
  } catch { /* managed project or unavailable profile metadata */ }
}

export function projectIds(): string[] {
  const root = projectsRoot();
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-zA-Z0-9_-]+$/.test(entry.name))
    .map((entry) => entry.name);
}

export function projectEntryExists(p: ProjectState, path: string): boolean {
  return existsSync(projectPath(deckFolder(p), path, true));
}

export function saveAsset(p: ProjectState, src: string, asset: ProjectAsset): void {
  const abs = projectPath(deckFolder(p), src, true);
  mkdirSync(dirname(abs), { recursive: true });
  writeAtomic(abs, asset.bytes);
}

function documentPath(docId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(docId)) throw new ProjectFileError("Invalid document ID.");
  return `documents/${docId}.pdf`;
}

export function readDocumentBytes(id: string, docId: string, folder?: string): Uint8Array<ArrayBuffer> | null {
  try {
    return new Uint8Array(readProjectFile(deckFolder({ id, folder }), documentPath(docId)));
  } catch {
    return null;
  }
}

export function deleteDocumentFiles(id: string, docId: string, folder?: string): void {
  try {
    unlinkSync(projectPath(deckFolder({ id, folder }), documentPath(docId)));
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
}

export function saveDocument(p: ProjectState, doc: ProjectDocument, bytes: Uint8Array<ArrayBuffer>): void {
  const path = projectPath(deckFolder(p), documentPath(doc.id), true);
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(path, bytes);
}

export function saveDocumentIndex(p: ProjectState, documents = p.documents): void {
  const path = projectPath(deckFolder(p), "documents/index.json", true);
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(path, json({ version: 1, documents: [...documents.values()] }));
}

function loadDocuments(folder: string): Map<string, ProjectDocument> {
  const documents = new Map<string, ProjectDocument>();
  try {
    const raw = JSON.parse(readProjectFile(folder, "documents/index.json").toString("utf8")) as {
      documents?: ProjectDocument[];
    };
    for (const doc of raw.documents ?? []) {
      if (!doc || typeof doc.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(doc.id)) continue;
      documents.set(doc.id, { ...doc, tables: Array.isArray(doc.tables) ? doc.tables : [] });
    }
  } catch { /* projects can have no documents */ }
  return documents;
}

export interface LoadedDeck {
  manifest: Deck;
  assets: Map<string, ProjectAsset>;
  documents: Map<string, ProjectDocument>;
  diskRevision: string;
}

export interface LoadedProject extends LoadedDeck {
  id: string;
  folder?: string;
  model?: string;
  modelsByRuntime?: ProjectState["modelsByRuntime"];
  session: SessionState;
  // Retained for callers reading the original conversation directly.
  messages: SessionState["messages"];
  codexThread?: SessionState["codexThread"];
}

function sessionPath(id: string, chatId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(chatId)) throw new ProjectFileError("Invalid chat ID.");
  return privateProjectPath(id, chatId === "default" ? "session.json" : `chats/${chatId}.json`);
}

export function privateProjectDir(id: string): string {
  projectDir(id); // Validate the ID before resolving any path.
  return projectPath(realpathSync(projectsRoot()), id);
}

export function privateProjectPath(id: string, relative: string): string {
  return projectPath(privateProjectDir(id), relative, true);
}

export function readProjectSession(id: string, chatId: string): SessionState {
  const state: SessionState = { chatId, messages: [], busy: false };
  try {
    const saved = JSON.parse(readFileSync(sessionPath(id, chatId), "utf8")) as Partial<SessionState>;
    if (!Array.isArray(saved.messages)) throw new ProjectFileError("Could not read the saved conversation.", 422);
    state.messages = saved.messages;
    if (Array.isArray(saved.history)) state.history = saved.history;
    state.inFlight = saved.inFlight === true;
    if (typeof saved.turnId === "string") state.turnId = saved.turnId;
    if (typeof saved.completedRunId === "string") state.completedRunId = saved.completedRunId;
    const thread = saved.codexThread;
    if (typeof thread?.id === "string" && thread.id && Number.isInteger(thread.messageCount) &&
        thread.messageCount > 0 && thread.messageCount <= state.messages.length) state.codexThread = thread;
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
  return state;
}

export function saveProjectSession(p: ProjectState, session = p.session): void {
  const path = sessionPath(p.id, session.chatId);
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(path, json({
    version: 1,
    messages: session.messages.map(({ images: _images, ...message }) => message),
    history: session.history,
    codexThread: session.codexThread,
    inFlight: session.inFlight || undefined,
    turnId: session.turnId,
    completedRunId: session.completedRunId,
  }));
}

function loadAssets(folder: string, slides: Slide[]): Map<string, ProjectAsset> {
  const assets = new Map<string, ProjectAsset>();
  for (const src of new Set(slides.flatMap((slide) => [...slideImageSources(slide)]))) {
    if (src.startsWith("data:")) continue;
    const mime = EXT_MIME[src.split(".").pop()?.toLowerCase() ?? ""];
    if (!mime) continue;
    try {
      const bytes = new Uint8Array(readProjectFile(folder, src));
      assets.set(src, { bytes, mime, ...(imageSize(bytes) ?? {}) });
    } catch { /* checker reports the dangling reference */ }
  }
  return assets;
}

export function readDeckFolder(folder: string, allowSplit = false): LoadedDeck {
  let serialized: string;
  try {
    serialized = readProjectFile(folder, "deck.json").toString("utf8");
  } catch (error) {
    if (missingFile(error)) throw new ProjectFileError("The project folder or deck.json could not be found.", 404);
    throw error;
  }
  let manifest: Deck;
  try {
    manifest = JSON.parse(serialized) as Deck;
    if (!Array.isArray(manifest?.slides) || !manifest.slides.length) throw new Error();
  } catch {
    throw new ProjectFileError("deck.json must be valid JSON with at least one slide.", 422);
  }
  if (!allowSplit && manifest.slides.some((slide) => typeof slide === "string")) {
    throw new ProjectFileError("This deck uses separate slide files. Import it as a copy to edit it.", 422);
  }
  const slides = manifest.slides.map((slide) => {
    if (typeof slide !== "string") return slide;
    try {
      return JSON.parse(readProjectFile(folder, slide).toString("utf8")) as Slide;
    } catch {
      throw new ProjectFileError(`Could not read slide file: ${slide}`, 422);
    }
  });
  const [schemaError] = deckSchemaDiagnostics({ manifest, slideDocs: slides.map((doc) => ({ doc })) });
  if (schemaError) throw new ProjectFileError(schemaError.message, 422);
  return {
    manifest: { ...manifest, slides },
    assets: loadAssets(folder, slides),
    documents: loadDocuments(folder),
    diskRevision: revision(serialized),
  };
}

export function readProject(id: string, folder?: string): LoadedProject {
  const deck = readDeckFolder(deckFolder({ id, folder }), !folder);
  let model: string | undefined;
  let modelsByRuntime: LoadedProject["modelsByRuntime"];
  const session = readProjectSession(id, "default");
  try {
    const settings = JSON.parse(readFileSync(privateProjectPath(id, "settings.json"), "utf8")) as {
      model?: unknown; modelsByRuntime?: { api?: unknown; codex?: unknown };
    };
    if (typeof settings.model === "string" && settings.model.trim()) model = settings.model.trim();
    const { api, codex } = settings.modelsByRuntime ?? {};
    modelsByRuntime = {
      ...(typeof api === "string" && api && agentRuntime(api) === "api" ? { api } : {}),
      ...(typeof codex === "string" && agentRuntime(codex) === "codex" ? { codex } : {}),
    };
  } catch { /* projects can have no saved model */ }
  return { ...deck, id, folder, session, messages: session.messages, model, modelsByRuntime, codexThread: session.codexThread };
}

export function loadProject(id: string): LoadedProject | null {
  try {
    return readProject(id, loadProjectLocation(id)?.folder);
  } catch {
    return null;
  }
}
