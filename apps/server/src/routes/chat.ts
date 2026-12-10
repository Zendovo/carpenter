import { Hono, type Handler } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import type {
  AgentEvent,
  Box,
  ChatAnnotation,
  ChatRequest,
  DrawMark,
  MarkAction,
  MarkPoint,
  MarkTarget,
  Slide,
} from "@carpenter/dialect";
import {
  CANVAS,
  agentRuntime,
  bboxOfPoints,
  centerOfBox,
  clampBox,
  MARK_ACTIONS,
  MARK_INTENTS,
  MARK_TOOLS,
  resolveMarkTargets,
  simplifyPath,
} from "@carpenter/dialect";
import { getProvider, type ProviderImage, type ProviderMessage } from "../agent/provider.js";
import { runAgent } from "../agent/loop.js";
import { runCodexTurn } from "../agent/codex.js";
import { hash, listRuns, loadRun, runChatId, runDir, saveRun, RunTrace } from "../agent/run-store.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { captureSlide } from "../visual/screenshot.js";
import { getProject, resolveSlide, type ProjectState } from "../state/store.js";

import { bindChat, chatView, createChat, getChat, pendingChatRun, recordChatEvent, selectChat } from "../state/chats.js";
import { readProjectSession, saveProjectSession } from "../state/persist.js";

export const chatRoutes = new Hono();

export function contextBlock(
  p: ProjectState,
  target?: ChatRequest["target"],
  message?: string,
  annotations: ChatAnnotation[] = [],
  marks: DrawMark[] = [],
): string {
  const lines = ["", "[context]"];
  const slides = p.manifest.slides as Slide[];
  lines.push(
    `deck: ${slides.length} slide(s): ` +
      slides.map((s, i) => `pg${i + 1} ${s.id}(${s.elements.map((e) => e.id).join(", ")})`).join("; "),
  );
  if (p.assets.size > 0) lines.push(`assets: ${[...p.assets.keys()].join(", ")}`);
  if (p.documents.size > 0) {
    lines.push(
      "documents: " +
        [...p.documents.values()]
          .map(
            (doc) =>
              `${doc.id} "${doc.title}" (${doc.totalPages} pages, ${doc.charCount} chars, ` +
              `${doc.tables.length} table(s), ${doc.status})`,
          )
          .join("; "),
    );
  }
  if (target?.slide !== undefined) {
    const r = resolveSlide(p, target.slide);
    if (r) lines.push(`slide: ${target.slide} (id ${r.slide.id})`);
  }
  if (target?.elementId) {
    for (let i = 0; i < slides.length; i++) {
      const el = slides[i]!.elements.find((e) => e.id === target.elementId);
      if (el) {
        lines.push(`slide: ${i + 1}`, `element: ${el.id}`, `element json: ${JSON.stringify(el)}`);
        break;
      }
    }
  }

  // `@element-id` references in the prompt resolve locally; give the model the
  // element JSON so it can edit without an extra read_slide round-trip.
  const mentioned = new Set<string>();
  for (const m of message?.matchAll(/@([a-zA-Z][a-zA-Z0-9_.-]*)/g) ?? []) {
    const id = m[1]!;
    if (mentioned.has(id) || id === target?.elementId) continue;
    for (let i = 0; i < slides.length; i++) {
      const el = slides[i]!.elements.find((e) => e.id === id);
      if (el) {
        mentioned.add(id);
        lines.push(`mention: @${id} on pg${i + 1} (slide ${slides[i]!.id})`, `element json: ${JSON.stringify(el)}`);
        break;
      }
    }
  }

  // Composer annotations are selected elements held until the message is sent.
  for (const annotation of annotations) {
    if (!Number.isInteger(annotation.slide) || annotation.slide < 1) continue;
    if (typeof annotation.elementId !== "string" || !annotation.elementId) continue;
    const slide = slides[annotation.slide - 1];
    const el = slide?.elements.find((e) => e.id === annotation.elementId);
    if (!slide || !el) continue;
    const alreadyResolved =
      annotation.elementId === target?.elementId || mentioned.has(annotation.elementId);
    lines.push(
      `annotation: @${el.id} on pg${annotation.slide} (slide ${slide.id})`,
      ...(annotation.text ? [`annotation text: ${JSON.stringify(annotation.text)}`] : []),
      ...(alreadyResolved ? [] : [`element json: ${JSON.stringify(el)}`]),
    );
  }
  if (marks.length > 0) {
    const block = markupContext(p, marks);
    if (block) lines.push("", block);
  }
  return lines.join("\n");
}

