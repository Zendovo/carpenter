export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ProviderMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Attached images, used for visual inspection results. */
  images?: ProviderImage[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
}

export interface ProviderImage {
  mime: string;
  /** Base64 payload (no data: prefix). */
  data: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProviderStreamOpts {
  onText?: (t: string) => void;
  /** Model reasoning / thinking summary, kept separate from the final answer. */
  onReasoning?: (t: string) => void;
}

export type FinishReason = "stop" | "length" | "tool_calls" | "content_filter" | "error" | "other";

export interface ProviderUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** Tokens served from a provider prompt cache, when reported. */
  cacheReadTokens?: number;
}

export interface ProviderResponse {
  text?: string;
  toolCalls?: ToolCall[];
  /** Why the provider stopped this turn, when it reports it. */
  finishReason?: FinishReason;
  /** Token usage for this call, when the provider reports it. */
  usage?: ProviderUsage;
}

export interface AgentProvider {
  complete(messages: ProviderMessage[], tools: ToolSpec[], opts?: ProviderStreamOpts): Promise<ProviderResponse>;
}

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveConnection } from "../state/model-settings.js";
import { DemoProvider } from "./demo.js";
import { createLangChainProvider, type LangChainProtocol } from "./langchain.js";
import { OpenAICompatProvider } from "./openai.js";
import { OpenAIResponsesProvider } from "./responses.js";
import { AnthropicCompatProvider } from "./anthropic.js";

export const DEFAULT_MODEL = "muse-spark-1.3-contributor";

/** The curated models shown first in the picker. Exact Go gateway ids. */
export const RECOMMENDED_MODELS: ModelOption[] = [
  {
    id: "muse-spark-1.3-contributor",
    name: "Muse",
    description: "Default · balanced speed and quality",
    recommended: true,
  },
  {
    id: "deepseek-v4.1-flash",
    name: "DeepSeek v4.1 Flash",
    description: "Fast, concise reasoning",
    recommended: true,
  },
  {
    id: "claude-haiku-5-5",
    name: "Haiku 5.5",
    description: "Fast Claude",
    recommended: true,
  },
  {
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    description: "Strong tool use",
    recommended: true,
  },
  {
    id: "minimax-m3",
    name: "MiniMax M3",
    description: "Alternative creative model",
    recommended: true,
  },
];

export interface ModelOption {
  id: string;
  name: string;
  description?: string;
  recommended?: boolean;
  /** Present in the live provider catalog (undefined when the catalog could not be fetched). */
  available?: boolean;
}

export interface ModelCatalog {
  provider: "opencode" | "openai" | "custom" | "demo";
  defaultModel: string;
  models: ModelOption[];
  fetched: boolean;
  error?: string;
}

/** Go models served on /v1/responses rather than /v1/chat/completions. */
const RESPONSES_MODELS = new Set([
  "grok-4.6",
  "grok-4.7",
  "gpt-5.6-luna",
  "gpt-6-luna",
  "muse-spark-1.2-contributor",
  "muse-spark-1.3-contributor",
]);

export function providerKind(): ModelCatalog["provider"] {
  return resolveConnection().provider;
}

export function defaultAgentModel(): string {
  return process.env.AGENT_MODEL?.trim() || DEFAULT_MODEL;
}

function providerImplementation(): "legacy" | "langchain" {
  return process.env.AGENT_PROVIDER_IMPL?.trim().toLowerCase() === "legacy"
    ? "legacy"
    : "langchain";
}

function protocolForModel(model: string): LangChainProtocol {
  // Claude models on the Go gateway accept only the Anthropic Messages protocol.
  if (/^claude-/i.test(model)) return "anthropic";
  return RESPONSES_MODELS.has(model) ? "responses" : "openai";
}

function makeProvider(opts: { baseUrl?: string; apiKey: string; model: string; sessionKey?: string }): AgentProvider {
  const common = {
    baseUrl: opts.baseUrl,
    apiKey: opts.apiKey,
    model: opts.model,
    sessionId: opts.sessionKey,
    userAgent: "pptthing/0.1.0",
  };
  return RESPONSES_MODELS.has(opts.model) ? new OpenAIResponsesProvider(common) : new OpenAICompatProvider(common);
}

