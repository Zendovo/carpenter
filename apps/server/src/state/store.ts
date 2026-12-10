import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import {
  applyPatches, checkDeck, subschemaErrors,
  DEFAULT_LAYOUTS, DEFAULT_LAYOUT_ID, DEFAULT_THEME, deckLayouts, findLayout,
  layoutPlaceholderElements,
  slideImageSources, type ChatMessage, type Deck, type DeckBundle, type DeckFurniture, type Diagnostic, type Layout, type PatchOp, type Slide, type SlideDoc, type Theme,
} from "@carpenter/dialect";
import type { ProviderMessage } from "../agent/provider.js";
import type { AgentRuntime } from "@carpenter/dialect";
import { defaultAgentModel } from "../agent/provider.js";
import type { ProjectDocument } from "../documents/types.js";
import { documentCard } from "../documents/types.js";
import {
  deckFolder, loadProject, loadProjectLocation, projectDir, projectEntryExists, projectIds, projectsRoot, readDeckFolder, readDeckSummary, readDocumentBytes,
  readProject, saveAsset, saveDocument, saveDocumentIndex, saveProjectLocation,
  saveProjectSettings, writeDeckFile, type LoadedProject,
} from "./persist.js";
import { containsFolder, removeProjectEntry } from "./project-deletion.js";
import { forgetProjectPreview, invalidateProjectPreview, projectPreview } from "./project-previews.js";
import { readProjectDesign, saveProjectDesign } from "./deck-design.js";
import { chatView } from "./chats.js";
import { ProjectFileError, projectPath } from "./project-files.js";

export interface PatchEntry {
  seq: number;
  actor: "user" | "agent";
  scope: "slide" | "deck";
  kind?: "patch" | "undo" | "redo";
  slideId?: string;
  ops: PatchOp[];
  at: string;
}

export interface SessionState {
  chatId: string;
  history?: ChatMessage[];
  inFlight?: boolean;
  turnId?: string;
  completedRunId?: string;
  messages: ProviderMessage[];
  busy: boolean;
  /** Number of screenshot inspections used in the current run. */
  visualReviews?: number;
  codexThread?: { id: string; messageCount: number; toolSignature?: string };
}

/** Bytes stored server-side, addressed by the same deck-relative `src` used in slide JSON. */
export interface ProjectAsset {
  bytes: Uint8Array<ArrayBuffer>;
  mime: string;
  w?: number;
  h?: number;
}

export interface ProjectVisual {
  bytes: Uint8Array<ArrayBuffer>;
  mime: string;
  width: number;
  height: number;
}

export interface ProjectState {
  id: string;
  manifest: Deck;
  folder?: string;
  deleted?: boolean;
  diskRevision?: string;
  saveError?: string;
  unsavedDeck?: Deck;
  assets: Map<string, ProjectAsset>;
  documents: Map<string, ProjectDocument>;
  visuals: Map<string, ProjectVisual>;
  patchLog: PatchEntry[];
  undoStack: Deck[];
  redoStack: Deck[];
  /** Session bound to the current invocation. Selection lives in the chat index. */
  session: SessionState;
  chatSessions: Map<string, SessionState>;
  /** Selected agent model for this deck; persisted alongside the deck. */
  model: string;
  modelsByRuntime?: Partial<Record<AgentRuntime, string>>;
}

const projects = new Map<string, ProjectState>();

function seedDeck(title: string): Deck {
  const layout = DEFAULT_LAYOUTS.find((l) => l.id === "title") ?? DEFAULT_LAYOUTS[0]!;
  const slot = layout.slots.find((s) => s.id === "title") ?? layout.slots[0]!;
  const slide: Slide = {
    id: "s1",
    layout: layout.id,
    elements: [
      {
        id: "s1.title",
        type: "text",
        role: "title",
        slot: slot.id,
        box: { ...slot.box },
        ...(slot.style?.vAlign ? { vAlign: slot.style.vAlign } : {}),
        paragraphs: [
          {
            runs: [{ text: title, bold: true, size: 56, color: "dk1", font: "major" }],
            ...(slot.style?.align ? { align: slot.style.align } : {}),
          },
        ],
      },
    ],
  };
  return {
    version: 1,
    title,
    theme: DEFAULT_THEME,
    layouts: DEFAULT_LAYOUTS,
    slides: [slide],
  };
}