function normalizeAnnotations(value: unknown): ChatAnnotation[] {
  if (!Array.isArray(value)) return [];
  const out: ChatAnnotation[] = [];
  const seen = new Set<string>();
  for (const raw of value.slice(0, 32)) {
    if (!raw || typeof raw !== "object") continue;
    const annotation = raw as Partial<ChatAnnotation>;
    if (!Number.isInteger(annotation.slide) || (annotation.slide ?? 0) < 1) continue;
    if (typeof annotation.elementId !== "string" || !annotation.elementId.trim()) continue;
    const elementId = annotation.elementId.trim();
    const key = `${annotation.slide}:${elementId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const text =
      typeof annotation.text === "string" ? annotation.text.trim().slice(0, 2000) : "";
    out.push({ slide: annotation.slide!, elementId, ...(text ? { text } : {}) });
  }
  return out;
}

const asNumber = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function asCanvasPoint(v: unknown): MarkPoint | null {
  if (!v || typeof v !== "object") return null;
  const raw = v as { x?: unknown; y?: unknown };
  const x = asNumber(raw.x);
  const y = asNumber(raw.y);
  if (x === null || y === null) return null;
  return { x: Math.max(0, Math.min(CANVAS.w, x)), y: Math.max(0, Math.min(CANVAS.h, y)) };
}

function asCanvasBox(v: unknown): Box | null {
  if (!v || typeof v !== "object") return null;
  const raw = v as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
  const x = asNumber(raw.x);
  const y = asNumber(raw.y);
  const w = asNumber(raw.w);
  const h = asNumber(raw.h);
  if (x === null || y === null || w === null || h === null) return null;
  if (w <= 0 || h <= 0) return null;
  return clampBox({ x, y, w, h });
}

function cleanLabel(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const text = v
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  return text || undefined;
}

/**
 * Validate client markup into a compact, renderable payload. Targets are
 * deliberately discarded: the server re-resolves them against current geometry.
 */
export function normalizeMarks(value: unknown, slides: Slide[]): DrawMark[] {
  if (!Array.isArray(value)) return [];
  const out: DrawMark[] = [];
  const usedIds = new Set<string>();
  const usedNumbers = new Set<number>();
  let nextNumber = 1;

  for (let i = 0; i < Math.min(value.length, 256) && out.length < 64; i++) {
    const raw = value[i];
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Partial<DrawMark> & { slideId?: unknown };

    let slideIndex = -1;
    if (typeof m.slideId === "string" && m.slideId.trim()) {
      slideIndex = slides.findIndex((s) => s.id === m.slideId);
    }
    if (slideIndex < 0 && Number.isInteger(m.slide)) {
      const ordinal = m.slide! - 1;
      if (ordinal >= 0 && ordinal < slides.length) slideIndex = ordinal;
    }
    if (slideIndex < 0) continue;

    const intent = typeof m.intent === "string" && (MARK_INTENTS as readonly string[]).includes(m.intent)
      ? (m.intent as DrawMark["intent"])
      : null;
    const tool = typeof m.tool === "string" && (MARK_TOOLS as readonly string[]).includes(m.tool)
      ? (m.tool as DrawMark["tool"])
      : null;
    if (!intent || !tool) continue;

    const providedPoints = Array.isArray(m.points)
      ? m.points.slice(0, 200).map(asCanvasPoint).filter((p): p is MarkPoint => p !== null)
      : [];
    let from = asCanvasPoint(m.from);
    let to = asCanvasPoint(m.to);
    let box: Box | null = asCanvasBox(m.box);
    let points: MarkPoint[] | undefined;

    if (tool === "pen") {
      points = simplifyPath(providedPoints, 1.5, 200);
      if (points.length === 0) continue;
      box = bboxOfPoints(points);
    } else if (tool === "arrow") {
      from = from ?? providedPoints[0] ?? null;
      to = to ?? providedPoints[providedPoints.length - 1] ?? null;
      if (!from || !to) continue;
      points = [from, to];
      box = bboxOfPoints(points);
    } else if (tool === "pin") {
      const point = to ?? from ?? (box ? centerOfBox(box) : null);
      if (!point) continue;
      from = point;
      to = point;
      box = { x: point.x, y: point.y, w: 1, h: 1 };
    } else if (!box) {
      continue;
    }

    if (!box) continue;

    let n = Number.isInteger(m.n) && (m.n ?? 0) > 0 && (m.n ?? 0) <= 9999 ? m.n! : 0;
    if (!n || usedNumbers.has(n)) {
      n = nextNumber;
      while (usedNumbers.has(n)) n++;
    }
    usedNumbers.add(n);
    nextNumber = Math.max(nextNumber, n + 1);

    const baseId = typeof m.id === "string" && m.id.trim() ? m.id.trim().slice(0, 80) : `mark-${n}`;
    let id = baseId;
    for (let suffix = 2; usedIds.has(id); suffix++) id = `${baseId}-${suffix}`;
    usedIds.add(id);

    const action =
      typeof m.action === "string" && (MARK_ACTIONS as readonly string[]).includes(m.action)
        ? (m.action as MarkAction)
        : undefined;

    out.push({
      id,
      n,
      slide: slideIndex + 1,
      slideId: slides[slideIndex]!.id,
      intent,
      tool,
      box,
      ...(points ? { points } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(action ? { action } : {}),
      ...(cleanLabel(m.label) ? { label: cleanLabel(m.label) } : {}),
    });
  }

  return out.sort((a, b) => a.n - b.n);
}

function resolveMarkSlide(p: ProjectState, mark: DrawMark): { index: number; slide: Slide } | null {
  const slides = p.manifest.slides as Slide[];
  if (mark.slideId) {
    const index = slides.findIndex((s) => s.id === mark.slideId);
    if (index >= 0) return { index, slide: slides[index]! };
  }
  const index = mark.slide - 1;
  if (index >= 0 && index < slides.length) return { index, slide: slides[index]! };
  return null;
}

function formatTarget(target: MarkTarget): string {
  const z = target.index !== undefined ? `, z${target.index + 1}` : "";
  if (target.relation === "inside") {
    return `@${target.elementId} (inside ${Math.round((target.coverage ?? 0) * 100)}%${z})`;
  }
  return `@${target.elementId} (${target.relation} ${Math.round(target.distance ?? 0)}px${z})`;
}

/** Compact markup block appended to the user message's `[context]`. */
export function markupContext(p: ProjectState, marks: DrawMark[]): string {
  const groups = new Map<number, { slide: Slide; marks: DrawMark[] }>();
  for (const mark of [...marks].sort((a, b) => a.n - b.n)) {
    const resolved = resolveMarkSlide(p, mark);
    if (!resolved) continue;
    const group = groups.get(resolved.index);
    if (group) group.marks.push(mark);
    else groups.set(resolved.index, { slide: resolved.slide, marks: [mark] });
  }
  if (groups.size === 0) return "";

  const lines = [
    "[markup] red = destructive (remove/replace/rewrite); cyan = change (add/move/resize/restyle/connect/emphasize). " +
      "Markup is persistent context: act on it only when the current request refers to it. " +
      "It is never slide content and must never be exported or restyled as an element.",
  ];
  for (const [index, group] of [...groups].sort((a, b) => a[0] - b[0])) {
    lines.push(`pg${index + 1} (slide ${group.slide.id}):`);
    for (const mark of group.marks) {
      const targets = resolveMarkTargets(group.slide, mark);
      const targetText = targets.length
        ? targets.map(formatTarget).join(", ")
        : "none (empty canvas region)";
      let geometry: string;
      if (mark.tool === "pin") {
        const point = mark.to ?? mark.from ?? centerOfBox(mark.box);
        geometry = `at=(${Math.round(point.x)},${Math.round(point.y)})`;
      } else if (mark.tool === "arrow") {
        const from = mark.from ?? mark.points?.[0];
        const to = mark.to ?? mark.points?.[mark.points.length - 1];
        geometry = from && to
          ? `(${Math.round(from.x)},${Math.round(from.y)})->(${Math.round(to.x)},${Math.round(to.y)})`
          : `box=(${Math.round(mark.box.x)},${Math.round(mark.box.y)},${Math.round(mark.box.w)},${Math.round(mark.box.h)})`;
      } else {
        geometry =
          `box=(${Math.round(mark.box.x)},${Math.round(mark.box.y)},` +
          `${Math.round(mark.box.w)},${Math.round(mark.box.h)})`;
      }
      const action = mark.action ? ` action=${mark.action}` : "";
      const label = mark.label ? ` label=${JSON.stringify(mark.label)}` : "";
      const color = mark.intent === "destructive" ? "red" : "cyan";
      lines.push(`  #${mark.n} ${color} ${mark.tool} ${geometry}${action}${label} targets=${targetText}`);
    }
  }
  return lines.join("\n");
}

