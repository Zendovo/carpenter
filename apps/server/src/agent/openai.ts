import OpenAI from "openai";
import type {
  AgentProvider,
  FinishReason,
  ProviderMessage,
  ProviderResponse,
  ProviderStreamOpts,
  ToolSpec,
} from "./provider.js";

type OpenAIMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

function toOpenAI(messages: ProviderMessage[]): OpenAIMessage[] {
  return messages.map((m): OpenAIMessage => {
    if (m.role === "system") return { role: "system", content: m.content };
    if (m.role === "user") {
      if (m.images?.length) {
        return {
          role: "user",
          content: [
            ...(m.content ? [{ type: "text" as const, text: m.content }] : []),
            ...m.images.map((img) => ({
              type: "image_url" as const,
              image_url: { url: `data:${img.mime};base64,${img.data}` },
            })),
          ],
        } as OpenAIMessage;
      }
      return { role: "user", content: m.content };
    }
    if (m.role === "assistant") {
      return {
        role: "assistant",
        content: m.content || null,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.id,
                type: "function" as const,
                function: { name: tc.name, arguments: JSON.stringify(tc.args) },
              })),
            }
          : {}),
      };
    }
    return { role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content };
  });
}

export const safeJson = (s: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(s);
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Any OpenAI-compatible chat.completions endpoint (OpenAI, opencode Go, GLM, vLLM, Ollama, …). */
export class OpenAICompatProvider implements AgentProvider {
  private client: OpenAI;
  private model: string;

  constructor(opts: { baseUrl?: string; apiKey: string; model: string; sessionId?: string; userAgent?: string }) {
    this.client = new OpenAI({
      baseURL: opts.baseUrl,
      apiKey: opts.apiKey,
      defaultHeaders: {
        ...(opts.userAgent ? { "User-Agent": opts.userAgent } : {}),
        ...(opts.sessionId ? { "x-opencode-session": opts.sessionId } : {}),
      },
    });
    this.model = opts.model;
  }

  async complete(messages: ProviderMessage[], tools: ToolSpec[], opts?: ProviderStreamOpts): Promise<ProviderResponse> {
    const stream = await this.client.chat.completions.create({
      model: this.model,
      messages: toOpenAI(messages),
      ...(tools.length > 0
        ? {
            tools: tools.map((t) => ({
              type: "function" as const,
              function: { name: t.name, description: t.description, parameters: t.parameters },
            })),
          }
        : {}),
      stream: true,
    });

    let text = "";
    let finishReason: FinishReason = "other";
    const calls: ({ id: string; name: string; args: string } | undefined)[] = [];
    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      const delta = choice?.delta;
      if (delta?.content) {
        text += delta.content;
        opts?.onText?.(delta.content);
      }
      // DeepSeek/GLM/OpenRouter-compatible endpoints expose a reasoning channel
      // alongside normal content. Keep it out of the final assistant message.
      const reasoning = (delta as { reasoning_content?: unknown; reasoning?: unknown } | undefined)
        ?.reasoning_content ?? (delta as { reasoning?: unknown } | undefined)?.reasoning;
      if (typeof reasoning === "string" && reasoning) opts?.onReasoning?.(reasoning);

      for (const tc of delta?.tool_calls ?? []) {
        const i = tc.index ?? 0;
        calls[i] ??= { id: "", name: "", args: "" };
        if (tc.id) calls[i]!.id = tc.id;
        if (tc.function?.name) calls[i]!.name = tc.function.name;
        if (tc.function?.arguments) calls[i]!.args += tc.function.arguments;
      }
      const fr = choice?.finish_reason;
      if (fr === "tool_calls") finishReason = "tool_calls";
      else if (fr === "length") finishReason = "length";
      else if (fr === "content_filter") finishReason = "content_filter";
      else if (fr === "stop") finishReason = "stop";
    }

    const toolCalls = calls
      .filter((c): c is { id: string; name: string; args: string } => !!c && c.name !== "")
      .map((c, i) => ({ id: c.id || `call_${i}`, name: c.name, args: safeJson(c.args) }));
    if (toolCalls.length) {
      return { text: text || undefined, toolCalls, finishReason: finishReason === "length" ? "length" : "tool_calls" };
    }
    if (finishReason === "other") finishReason = "stop";
    return { text, finishReason };
  }
}
