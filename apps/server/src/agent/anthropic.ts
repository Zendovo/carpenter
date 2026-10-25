import type {
  AgentProvider,
  FinishReason,
  ProviderMessage,
  ProviderResponse,
  ProviderStreamOpts,
  ToolCall,
  ToolSpec,
} from "./provider.js";

type AnthropicContent =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

interface AnthropicMessage {
  role: "user" | "assistant";
  content: AnthropicContent[];
}

function safeJson(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Convert the harness's OpenAI-shaped message history to Anthropic messages. */
function toAnthropic(messages: ProviderMessage[]): { system: string; messages: AnthropicMessage[] } {
  const system: string[] = [];
  const out: AnthropicMessage[] = [];

  for (const m of messages) {
    if (m.role === "system") {
      if (m.content.trim()) system.push(m.content);
      continue;
    }
    if (m.role === "user") {
      const content: AnthropicContent[] = [];
      if (m.content) content.push({ type: "text", text: m.content });
      for (const img of m.images ?? []) {
        content.push({
          type: "image",
          source: { type: "base64", media_type: img.mime, data: img.data },
        });
      }
      out.push({ role: "user", content });
      continue;
    }
    if (m.role === "assistant") {
      const content: AnthropicContent[] = [];
      if (m.content) content.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls ?? []) {
        content.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.args });
      }
      if (content.length > 0) out.push({ role: "assistant", content });
      continue;
    }
    const block: AnthropicContent = {
      type: "tool_result",
      tool_use_id: m.toolCallId ?? "",
      content: m.content,
    };
    const prev = out[out.length - 1];
    if (prev && prev.role === "user" && prev.content.every((b) => b.type === "tool_result")) {
      prev.content.push(block);
    } else {
      out.push({ role: "user", content: [block] });
    }
  }

  return { system: system.join("\n\n"), messages: out };
}

/**
 * Anthropic Messages adapter (needed for Claude models on the Go gateway: they
 * reject both chat.completions and responses). Streaming is parsed directly so
 * tool_use blocks map back into the harness's common ToolCall shape.
 */
export class AnthropicCompatProvider implements AgentProvider {
  private baseUrl: string;
  private apiKey: string;
  private model: string;
  private sessionId?: string;

  constructor(opts: { baseUrl?: string; apiKey: string; model: string; sessionId?: string }) {
    this.baseUrl = (opts.baseUrl ?? "https://api.anthropic.com/v1").replace(/\/$/, "");
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.sessionId = opts.sessionId;
  }

  async complete(
    messages: ProviderMessage[],
    tools: ToolSpec[],
    opts?: ProviderStreamOpts,
  ): Promise<ProviderResponse> {
    const { system, messages: input } = toAnthropic(messages);
    const res = await fetch(`${this.baseUrl}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
        ...(this.sessionId ? { "x-opencode-session": this.sessionId } : {}),
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 16000,
        ...(system ? { system } : {}),
        messages: input,
        ...(tools.length > 0
          ? {
              tools: tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters,
              })),
            }
          : {}),
        stream: true,
      }),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      let detail = text.slice(0, 800);
      try {
        const body = JSON.parse(text) as { error?: { message?: string } };
        if (body.error?.message) detail = body.error.message;
      } catch {
        /* raw body */
      }
      throw new Error(`Anthropic provider returned ${res.status}: ${detail || res.statusText}`);
    }

    let text = "";
    let finishReason: FinishReason = "other";
    const blocks = new Map<number, { id: string; name: string; args: string; input?: Record<string, unknown> }>();

    const readSSE = async (): Promise<void> => {
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let split: number;
        while ((split = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          let data = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (!data) continue;
          let event: Record<string, any>;
          try {
            event = JSON.parse(data) as Record<string, any>;
          } catch {
            continue;
          }
          const type = String(event.type ?? "");

          if (type === "content_block_start") {
            const block = event.content_block as Record<string, any> | undefined;
            const index = Number(event.index ?? 0);
            if (block?.type === "tool_use") {
              blocks.set(index, {
                id: String(block.id ?? ""),
                name: String(block.name ?? ""),
                args: "",
                ...(block.input && typeof block.input === "object"
                  ? { input: block.input as Record<string, unknown> }
                  : {}),
              });
            }
          } else if (type === "content_block_delta") {
            const delta = event.delta as Record<string, any> | undefined;
            const index = Number(event.index ?? 0);
            if (delta?.type === "text_delta" && typeof delta.text === "string") {
              text += delta.text;
              opts?.onText?.(delta.text);
            } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
              const block = blocks.get(index);
              if (block) block.args += delta.partial_json;
            } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
              opts?.onReasoning?.(delta.thinking);
            }
          } else if (type === "content_block_stop") {
            const index = Number(event.index ?? 0);
            const block = blocks.get(index);
            if (block && !block.args) {
              // Some gateways deliver the complete input on content_block_start.
              block.args = JSON.stringify(block.input ?? {});
            }
          } else if (type === "message_delta") {
            const reason = String(event.delta?.stop_reason ?? "");
            if (reason === "tool_use") finishReason = "tool_calls";
            else if (reason === "max_tokens") finishReason = "length";
            else if (reason === "refusal") finishReason = "content_filter";
            else if (reason === "end_turn" || reason === "stop_sequence") finishReason = "stop";
            else if (reason) finishReason = "other";
          } else if (type === "error") {
            const message = String(event.error?.message ?? event.message ?? "unknown Anthropic stream error");
            throw new Error(`Anthropic provider error: ${message}`);
          }
        }
      }
    };

    await readSSE();

    const toolCalls: ToolCall[] = [...blocks.values()]
      .filter((b) => b.name !== "")
      .map((b, i) => ({
        id: b.id || `call_${i}`,
        name: b.name,
        args: safeJson(b.args || JSON.stringify(b.input ?? {})),
      }));
    if (toolCalls.length > 0) {
      return {
        text: text || undefined,
        toolCalls,
        finishReason: (finishReason as FinishReason) === "length" ? "length" : "tool_calls",
      };
    }
    if ((finishReason as FinishReason) === "other") finishReason = "stop";
    return { text, finishReason };
  }
}