/** Attach annotated screenshots for up to three marked slides to the user turn. */
async function captureMarkup(
  p: ProjectState,
  marks: DrawMark[],
): Promise<{ images: ProviderImage[]; note: string }> {
  const groups = new Map<number, { slide: Slide; marks: DrawMark[] }>();
  for (const mark of marks) {
    const resolved = resolveMarkSlide(p, mark);
    if (!resolved) continue;
    const group = groups.get(resolved.index);
    if (group) group.marks.push(mark);
    else groups.set(resolved.index, { slide: resolved.slide, marks: [mark] });
  }
  if (groups.size === 0) return { images: [], note: "" };

  const ordered = [...groups].sort((a, b) => a[0] - b[0]);
  const selected = ordered.slice(0, 3);
  const images: ProviderImage[] = [];
  const failures: string[] = [];

  for (const [index, group] of selected) {
    try {
      const capture = await captureSlide({
        manifest: p.manifest,
        slide: group.slide,
        slideIndex: index,
        assets: p.assets,
        marks: group.marks,
      });
      images.push({ mime: "image/png", data: Buffer.from(capture.bytes).toString("base64") });
    } catch (e) {
      failures.push(`pg${index + 1} (${e instanceof Error ? e.message : String(e)})`);
    }
  }

  const notes: string[] = [];
  if (failures.length > 0) {
    notes.push(
      `Annotated screenshot unavailable for ${failures.join(", ")}. ` +
        `Use the structured markup and find_elements instead.`,
    );
  }
  if (ordered.length > selected.length) {
    const rest = ordered.slice(selected.length).map(([index]) => `pg${index + 1}`).join(", ");
    notes.push(`Annotated screenshots are attached for the first three marked slides only; ${rest} are structured-only.`);
  }
  return { images, note: notes.join(" ") };
}


