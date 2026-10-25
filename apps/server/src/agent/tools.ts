import type {
  AgentEvent,
  Box,
  ChartElement,
  ChartSpec,
  Diagnostic,
  PatchOp,
  ShapeElement,
  ShapeKind,
  Slide,
  Transition,
} from "@pptthing/dialect";
import { checkDeck, deckLayouts, findLayout } from "@pptthing/dialect";
import { randomUUID } from "node:crypto";
import type { ProviderImage, ToolSpec } from "./provider.js";
import {
  bundleOf,
  newSlide, resolveSlide, tryAddSlide, tryApplyPatch, tryDeleteSlide, tryReorderSlides, trySetBg,
  type ProjectState,
} from "../state/store.js";
import { captureDeck, captureSlide } from "../visual/screenshot.js";

export interface ToolCtx {
  p: ProjectState;
  emit: (ev: AgentEvent) => Promise<void> | void;
}

export interface ToolImage extends ProviderImage {
  url: string;
  alt?: string;
  width: number;
  height: number;
}

export interface ToolResult {
  ok: boolean;
  summary: string;
  images?: ToolImage[];
}

export function toolSpecs(): ToolSpec[] {
  const slideRef = { type: ["integer", "string"], description: "slide ordinal (1-based) or slide id" };
  return [
    {
      name: "read_deck",
      description: "Read the deck manifest: slide order, ids, element ids/roles, first text of each element.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "read_slide",
      description: "Read one slide document (full JSON).",
      parameters: { type: "object", properties: { slide: slideRef }, required: ["slide"] },
    },
    {
      name: "patch_slide",
      description: "Apply JSON Patch (RFC 6902) ops to a slide document. The checker runs automatically; diagnostics are returned in the result.",
      parameters: {
        type: "object",
        properties: {
          slide: slideRef,
          ops: {
            type: "array",
            items: {
              type: "object",
              properties: { op: { type: "string", enum: ["replace", "add", "remove"] }, path: { type: "string" }, value: {} },
              required: ["op", "path"],
            },
          },
        },
        required: ["slide", "ops"],
      },
    },
    {
      name: "add_slide",
      description:
        "Append a slide. Prefer {layout, title?} to use a themed layout (see read_deck layouts); alternatively pass a full dialect-v1 slide document.",
      parameters: {
        type: "object",
        properties: {
          layout: { type: "string", description: "layout id from read_deck" },
          title: { type: "string", description: "optional title text for the layout's title slot" },
          slide: { type: "object", description: "full slide document (alternative to layout)" },
        },
      },
    },
    {
      name: "add_chart",
      description:
        "Add a native, editable chart to a slide (not an image). Use this for bar/column/line/area/pie/doughnut data instead of drawing shapes.",
      parameters: {
        type: "object",
        properties: {
          slide: slideRef,
          chart: {
            type: "object",
            description:
              "{kind:'column'|'bar'|'line'|'area'|'pie'|'doughnut', title?, categories:string[], series:[{name, values:number[]}], stacked?, legend?, dataLabels?, colors?}",
          },
          box: { type: "object", description: "optional {x,y,w,h}; defaults to a centred 960×460 box" },
        },
        required: ["slide", "chart"],
      },
    },
    {
      name: "add_shape",
      description:
        "Add a native shape or line/connector to a slide. Filled shapes use preset geometry; line/arrow/elbow/curve export as native PowerPoint connectors; polyline/scribble export as custom-geometry freeforms.",
      parameters: {
        type: "object",
        properties: {
          slide: slideRef,
          shape: {
            type: "string",
            enum: ["rect", "roundRect", "ellipse", "triangle", "diamond", "hexagon", "star5", "line", "arrow", "elbow", "curve", "polyline", "scribble"],
          },
          box: { type: "object", description: "{x,y,w,h} in stage px" },
          fill: { type: "string", description: "theme color ref, #RRGGBB, or 'none'" },
          stroke: {
            type: "object",
            description: "{color: theme color ref or #RRGGBB, width: px, dash: 'solid'|'dash'|'dot'}",
          },
          arrow: { type: "string", enum: ["end", "start", "both"] },
          points: {
            type: "array",
            description: "normalised points ({x,y} 0..1) for polyline/scribble",
            items: { type: "object" },
          },
          flipH: { type: "boolean" },
          flipV: { type: "boolean" },
        },
        required: ["slide", "shape", "box"],
      },
    },
    {
      name: "set_transition",
      description:
        "Set the slide transition used in Present and written to the PPTX. Pass {type:'none'} or null to clear it.",
      parameters: {
        type: "object",
        properties: {
          slide: slideRef,
          transition: {
            type: ["object", "null"],
            description: "{type:'none'|'fade'|'push'|'wipe'|'zoom', duration?: 100..5000, direction?: 'left'|'right'|'up'|'down'}",
          },
        },
        required: ["slide", "transition"],
      },
    },
    {
      name: "inspect_slide",
      description:
        "Render one finished slide and return a screenshot plus compact checker facts. Use this to judge real composition, hierarchy, spacing, contrast and crop — not after every tiny patch. Visual reviews are limited per run.",
      parameters: {
        type: "object",
        properties: { slide: slideRef },
        required: ["slide"],
      },
    },
    {
      name: "inspect_deck",
      description:
        "Render a contact sheet (up to 12 slides per image) of the whole deck. Use once near the end to check narrative/visual coherence across slides, then fix outliers and inspect only those slides.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "delete_slide",
      description: "Delete a slide.",
      parameters: { type: "object", properties: { slide: slideRef }, required: ["slide"] },
    },
    {
      name: "reorder_slides",
      description: "Reorder the deck. 'order' must list every slide id exactly once, in the new order.",
      parameters: { type: "object", properties: { order: { type: "array", items: { type: "string" } } }, required: ["order"] },
    },
    {
      name: "set_bg",
      description: "Set a slide background: {color:'#RRGGBB'} and/or {image:'data: URI', fit:'fill'|'cover'}.",
      parameters: { type: "object", properties: { slide: slideRef, bg: { type: "object" } }, required: ["slide", "bg"] },
    },
  ];
}

