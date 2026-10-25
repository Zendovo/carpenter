import OpenAI from "openai";
import type {
  AgentProvider,
  FinishReason,
  ProviderMessage,
  ProviderResponse,
  ProviderStreamOpts,
  ToolSpec,
} from "./provider.js";
import { safeJson } from "./openai.js";

type ResponseInput = OpenAI.Responses.ResponseInputItem;

function toResponsesInput(messages: ProviderMessage[]): { instructions: string; input: ResponseInput[] } {
  const instructions: string[] = [];
  const input: ResponseInput[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      instructions.push(m.content);
      continue;
    }
    if (m.role === "user") {
      if (m.images?.length) {
        input.push({
          role: "user",
          content: [
            ...(m.content ? [{ type: "input_text" as const, text: m.content }] : []),
            ...m.images.map((img) => ({
              type: "input_image" as const,
              image_url: `data:${img.mime};base64,${img.data}`,
            })),
          ],
        } as ResponseInput);
      } else {
        input.push({ role: "user", content: m.content });
      }
      continue;
    }
    if (m.role === "assistant") {
      if (m.content) input.push({ role: "assistant", content: m.content });
      for (const tc of m.toolCalls ?? []) {
        input.push({ type: "function_call", call_id: tc.id, name: tc.name, arguments: JSON.stringify(tc.args) });
      }
      continue;
    }
    input.push({ type: "function_call_output", call_id: m.toolCallId ?? "", output: m.content });
  }
  return { instructions: instructions.join("\n\n"), input };
}

/**
 * OpenAI Responses API adapter — required for Go models served on /v1/responses
 * (Muse Spark, Grok, GPT Luna). Stateless by design: store:false, so conversation
 * state lives only in our session, matching the chat-completions adapter's behavior.
 */
export class OpenAIResponsesProvider implements AgentProvider {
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
    const { instructions, input } = toResponsesInput(messages);
    const stream = await this.client.responses.create({
      model: this.model,
      ...(instructions ? { instructions } : {}),
      input,
      ...(tools.length > 0
        ? {
            tools: tools.map((t) => ({
              type: "function" as const,
              name: t.name,
              description: t.description,
              parameters: t.parameters,
              strict: false,
            })),
          }
        : {}),
      // Ask reasoning models for a user-visible summary. This is what the chat's
      // collapsible "Reasoning" block displays; the final answer stays separate.
      ...(process.env.AGENT_REASONING_SUMMARY === "off" ? {} : { reasoning: { summary: "auto" as const } }),
      store: false,
      stream: true,
    });

    type Acc = { id: string; name: string; args: string };
    const calls = new Map<string, Acc>();
    let text = "";
    let finishReason: FinishReason = "other";
    let reasoningSeen = false;

    const upsert = (item: Record<string, unknown>): void => {
      if (item.type !== "function_call") return;
      const key = String(item.id ?? item.call_id ?? item.name ?? `call_${calls.size}`);
      const prev = calls.get(key);
      const id = String(item.call_id ?? prev?.id ?? item.id ?? `call_${calls.size}`);
      const name = String(item.name ?? prev?.name ?? "");
      const args = typeof item.arguments === "string" ? item.arguments : prev?.args ?? "";
      calls.set(key, { id, name, args });
    };

    for await (const raw of stream) {
      // The SDK event union changes often; keep the adapter tolerant of newer
      // event names instead of silently ignoring them.
      const event = raw as unknown as Record<string, any>;
      const type = String(event.type ?? "");

      if (type === "response.output_text.delta" && typeof event.delta === "string") {
        text += event.delta;
        opts?.onText?.(event.delta);
      } else if (type === "response.output_text.done" && !text && typeof event.text === "string") {
        text = event.text;
        if (text) opts?.onText?.(text);
      } else if (type === "response.reasoning_summary_part.added") {
        if (Number(event.summary_index ?? 0) > 0) opts?.onReasoning?.("\n\n");
        reasoningSeen = true;
      } else if (type === "response.reasoning_summary_text.delta" && typeof event.delta === "string") {
        reasoningSeen = true;
        opts?.onReasoning?.(event.delta);
      } else if (type === "response.output_item.added" || type === "response.output_item.done") {
        if (event.item && typeof event.item === "object") upsert(event.item);
      } else if (type === "response.function_call_arguments.delta" && typeof event.delta === "string") {
        const key = String(event.item_id ?? "");
        let call = calls.get(key);
        if (!call) {
          call = { id: key, name: "", args: "" };
          calls.set(key, call);
        }
        call.args += event.delta;
      } else if (type === "response.function_call_arguments.done") {
        const key = String(event.item_id ?? "");
        let call = calls.get(key);
        if (!call) {
          call = { id: key, name: "", args: "" };
          calls.set(key, call);
        }
        if (typeof event.arguments === "string") call.args = event.arguments;
      } else if (type === "response.completed") {
        const response = event.response as Record<string, any> | undefined;
        for (const item of (response?.output ?? []) as Record<string, any>[]) {
          if (item?.type === "function_call") upsert(item);
          if (item?.type === "message" && !text) {
            const content = Array.isArray(item.content) ? item.content : [];
            const outputText = content
              .map((part: Record<string, any>) => (part?.type === "output_text" ? String(part.text ?? "") : ""))
              .join("");
            if (outputText) {
              text = outputText;
              opts?.onText?.(outputText);
            }
          }
          if (item?.type === "reasoning" && !reasoningSeen) {
            const summary = Array.isArray(item.summary) ? item.summary : [];
            const summaryText = summary
              .map((part: Record<string, any>) => String(part?.text ?? ""))
              .filter(Boolean)
              .join("\n\n");
            if (summaryText) {
              reasoningSeen = true;
              opts?.onReasoning?.(summaryText);
            }
          }
        }
        finishReason = calls.size > 0 ? "tool_calls" : "stop";
      } else if (type === "response.incomplete") {
        const reason = String(event.response?.incomplete_details?.reason ?? "");
        finishReason = reason.includes("content_filter") ? "content_filter" : "length";
        for (const item of (event.response?.output ?? []) as Record<string, any>[]) {
          if (item?.type === "function_call") upsert(item);
        }
      } else if (type === "response.failed" || type === "error") {
        const response = event.response as Record<string, any> | undefined;
        const error = response?.error ?? event.error ?? event;
        const message =
          typeof error?.message === "string"
            ? error.message
            : typeof error?.code === "string"
              ? error.code
              : JSON.stringify(error).slice(0, 500);
        throw new Error(`provider stopped the response: ${message}`);
      }
    }

    const toolCalls = [...calls.values()]
      .filter((c) => c.name !== "")
      .map((c, i) => ({ id: c.id || `call_${i}`, name: c.name, args: safeJson(c.args) }));
    if (toolCalls.length) {
      return { text: text || undefined, toolCalls, finishReason: finishReason === "length" ? "length" : "tool_calls" };
    }
    if (finishReason === "other") finishReason = "stop";
    return { text, finishReason };
  }

}