export async function runSession(
  stream: SSEStreamingApi,
  p: ProjectState,
  userMessage?: ProviderMessage,
  marks: DrawMark[] = [],
  resume?: { runId: string; approved?: boolean },
): Promise<void> {
  const useCodex = !resume && agentRuntime(p.model) === "codex";
  const session = p.session;
  const submitted = session.messages.slice();
  let result: Awaited<ReturnType<typeof runAgent>> | Awaited<ReturnType<typeof runCodexTurn>> | undefined;
  let connected = true;
  const deliver = async (event: string, data: unknown) => {
    if (!connected || stream.aborted) return;
    try { await stream.writeSSE({ event, data: JSON.stringify(data) }); }
    catch { connected = false; }
  };
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const emit = async (ev: AgentEvent) => {
    if (session.history && recordChatEvent(session.history, ev) && !saveTimer) {
      saveTimer = setTimeout(() => {
        saveTimer = undefined;
        try { saveProjectSession(p, { ...session, messages: submitted }); }
        catch (error) { console.error("[chat] could not checkpoint history:", error); }
      }, 500);
      saveTimer.unref();
    }
    await deliver(ev.type, ev);
  };
  try {
    if (userMessage && marks.length > 0) {
      const captured = await captureMarkup(p, marks);
      if (captured.images.length > 0) userMessage.images = captured.images;
      if (captured.note) userMessage.content += `\n${captured.note}`;
    }
    if (!useCodex) delete session.codexThread;
    const providerSession = session.chatId === "default" ? p.id : session.chatId;
    result = useCodex
      ? await runCodexTurn(p, emit)
      : await runAgent({ p, provider: getProvider(providerSession, p.model), emit, ...resume });
    if ("runId" in result && result.status === "paused") {
      await emit({ type: "notice", message: "This run is waiting for tool approval." });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[agent] run failed:", message);
    await emit({ type: "error", message });
  } finally {
    clearTimeout(saveTimer);
    if (userMessage) delete userMessage.images;
    if (result?.status !== "completed") session.messages = submitted;
    session.inFlight = false;
    try { saveProjectSession(p, session); }
    catch (error) {
      result = undefined;
      console.error("[chat] could not save history:", error);
      await deliver("error", { type: "error", message: "Could not save the conversation." });
    } finally { session.busy = false; }
  }
  if (result) await deliver("done", { type: "done", ...result });
}

chatRoutes.post("/projects/:id/chats", (c) => {
  const p = getProject(c.req.param("id") ?? "");
  return p ? c.json(createChat(p), 201) : c.json({ error: "project not found" }, 404);
});

chatRoutes.get("/projects/:id/chats/:chatId", (c) => {
  const p = getProject(c.req.param("id") ?? "");
  return p ? c.json(chatView(p, c.req.param("chatId"))) : c.json({ error: "project not found" }, 404);
});

chatRoutes.post("/projects/:id/chats/:chatId/select", (c) => {
  const p = getProject(c.req.param("id") ?? "");
  return p ? c.json(selectChat(p, c.req.param("chatId"))) : c.json({ error: "project not found" }, 404);
});

const sendMessage: Handler = async (c) => {
  const body = await c.req.json<ChatRequest>().catch(() => ({}) as ChatRequest);
  const p = getProject(c.req.param("id") ?? "");
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const session = getChat(p, c.req.param("chatId"));
  const pending = pendingChatRun(p, session.chatId);
  if (pending) return c.json({ error: "Resume or cancel the unfinished run first", runId: pending.id }, 409);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const annotations = normalizeAnnotations(body.annotations);
  const marks = normalizeMarks(body.marks, p.manifest.slides as Slide[]);
  if (!message && annotations.length === 0 && marks.length === 0) {
    return c.json({ error: "message required" }, 400);
  }

  const request = message || (marks.length > 0 ? "Edit the slides using the markup I drew." : "Review the annotated elements.");
  const userMessage: ProviderMessage = {
    role: "user",
    content: request + contextBlock(p, body.target, message, annotations, marks),
  };
  bindChat(p, session, userMessage, { kind: "user", text: message, annotations, marks });
  return streamSSE(c, async (stream) => {
    await runSession(stream, p, userMessage, marks);
  });
};
chatRoutes.post("/projects/:id/chat", sendMessage);
chatRoutes.post("/projects/:id/chats/:chatId/messages", sendMessage);

chatRoutes.get("/projects/:id/runs", (c) => {
  const p = getProject(c.req.param("id") ?? "");
  return p ? c.json(listRuns(p.id)) : c.json({ error: "project not found" }, 404);
});

chatRoutes.get("/projects/:id/runs/:runId", (c) => {
  if (!getProject(c.req.param("id"))) return c.json({ error: "project not found" }, 404);
  try { return c.json(loadRun(c.req.param("id"), c.req.param("runId"))); }
  catch { return c.json({ error: "run not found" }, 404); }
});

chatRoutes.get("/projects/:id/runs/:runId/events", (c) => {
  if (!getProject(c.req.param("id"))) return c.json({ error: "project not found" }, 404);
  try {
    const text = readFileSync(join(runDir(c.req.param("id"), c.req.param("runId")), "events.jsonl"), "utf8");
    return c.body(text, 200, { "Content-Type": "application/x-ndjson" });
  } catch { return c.json({ error: "trace not found" }, 404); }
});

chatRoutes.post("/projects/:id/runs/:runId/resume", async (c) => {
  const body = await c.req.json<{ approved?: unknown }>().catch(() => ({} as { approved?: unknown }));
  const p = getProject(c.req.param("id") ?? "");
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  let record;
  try { record = loadRun(p.id, c.req.param("runId")); }
  catch { return c.json({ error: "run not found" }, 404); }
  if (record.status === "completed" || record.status === "cancelled") return c.json({ error: "Run already completed or cancelled" }, 409);
  if (record.pending?.length && typeof body.approved !== "boolean") return c.json({ error: "approved must be an explicit boolean" }, 400);
  if (record.status === "paused" && record.deckHash !== hash(p.manifest)) {
    return c.json({ error: "The deck changed while this run was paused. Cancel it and send a new message to continue." }, 409);
  }
  if (record.model !== p.model) return c.json({ error: "Select the model used by this run before resuming." }, 409);
  const session = getChat(p, runChatId(record));
  if (session.completedRunId === record.id || (record.turnId && session.turnId !== record.turnId)) {
    return c.json({ error: "This run is already saved or has been superseded by a newer turn." }, 409);
  }
  bindChat(p, session);
  const resume = { runId: record.id, ...(typeof body.approved === "boolean" ? { approved: body.approved } : {}) };
  return streamSSE(c, async (stream) => { await runSession(stream, p, undefined, [], resume); });
});

chatRoutes.post("/projects/:id/runs/:runId/cancel", (c) => {
  const p = getProject(c.req.param("id") ?? "");
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "Wait for the active invocation to finish before cancelling" }, 409);
  try {
    const record = loadRun(p.id, c.req.param("runId"));
    if (record.status === "completed" || record.status === "cancelled") return c.json({ error: "Run already finished" }, 409);
    const chat = getChat(p, runChatId(record));
    if (chat.completedRunId === record.id || (record.turnId && chat.turnId !== record.turnId)) {
      return c.json({ error: "This run is already saved or has been superseded by a newer turn." }, 409);
    }
    const saved = readProjectSession(p.id, chat.chatId);
    const history = chat.history && [...chat.history, { kind: "system" as const, text: "Run cancelled." }];
    saveProjectSession(p, { ...saved, history, inFlight: false });
    Object.assign(chat, saved, { history, inFlight: false });
    record.status = "cancelled";
    record.stopReason = "user_cancelled";
    record.pending = [];
    record.updatedAt = new Date().toISOString();
    saveRun(record);
    new RunTrace(runDir(p.id, record.id), record).event("run.cancelled", {});
    return c.json(record);
  } catch { return c.json({ error: "run not found" }, 404); }
});