const FILLED_SHAPES = new Set<ShapeKind>(["rect", "roundRect", "ellipse", "triangle", "diamond", "hexagon", "star5"]);
const SHAPE_KINDS = new Set<ShapeKind>([
  ...FILLED_SHAPES,
  "line",
  "arrow",
  "elbow",
  "curve",
  "polyline",
  "scribble",
]);

function deckSummary(p: ProjectState) {
  const slides = p.manifest.slides as Slide[];
  return {
    title: p.manifest.title,
    theme: p.manifest.theme?.name ?? "default",
    layouts: deckLayouts(p.manifest).map((l) => ({
      id: l.id,
      name: l.name ?? l.id,
      slots: l.slots.map((s) => s.id),
    })),
    slides: slides.map((s, i) => ({
      pg: i + 1,
      id: s.id,
      name: s.name ?? null,
      layout: s.layout ?? null,
      transition: s.transition ?? null,
      elements: s.elements.map((el) => ({
        id: el.id,
        type: el.type,
        role: el.role ?? null,
        slot: "slot" in el ? el.slot ?? null : null,
        shape: el.type === "shape" ? el.shape : null,
        text: el.type === "text" ? (el.paragraphs[0]?.runs[0]?.text ?? "").slice(0, 60) : null,
      })),
    })),
  };
}

const diagNote = (diags: Diagnostic[]) => {
  const w = diags.filter((d) => d.level === "warning");
  return w.length ? ` Warnings: ${JSON.stringify(w)}` : "";
};
const errorsJson = (diags: Diagnostic[]) => JSON.stringify(diags.filter((d) => d.level === "error"));

