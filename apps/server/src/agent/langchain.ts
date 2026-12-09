import type {
  BaseChatModel,
  BindToolsInput,
} from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
  type MessageContent,
} from "@langchain/core/messages";
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOpenAI } from "@langchain/openai";
import type {
  AgentProvider,
  FinishReason,
  ProviderMessage,
  ProviderResponse,
  ProviderStreamOpts,
  ProviderUsage,
  ToolCall,
  ToolSpec,
} from "./provider.js";

/**
 * The gateway speaks three model protocols. Keep the routing decision in
 * provider.ts (where the model catalog lives) and pass it here.
 */
export type LangChainProtocol = "openai" | "responses" | "anthropic";

export interface LangChainProviderOptions {
  baseUrl?: string;
  apiKey: string;
  model: string;
  sessionId?: string;
  userAgent?: string;
  protocol: LangChainProtocol;
}

function parseArgs(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

/** Convert the harness's provider-neutral history into LangChain messages. */
export function toLangChainMessages(
  messages: ProviderMessage[],
  protocol: LangChainProtocol,
): BaseMessage[] {
  const convert = (m: ProviderMessage): BaseMessage => {
    if (m.role === "system") return new SystemMessage(m.content);

    if (m.role === "user") {
      if (!m.images?.length) return new HumanMessage(m.content);
      const content: Array<Record<string, unknown>> = [];
      if (m.content) content.push({ type: "text", text: m.content });
      for (const img of m.images) {
        // The OpenAI/Responses converters expect the legacy image_url block;
        // Anthropic's converter expects the standard image block.
        content.push(
          protocol === "anthropic"
            ? { type: "image", mimeType: img.mime, data: img.data }
            : {
                type: "image_url",
                image_url: { url: `data:${img.mime};base64,${img.data}` },
              },
        );
      }
      return new HumanMessage({ content: content as unknown as MessageContent });
    }

    if (m.role === "assistant") {
      return new AIMessage({
        content: m.content,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.id,
                name: tc.name,
                args: tc.args,
                type: "tool_call" as const,
              })),
            }
          : {}),
      });
    }

    return new ToolMessage({
      content: m.content,
      tool_call_id: m.toolCallId ?? "",
      ...(m.name ? { name: m.name } : {}),
    });
  };

  // The legacy Anthropic adapter hoists every system message into the
  // top-level `system` field. Preserve that behavior: some gateway models do
  // not accept mid-conversation system messages.
  if (protocol === "anthropic") {
    const system = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .filter(Boolean)
      .join("\n\n");
    const rest = messages.filter((m) => m.role !== "system").map(convert);
    return system ? [new SystemMessage(system), ...rest] : rest;
  }

  return messages.map(convert);
}

/** Format harness tool specs for the provider's `bindTools` input. */
export function formatToolSpecs(
  tools: ToolSpec[],
  protocol: LangChainProtocol,
): BindToolsInput[] {
  if (protocol === "anthropic") {
    return tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    })) as BindToolsInput[];
  }
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  })) as BindToolsInput[];
}

function bindTools(
  model: BaseChatModel,
  tools: ToolSpec[],
  protocol: LangChainProtocol,
): BaseChatModel {
  if (tools.length === 0 || typeof model.bindTools !== "function") return model;
  return model.bindTools(formatToolSpecs(tools, protocol)) as unknown as BaseChatModel;
}

/** Reasoning can arrive as a standard content block or provider metadata. */
function reasoningDeltas(chunk: AIMessageChunk): string[] {
  const out: string[] = [];
  for (const block of chunk.contentBlocks) {
    if (block.type === "reasoning" && typeof block.reasoning === "string" && block.reasoning) {
      out.push(block.reasoning);
    }
  }
  if (out.length > 0) return out;

  const extra = chunk.additional_kwargs as Record<string, unknown>;
  for (const key of ["reasoning_content", "reasoning", "thinking"]) {
    const value = extra[key];
    if (typeof value === "string" && value) out.push(value);
  }
  if (out.length > 0) return out;

  const meta = chunk.response_metadata as Record<string, unknown>;
  for (const key of ["reasoning_content", "reasoning", "thinking"]) {
    const value = meta[key];
    if (typeof value === "string" && value) out.push(value);
  }
  return out;
}

function errorMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if (typeof record.message === "string") return record.message;
    if (typeof record.code === "string") return record.code;
    try {
      return JSON.stringify(value).slice(0, 800);
    } catch {
      /* fall through */
    }
  }
  return String(value);
}

function finishReasonOf(
  message: AIMessageChunk | undefined,
  hasToolCalls: boolean,
): FinishReason {
  const meta = (message?.response_metadata ?? {}) as Record<string, unknown>;
  const incomplete = (meta.incomplete_details ?? {}) as Record<string, unknown>;
  const raw = String(
    meta.finish_reason ??
      meta.stop_reason ??
      incomplete.reason ??
      meta.status ??
      "",
  ).toLowerCase();

  if (raw.includes("content_filter") || raw.includes("refusal")) return "content_filter";
  if (
    raw.includes("length") ||
    raw.includes("max_tokens") ||
    raw.includes("max_output_tokens")
  ) {
    return "length";
  }
  if (raw === "failed" || raw === "error" || meta.error) return "error";
  if (hasToolCalls) return raw === "length" ? "length" : "tool_calls";
  if (!raw || ["stop", "end_turn", "stop_sequence", "completed", "success"].includes(raw)) {
    return "stop";
  }
  return "other";
}

function usageOf(message: AIMessageChunk | undefined, protocol: LangChainProtocol): ProviderUsage | undefined {
  const usage = message?.usage_metadata;
  const metadata = message?.response_metadata;
  const rawUsage = metadata?.usage as Record<string, number | null | undefined> | null | undefined;
  const responses = protocol === "responses";
  const cacheRead = usage?.input_token_details?.cache_read;
  // LangChain fills missing counts with zero when normalizing and merging
  // OpenAI usage. The terminal Responses event also normalizes absent usage.
  if (protocol !== "anthropic" && (rawUsage !== undefined || responses && Array.isArray(metadata?.output))) {
    if (!rawUsage || Object.keys(rawUsage).length === 0) return undefined;
    return {
      inputTokens: (responses ? rawUsage.input_tokens : rawUsage.prompt_tokens) ?? undefined,
      outputTokens: (responses ? rawUsage.output_tokens : rawUsage.completion_tokens) ?? undefined,
      totalTokens: rawUsage.total_tokens ?? undefined,
      ...(typeof cacheRead === "number" ? { cacheReadTokens: cacheRead } : {}),
    };
  }
  if (!usage) return undefined;
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    totalTokens: usage.total_tokens,
    ...(typeof cacheRead === "number" ? { cacheReadTokens: cacheRead } : {}),
  };
}

/**
 * LangChain-backed model I/O. This class deliberately implements the existing
 * `AgentProvider` contract so the loop, tools, SSE events, and deck store do
 * not change when the provider implementation is switched.
 */
export class LangChainProvider implements AgentProvider {
  private readonly model: BaseChatModel;
  private readonly protocol: LangChainProtocol;

  constructor(opts: { model: BaseChatModel; protocol: LangChainProtocol }) {
    this.model = opts.model;
    this.protocol = opts.protocol;
  }

