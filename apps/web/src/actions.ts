import {
  THEME_PRESETS,
  isConnectorShape,
  walkElements,
  type Box,
  type ChartElement,
  type ChartSpec,
  type DeckFurniture,
  type Diagnostic,
  type FurniturePart,
  type Paragraph,
  type PatchOp,
  type Point,
  type ShapeElement,
  type ShapeKind,
  type Slide,
  type Theme,
  type Transition,
} from "@carpenter/dialect";
import {
  addSlideRequest,
  deleteSlideRequest,
  exportDeck,
  importDeckRequest,
  importPptxRequest,
  patchSlide,
  redoRequest,
  renameProjectRequest,
  reorderSlidesRequest,
  setFurnitureRequest,
  setThemeRequest,
  undoRequest,
  uploadAsset,
  uploadDocument,
  type ProjectPayload,
} from "./api.js";
import { useStore } from "./state/store.js";

const MAX_W = 560;
const MAX_H = 420;

function slug(name: string): string {
  return (
    name
      .replace(/\.[^.]*$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "image"
  );
}

function uniqueId(slides: Slide[], base: string): string {
  const used = new Set(slides.flatMap((s) => Array.from(walkElements(s.elements), (e) => e.id)));
  let id = `img-${base}`;
  for (let n = 2; used.has(id); n++) id = `img-${base}-${n}`;
  return id;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function report(e: unknown): void {
  useStore.getState().addChat({
    kind: "system",
    text: `error: ${e instanceof Error ? e.message : String(e)}`,
  });
}

function rejection(r: { diagnostics: Diagnostic[] }): Error {
  const errors = r.diagnostics.filter((d) => d.level === "error");
  return new Error(errors.map((d) => `${d.code}: ${d.message}`).join("; ") || "checker rejected the change");
}

/** Re-sync from the server and schedule a fresh stage-3 measurement. */
async function refresh(): Promise<void> {
  const st = useStore.getState();
  await st.refetch();
  useStore.getState().bumpMeasure();
}

/**
 * Upload an image, then add it to the active slide through the same patch
 * pipeline (and the same checker gate) the agent uses. `at` is the drop point
 * in stage coordinates; without it the image is centred on the canvas.
 */
export async function addImage(file: File, at?: { x: number; y: number }): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const doc = st.slideDocs[st.activeSlide]?.doc;
  if (!doc) return;

  try {
    const asset = await uploadAsset(st.projectId, file);
    const iw = asset.w ?? 800;
    const ih = asset.h ?? 600;
    const s = Math.min(MAX_W / iw, MAX_H / ih);
    const w = Math.round(iw * s);
    const h = Math.round(ih * s);
    const x = Math.round(clamp(at ? at.x - w / 2 : (1280 - w) / 2, 0, 1280 - w));
    const y = Math.round(clamp(at ? at.y - h / 2 : (720 - h) / 2, 0, 720 - h));

    const slides = useStore.getState().slideDocs.map((sd) => sd.doc);
    const el = {
      id: uniqueId(slides, slug(file.name)),
      type: "image" as const,
      role: "image",
      box: { x, y, w, h },
      src: asset.src,
      fit: "contain" as const,
      alt: file.name,
    };

    const r = await patchSlide(st.projectId, doc.id, [{ op: "add", path: "/elements/-", value: el }]);
    if (!r.applied) throw rejection(r);
    await refresh();
    useStore.getState().select(el.id);
  } catch (e) {
    report(e);
  }
}

/**
 * Upload a PDF as source material. It is extracted and indexed server-side;
 * the agent sees a compact document card and uses document tools to read it.
 */
export async function attachDocument(file: File): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  try {
    const doc = await uploadDocument(st.projectId, file);
    const warning = doc.warnings.length ? ` Warning: ${doc.warnings[0]}` : "";
    useStore.getState().addChat({
      kind: "system",
      text:
        `Attached PDF "${doc.title}" — ${doc.pages} pages, ${doc.chars.toLocaleString()} characters` +
        `${doc.sections.length ? `, ${doc.sections.length} sections` : ""}` +
        `${doc.tables ? `, ${doc.tables} table(s)` : ""}. ` +
        `Ask me to build a deck from it, or to summarize a section.${warning}`,
    });
  } catch (e) {
    report(e);
  }
}