function asRef(v: unknown): number | string {
  if (typeof v === "number" || typeof v === "string") return v;
  throw new Error("slide must be an ordinal (1-based) or id");
}
function asOps(v: unknown): PatchOp[] {
  if (!Array.isArray(v) || v.some((o) => typeof o !== "object" || o === null || !("op" in o) || !("path" in o))) {
    throw new Error("ops must be an array of {op, path, value?}");
  }
  return v as PatchOp[];
}

function visualBudget(p: ProjectState): string | null {
  const configured = Number(process.env.AGENT_MAX_VISUAL_REVIEWS);
  const max = Number.isFinite(configured) && configured > 0 ? configured : 10;
  const used = p.session.visualReviews ?? 0;
  if (used >= max) {
    return `Visual review budget reached (${max} this run). Use the existing screenshots and checker facts, or finish and summarize.`;
  }
  p.session.visualReviews = used + 1;
  return null;
}

function storeVisual(
  p: ProjectState,
  capture: { bytes: Uint8Array; width: number; height: number },
  alt: string,
): ToolImage {
  const bytes = new Uint8Array(capture.bytes.length);
  bytes.set(capture.bytes);
  const name = `${Date.now()}-${randomUUID().slice(0, 8)}.png`;
  p.visuals.set(name, { bytes, mime: "image/png", width: capture.width, height: capture.height });
  while (p.visuals.size > 40) {
    const oldest = p.visuals.keys().next().value as string | undefined;
    if (!oldest) break;
    p.visuals.delete(oldest);
  }
  return {
    mime: "image/png",
    data: Buffer.from(bytes).toString("base64"),
    width: capture.width,
    height: capture.height,
    alt,
    url: `/api/projects/${encodeURIComponent(p.id)}/visuals/${encodeURIComponent(name)}`,
  };
}

