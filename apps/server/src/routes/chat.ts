import { Hono } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import { agentRuntime, type AgentEvent, type ChatAnnotation, type ChatRequest, type Slide } from "@carpenter/dialect";
import { getProvider, type ProviderMessage } from "../agent/provider.js";
import { runCodexTurn } from "../agent/codex.js";
import { saveProjectSession } from "../state/persist.js";
import { runAgent } from "../agent/loop.js";
import { getProject, resolveSlide, type ProjectState } from "../state/store.js";

export const chatRoutes = new Hono();

export function contextBlock(
  p: ProjectState,
  target?: ChatRequest["target"],
  message?: string,
  annotations: ChatAnnotation[] = [],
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

export async function runSession(stream: SSEStreamingApi, p: ProjectState, userMessage?: ProviderMessage): Promise<void> {
  const useCodex = agentRuntime(p.model) === "codex";
  p.session.busy = true;
  try {
    const emit = async (ev: AgentEvent) => {
      await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
    };
    if (useCodex) {
      await runCodexTurn(p, emit);
    } else {
      const hadCodexThread = Boolean(p.session.codexThread);
      delete p.session.codexThread;
      await runAgent({ p, provider: getProvider(p.id, p.model), emit });
      if (hadCodexThread) saveProjectSession(p);
    }
    await stream.writeSSE({ event: "done", data: JSON.stringify({ type: "done" }) });
  } catch (e) {
    if (useCodex && userMessage) {
      const index = p.session.messages.indexOf(userMessage);
      if (index >= 0) p.session.messages.splice(index, 1);
    }
    const message = e instanceof Error ? e.message : String(e);
    console.error("[agent] run failed:", message);
    await stream.writeSSE({
      event: "error",
      data: JSON.stringify({ type: "error", message }),
    });
  } finally {
    p.session.busy = false;
  }
}

chatRoutes.post("/projects/:id/chat", async (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const body = await c.req.json<ChatRequest>().catch(() => ({}) as ChatRequest);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const annotations = normalizeAnnotations(body.annotations);
  if (!message && annotations.length === 0) return c.json({ error: "message required" }, 400);

  const request = message || "Review the annotated elements.";
  const userMessage: ProviderMessage = {
    role: "user",
    content: request + contextBlock(p, body.target, message, annotations),
  };
  p.session.messages.push(userMessage);
  p.session.busy = true;
  return streamSSE(c, async (stream) => {
    await runSession(stream, p, userMessage);
  });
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
  const p = getProject(c.req.param("id"));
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