/** Insert a native chart element, centred on the active slide. */
export async function addChart(chart: ChartSpec): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const doc = st.slideDocs[st.activeSlide]?.doc;
  if (!doc) return;

  const used = new Set(st.slideDocs.flatMap((sd) => Array.from(walkElements(sd.doc.elements), (e) => e.id)));
  let n = 1;
  while (used.has(`chart-${n}`)) n++;
  const el: ChartElement = {
    id: `chart-${n}`,
    type: "chart",
    role: "chart",
    box: { x: 160, y: 150, w: 960, h: 460 },
    chart,
    alt: chart.title ?? `${chart.kind} chart`,
  };

  try {
    const r = await patchSlide(st.projectId, doc.id, [{ op: "add", path: "/elements/-", value: el }]);
    if (!r.applied) throw rejection(r);
    await refresh();
    useStore.getState().select(el.id);
  } catch (e) {
    report(e);
  }
}

const FILLED_SHAPES = new Set<ShapeKind>(["rect", "roundRect", "ellipse", "triangle", "diamond", "hexagon", "star5"]);
const LINE_KINDS = new Set<ShapeKind>(["line", "arrow", "elbow", "curve", "polyline", "scribble"]);

/**
 * Insert a shape/line. Filled shapes are placed at a sensible default box;
 * line-like tools normally arrive with a box from the draw gesture.
 */
export async function addShape(
  kind: ShapeKind,
  opts: { box?: Box; points?: Point[]; flipH?: boolean; flipV?: boolean } = {},
): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const doc = st.slideDocs[st.activeSlide]?.doc;
  if (!doc) return;

  const used = new Set(st.slideDocs.flatMap((sd) => Array.from(walkElements(sd.doc.elements), (e) => e.id)));
  let n = 1;
  while (used.has(`shape-${n}`)) n++;

  const defaultBox: Box =
    kind === "line" || kind === "arrow"
      ? { x: 440, y: 360, w: 400, h: 0 }
      : kind === "elbow" || kind === "curve"
        ? { x: 440, y: 250, w: 400, h: 220 }
        : kind === "polyline" || kind === "scribble"
          ? { x: 440, y: 250, w: 400, h: 220 }
          : { x: 440, y: 240, w: 400, h: 240 };
  let box = opts.box ?? defaultBox;
  if (opts.box && !isConnectorShape(kind)) {
    const x = Math.round(clamp(box.x, 0, 1279));
    const y = Math.round(clamp(box.y, 0, 719));
    box = {
      x,
      y,
      w: Math.round(clamp(box.w, 1, 1280 - x)),
      h: Math.round(clamp(box.h, 1, 720 - y)),
    };
  }

  const points = opts.points ??
    (kind === "polyline"
      ? [{ x: 0, y: 0.8 }, { x: 0.33, y: 0.2 }, { x: 0.66, y: 0.7 }, { x: 1, y: 0 }]
      : kind === "scribble"
        ? [
            { x: 0, y: 0.6 }, { x: 0.12, y: 0.3 }, { x: 0.25, y: 0.7 }, { x: 0.38, y: 0.25 },
            { x: 0.5, y: 0.65 }, { x: 0.62, y: 0.2 }, { x: 0.75, y: 0.7 }, { x: 0.88, y: 0.35 },
            { x: 1, y: 0.55 },
          ]
        : undefined);

  const el: ShapeElement = {
    id: `shape-${n}`,
    type: "shape",
    role: LINE_KINDS.has(kind) ? "line" : "shape",
    box,
    shape: kind,
    fill: FILLED_SHAPES.has(kind) ? "accent1" : "none",
    stroke: { color: "dk1", width: FILLED_SHAPES.has(kind) ? 2 : 3, dash: "solid" },
    ...(kind === "arrow" ? { arrow: "end" as const } : {}),
    ...(opts.flipH ? { flipH: true } : {}),
    ...(opts.flipV ? { flipV: true } : {}),
    ...(points ? { points } : {}),
    alt: kind,
  };

  try {
    const r = await patchSlide(st.projectId, doc.id, [{ op: "add", path: "/elements/-", value: el }]);
    if (!r.applied) throw rejection(r);
    await refresh();
    useStore.getState().select(el.id);
  } catch (e) {
    report(e);
  }
}

