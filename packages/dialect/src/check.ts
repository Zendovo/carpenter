import Ajv2020 from "ajv/dist/2020";
import type { ErrorObject } from "ajv";
import schemaJson from "../schema/deck.schema.json";
import type { Deck, Slide, Element, TextElement, ImageElement } from "./types.js";
import { CANVAS } from "./types.js";
import { deckLayouts, findLayout, slideLayout } from "./theme.js";
import { furnitureElements } from "./furniture.js";
import { isDiagram, resolveDiagram } from "./diagram.js";
import { validateMap } from "./map.js";
import { maskError } from "./mask.js";
import { resolveComposition, walkElements } from "./composition.js";
import type { PatchOp } from "./patch.js";

export type Level = "error" | "warning";

export interface Diagnostic {
  level: Level;
  code: string;
  target: string;
  slide?: number;
  message: string;
  fixes: PatchOp[];
}

export interface SlideDoc {
  file?: string;
  doc: Slide;
}

export interface DeckBundle {
  manifest: Deck;
  slideDocs: SlideDoc[];
}

export interface CheckOptions {
  assetExists?: (src: string) => boolean;
  overlapThreshold?: number;
}

const SCHEMA_ID = "https://carpenter.dev/schema/v1/deck.schema.json";

function ajvErrorsToDiagnostics(errors: ErrorObject[], slide: number | undefined): Diagnostic[] {
  return errors.map((e) => ({
    level: "error" as const,
    code: "SCHEMA",
    slide,
    target: e.instancePath || "/",
    message: `${e.message}${e.params && "allowedValue" in e.params ? ` (allowed: ${JSON.stringify(e.params.allowedValue)})` : ""}`,
    fixes: [],
  }));
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(schemaJson, SCHEMA_ID);
const validateDeck = ajv.getSchema(SCHEMA_ID)!;
const validateSlide = ajv.getSchema(`${SCHEMA_ID}#/$defs/slide`)!;

/** Validate a document against a dialect subschema ("slide", "background", …) — human-readable errors. */
export function subschemaErrors(ref: string, doc: unknown): string[] {
  const v = ajv.getSchema(`${SCHEMA_ID}#/$defs/${ref}`);
  if (!v) return [`unknown subschema: ${ref}`];
  return v(doc) ? [] : (v.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? ""}`.trim());
}

export function deckSchemaDiagnostics(bundle: DeckBundle): Diagnostic[] {
  const diags: Diagnostic[] = [];
  if (!validateDeck(bundle.manifest)) diags.push(...ajvErrorsToDiagnostics(validateDeck.errors ?? [], undefined));
  bundle.slideDocs.forEach((sd, i) => {
    if (!validateSlide(sd.doc)) diags.push(...ajvErrorsToDiagnostics(validateSlide.errors ?? [], i));
  });
  return diags;
}

function idStage(bundle: DeckBundle): Diagnostic[] {
  const seen = new Map<string, number>();
  const diags: Diagnostic[] = [];
  bundle.slideDocs.forEach((sd, i) => {
    for (const el of walkElements(sd.doc.elements)) {
      const prev = seen.get(el.id);
      if (prev !== undefined) {
        diags.push({
          level: "error",
          code: "ID_DUP",
          slide: i,
          target: el.id,
          message: `id '${el.id}' already used on slide ${prev + 1}`,
          fixes: [],
        });
      } else {
        seen.set(el.id, i);
      }
    }
  });
  return diags;
}

function fixBox(elIndex: number, fixes: PatchOp[], patch: Partial<{ x: number; y: number; w: number; h: number }>) {
  for (const [k, v] of Object.entries(patch)) fixes.push({ op: "replace", path: `/elements/${elIndex}/box/${k}`, value: v });
}

function geometryStage(bundle: DeckBundle, overlapThreshold: number): Diagnostic[] {
  const diags: Diagnostic[] = [];
  bundle.slideDocs.forEach((sd, i) => {
    sd.doc.elements.forEach((el, j) => {
      if (!el.box) return;
      const { x, y, w, h } = el.box;
      if (x < 0 || y < 0 || x + w > CANVAS.w || y + h > CANVAS.h) {
        const fixes: PatchOp[] = [];
        const fixedX = Math.max(0, Math.min(x, CANVAS.w - Math.min(1, w)));
        const fixedY = Math.max(0, Math.min(y, CANVAS.h - Math.min(1, h)));
        fixBox(j, fixes, {
          x: fixedX,
          y: fixedY,
          w: Math.min(w, CANVAS.w - fixedX),
          h: Math.min(h, CANVAS.h - fixedY),
        });
        diags.push({
          level: "error",
          code: "GEOM_OFF_CANVAS",
          slide: i,
          target: el.id,
          message: `box ${JSON.stringify(el.box)} exceeds canvas ${CANVAS.w}x${CANVAS.h}`,
          fixes,
        });
      }
      if (el.type === "text" && !el.slot && el.paragraphs.every((p) => p.runs.every((r) => r.text.trim() === ""))) {
        diags.push({
          level: "error",
          code: "TEXT_EMPTY",
          slide: i,
          target: el.id,
          message: "element has only whitespace text",
          fixes: [{ op: "replace", path: `/elements/${j}/paragraphs/0/runs/0/text`, value: "Text" }],
        });
      }
    });

    for (let a = 0; a < sd.doc.elements.length; a++) {
      for (let b = a + 1; b < sd.doc.elements.length; b++) {
        const ea = sd.doc.elements[a]!;
        const eb = sd.doc.elements[b]!;
        const A = ea.box;
        const B = eb.box;
        if (!A || !B) continue;
        const ix = Math.max(0, Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x));
        const iy = Math.max(0, Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y));
        const inter = ix * iy;
        const smaller = Math.min(A.w * A.h, B.w * B.h);
        if (inter > overlapThreshold * smaller) {
          diags.push({
            level: "warning",
            code: "GEOM_OVERLAP",
            slide: i,
            target: `${ea.id}~${eb.id}`,
            message: `elements overlap by ${Math.round((inter / smaller) * 100)}% of the smaller box`,
            fixes: [],
          });
        }
      }
    }
  });
  return diags;
}

function assetsStage(bundle: DeckBundle, assetExists: (src: string) => boolean): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const check = (slide: number, el: Element | null, src: string) => {
    if (typeof src !== "string" || src.startsWith("data:")) return;
    if (!assetExists(src)) {
      diags.push({
        level: "error",
        code: "IMAGE_UNREADABLE",
        slide,
        target: el ? el.id : "bg",
        message: `asset not found: ${src}`,
        fixes: [],
      });
    }
  };
  bundle.slideDocs.forEach((sd, i) => {
    if (sd.doc.bg?.image) check(i, null, sd.doc.bg.image);
    for (const el of walkElements(sd.doc.elements)) {
      if (el.type === "image") check(i, el, el.src);
    }
  });
  return diags;
}

function compositionStage(bundle: DeckBundle, diags: Diagnostic[]): DeckBundle {
  const slideDocs = bundle.slideDocs.map((sd, slide) => {
    if (!sd.doc.elements.some((el) => el?.type === "composition")) return sd;
    const elements: Element[] = [];
    const report = (target: string, code: string, message: string) => {
      diags.push({ level: "error", code, slide, target, message, fixes: [] });
    };
    function resolve(el: Element, nested = false): void {
      if (nested && "slot" in el && el.slot) {
        report(el.id, "COMPOSITION_SLOT", "slide layout slots are available on top-level elements");
      }
      if (el.type !== "composition") {
        if (nested && el.type === "text" && el.paragraphs.every((p) => p.runs.every((r) => r.text.trim() === ""))) {
          report(el.id, "TEXT_EMPTY", "element has only whitespace text");
        }
        elements.push(el);
        return;
      }
      if (!nested && subschemaErrors("compositionElement", el).length) return;
      const geometry = resolveComposition(el);
      if ("error" in geometry) {
        report(el.id, "COMPOSITION_LAYOUT", geometry.error);
        return;
      }
      for (const child of geometry.children) resolve(child, true);
    }
    for (const el of sd.doc.elements) resolve(el);
    return { ...sd, doc: { ...sd.doc, elements } };
  });
  return { ...bundle, slideDocs };
}

function chartStage(bundle: DeckBundle): Diagnostic[] {
  const diags: Diagnostic[] = [];
  bundle.slideDocs.forEach((sd, i) => {
    sd.doc.elements.forEach((el) => {
      if (el.type !== "chart") return;
      const c = el.chart;
      if (c.categories.length === 0 || c.series.length === 0) {
        diags.push({
          level: "error",
          code: "CHART_EMPTY",
          slide: i,
          target: el.id,
          message: "chart needs at least one category and one series",
          fixes: [],
        });
        return;
      }
      for (const s of c.series) {
        if (s.values.length !== c.categories.length) {
          diags.push({
            level: "error",
            code: "CHART_DATA_MISMATCH",
            slide: i,
            target: el.id,
            message: `series '${s.name}' has ${s.values.length} value(s) for ${c.categories.length} categories`,
            fixes: [],
          });
        }
      }
      if ((c.kind === "pie" || c.kind === "doughnut") && c.series.length > 1) {
        diags.push({
          level: "warning",
          code: "CHART_MULTI_SERIES",
          slide: i,
          target: el.id,
          message: `${c.kind} charts render only the first series`,
          fixes: [],
        });
      }
    });
  });
  return diags;
}

function shapeStage(bundle: DeckBundle): Diagnostic[] {
  const diags: Diagnostic[] = [];
  bundle.slideDocs.forEach((sd, i) => {
    sd.doc.elements.forEach((el) => {
      if ("mask" in el && el.mask && !subschemaErrors("geometryMask", el.mask).length) {
        const error = maskError(el.mask);
        if (error) {
          diags.push({ level: "error", code: "MASK_GEOMETRY", slide: i, target: el.id, message: error, fixes: [] });
          return;
        }
      }
      if (el.type === "map") {
        if (subschemaErrors("mapElement", el).length) return;
        const result = validateMap(el);
        if (result.error) diags.push({ level: "error", code: "MAP_LAYOUT", slide: i, target: el.id, message: result.error, fixes: [] });
        if (result.hiddenPins) diags.push({ level: "warning", code: "MAP_PINS_HIDDEN", slide: i, target: el.id,
          message: `${result.hiddenPins} map pin(s) are outside the visible region or mask`, fixes: [] });
        if (result.hiddenLabels) diags.push({ level: "warning", code: "MAP_LABELS_HIDDEN", slide: i, target: el.id,
          message: `${result.hiddenLabels} visible map pin(s) have labels that need more space`, fixes: [] });
        return;
      }
      if (isDiagram(el)) {
        if (subschemaErrors(`${el.type}Element`, el).length > 0) return;
        const layout = resolveDiagram(el);
        if ("error" in layout) {
          const code = el.type === "sequenceDiagram" ? "SEQUENCE_LAYOUT" : `${el.type.toUpperCase()}_LAYOUT`;
          diags.push({ level: "error", code, slide: i, target: el.id, message: layout.error, fixes: [] });
        }
        return;
      }
      if (el.type !== "shape") return;
      if ((el.shape === "polyline" || el.shape === "scribble") && (!el.points || el.points.length < 2)) {
        diags.push({
          level: "error",
          code: "SHAPE_POINTS",
          slide: i,
          target: el.id,
          message: `${el.shape} needs at least two points`,
          fixes: [],
        });
      }
    });
  });
  return diags;
}

function layoutStage(bundle: DeckBundle): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const layouts = deckLayouts(bundle.manifest);
  const layoutIds = new Set<string>();

  for (const layout of layouts) {
    if (layoutIds.has(layout.id)) {
      diags.push({
        level: "error",
        code: "LAYOUT_DUP",
        target: layout.id,
        message: `layout id '${layout.id}' is used more than once`,
        fixes: [],
      });
    }
    layoutIds.add(layout.id);

    const slotIds = new Set<string>();
    for (const slot of layout.slots) {
      if (slotIds.has(slot.id)) {
        diags.push({
          level: "error",
          code: "SLOT_DUP",
          target: `${layout.id}/${slot.id}`,
          message: `slot id '${slot.id}' is used more than once in layout '${layout.id}'`,
          fixes: [],
        });
      }
      slotIds.add(slot.id);
      const { x, y, w, h } = slot.box;
      if (x < 0 || y < 0 || x + w > CANVAS.w || y + h > CANVAS.h) {
        diags.push({
          level: "error",
          code: "LAYOUT_OFF_CANVAS",
          target: `${layout.id}/${slot.id}`,
          message: `slot box ${JSON.stringify(slot.box)} exceeds canvas ${CANVAS.w}x${CANVAS.h}`,
          fixes: [],
        });
      }
    }
  }

  bundle.slideDocs.forEach((sd, i) => {
    const slide = sd.doc;
    if (slide.layout && !findLayout(bundle.manifest, slide.layout)) {
      diags.push({
        level: "error",
        code: "LAYOUT_UNKNOWN",
        slide: i,
        target: slide.id,
        message: `layout '${slide.layout}' does not exist`,
        fixes: [],
      });
      return;
    }
    const layout = slideLayout(bundle.manifest, slide);
    const used = new Map<string, string>();
    for (const el of slide.elements) {
      if (!("slot" in el) || !el.slot) continue;
      if (!layout?.slots.some((s) => s.id === el.slot)) {
        diags.push({
          level: "error",
          code: "SLOT_UNKNOWN",
          slide: i,
          target: el.id,
          message: `slot '${el.slot}' does not exist in layout '${layout?.id ?? "?"}'`,
          fixes: [],
        });
        continue;
      }
      const prev = used.get(el.slot);
      if (prev) {
        diags.push({
          level: "error",
          code: "SLOT_DUP",
          slide: i,
          target: el.id,
          message: `slot '${el.slot}' is already filled by '${prev}'`,
          fixes: [],
        });
      } else {
        used.set(el.slot, el.id);
      }
    }
  });

  return diags;
}

function tableStage(bundle: DeckBundle): Diagnostic[] {
  const diags: Diagnostic[] = [];
  bundle.slideDocs.forEach((sd, slideIndex) => {
    sd.doc.elements.forEach((el) => {
      if (el.type !== "table") return;
      const rows = Array.isArray(el.rows) ? el.rows : [];
      const columns = Math.max(1, ...rows.map((row) => row.length));
      if (rows.length === 0) {
        diags.push({
          level: "error",
          code: "TABLE_EMPTY",
          slide: slideIndex,
          target: el.id,
          message: "table has no rows",
          fixes: [],
        });
        return;
      }
      if (el.columns && el.columns.length !== columns) {
        diags.push({
          level: "error",
          code: "TABLE_SHAPE",
          slide: slideIndex,
          target: el.id,
          message: `columns has ${el.columns.length} widths but rows use ${columns} columns`,
          fixes: [],
        });
      }
      if (el.rowHeights && el.rowHeights.length !== rows.length) {
        diags.push({
          level: "error",
          code: "TABLE_SHAPE",
          slide: slideIndex,
          target: el.id,
          message: `rowHeights has ${el.rowHeights.length} entries but table has ${rows.length} rows`,
          fixes: [],
        });
      }
      if (rows.some((row) => row.length !== columns)) {
        diags.push({
          level: "error",
          code: "TABLE_SHAPE",
          slide: slideIndex,
          target: el.id,
          message: `every table row must have ${columns} cells`,
          fixes: [],
        });
      }
      if (el.columns?.some((w) => !(w > 0)) || el.rowHeights?.some((h) => !(h > 0))) {
        diags.push({
          level: "error",
          code: "TABLE_SHAPE",
          slide: slideIndex,
          target: el.id,
          message: "column and row weights must be positive",
          fixes: [],
        });
      }
    });
  });
  return diags;
}

function furnitureStage(bundle: DeckBundle): Diagnostic[] {
  const diags: Diagnostic[] = [];
  bundle.slideDocs.forEach((sd, i) => {
    for (const el of furnitureElements(bundle.manifest, sd.doc, i)) {
      const { x, y, w, h } = el.box;
      if (x < 0 || y < 0 || x + w > CANVAS.w || y + h > CANVAS.h) {
        diags.push({
          level: "error",
          code: "FURNITURE_OFF_CANVAS",
          slide: i,
          target: el.id,
          message: `furniture box ${JSON.stringify(el.box)} exceeds canvas ${CANVAS.w}x${CANVAS.h}`,
          fixes: [],
        });
      }
      const text = el.paragraphs.flatMap((p) => p.runs.map((r) => r.text)).join(" ");
      const size = el.paragraphs[0]?.runs[0]?.size ?? 12;
      const maxChars = Math.max(12, Math.floor(w / Math.max(6, size * 0.55)));
      if (text.length > maxChars) {
        diags.push({
          level: "warning",
          code: "FURNITURE_TEXT_LONG",
          slide: i,
          target: el.id,
          message: `furniture text is ${text.length} chars; ${w}px at ${size}px fits about ${maxChars}`,
          fixes: [],
        });
      }
    }
  });
  return diags;
}

export function checkDeck(bundle: DeckBundle, opts: CheckOptions = {}): Diagnostic[] {
  const diags: Diagnostic[] = [];
  diags.push(...deckSchemaDiagnostics(bundle));
  diags.push(...idStage(bundle));
  diags.push(...layoutStage(bundle));
  diags.push(...geometryStage(bundle, opts.overlapThreshold ?? 0.25));
  const content = compositionStage(bundle, diags);
  diags.push(...chartStage(content));
  diags.push(...shapeStage(content));
  diags.push(...tableStage(content));
  diags.push(...furnitureStage(bundle));
  if (opts.assetExists) diags.push(...assetsStage(bundle, opts.assetExists));
  const order = { error: 0, warning: 1 } as const;
  return diags.sort((a, b) => order[a.level] - order[b.level]);
}

export function isText(el: Element): el is TextElement {
  return el.type === "text";
}

export function isImage(el: Element): el is ImageElement {
  return el.type === "image";
}

export function isTable(el: Element): el is Element & { type: "table" } {
  return el.type === "table";
}

export type { Deck, Slide, Element };
