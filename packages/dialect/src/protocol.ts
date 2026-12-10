import type { PatchOp } from "./patch.js";
import type { Diagnostic } from "./check.js";
import type { Box } from "./types.js";

/** Default model selection for the local Codex runtime. */
export const CODEX_MODEL = "codex-subscription";
export type AgentRuntime = "codex" | "api";

export function agentRuntime(model: string | null): AgentRuntime {
  return model === CODEX_MODEL || model?.startsWith(`${CODEX_MODEL}:`) ? "codex" : "api";
}

/**
 * Agent event vocabulary — the SSE contract shared by apps/server and apps/web.
 * One chat endpoint, many event types; complexity lives in the vocabulary.
 */
export interface ToolImageRef {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
}

export type AgentEvent =
  | { type: "assistant_delta"; text: string }
  | { type: "assistant_reasoning" }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call"; name: string; args: unknown }
  | { type: "tool_result"; name: string; ok: boolean; summary: string; images?: ToolImageRef[] }
  | { type: "patch_applied"; scope: "slide" | "deck"; slideId?: string; ops: PatchOp[]; actor: "agent" | "user" }
  | { type: "diagnostics"; items: Diagnostic[] }
  | { type: "notice"; message: string }
  | { type: "done"; reason?: string }
  | { type: "error"; message: string };

export interface ChatTarget {
  slide?: number;
  elementId?: string;
}

/** A selected element attached to the composer and sent with the next message. */
export interface ChatAnnotation {
  /** 1-based slide number, matching ChatTarget.slide. */
  slide: number;
  elementId: string;
  /** Optional comment authored for the annotated element. */
  text?: string;
}

/**
 * Sketch markup is a prompt input layer: it is drawn over the deck, sent to the
 * agent as intent + geometry, and never stored in the deck or exported.
 */
export const MARK_INTENTS = ["destructive", "change"] as const;
export type MarkIntent = (typeof MARK_INTENTS)[number];

export const MARK_TOOLS = ["pen", "arrow", "rect", "ellipse", "pin"] as const;
export type MarkTool = (typeof MARK_TOOLS)[number];

export const MARK_ACTIONS = [
  "remove",
  "replace",
  "rewrite",
  "move",
  "resize",
  "restyle",
  "add",
  "connect",
  "emphasize",
  "explain",
  "change",
] as const;
export type MarkAction = (typeof MARK_ACTIONS)[number];

/** Actions offered for each intent in the per-mark editor. */
export const DESTRUCTIVE_MARK_ACTIONS: MarkAction[] = ["remove", "replace", "rewrite"];
export const CONSTRUCTIVE_MARK_ACTIONS: MarkAction[] = [
  "move",
  "resize",
  "restyle",
  "add",
  "connect",
  "emphasize",
  "explain",
  "change",
];

export interface MarkPoint {
  /** Absolute canvas px. */
  x: number;
  y: number;
}

/** Server-resolved evidence for which element(s) a mark touches. */
export interface MarkTarget {
  elementId: string;
  /** Element array index (0-based); later entries paint above earlier ones. */
  index?: number;
  /** Part of the target covered by a region mark, 0..1. */
  coverage?: number;
  /** Distance in px for point/arrow/pin marks; 0 means inside. */
  distance?: number;
  /** For arrows, which end of the mark touched the element. */
  relation: "inside" | "source" | "target";
}

export interface DrawMark {
  id: string;
  /** Stable number shown on the canvas and referenced in prompts. */
  n: number;
  /** 1-based slide ordinal at draw time. `slideId` wins if the deck was reordered. */
  slide: number;
  slideId?: string;
  intent: MarkIntent;
  tool: MarkTool;
  /** Canvas px. */
  box: Box;
  /** Pen path, absolute canvas px. */
  points?: MarkPoint[];
  /** Arrow source/sink; for a pin, the anchor. */
  from?: MarkPoint;
  to?: MarkPoint;
  action?: MarkAction;
  /** Optional short instruction from the user. */
  label?: string;
  /** Resolved at send time by the server; never trusted from the client. */
  targets?: MarkTarget[];
}

export interface ChatRequest {
  message: string;
  target?: ChatTarget;
  annotations?: ChatAnnotation[];
  marks?: DrawMark[];
}

export interface MeasureRequest {
  diagnostics: Diagnostic[];
}

/** Items displayed in a saved conversation, independent of provider context. */
export interface ChatMessage {
  kind: "user" | "assistant" | "reasoning" | "system" | "tool";
  text?: string;
  annotations?: ChatAnnotation[];
  marks?: DrawMark[];
  collapsed?: boolean;
  tool?: {
    name: string;
    args?: unknown;
    ok?: boolean;
    summary?: string;
    images?: ToolImageRef[];
  };
}

export interface ChatView {
  id: string;
  chats: { id: string; title: string }[];
  messages: ChatMessage[];
  busy: boolean;
  runningChatId?: string;
  pendingRun?: { id: string; status: "paused" | "running"; approvals: { name: string; args: unknown }[] };
}