/** Set or clear the active slide's speaker notes. */
export async function setSpeakerNotes(text: string): Promise<boolean> {
  const st = useStore.getState();
  if (!st.projectId) return false;
  const doc = st.slideDocs[st.activeSlide]?.doc;
  if (!doc) return false;
  const notes = text.trim().slice(0, 10000);
  const ops: PatchOp[] = notes
    ? [{ op: doc.notes ? "replace" : "add", path: "/notes", value: notes }]
    : doc.notes
      ? [{ op: "remove", path: "/notes" }]
      : [];
  if (ops.length === 0) return true;
  try {
    const r = await patchSlide(st.projectId, doc.id, ops);
    if (!r.applied) throw rejection(r);
    useStore.getState().applySlidePatch(doc.id, ops);
    return true;
  } catch (e) {
    report(e);
    return false;
  }
}

/** Set (or clear) the current slide's transition. */
export async function setTransition(transition: Transition | null): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const doc = st.slideDocs[st.activeSlide]?.doc;
  if (!doc) return;
  const value = transition && transition.type !== "none" ? transition : null;
  if (!value && !doc.transition) return;
  const ops: PatchOp[] = value
    ? [{ op: doc.transition ? "replace" : "add", path: "/transition", value }]
    : [{ op: "remove", path: "/transition" }];
  try {
    const r = await patchSlide(st.projectId, doc.id, ops);
    if (!r.applied) throw rejection(r);
    await refresh();
  } catch (e) {
    report(e);
  }
}

/** Promote an existing image element to the slide background (cover-fit). */
export async function setBackground(src: string): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const doc = st.slideDocs[st.activeSlide]?.doc;
  if (!doc) return;
  try {
    const r = await patchSlide(st.projectId, doc.id, [
      { op: doc.bg ? "replace" : "add", path: "/bg", value: { image: src, fit: "cover" } },
    ]);
    if (!r.applied) throw rejection(r);
    await refresh();
  } catch (e) {
    report(e);
  }
}

/** Export the deck and trigger the browser download. */
export async function downloadDeck(): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  try {
    const name = await exportDeck(st.projectId, st.manifest?.title ?? "deck");
    st.addChat({ kind: "system", text: `exported ${name}` });
  } catch (e) {
    report(e);
  }
}

/** Commit a direct-manipulation geometry change (move/resize) as one patch. */
export async function moveBox(slideId: string, idx: number, box: Box): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const ops: PatchOp[] = (["x", "y", "w", "h"] as const).map((k) => ({
    op: "replace",
    path: `/elements/${idx}/box/${k}`,
    value: box[k],
  }));
  try {
    const r = await patchSlide(st.projectId, slideId, ops);
    if (!r.applied) throw rejection(r);
  } catch (e) {
    report(e);
  }
  await refresh();
}

/** Commit in-place text editing, preserving each paragraph's non-run styling. */
export async function replaceParagraphs(
  slideId: string,
  idx: number,
  paragraphs: Paragraph[],
): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  try {
    const r = await patchSlide(st.projectId, slideId, [
      { op: "replace", path: `/elements/${idx}/paragraphs`, value: paragraphs },
    ]);
    if (!r.applied) throw rejection(r);
  } catch (e) {
    report(e);
  }
  await refresh();
}