  async complete(
    messages: ProviderMessage[],
    tools: ToolSpec[],
    opts?: ProviderStreamOpts,
  ): Promise<ProviderResponse> {
    const bound = bindTools(this.model, tools, this.protocol);
    let aggregated: AIMessageChunk | undefined;
    let streamedText = "";

    try {
      const stream = await bound.stream(toLangChainMessages(messages, this.protocol), { signal: opts?.signal });
      for await (const chunk of stream) {
        aggregated = aggregated ? aggregated.concat(chunk) : chunk;
        const delta = chunk.text ?? "";
        if (delta) {
          streamedText += delta;
          opts?.onText?.(delta);
        }
        for (const reasoning of reasoningDeltas(chunk)) opts?.onReasoning?.(reasoning);
      }
    } catch (e) {
      // LangChain wraps provider errors in several shapes. Keep the original
      // message available to the agent log without leaking credentials.
      throw new Error(`LangChain provider error: ${errorMessage(e)}`);
    }

    const text = aggregated?.text || streamedText;
    if (!streamedText && text) opts?.onText?.(text);

    const toolCalls: ToolCall[] = [...(aggregated?.tool_calls ?? []), ...(aggregated?.invalid_tool_calls ?? [])]
      .map((tc, i) => ({
        id: tc.id || `call_${i}`,
        name: tc.name ?? "",
        args: parseArgs(tc.args),
      }))
      .filter((tc) => tc.name !== "");

    const finishReason = finishReasonOf(aggregated, toolCalls.length > 0);
    if (finishReason === "error") {
      const meta = (aggregated?.response_metadata ?? {}) as Record<string, unknown>;
      throw new Error(`LangChain provider stopped the response: ${errorMessage(meta.error ?? meta)}`);
    }

    const usage = usageOf(aggregated, this.protocol);
    if (toolCalls.length > 0) {
      return {
        text: text || undefined,
        toolCalls,
        finishReason: finishReason === "length" ? "length" : "tool_calls",
        ...(usage ? { usage } : {}),
      };
    }

    return {
      text,
      finishReason: finishReason === "other" ? "stop" : finishReason,
      ...(usage ? { usage } : {}),
    };
  }
}

/**
 * The Anthropic SDK appends `/v1/messages` to `baseURL`. The gateway config is
 * stored as `.../v1` (the OpenAI convention), so strip that suffix here.
 */
export function anthropicBaseUrl(baseUrl?: string): string | undefined {
  if (!baseUrl) return undefined;
  return baseUrl.replace(/\/v1\/?$/i, "");
}

/** Build the model class for the gateway protocol. */
export function createLangChainProvider(opts: LangChainProviderOptions): AgentProvider {
  const headers = {
    ...(opts.userAgent ? { "User-Agent": opts.userAgent } : {}),
    ...(opts.sessionId ? { "x-opencode-session": opts.sessionId } : {}),
  };
  const configuration = {
    ...(opts.baseUrl ? { baseURL: opts.baseUrl } : {}),
    defaultHeaders: headers,
  };

  if (opts.protocol === "anthropic") {
    const anthropicBase = anthropicBaseUrl(opts.baseUrl);
    return new LangChainProvider({
      protocol: opts.protocol,
      model: new ChatAnthropic({
        model: opts.model,
        apiKey: opts.apiKey,
        maxTokens: 16000,
        maxRetries: 0,
        streaming: true,
        clientOptions: {
          ...configuration,
          ...(anthropicBase ? { baseURL: anthropicBase } : {}),
        },
      }),
    });
  }

  const model = new ChatOpenAI({
    model: opts.model,
    apiKey: opts.apiKey,
    streaming: true,
    streamUsage: process.env.AGENT_LANGCHAIN_STREAM_USAGE !== "off",
    maxRetries: 0,
    useResponsesApi: opts.protocol === "responses",
    configuration,
    ...(opts.protocol === "responses"
      ? {
          // Match the legacy Responses adapter: stateless conversation,
          // user-visible reasoning summaries, and no stored provider state.
          zdrEnabled: true,
          ...(process.env.AGENT_REASONING_SUMMARY === "off"
            ? {}
            : { reasoning: { summary: "auto" as const } }),
        }
      : {}),
  });

  return new LangChainProvider({ protocol: opts.protocol, model });
}