export function newDocumentId(p: ProjectState, name: string): string {
  const base =
    name
      .replace(/\.pdf$/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "document";
  let id = `doc-${base}`;
  for (let n = 2; p.documents.has(id) || projectEntryExists(p, `documents/${id}.pdf`); n++) id = `doc-${base}-${n}`;
  return id;
}

export function addDocument(p: ProjectState, doc: ProjectDocument): void {
  p.documents.set(doc.id, doc);
}

export function removeDocument(p: ProjectState, docId: string): boolean {
  return p.documents.delete(docId);
}

function projectState(
  id: string,
  manifest: Deck,
  assets = new Map<string, ProjectAsset>(),
  documents = new Map<string, ProjectDocument>(),
): ProjectState {
  const session: SessionState = { chatId: "default", messages: [], busy: false };
  return {
    id, manifest, assets, documents,
    visuals: new Map(),
    patchLog: [],
    undoStack: [],
    redoStack: [],
    session,
    chatSessions: new Map([[session.chatId, session]]),
    model: defaultAgentModel(),
  };
}

function remember(p: ProjectState): void {
  if (!p.folder) return;
  saveProjectLocation(p.id, {
    folder: p.folder,
    title: p.manifest.title ?? "Untitled deck",
    slides: p.manifest.slides.length,
    openedAt: Date.now(),
  });
}

function initializeProject(
  p: ProjectState,
  folder?: string,
  source?: ProjectState,
  useExistingFolder = false,
  designMarkdown?: string,
): ProjectState {
  if (folder) {
    if (existsSync(projectsRoot()) && containsFolder(realpathSync(projectsRoot()), folder)) {
      throw new ProjectFileError("Choose a folder outside Carpenter’s private project storage.");
    }
    if (useExistingFolder) {
      if (existsSync(projectPath(folder, "deck.json", true))) {
        throw new ProjectFileError("This folder already has a deck.json. Use Open project.", 409);
      }
    } else {
      try {
        mkdirSync(folder);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new ProjectFileError("Choose a name for a new project folder.", 409);
        }
        throw error;
      }
    }
    p.folder = folder;
  } else {
    mkdirSync(projectDir(p.id), { recursive: true });
  }
  try {
    for (const [src, asset] of p.assets) saveAsset(p, src, asset);
    if (source) {
      for (const doc of source.documents.values()) {
        const bytes = readDocumentBytes(source.id, doc.id, source.folder);
        if (!bytes) throw new ProjectFileError(`Could not copy attachment: ${doc.name}`, 422);
        saveDocument(p, doc, bytes);
      }
      if (p.documents.size) saveDocumentIndex(p);
    }
    if (designMarkdown !== undefined) saveProjectDesign(p, designMarkdown, null);
    saveProjectSettings(p);
    remember(p);
    writeDeckFile(p, p.manifest);
  } catch (error) {
    if (folder && !useExistingFolder) rmSync(folder, { recursive: true, force: true });
    rmSync(projectDir(p.id), { recursive: true, force: true });
    throw error;
  }
  projects.set(p.id, p);
  return p;
}

export function createProject(title = "Untitled deck", folder?: string, useExistingFolder = false): ProjectState {
  return initializeProject(projectState(randomUUID(), seedDeck(title)), folder, undefined, useExistingFolder);
}

export function adoptProject(
  manifest: Deck, assets: Map<string, ProjectAsset>, folder?: string, designMarkdown?: string,
): ProjectState {
  return initializeProject(projectState(randomUUID(), manifest, assets), folder, undefined, false, designMarkdown);
}

export function importProjectFolder(source: string, destination: string): ProjectState {
  const loaded = readDeckFolder(source, true);
  const project = projectState(randomUUID(), loaded.manifest, loaded.assets, loaded.documents);
  project.folder = source;
  return copyProject(project, destination);
}

export function copyProject(source: ProjectState, folder: string): ProjectState {
  if (source.session.busy) throw new ProjectFileError("Wait for the agent before copying this project.", 409);
  const manifest = source.unsavedDeck ?? source.manifest;
  for (const slide of manifest.slides as Slide[]) {
    for (const src of slideImageSources(slide)) {
      if (!src.startsWith("data:") && !source.assets.has(src)) {
        throw new ProjectFileError(`Could not copy missing image: ${src}`, 422);
      }
    }
  }
  const copy = projectState(randomUUID(), manifest, new Map(source.assets), new Map(source.documents));
  copy.model = source.model;
  copy.modelsByRuntime = source.modelsByRuntime;
  const design = readProjectDesign(source);
  return initializeProject(copy, folder, source, false, design.revision === null ? undefined : design.markdown);
}