/** Apply a family to every run in the selected text element. */
export async function setTextFont(font: string | undefined): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId || !st.selectedId) return;
  const doc = st.slideDocs[st.activeSlide]?.doc;
  if (!doc) return;
  const idx = doc.elements.findIndex((el) => el.id === st.selectedId);
  const el = idx >= 0 ? doc.elements[idx] : undefined;
  if (!el || el.type !== "text") return;

  const paragraphs = el.paragraphs.map((p) => ({
    ...p,
    runs: p.runs.map((r) => {
      if (font === undefined) {
        const rest = { ...r };
        delete rest.font;
        return rest;
      }
      return { ...r, font };
    }),
  }));

  try {
    const r = await patchSlide(st.projectId, doc.id, [
      { op: "replace", path: `/elements/${idx}/paragraphs`, value: paragraphs },
    ]);
    if (!r.applied) throw rejection(r);
  } catch (e) {
    report(e);
  }
  await refresh();
}

/** Apply the JSON Patch repairs attached to diagnostics (the checker's own fixes). */
export async function applyFixes(diags: Diagnostic[]): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const bySlide = new Map<string, PatchOp[]>();
  for (const d of diags) {
    if (d.slide === undefined || d.fixes.length === 0) continue;
    const doc = st.slideDocs[d.slide]?.doc;
    if (!doc) continue;
    bySlide.set(doc.id, [...(bySlide.get(doc.id) ?? []), ...d.fixes]);
  }
  if (bySlide.size === 0) return;

  try {
    for (const [slideId, ops] of bySlide) {
      const r = await patchSlide(st.projectId, slideId, ops);
      if (!r.applied) throw rejection(r);
    }
  } catch (e) {
    report(e);
  }
  await refresh();
}

export async function undoDeck(): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId || !st.canUndo) return;
  try {
    const r = await undoRequest(st.projectId);
    if (!r.applied) throw rejection(r);
  } catch (e) {
    report(e);
  }
  await refresh();
}

export async function redoDeck(): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId || !st.canRedo) return;
  try {
    const r = await redoRequest(st.projectId);
    if (!r.applied) throw rejection(r);
  } catch (e) {
    report(e);
  }
  await refresh();
}

export async function addSlide(layout?: string): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  try {
    const r = await addSlideRequest(st.projectId, layout);
    if (!r.applied) throw rejection(r);
    await refresh();
    const next = useStore.getState();
    next.setActive(Math.max(0, next.slideDocs.length - 1));
    const doc = next.slideDocs.find((sd) => sd.doc.id === r.slideId)?.doc;
    const first = doc?.elements.find((e) => e.type === "text");
    if (first) next.select(first.id);
  } catch (e) {
    report(e);
  }
}

/** Apply a deck theme. Theme-referenced colors/fonts update; explicit overrides stay. */
export async function applyTheme(theme: Theme): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  try {
    const r = await setThemeRequest(st.projectId, theme);
    if (!r.applied) throw rejection(r);
    await refresh();
  } catch (e) {
    report(e);
  }
}

/** Change only the theme's major/minor families, preserving colors/name. */
export async function applyFonts(fonts: Theme["fonts"]): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const base = st.manifest?.theme ?? THEME_PRESETS[0]!;
  await applyTheme({ ...base, fonts });
}

/** Rename the deck/project; the manifest title is the project name. */
export async function renameProject(title: string): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  try {
    const r = await renameProjectRequest(st.projectId, title);
    if (!r.applied) throw rejection(r);
    await refresh();
  } catch (e) {
    report(e);
  }
}

