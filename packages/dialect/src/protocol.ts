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

export interface ChatRequest {
  message: string;
  target?: ChatTarget;
  annotations?: ChatAnnotation[];
}

export interface MeasureRequest {
  diagnostics: Diagnostic[];
}
