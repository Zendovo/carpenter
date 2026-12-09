import type { AgentEvent } from "@carpenter/dialect";
import { systemPrompt } from "./prompt.js";
import { executeTool, toolSpecs, type ToolResult } from "./tools.js";
import type { AgentProvider, ProviderImage, ProviderMessage, ToolCall, ToolSpec } from "./provider.js";
import type { ProjectState } from "../state/store.js";

export interface RunOpts {
  p: ProjectState;
  provider: AgentProvider;
  emit: (ev: AgentEvent) => Promise<void> | void;
  maxIter?: number;
  maxToolCalls?: number;
  maxWallMs?: number;
  /** Existing run to resume from its durable checkpoint. */
  runId?: string;
  approved?: boolean;
  approvalTools?: string[];
  review?: boolean;
  reviewProvider?: AgentProvider;
}

type DriveSession = Pick<ProjectState, "id" | "model" | "session">;

type DriveState = { p: ProjectState; backend?: undefined } | {
  p: DriveSession;
  backend: { prompt: string; tools: ToolSpec[]; slideCount: () => number };
  execute: (tc: ToolCall) => Promise<ToolResult>;
};

export type DriveOpts = Omit<RunOpts, "p"> & DriveState & {
  execute?: (tc: ToolCall) => Promise<ToolResult>;
  elapsedMs?: () => number;
  onStop?: (reason: string) => void;
};

export { runAgent } from "./runtime.js";

/**
 * Generous defaults for real deck work. A deck usually needs many reads,
 * patches, checks and measurement repairs; these are safety rails, not a
 * normal per-task stop. Override with AGENT_MAX_* env vars.
 */
const DEFAULT_MAX_ITER = 100;
const DEFAULT_MAX_TOOL_CALLS = 320;
const DEFAULT_MAX_WALL_MS = 20 * 60 * 1000;
const MAX_CONTINUATIONS = 3;
const MAX_NUDGES = 2;

const WRAP_UP =
  "You are at the end of this task's runtime budget. Do NOT call tools. Summarize what you completed, " +
  "list anything still unresolved, and stop. The deck state is already saved.";

const MUTATION_TOOLS = new Set([
  "patch_slide",
  "add_slide",
  "delete_slide",
  "reorder_slides",
  "set_bg",
  "set_furniture",
  "add_chart",
  "add_table",
  "add_shape",
  "add_sequence_diagram",
  "add_flowchart",
  "add_composition",
  "add_timeline",
  "set_transition",
]);

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const signature = (tc: ToolCall): string => `${tc.name}:${JSON.stringify(tc.args)}`;

function log(...args: unknown[]): void {
  if (process.env.AGENT_LOG === "off") return;
  console.info("[agent]", ...args);
}

/** Pull the user's actual request out of the context block appended by the route. */
function lastUserRequest(p: DriveSession): string {
  for (let i = p.session.messages.length - 1; i >= 0; i--) {
    const m = p.session.messages[i]!;
    if (m.role === "user") return m.content.split("[context]")[0]!.trim();
  }
  return "";
}