function restoreProject(loaded: LoadedProject): ProjectState {
  const p = projectState(loaded.id, loaded.manifest, loaded.assets, loaded.documents);
  p.folder = loaded.folder;
  p.diskRevision = loaded.diskRevision;
  Object.assign(p.session, loaded.session);
  p.model = loaded.model ?? p.model;
  p.modelsByRuntime = loaded.modelsByRuntime;
  const previous = projects.get(p.id);
  if (previous) previous.deleted = true;
  projects.set(p.id, p);
  return p;
}

export function getProject(id: string): ProjectState | undefined {
  const active = projects.get(id);
  if (active) return active;
  const loaded = loadProject(id);
  if (loaded) return restoreProject(loaded);
}

function hasDeck(folder: string): boolean {
  try {
    return existsSync(projectPath(folder, "deck.json"));
  } catch {
    return false;
  }
}

export function openProjectFolder(folder: string, relocateId?: string): ProjectState {
  const entries = projectIds();
  if (existsSync(projectsRoot())) {
    const root = realpathSync(projectsRoot());
    if (containsFolder(root, folder)) {
      const managed = entries.find((id) => folder === join(root, id) && !loadProjectLocation(id));
      if (managed && !relocateId) return openRecentProject(managed);
      throw new ProjectFileError("Choose a folder outside Carpenter’s private project storage.");
    }
  }
  const registered = entries.find((id) => loadProjectLocation(id)?.folder === folder);
  if (relocateId && registered && registered !== relocateId) {
    throw new ProjectFileError("That folder is already registered as another project.", 409);
  }
  if (relocateId) {
    const previous = loadProjectLocation(relocateId);
    if (!previous || (previous.folder !== folder && hasDeck(previous.folder))) {
      throw new ProjectFileError("Only a missing project can be relocated.", 409);
    }
  }
  const id = relocateId ?? registered ?? randomUUID();
  const current = projects.get(id);
  if (current?.session.busy && current.folder !== folder) {
    throw new ProjectFileError("Wait for the agent before relocating this project.", 409);
  }
  if (!hasDeck(folder)) throw new ProjectFileError("The project folder or deck.json could not be found.", 404);
  if (current?.session.busy || (current?.saveError && current.folder === folder)) return current;
  const loaded = readProject(id, folder);
  if (current?.folder === folder && current.diskRevision === loaded.diskRevision) {
    // A file used by the deck can change independently of deck.json.
    for (const slide of loaded.manifest.slides as Slide[]) {
      for (const src of slideImageSources(slide)) current.assets.delete(src);
    }
    for (const [src, asset] of loaded.assets) current.assets.set(src, asset);
    current.documents = loaded.documents;
    remember(current);
    return current;
  }
  saveProjectLocation(id, {
    folder,
    title: loaded.manifest.title ?? "Untitled deck",
    slides: loaded.manifest.slides.length,
    openedAt: Date.now(),
  });
  return restoreProject(loaded);
}

export function reloadProject(p: ProjectState): ProjectState {
  if (p.session.busy) throw new ProjectFileError("Wait for the agent before reloading.", 409);
  return restoreProject(readProject(p.id, p.folder));
}

export function openRecentProject(id: string): ProjectState {
  const location = loadProjectLocation(id);
  if (location) return openProjectFolder(location.folder);
  const p = getProject(id);
  if (!p) throw new ProjectFileError("The project could not be found.", 404);
  return p;
}

export function deleteProject(id: string, managed: boolean): void {
  const p = projects.get(id);
  if (p?.session.busy) throw new ProjectFileError("Wait for the agent before deleting this project.", 409);
  removeProjectEntry(id, managed);
  if (p) p.deleted = true;
  projects.delete(id);
  forgetProjectPreview(id);
}

export function listProjects() {
  return projectIds().flatMap((id) => {
    const location = loadProjectLocation(id);
    const folder = location?.folder ?? deckFolder({ id });
    const summary = readDeckSummary(folder);
    if (!summary && !location) return [];
    const missing = !summary;
    return [{
      id, folder, managed: !location, missing,
      title: summary?.title ?? location?.title ?? "Untitled deck",
      slides: summary?.slides ?? location?.slides ?? 0,
      openedAt: location?.openedAt ?? 0,
      ...projectPreview(id, missing),
    }];
  }).sort((a, b) => b.openedAt - a.openedAt || a.title.localeCompare(b.title));
}