function checkerSummary(p: ProjectState, slideIndex?: number): string {
  const diags = checkDeck(bundleOf(p.manifest), {
    assetExists: (src) => src.startsWith("data:") || p.assets.has(src),
  });
  const relevant = slideIndex === undefined ? diags : diags.filter((d) => d.slide === slideIndex);
  const errors = relevant.filter((d) => d.level === "error");
  const warnings = relevant.filter((d) => d.level === "warning");
  const shown = [...errors, ...warnings].slice(0, 6).map((d) => {
    const at = d.slide !== undefined && slideIndex === undefined ? ` pg${d.slide + 1}` : "";
    return `${d.code}${at}: ${d.message}`;
  });
  const tail = relevant.length > shown.length ? ` (+${relevant.length - shown.length} more)` : "";
  const details = shown.length > 0 ? ` ${shown.join(" | ")}${tail}.` : "";
  return `Checker: ${errors.length} error(s), ${warnings.length} warning(s).${details}`;
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolCtx,
): Promise<ToolResult> {
  const { p, emit } = ctx;
  try {
    switch (name) {
      case "read_deck":
        return { ok: true, summary: JSON.stringify(deckSummary(p)) };

      case "read_slide": {
        const r = resolveSlide(p, asRef(args.slide));
        if (!r) return { ok: false, summary: `slide not found: ${JSON.stringify(args.slide)}` };
        return { ok: true, summary: JSON.stringify(r.slide) };
      }

      case "patch_slide": {
        const ref = asRef(args.slide);
        const ops = asOps(args.ops);
        const target = resolveSlide(p, ref);
        if (!target) return { ok: false, summary: `slide not found: ${JSON.stringify(ref)}` };
        const r = tryApplyPatch(p, target.slide.id, ops, "agent");
        await emit({ type: "diagnostics", items: r.diags });
        if (!r.ok) return { ok: false, summary: `REJECTED by checker — fix and retry:\n${errorsJson(r.diags)}` };
        await emit({ type: "patch_applied", scope: "slide", slideId: target.slide.id, ops, actor: "agent" });
        return { ok: true, summary: `APPLIED ${ops.length} op(s) to ${target.slide.id}.${diagNote(r.diags)}` };
      }

      case "add_slide": {
        const layoutId = typeof args.layout === "string" ? args.layout : undefined;
        const title = typeof args.title === "string" ? args.title : undefined;
        if (layoutId && !findLayout(p.manifest, layoutId)) {
          return { ok: false, summary: `BAD_ARGS: unknown layout '${layoutId}'. Use an id from read_deck.` };
        }
        let slide: Slide;
        if (typeof args.slide === "object" && args.slide !== null) {
          slide = args.slide as Slide;
        } else if (layoutId || title !== undefined) {
          slide = newSlide(p, title, layoutId);
        } else {
          return { ok: false, summary: "BAD_ARGS: provide {layout, title?} or a full {slide}" };
        }
        const r = tryAddSlide(p, slide, "agent");
        await emit({ type: "diagnostics", items: r.diags });
        if (!r.ok) return { ok: false, summary: `REJECTED by checker — fix and retry:\n${errorsJson(r.diags)}` };
        await emit({ type: "patch_applied", scope: "deck", ops: [{ op: "add", path: "/slides/-", value: slide }], actor: "agent" });
        return {
          ok: true,
          summary: `ADDED slide ${slide.id} as pg${p.manifest.slides.length}${slide.layout ? ` (layout ${slide.layout})` : ""}.${diagNote(r.diags)}`,
        };
      }

      case "add_chart": {
        const target = resolveSlide(p, asRef(args.slide));
        if (!target) return { ok: false, summary: `slide not found: ${JSON.stringify(args.slide)}` };
        if (typeof args.chart !== "object" || args.chart === null) {
          return { ok: false, summary: "BAD_ARGS: chart must be an object" };
        }
        const used = new Set((p.manifest.slides as Slide[]).flatMap((s) => s.elements.map((e) => e.id)));
        let id = "chart-1";
        for (let n = 2; used.has(id); n++) id = `chart-${n}`;
        const box =
          typeof args.box === "object" && args.box !== null
            ? (args.box as Box)
            : { x: 160, y: 150, w: 960, h: 460 };
        const el: ChartElement = {
          id,
          type: "chart",
          role: "chart",
          box,
          chart: args.chart as ChartSpec,
          alt: (args.chart as ChartSpec).title ?? "chart",
        };
        const ops: PatchOp[] = [{ op: "add", path: "/elements/-", value: el }];
        const r = tryApplyPatch(p, target.slide.id, ops, "agent");
        await emit({ type: "diagnostics", items: r.diags });
        if (!r.ok) return { ok: false, summary: `REJECTED by checker — fix and retry:\n${errorsJson(r.diags)}` };
        await emit({ type: "patch_applied", scope: "slide", slideId: target.slide.id, ops, actor: "agent" });
        return {
          ok: true,
          summary: `ADDED ${el.chart.kind} chart '${id}' to ${target.slide.id}. It exports as a native PowerPoint chart.${diagNote(r.diags)}`,
        };
      }

      case "add_shape": {
        const target = resolveSlide(p, asRef(args.slide));
        if (!target) return { ok: false, summary: `slide not found: ${JSON.stringify(args.slide)}` };
        const kind = args.shape as ShapeKind;
        if (!SHAPE_KINDS.has(kind)) {
          return { ok: false, summary: `BAD_ARGS: unknown shape '${String(args.shape)}'` };
        }
        const rawBox = (args.box ?? { x: 440, y: 240, w: 400, h: 240 }) as Box;
        const box: Box = {
          x: Math.round(Number(rawBox.x) || 0),
          y: Math.round(Number(rawBox.y) || 0),
          w: Math.round(Number(rawBox.w) || 200),
          h: Math.round(Number(rawBox.h) || 120),
        };
        const points = Array.isArray(args.points)
          ? (args.points as { x: number; y: number }[]).map((pt) => ({ x: Number(pt.x), y: Number(pt.y) }))
          : undefined;
        if ((kind === "polyline" || kind === "scribble") && (!points || points.length < 2)) {
          return { ok: false, summary: "BAD_ARGS: polyline/scribble need at least two normalised points" };
        }
        const used = new Set((p.manifest.slides as Slide[]).flatMap((s) => s.elements.map((e) => e.id)));
        let id = "shape-1";
        for (let n = 2; used.has(id); n++) id = `shape-${n}`;
        const filled = FILLED_SHAPES.has(kind);
        const strokeArg = typeof args.stroke === "object" && args.stroke !== null
          ? (args.stroke as { color?: string; width?: number; dash?: "solid" | "dash" | "dot" })
          : {};
        const el: ShapeElement = {
          id,
          type: "shape",
          role: filled ? "shape" : "line",
          box,
          shape: kind,
          fill: (args.fill as string | undefined) ?? (filled ? "accent1" : "none"),
          stroke: {
            color: strokeArg.color ?? "dk1",
            width: strokeArg.width ?? (filled ? 2 : 3),
            dash: strokeArg.dash ?? "solid",
          },
          ...(kind === "arrow" ? { arrow: "end" as const } : {}),
          ...(args.arrow ? { arrow: args.arrow as "end" | "start" | "both" } : {}),
          ...(args.flipH ? { flipH: true } : {}),
          ...(args.flipV ? { flipV: true } : {}),
          ...(points ? { points } : {}),
          alt: kind,
        };
        const ops: PatchOp[] = [{ op: "add", path: "/elements/-", value: el }];
        const r = tryApplyPatch(p, target.slide.id, ops, "agent");
        await emit({ type: "diagnostics", items: r.diags });
        if (!r.ok) return { ok: false, summary: `REJECTED by checker — fix and retry:\n${errorsJson(r.diags)}` };
        await emit({ type: "patch_applied", scope: "slide", slideId: target.slide.id, ops, actor: "agent" });
        return { ok: true, summary: `ADDED ${kind} '${id}' to ${target.slide.id}.${diagNote(r.diags)}` };
      }

      case "set_transition": {
        const target = resolveSlide(p, asRef(args.slide));
        if (!target) return { ok: false, summary: `slide not found: ${JSON.stringify(args.slide)}` };
        const raw = args.transition;
        if (raw !== null && (typeof raw !== "object" || raw === undefined)) {
          return { ok: false, summary: "BAD_ARGS: transition must be an object or null" };
        }
        const clear = raw === null || (typeof raw === "object" && raw !== null && (raw as Transition).type === "none");
        const ops: PatchOp[] = clear
          ? [{ op: "remove", path: "/transition" }]
          : [{ op: target.slide.transition ? "replace" : "add", path: "/transition", value: raw as Transition }];
        if (clear && !target.slide.transition) return { ok: true, summary: "No transition to clear." };
        const r = tryApplyPatch(p, target.slide.id, ops, "agent");
        await emit({ type: "diagnostics", items: r.diags });
        if (!r.ok) return { ok: false, summary: `REJECTED by checker — fix and retry:\n${errorsJson(r.diags)}` };
        await emit({ type: "patch_applied", scope: "slide", slideId: target.slide.id, ops, actor: "agent" });
        return {
          ok: true,
          summary: clear
            ? `CLEARED transition on ${target.slide.id}.`
            : `SET transition ${(raw as Transition).type} on ${target.slide.id}.${diagNote(r.diags)}`,
        };
      }

      case "inspect_slide": {
        const target = resolveSlide(p, asRef(args.slide));
        if (!target) return { ok: false, summary: `slide not found: ${JSON.stringify(args.slide)}` };
        const blocked = visualBudget(p);
        if (blocked) return { ok: false, summary: blocked };
        try {
          const capture = await captureSlide({
            manifest: p.manifest,
            slide: target.slide,
            slideIndex: target.index,
            assets: p.assets,
          });
          const image = storeVisual(p, capture, `Slide ${target.index + 1}: ${target.slide.name ?? target.slide.id}`);
          return {
            ok: true,
            summary:
              `Screenshot attached for pg${target.index + 1} (${target.slide.id}) at ${capture.width}×${capture.height}. ` +
              `${checkerSummary(p, target.index)} Use the image to judge composition, hierarchy, spacing, contrast and crop. ` +
              `Patch if needed; re-inspect only after a meaningful visual change.`,
            images: [image],
          };
        } catch (e) {
          return {
            ok: false,
            summary: `VISUAL_UNAVAILABLE: ${e instanceof Error ? e.message : String(e)}. Continue with checker facts and read_slide.`,
          };
        }
      }

      case "inspect_deck": {
        const slides = p.manifest.slides as Slide[];
        if (slides.length === 0) return { ok: false, summary: "Deck has no slides." };
        const blocked = visualBudget(p);
        if (blocked) return { ok: false, summary: blocked };
        try {
          const captures = await captureDeck({ manifest: p.manifest, slides, assets: p.assets });
          const images = captures.map((capture, i) =>
            storeVisual(p, capture, `Deck contact sheet ${i + 1} of ${captures.length}`),
          );
          return {
            ok: true,
            summary:
              `Contact sheet attached: ${images.length} image(s) covering ${slides.length} slide(s). ` +
              `${checkerSummary(p)} Use it to check visual rhythm, margin consistency, title hierarchy and overall coherence. ` +
              `Inspect individual slides only where the contact sheet shows a problem.`,
            images,
          };
        } catch (e) {
          return {
            ok: false,
            summary: `VISUAL_UNAVAILABLE: ${e instanceof Error ? e.message : String(e)}. Continue with checker facts and read_slide.`,
          };
        }
      }

      case "delete_slide": {
        const ref = asRef(args.slide);
        const target = resolveSlide(p, ref);
        if (!target) return { ok: false, summary: `slide not found: ${JSON.stringify(ref)}` };
        const r = tryDeleteSlide(p, ref, "agent");
        await emit({ type: "diagnostics", items: r.diags });
        if (!r.ok) return { ok: false, summary: `REJECTED:\n${errorsJson(r.diags)}` };
        await emit({ type: "patch_applied", scope: "deck", ops: [{ op: "remove", path: `/slides/${target.index}` }], actor: "agent" });
        return { ok: true, summary: `DELETED ${target.slide.id}.` };
      }

      case "reorder_slides": {
        if (!Array.isArray(args.order) || args.order.some((x) => typeof x !== "string")) {
          return { ok: false, summary: "BAD_ARGS: order must be an array of slide ids" };
        }
        const r = tryReorderSlides(p, args.order as string[], "agent");
        await emit({ type: "diagnostics", items: r.diags });
        if (!r.ok) return { ok: false, summary: `REJECTED:\n${errorsJson(r.diags)}` };
        await emit({ type: "patch_applied", scope: "deck", ops: [{ op: "replace", path: "/slides", value: args.order }], actor: "agent" });
        return { ok: true, summary: `REORDERED deck to: ${(args.order as string[]).join(" → ")}.` };
      }

      case "set_bg": {
        const ref = asRef(args.slide);
        if (typeof args.bg !== "object" || args.bg === null) {
          return { ok: false, summary: "BAD_ARGS: bg must be an object" };
        }
        const r = trySetBg(p, ref, args.bg, "agent");
        await emit({ type: "diagnostics", items: r.diags });
        if (!r.ok) return { ok: false, summary: `REJECTED:\n${errorsJson(r.diags)}` };
        const target = resolveSlide(p, ref)!;
        await emit({ type: "patch_applied", scope: "slide", slideId: target.slide.id, ops: r.ops, actor: "agent" });
        return { ok: true, summary: `SET background on ${target.slide.id}.${diagNote(r.diags)}` };
      }

      default:
        return { ok: false, summary: `unknown tool: ${name}` };
    }
  } catch (e) {
    return { ok: false, summary: `BAD_ARGS: ${e instanceof Error ? e.message : String(e)}` };
  }
}