/** "a 6-slide deck", "6 slides", "six-slide" is intentionally not guessed. */
function requestedSlideCount(text: string): number | null {
  if (!/\b(deck|slides?|presentation)\b/i.test(text)) return null;
  const m = text.match(/\b(\d{1,2})[\s-]*(?:slide|slides)\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 && n <= 30 ? n : null;
}

function looksLikeProgressOnly(text: string): boolean {
  const tail = text.trim().slice(-220);
  if (!tail) return false;
  if (/\b(done|finished|completed|created|added|updated|fixed|ready)\b/i.test(tail)) return false;
  return /(?:^|\n)\s*(?:next|now|then)[,:\s]|(?:I'?ll|I will|let me|continuing|going to)\b[^.!?\n]*[.!?]?\s*$/i.test(
    tail,
  );
}

function driveBackend(opts: DriveOpts) {
  if (opts.backend) return { ...opts.backend, execute: opts.execute };
  const { p, emit } = opts;
  return {
    prompt: systemPrompt(),
    tools: toolSpecs(),
    slideCount: () => p.manifest.slides.length,
    execute: opts.execute ?? ((tc: ToolCall) => executeTool(tc.name, tc.args, { p, emit })),
  };
}

/**
 * The agent loop: model → tool calls → harness executes against deck state →
 * diagnostics fed back as tool results → repeat until the model finishes.
 *
 * A no-tool response is normally final, but the harness distinguishes an actual
 * final answer from provider truncation, empty turns, and a model that stops
 * after a progress update. This is what keeps a long deck build from silently
 * ending halfway through.
 */
export async function driveLoop(opts: DriveOpts): Promise<void> {
  const { p, provider, emit } = opts;
  const messages = p.session.messages;
  const { tools, slideCount, execute, prompt } = driveBackend(opts);
  if (messages[0]?.role !== "system") messages.unshift({ role: "system", content: prompt });

  const maxIter = opts.maxIter ?? envInt("AGENT_MAX_ITER", DEFAULT_MAX_ITER);
  const maxToolCalls = opts.maxToolCalls ?? envInt("AGENT_MAX_TOOL_CALLS", DEFAULT_MAX_TOOL_CALLS);
  const maxWallMs = opts.maxWallMs ?? envInt("AGENT_MAX_WALL_MS", DEFAULT_MAX_WALL_MS);
  const started = Date.now();
  const userRequest = lastUserRequest(p);
  const requestedSlides = requestedSlideCount(userRequest);
  // Strip explicit read-only instructions before looking for mutation verbs;
  // "do not edit, just inspect" must not trigger the completion guard.
  const intentText = userRequest
    .replace(/\b(?:do not|don't|dont)\s+(?:edit|change|modify|update|touch|rewrite|alter)\b[^.!?\n]*/gi, "")
    .replace(/\bwithout\s+(?:editing|changing|modifying|updating|touching|rewriting)\b[^.!?\n]*/gi, "")
    .replace(/\bno\s+(?:changes|edits|modifications|updates)\b[^.!?\n]*/gi, "");
  const mutatingRequest =
    /\b(add|make|create|build|generate|design|edit|change|update|fix|rewrite|redesign|restyle|delete|remove|reorder|move|resize|set)\b/i.test(
      intentText,
    );

  let toolCalls = 0;
  let lastSig = "";
  let repeats = 0;
  let sawMutation = false;
  let continuations = 0;
  let nudges = 0;
  let emptyTurns = 0;
  let ephemeralVisual: ProviderMessage | null = null;
  p.session.visualReviews = 0;

  log(
    `start project=${p.id.slice(0, 8)} model=${p.model} iter=${maxIter} tools=${maxToolCalls} ` +
      `wall=${Math.round(maxWallMs / 1000)}s requestedSlides=${requestedSlides ?? "?"}`,
  );

  const onReasoning = (text: string) => {
    if (text) void emit({ type: "reasoning_delta", text });
  };

  const dropEphemeralVisual = (): void => {
    if (!ephemeralVisual) return;
    const idx = messages.indexOf(ephemeralVisual);
    if (idx >= 0) messages.splice(idx, 1);
    ephemeralVisual = null;
  };

  const wrapUp = async (reason: string): Promise<void> => {
    opts.onStop?.(reason);
    log(`wrap-up: ${reason}`);
    await emit({
      type: "notice",
      message: `Agent reached its runtime limit (${reason}) and is wrapping up with a summary.`,
    });
    const res = await provider.complete(
      [...messages, { role: "system", content: `${WRAP_UP}\nHarness note: ${reason}.` }],
      [],
      {
        onText: (t) => void emit({ type: "assistant_delta", text: t }),
        onReasoning,
      },
    );
    const text = res.text?.trim()
      ? res.text
      : "I reached the runtime limit before finishing. The deck state so far is saved; send a follow-up to continue.";
    if (!res.text?.trim()) await emit({ type: "assistant_delta", text });
    messages.push({ role: "assistant", content: text });
  };

  const overBudget = (): string | null => {
    if (toolCalls >= maxToolCalls) return `tool-call budget reached (${maxToolCalls})`;
    if ((opts.elapsedMs?.() ?? Date.now() - started) >= maxWallMs) return `time budget reached (${Math.round(maxWallMs / 1000)}s)`;
    return null;
  };

  /** Decide whether a text-only turn is actually a premature stop. */
  const completionNudge = (text: string): string | null => {
    const currentSlides = slideCount();
    if (requestedSlides !== null && currentSlides < requestedSlides) {
      return (
        `The user asked for ${requestedSlides} slide(s), but the deck currently has ${slideCount}. ` +
        "Continue building the remaining slides with tools, verify them, and only then summarize. " +
        "Do not stop at a progress update."
      );
    }
    if (mutatingRequest && !sawMutation) {
      return (
        "You have not applied any deck changes yet. Continue by calling the appropriate tools, " +
        "verify the result, and then summarize. Do not answer a deck-editing request with prose only."
      );
    }
    if (looksLikeProgressOnly(text)) {
      return (
        "Your last message was a progress update, not a completed result. Continue the task now " +
        "with the necessary tool calls, verify the deck, and then give the final summary."
      );
    }
    return null;
  };

  for (let i = 0; i < maxIter; i++) {
    // Reserve the tail of the loop for a clean, tool-free summary.
    const budget = overBudget();
    if (budget || i >= maxIter - 2) {
      await wrapUp(budget ?? `iteration budget reached (${maxIter} rounds)`);
      return;
    }

    const streamOpts = {
      onText: (t: string) => {
        void emit({ type: "assistant_delta", text: t });
      },
      onReasoning,
    };
    let res;
    try {
      res = await provider.complete(messages, tools, streamOpts);
    } catch (e) {
      if (!ephemeralVisual) throw e;
      // Some models reject image input. The screenshot remains available in the
      // UI and tool summary, but this model continues with text diagnostics.
      log(`provider rejected visual input; retrying without images: ${e instanceof Error ? e.message : String(e)}`);
      dropEphemeralVisual();
      await emit({
        type: "notice",
        message: "The selected model rejected the screenshot; continuing with text diagnostics.",
      });
      res = await provider.complete(messages, tools, streamOpts);
    }
    dropEphemeralVisual();
    log(
      `round=${i + 1} finish=${res.finishReason ?? "?"} tools=${res.toolCalls?.length ?? 0} ` +
        `text=${res.text?.length ?? 0} toolCount=${toolCalls} tokens=${res.usage?.totalTokens ?? "?"}`,
    );

    // The output limit can cut a response off before a tool call is complete.
    // Never execute truncated tool calls; ask the model to continue with a
    // smaller payload instead.
    if (res.finishReason === "length") {
      continuations++;
      if (res.text) {
        messages.push({ role: "assistant", content: res.text });
        await emit({ type: "assistant_reasoning" });
      }
      log(`truncated output; continuation ${continuations}/${MAX_CONTINUATIONS}`);
      if (continuations > MAX_CONTINUATIONS) {
        await wrapUp("the provider repeatedly hit its output-token limit");
        return;
      }
      await emit({
        type: "notice",
        message: "The model hit its output limit; continuing automatically with a smaller step.",
      });
      messages.push({
        role: "system",
        content:
          "Your previous response was cut off by the provider's output limit. Continue the task from " +
          "where you stopped. Prefer smaller tool payloads: use add_slide {layout,title?} instead of " +
          "sending a full slide document, and split large patches into smaller calls. Do not repeat " +
          "the entire deck or summarize yet.",
      });
      continue;
    }

    if (res.finishReason === "content_filter") {
      throw new Error("The model response was blocked by the provider's content filter.");
    }
    if (res.finishReason === "error") {
      throw new Error("The model provider reported an error without a response.");
    }

    if (res.toolCalls && res.toolCalls.length > 0) {
      // Detect a stuck model before committing the assistant message: a third
      // identical consecutive call would otherwise leave dangling tool calls.
      let stuck: string | null = null;
      let scanSig = lastSig;
      let scanRepeats = repeats;
      for (const tc of res.toolCalls) {
        const s = signature(tc);
        if (s === scanSig) scanRepeats++;
        else {
          scanSig = s;
          scanRepeats = 1;
        }
        if (scanRepeats >= 3) {
          stuck = tc.name;
          break;
        }
      }
      if (stuck) {
        await wrapUp(`the model repeated the ${stuck} tool with identical arguments; execution was stopped`);
        return;
      }

      // Assistant prose on a tool-call turn is process commentary, not the final
      // answer. Fold it into the collapsible reasoning block.
      if (res.text?.trim()) await emit({ type: "assistant_reasoning" });
      messages.push({ role: "assistant", content: res.text ?? "", toolCalls: res.toolCalls });
      const visualImages: ProviderImage[] = [];
      for (const tc of res.toolCalls) {
        const s = signature(tc);
        if (s === lastSig) repeats++;
        else {
          lastSig = s;
          repeats = 1;
        }
        toolCalls++;
        await emit({ type: "tool_call", name: tc.name, args: tc.args });
        // Complete every call/result pair even when a model returns a batch
        // larger than the remaining budget. Refused calls never execute.
        const out = toolCalls > maxToolCalls
          ? { ok: false, summary: "TOOL_BUDGET: execution skipped; summarize the saved work." }
          : await execute(tc);
        if (out.ok && MUTATION_TOOLS.has(tc.name)) sawMutation = true;
        messages.push({ role: "tool", toolCallId: tc.id, name: tc.name, content: out.summary });
        for (const img of out.images ?? []) {
          visualImages.push({ mime: img.mime, data: img.data });
        }
        await emit({
          type: "tool_result",
          name: tc.name,
          ok: out.ok,
          summary: out.summary,
          ...(out.images?.length
            ? {
                images: out.images.map((img) => ({
                  url: img.url,
                  ...(img.alt ? { alt: img.alt } : {}),
                  width: img.width,
                  height: img.height,
                })),
              }
            : {}),
        });
      }
      if (visualImages.length > 0) {
        ephemeralVisual = {
          role: "user",
          content:
            "Visual inspection attachment(s) are included with this turn. Use the rendered image(s) to " +
            "judge hierarchy, spacing, contrast, crop and overall composition. Do not ask for HTML; patch " +
            "the deck and re-inspect only after a meaningful change.",
          images: visualImages,
        };
        messages.push(ephemeralVisual);
      }
      emptyTurns = 0;
      continue;
    }

    // No tool call and no text. Some gateways emit this for a dropped/failed
    // stream; do not treat it as a successful final answer.
    if (!res.text?.trim()) {
      emptyTurns++;
      log(`empty turn ${emptyTurns}/2 finish=${res.finishReason ?? "?"}`);
      if (emptyTurns > 2) {
        throw new Error("The model returned no text and no tool calls repeatedly; the provider stream may be incomplete.");
      }
      messages.push({
        role: "system",
        content:
          "Your last turn was empty. Continue the task: call the necessary tools to finish the deck, " +
          "then verify it. If you are truly finished, provide the final summary now.",
      });
      continue;
    }

    messages.push({ role: "assistant", content: res.text });

    const nudge = completionNudge(res.text);
    if (nudge && nudges < MAX_NUDGES) {
      nudges++;
      log(`completion nudge ${nudges}/${MAX_NUDGES}`);
      await emit({ type: "assistant_reasoning" });
      await emit({
        type: "notice",
        message: "The agent stopped before the deck was complete; continuing automatically.",
      });
      messages.push({ role: "system", content: nudge });
      continue;
    }

    opts.onStop?.(nudge ? "incomplete_after_nudges" : "completed");
    log(`done project=${p.id.slice(0, 8)} rounds=${i + 1} toolCalls=${toolCalls} nudges=${nudges}`);
    return;
  }

  // Only reachable if maxIter is very small; still end with a summary rather than an error.
  await wrapUp("iteration budget exhausted");
}