export function projectPayload(p: ProjectState, includeChat = true) {
  return {
    id: p.id,
    title: p.manifest.title ?? "Untitled deck",
    folder: p.folder ?? projectDir(p.id),
    managed: !p.folder,
    saveError: p.saveError ?? null,
    manifest: p.manifest,
    slideDocs: slideDocsOf(p),
    assets: [...p.assets.keys()],
    documents: [...p.documents.values()].map(documentCard),
    patchCount: p.patchLog.length,
    canUndo: p.undoStack.length > 0,
    canRedo: p.redoStack.length > 0,
    model: p.model,
    ...(includeChat && { chat: chatView(p) }),
  };
}

export const bundleOf = (manifest: Deck): DeckBundle => ({
  manifest,
  slideDocs: (manifest.slides as Slide[]).map((doc) => ({ doc }) as SlideDoc),
});

export function slideDocsOf(p: ProjectState): SlideDoc[] {
  return bundleOf(p.manifest).slideDocs;
}

export function resolveSlide(p: ProjectState, ref: number | string): { index: number; slide: Slide } | null {
  const slides = p.manifest.slides as Slide[];
  if (typeof ref === "number") {
    const s = slides[ref - 1];
    return s ? { index: ref - 1, slide: s } : null;
  }
  const index = slides.findIndex((s) => s.id === ref);
  return index >= 0 ? { index, slide: slides[index]! } : null;
}

function persistEdit(p: ProjectState, candidate: Deck): Diagnostic | undefined {
  try {
    if (p.saveError) throw new ProjectFileError(p.saveError, 409);
    const before = p.diskRevision;
    writeDeckFile(p, candidate);
    if (p.diskRevision !== before) invalidateProjectPreview(p.id);
  } catch (error) {
    p.unsavedDeck ??= candidate;
    p.saveError ??= error instanceof ProjectFileError ? error.message : "Could not save deck.json. Check the project folder and permissions.";
    return { level: "error", code: "PROJECT_SAVE_FAILED", target: "deck.json", message: p.saveError, fixes: [] };
  }
}

function commit(
  p: ProjectState,
  candidate: Deck,
  meta: { actor: "user" | "agent"; scope: "slide" | "deck"; slideId?: string; ops: PatchOp[] },
): { ok: boolean; diags: Diagnostic[] } {
  const diags = checkDeck(bundleOf(candidate), {
    assetExists: (src) => src.startsWith("data:") || p.assets.has(src),
  });
  if (diags.some((d) => d.level === "error")) return { ok: false, diags };
  const saveError = persistEdit(p, candidate);
  if (saveError) return { ok: false, diags: [saveError] };
  p.undoStack.push(structuredClone(p.manifest));
  if (p.undoStack.length > 50) p.undoStack.shift();
  p.redoStack = [];
  p.manifest = candidate;
  p.patchLog.push({ seq: p.patchLog.length + 1, at: new Date().toISOString(), kind: "patch", ...meta });
  return { ok: true, diags };
}

const badRef = (ref: unknown): Diagnostic => ({
  level: "error", code: "BAD_REF", target: String(ref), message: `slide not found: ${String(ref)}`, fixes: [],
});

/** THE gate: apply JSON Patch ops to a slide; checker (stages 1+2) runs on the candidate; errors reject. */
export function tryApplyPatch(
  p: ProjectState, slideId: string, ops: PatchOp[], actor: "user" | "agent",
): { ok: boolean; diags: Diagnostic[] } {
  const target = resolveSlide(p, slideId);
  if (!target) return { ok: false, diags: [badRef(slideId)] };
  const candidate = structuredClone(p.manifest);
  const candSlides = candidate.slides as Slide[];
  try {
    candSlides[target.index] = applyPatches(candSlides[target.index]!, ops) as Slide;
  } catch (e) {
    return {
      ok: false,
      diags: [{ level: "error", code: "BAD_PATCH", target: slideId, message: e instanceof Error ? e.message : String(e), fixes: [] }],
    };
  }
  return commit(p, candidate, { actor, scope: "slide", slideId: target.slide.id, ops });
}