function cleanRewrite(raw: string): string {
  let text = raw.trim();
  text = text.replace(/^```(?:text|markdown)?\s*/i, "").replace(/\s*```$/i, "").trim();
  text = text.replace(/^rewritten (?:prompt|request)\s*:\s*/i, "").trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }
  return text.slice(0, 4000);
}

function fallbackRewrite(prompt: string): string {
  let text = prompt.trim().replace(/\s+/g, " ");
  if (!text) return text;
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (!/[.!?]$/.test(text)) text += ".";
  return text;
}

/**
 * Rewrite the composer draft, not the slide. This deliberately does not touch
 * the deck session, so asking for a clearer prompt can never start an edit.
 */
chatRoutes.post("/projects/:id/rewrite-prompt", async (c) => {
  const p = getProject(c.req.param("id") ?? "");
  if (!p) return c.json({ error: "project not found" }, 404);
  const body = await c.req.json<{ prompt?: unknown }>().catch(() => ({}) as { prompt?: unknown });
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) return c.json({ error: "prompt required" }, 400);

  const configured = process.env.AGENT_PROVIDER;
  const hasModel = configured === "opencode" || (configured === "openai" && Boolean(process.env.AGENT_API_KEY));
  if (!hasModel || agentRuntime(p.model) === "codex") return c.json({ prompt: fallbackRewrite(prompt) });

  try {
    const provider = getProvider(`${p.id}:rewrite`, p.model);
    const res = await provider.complete(
      [
        {
          role: "system",
          content:
            "You rewrite requests for an AI presentation editor. Preserve every concrete detail and the user's " +
            "intent. Make the request clear, specific and actionable, without inventing new requirements. " +
            "Return only the rewritten request as plain text — no preface, quotes, markdown fences, or explanation.",
        },
        { role: "user", content: prompt },
      ],
      [],
      {},
    );
    const rewritten = cleanRewrite(res.text ?? "");
    return c.json({ prompt: rewritten || fallbackRewrite(prompt) });
  } catch (e) {
    console.warn("[rewrite] model rewrite failed, using local fallback:", e instanceof Error ? e.message : e);
    return c.json({ prompt: fallbackRewrite(prompt) });
  }
});