function makeProviderForModel(opts: { baseUrl?: string; apiKey: string; model: string; sessionKey?: string }): AgentProvider {
  const common = {
    baseUrl: opts.baseUrl,
    apiKey: opts.apiKey,
    model: opts.model,
    sessionId: opts.sessionKey,
    userAgent: "pptthing/0.1.0",
  };
  if (providerImplementation() === "langchain") {
    return createLangChainProvider({ ...common, protocol: protocolForModel(opts.model) });
  }
  // Claude models on the Go gateway accept only the Anthropic Messages protocol.
  if (/^claude-/i.test(opts.model)) return new AnthropicCompatProvider(common);
  return makeProvider(opts);
}

/**
 * Read the opencode-go API key from opencode's own auth file — the key never
 * needs to be copied anywhere. Override path via OPENCODE_KEY_PATH, or provide
 * OPENCODE_API_KEY directly.
 */
/**
 * Provider selection. The UI can override the model and the model settings
 * modal can override the endpoint/key. If no key is available we fall back to
 * the deterministic offline demo provider.
 */
export function getProvider(sessionKey?: string, modelOverride?: string): AgentProvider {
  const conn = resolveConnection();
  if (!conn.apiKey) return new DemoProvider();
  const selected = modelOverride?.trim() || defaultAgentModel();
  return makeProviderForModel({
    baseUrl: conn.baseUrl,
    apiKey: conn.apiKey,
    model: selected,
    sessionKey: conn.provider === "opencode" ? sessionKey : undefined,
  });
}

interface CatalogCache {
  at: number;
  catalog: ModelCatalog;
}
let catalogCache: CatalogCache | null = null;
const CATALOG_TTL = 5 * 60 * 1000;

/** Ask the configured OpenAI-compatible endpoint for its `/models` list. */
async function fetchLiveModelIds(): Promise<{ ids: string[]; error?: string }> {
  const conn = resolveConnection();
  if (conn.provider === "demo" || !conn.apiKey) return { ids: [], error: "provider key not configured" };
  try {
    const res = await fetch(`${conn.baseUrl.replace(/\/$/, "")}/models`, {
      headers: {
        Authorization: `Bearer ${conn.apiKey}`,
        ...(conn.provider === "opencode" ? { "x-opencode-session": "pptthing-model-catalog" } : {}),
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return { ids: [], error: `models endpoint returned ${res.status}` };
    const body = (await res.json()) as { data?: { id?: unknown }[] };
    const ids = (body.data ?? [])
      .map((m) => (typeof m.id === "string" ? m.id : ""))
      .filter((id): id is string => id.length > 0);
    return { ids };
  } catch (e) {
    return { ids: [], error: e instanceof Error ? e.message : String(e) };
  }
}

/** Clear the catalog after a settings/model endpoint change. */
export function invalidateModelCatalog(): void {
  catalogCache = null;
}

/**
 * Live model catalog for the selector. Curated recommendations come first for
 * the opencode gateway; the rest of the provider's advertised models follow.
 * Falls back to the curated list or current default if the provider cannot be
 * reached.
 */
export async function getModelCatalog(force = false): Promise<ModelCatalog> {
  const now = Date.now();
  if (!force && catalogCache && now - catalogCache.at < CATALOG_TTL) return catalogCache.catalog;
  const conn = resolveConnection();
  const kind = conn.provider;
  const defaultModel = kind === "openai" || kind === "custom" ? defaultAgentModel() : defaultAgentModel();
  if (kind === "demo" || !conn.apiKey) {
    const catalog: ModelCatalog = {
      provider: "demo",
      defaultModel,
      models: RECOMMENDED_MODELS,
      fetched: false,
      error: "No provider key configured.",
    };
    catalogCache = { at: now, catalog };
    return catalog;
  }

  const live = await fetchLiveModelIds();
  const liveSet = new Set(live.ids);
  const models: ModelOption[] = [];

  if (kind === "opencode") {
    for (const rec of RECOMMENDED_MODELS) {
      models.push({
        ...rec,
        available: live.ids.length === 0 ? undefined : liveSet.has(rec.id),
      });
    }
  }
  const recommended = new Set(RECOMMENDED_MODELS.map((m) => m.id));
  for (const id of [...live.ids].sort()) {
    if (kind === "opencode" && recommended.has(id)) continue;
    models.push({ id, name: id, available: true });
  }
  if (models.length === 0) {
    models.push({ id: defaultModel, name: defaultModel, available: undefined });
  }

  const catalog: ModelCatalog = {
    provider: kind,
    defaultModel,
    models,
    fetched: live.ids.length > 0,
    ...(live.error ? { error: live.error } : {}),
  };
  catalogCache = { at: now, catalog };
  return catalog;
}