export function tryAddSlide(p: ProjectState, slide: Slide, actor: "user" | "agent"): { ok: boolean; diags: Diagnostic[] } {
  if ((p.manifest.slides as Slide[]).some((s) => s.id === slide.id)) {
    return {
      ok: false,
      diags: [{ level: "error", code: "ID_DUP", target: slide.id, message: `slide id '${slide.id}' already exists`, fixes: [] }],
    };
  }
  const errs = subschemaErrors("slide", slide);
  if (errs.length) {
    return {
      ok: false,
      diags: errs.map((m) => ({ level: "error" as const, code: "SCHEMA", target: slide.id ?? "/", message: m, fixes: [] })),
    };
  }
  const candidate = structuredClone(p.manifest);
  (candidate.slides as Slide[]).push(structuredClone(slide));
  return commit(p, candidate, { actor, scope: "deck", ops: [{ op: "add", path: "/slides/-", value: slide }] });
}

export function tryDeleteSlide(p: ProjectState, ref: number | string, actor: "user" | "agent"): { ok: boolean; diags: Diagnostic[] } {
  if ((p.manifest.slides as Slide[]).length <= 1) {
    return {
      ok: false,
      diags: [{ level: "error", code: "BAD_STATE", target: "deck", message: "a deck needs at least one slide", fixes: [] }],
    };
  }
  const target = resolveSlide(p, ref);
  if (!target) return { ok: false, diags: [badRef(ref)] };
  const candidate = structuredClone(p.manifest);
  (candidate.slides as Slide[]).splice(target.index, 1);
  return commit(p, candidate, { actor, scope: "deck", ops: [{ op: "remove", path: `/slides/${target.index}` }] });
}

export function tryReorderSlides(p: ProjectState, ids: string[], actor: "user" | "agent"): { ok: boolean; diags: Diagnostic[] } {
  const slides = p.manifest.slides as Slide[];
  const currentIds = new Set(slides.map((s) => s.id));
  const sameSet = ids.length === slides.length && ids.every((id) => currentIds.has(id)) && new Set(ids).size === ids.length;
  if (!sameSet) {
    return {
      ok: false,
      diags: [{ level: "error", code: "BAD_REF", target: "order", message: "order must list every slide id exactly once", fixes: [] }],
    };
  }
  const candidate = structuredClone(p.manifest);
  candidate.slides = ids.map((id) => structuredClone(slides.find((s) => s.id === id)!));
  return commit(p, candidate, { actor, scope: "deck", ops: [{ op: "replace", path: "/slides", value: ids }] });
}

export function trySetBg(
  p: ProjectState, ref: number | string, bg: unknown, actor: "user" | "agent",
): { ok: boolean; diags: Diagnostic[]; ops: PatchOp[] } {
  const errs = subschemaErrors("background", bg);
  if (errs.length) {
    return {
      ok: false,
      diags: errs.map((m) => ({ level: "error" as const, code: "SCHEMA", target: "bg", message: m, fixes: [] })),
      ops: [],
    };
  }
  const target = resolveSlide(p, ref);
  if (!target) return { ok: false, diags: [badRef(ref)], ops: [] };
  const ops: PatchOp[] = [{ op: target.slide.bg ? "replace" : "add", path: "/bg", value: bg }];
  const r = tryApplyPatch(p, target.slide.id, ops, actor);
  return { ...r, ops };
}

/** A new slide from a layout (default: title-body), with empty editable placeholders. */
export function newSlide(p: ProjectState, title?: string, layoutId?: string): Slide {
  const used = new Set((p.manifest.slides as Slide[]).map((s) => s.id));
  let n = (p.manifest.slides as Slide[]).length + 1;
  while (used.has(`s${n}`)) n++;
  const id = `s${n}`;

  const layouts = deckLayouts(p.manifest);
  const layout: Layout | undefined =
    findLayout(p.manifest, layoutId) ??
    findLayout(p.manifest, DEFAULT_LAYOUT_ID) ??
    layouts[0];

  if (!layout) {
    return {
      id,
      elements: [
        {
          id: `${id}.title`,
          type: "text",
          role: "title",
          box: { x: 60, y: 120, w: 1160, h: 120 },
          paragraphs: [{ runs: [{ text: title ?? "New slide", bold: true, size: 44 }] }],
        },
      ],
    };
  }

  const elements = layoutPlaceholderElements(layout, id);
  if (title) {
    const titleSlot = layout.slots.find(
      (s) => s.placeholder === "title" || s.placeholder === "ctrTitle",
    );
    const el = titleSlot ? elements.find((e) => e.slot === titleSlot.id) : undefined;
    if (el && titleSlot) {
      const st = titleSlot.style;
      el.paragraphs = [
        {
          runs: [
            {
              text: title,
              ...(st?.bold ? { bold: true } : {}),
              ...(st?.size ? { size: st.size } : {}),
              ...(st?.color ? { color: st.color } : {}),
              ...(st?.font ? { font: st.font } : {}),
            },
          ],
          ...(st?.align ? { align: st.align } : {}),
        },
      ];
    }
  }

  return { id, layout: layout.id, elements };
}

