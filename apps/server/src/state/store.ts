import { randomUUID } from "node:crypto";
import {
  applyPatches, checkDeck, subschemaErrors,
  DEFAULT_LAYOUTS, DEFAULT_LAYOUT_ID, DEFAULT_THEME, deckLayouts, findLayout,
  layoutPlaceholderElements,
  type AgentRuntime, type Deck, type DeckBundle, type DeckFurniture, type Diagnostic, type Layout, type PatchOp, type Slide, type SlideDoc, type Theme,
} from "@carpenter/dialect";
import type { ProviderMessage } from "../agent/provider.js";
import { defaultAgentModel } from "../agent/provider.js";
import type { ProjectDocument } from "../documents/types.js";
import { documentCard } from "../documents/types.js";
import { loadAllProjects, saveAsset, saveProject } from "./persist.js";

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
  messages: ProviderMessage[];
  busy: boolean;
  /** Number of screenshot inspections used in the current run. */
  visualReviews?: number;
  codexThread?: { id: string; messageCount: number };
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
  assets: Map<string, ProjectAsset>;
  documents: Map<string, ProjectDocument>;
  visuals: Map<string, ProjectVisual>;
  patchLog: PatchEntry[];
  undoStack: Deck[];
  redoStack: Deck[];
  session: SessionState;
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
  for (let n = 2; p.documents.has(id); n++) id = `doc-${base}-${n}`;
  return id;
}

export function addDocument(p: ProjectState, doc: ProjectDocument): void {
  p.documents.set(doc.id, doc);
}

export function removeDocument(p: ProjectState, docId: string): boolean {
  return p.documents.delete(docId);
}

export function createProject(title = "Untitled deck"): ProjectState {
  const p: ProjectState = {
    id: randomUUID(),
    manifest: seedDeck(title),
    assets: new Map(),
    documents: new Map(),
    visuals: new Map(),
    patchLog: [],
    undoStack: [],
    redoStack: [],
    session: { messages: [], busy: false },
    model: defaultAgentModel(),
  };
  projects.set(p.id, p);
  saveProject(p);
  return p;
}

/** Adopt an imported deck (new id), persisting it and its assets. */
export function adoptProject(manifest: Deck, assets: Map<string, ProjectAsset>): ProjectState {
  const p: ProjectState = {
    id: randomUUID(),
    manifest,
    assets,
    documents: new Map(),
    visuals: new Map(),
    patchLog: [],
    undoStack: [],
    redoStack: [],
    session: { messages: [], busy: false },
    model: defaultAgentModel(),
  };
  projects.set(p.id, p);
  saveProject(p);
  for (const [src, asset] of assets) saveAsset(p, src, asset);
  return p;
}

// Projects survive restarts: the disk store is the source of truth.
for (const loaded of loadAllProjects()) {
  projects.set(loaded.id, {
    id: loaded.id,
    manifest: loaded.manifest,
    assets: loaded.assets,
    documents: loaded.documents,
    visuals: new Map(),
    patchLog: [],
    undoStack: [],
    redoStack: [],
    session: { messages: loaded.messages, codexThread: loaded.codexThread, busy: false },
    model: loaded.model ?? defaultAgentModel(),
    modelsByRuntime: loaded.modelsByRuntime,
  });
}

export const getProject = (id: string): ProjectState | undefined => projects.get(id);

export const listProjects = () =>
  [...projects.values()].map((p) => ({ id: p.id, title: p.manifest.title, slides: p.manifest.slides.length }));

export function projectPayload(p: ProjectState) {
  return {
    id: p.id,
    title: p.manifest.title,
    manifest: p.manifest,
    slideDocs: slideDocsOf(p),
    assets: [...p.assets.keys()],
    documents: [...p.documents.values()].map(documentCard),
    patchCount: p.patchLog.length,
    canUndo: p.undoStack.length > 0,
    canRedo: p.redoStack.length > 0,
    model: p.model,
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

function commit(
  p: ProjectState,
  candidate: Deck,
  meta: { actor: "user" | "agent"; scope: "slide" | "deck"; slideId?: string; ops: PatchOp[] },
): { ok: boolean; diags: Diagnostic[] } {
  const diags = checkDeck(bundleOf(candidate), {
    assetExists: (src) => src.startsWith("data:") || p.assets.has(src),
  });
  if (diags.some((d) => d.level === "error")) return { ok: false, diags };
  p.undoStack.push(structuredClone(p.manifest));
  if (p.undoStack.length > 50) p.undoStack.shift();
  p.redoStack = [];
  p.manifest = candidate;
  p.patchLog.push({ seq: p.patchLog.length + 1, at: new Date().toISOString(), kind: "patch", ...meta });
  saveProject(p);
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

export function trySetTheme(p: ProjectState, theme: unknown): { ok: boolean; diags: Diagnostic[] } {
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
    actor: "user",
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
  const prev = p.undoStack.pop();
  if (!prev) return { ok: false, diags: [historyEmpty("undo")] };
  p.redoStack.push(structuredClone(p.manifest));
  p.manifest = prev;
  p.patchLog.push({
    seq: p.patchLog.length + 1, actor: "user", scope: "deck", kind: "undo", ops: [],
    at: new Date().toISOString(),
  });
  saveProject(p);
  return { ok: true, diags: [] };
}

export function tryRedo(p: ProjectState): { ok: boolean; diags: Diagnostic[] } {
  const next = p.redoStack.pop();
  if (!next) return { ok: false, diags: [historyEmpty("redo")] };
  p.undoStack.push(structuredClone(p.manifest));
  p.manifest = next;
  p.patchLog.push({
    seq: p.patchLog.length + 1, actor: "user", scope: "deck", kind: "redo", ops: [],
    at: new Date().toISOString(),
  });
  saveProject(p);
  return { ok: true, diags: [] };
}