/** Set deck-wide furniture and the active slide's per-slide hide list. */
export async function applyFurniture(
  furniture: DeckFurniture | null,
  hide: FurniturePart[],
): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  try {
    const r = await setFurnitureRequest(st.projectId, furniture);
    if (!r.applied) throw rejection(r);
    const doc = st.slideDocs[st.activeSlide]?.doc;
    if (doc) {
      const existing = doc.furniture !== undefined;
      const ops: PatchOp[] = hide.length
        ? [{ op: existing ? "replace" : "add", path: "/furniture", value: { hide } }]
        : existing
          ? [{ op: "remove", path: "/furniture" }]
          : [];
      if (ops.length > 0) {
        const pr = await patchSlide(st.projectId, doc.id, ops);
        if (!pr.applied) throw rejection(pr);
      }
    }
    await refresh();
  } catch (e) {
    report(e);
  }
}

export async function removeSlide(index: number): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const doc = st.slideDocs[index]?.doc;
  if (!doc) return;
  try {
    const r = await deleteSlideRequest(st.projectId, doc.id);
    if (!r.applied) throw rejection(r);
    await refresh();
  } catch (e) {
    report(e);
  }
}

/** Rename a slide (a label in the rail/PowerPoint outline; content is untouched). */
export async function renameSlide(slideId: string, name: string): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  const doc = st.slideDocs.find((sd) => sd.doc.id === slideId)?.doc;
  if (!doc) return;
  const trimmed = name.trim().slice(0, 100);
  if (trimmed === (doc.name ?? "")) return;
  const ops: PatchOp[] = trimmed
    ? [{ op: doc.name ? "replace" : "add", path: "/name", value: trimmed }]
    : doc.name
      ? [{ op: "remove", path: "/name" }]
      : [];
  if (ops.length === 0) return;
  try {
    const r = await patchSlide(st.projectId, slideId, ops);
    if (!r.applied) throw rejection(r);
    await refresh();
  } catch (e) {
    report(e);
  }
}

export async function reorderSlides(order: string[]): Promise<void> {
  const st = useStore.getState();
  if (!st.projectId) return;
  try {
    const r = await reorderSlidesRequest(st.projectId, order);
    if (!r.applied) throw rejection(r);
    await refresh();
  } catch (e) {
    report(e);
  }
}

export async function importDeck(files: File[]): Promise<void> {
  if (files.length === 0) return;
  try {
    const p = await importDeckRequest(files);
    localStorage.setItem("carpenter.project", p.id);
    useStore
      .getState()
      .setProject(p.id, p.manifest, p.slideDocs, { canUndo: p.canUndo, canRedo: p.canRedo, model: p.model });
  } catch (e) {
    report(e);
  }
}

/** Import a .pptx as a new editable deck. */
export async function importPptx(file: File): Promise<void> {
  try {
    const p = await importPptxRequest(file);
    localStorage.setItem("carpenter.project", p.id);
    const st = useStore.getState();
    st.setProject(p.id, p.manifest, p.slideDocs, { canUndo: p.canUndo, canRedo: p.canRedo, model: p.model });
    if (p.warnings && p.warnings.length > 0) {
      st.addChat({
        kind: "system",
        text: `imported ${file.name} with ${p.warnings.length} warning(s): ${p.warnings.slice(0, 3).join("; ")}`,
      });
    } else {
      st.addChat({ kind: "system", text: `imported ${file.name}` });
    }
  } catch (e) {
    report(e);
  }
}

/** Create a fresh deck and swap the workspace over to it. */
export async function newDeck(): Promise<void> {
  try {
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Untitled deck" }),
    });
    const j = (await res.json().catch(() => null)) as (ProjectPayload & { error?: string }) | null;
    if (!res.ok || !j?.id) throw new Error(j?.error ?? `could not create deck (${res.status})`);
    localStorage.setItem("carpenter.project", j.id);
    useStore.getState().setProject(j.id, j.manifest, j.slideDocs, {
      canUndo: j.canUndo,
      canRedo: j.canRedo,
      model: j.model,
    });
  } catch (e) {
    report(e);
  }
}