export function trySetTheme(
  p: ProjectState, theme: unknown, actor: "user" | "agent" = "user",
): { ok: boolean; diags: Diagnostic[] } {
  const errs = subschemaErrors("theme", theme);
  if (errs.length) {
    return {
      ok: false,
      diags: errs.map((m) => ({
        level: "error" as const,
        code: "SCHEMA",
        target: "/theme",
        message: m,
        fixes: [],
      })),
    };
  }
  const candidate = structuredClone(p.manifest);
  candidate.theme = theme as Theme;
  return commit(p, candidate, {
    actor,
    scope: "deck",
    ops: [{ op: "add", path: "/theme", value: theme }],
  });
}

export function tryRenameDeck(
  p: ProjectState,
  title: string,
  actor: "user" | "agent" = "user",
): { ok: boolean; diags: Diagnostic[] } {
  const clean = title.trim().replace(/\s+/g, " ");
  if (!clean || clean.length > 200) {
    return {
      ok: false,
      diags: [{
        level: "error",
        code: "BAD_TITLE",
        target: "/title",
        message: "deck title must be 1–200 characters",
        fixes: [],
      }],
    };
  }
  if (clean === p.manifest.title) return { ok: true, diags: [] };
  const candidate = structuredClone(p.manifest);
  candidate.title = clean;
  return commit(p, candidate, {
    actor,
    scope: "deck",
    ops: [{ op: p.manifest.title ? "replace" : "add", path: "/title", value: clean }],
  });
}

export function trySetFurniture(
  p: ProjectState,
  furniture: DeckFurniture | undefined,
  actor: "user" | "agent" = "user",
): { ok: boolean; diags: Diagnostic[] } {
  const candidate = structuredClone(p.manifest);
  if (furniture === undefined) delete candidate.furniture;
  else candidate.furniture = furniture;
  return commit(p, candidate, {
    actor,
    scope: "deck",
    ops: furniture === undefined
      ? [{ op: "remove", path: "/furniture" }]
      : [{ op: "add", path: "/furniture", value: furniture }],
  });
}

const historyEmpty = (what: string): Diagnostic => ({
  level: "error", code: "HISTORY_EMPTY", target: what, message: `nothing to ${what}`, fixes: [],
});

/** Snapshot-based undo: every commit pushes the previous manifest. */
export function tryUndo(p: ProjectState): { ok: boolean; diags: Diagnostic[] } {
  const prev = p.undoStack.at(-1);
  if (!prev) return { ok: false, diags: [historyEmpty("undo")] };
  const saveError = persistEdit(p, prev);
  if (saveError) return { ok: false, diags: [saveError] };
  p.undoStack.pop();
  p.redoStack.push(structuredClone(p.manifest));
  p.manifest = prev;
  p.patchLog.push({
    seq: p.patchLog.length + 1, actor: "user", scope: "deck", kind: "undo", ops: [],
    at: new Date().toISOString(),
  });
  return { ok: true, diags: [] };
}

export function tryRedo(p: ProjectState): { ok: boolean; diags: Diagnostic[] } {
  const next = p.redoStack.at(-1);
  if (!next) return { ok: false, diags: [historyEmpty("redo")] };
  const saveError = persistEdit(p, next);
  if (saveError) return { ok: false, diags: [saveError] };
  p.redoStack.pop();
  p.undoStack.push(structuredClone(p.manifest));
  p.manifest = next;
  p.patchLog.push({
    seq: p.patchLog.length + 1, actor: "user", scope: "deck", kind: "redo", ops: [],
    at: new Date().toISOString(),
  });
  return { ok: true, diags: [] };
}
