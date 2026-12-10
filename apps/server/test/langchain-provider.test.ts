import test from "node:test";
import assert from "node:assert/strict";
import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { FakeListChatModel, FakeStreamingChatModel } from "@langchain/core/utils/testing";
import { ChatGenerationChunk } from "@langchain/core/outputs";
import {
  LangChainProvider,
  anthropicBaseUrl,
  formatToolSpecs,
  toLangChainMessages,
} from "../src/agent/langchain.js";
import { getProvider, type ProviderMessage, type ToolSpec } from "../src/agent/provider.js";

const TOOL: ToolSpec = {
  name: "read_deck",
  description: "Read the deck manifest.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

test("langchain: converts text, images, assistant tool calls and tool results", () => {
  const messages: ProviderMessage[] = [
    { role: "system", content: "You are a deck editor." },
    {
      role: "user",
      content: "Look at this",
      images: [{ mime: "image/png", data: "aGVsbG8=" }],
    },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call-1", name: "read_deck", args: { slide: 1 } }],
    },
    { role: "tool", toolCallId: "call-1", name: "read_deck", content: "ok" },
  ];

  const converted = toLangChainMessages(messages, "openai");

  assert.equal(converted.length, 4);
  assert.ok(converted[0] instanceof SystemMessage);
  assert.ok(converted[1] instanceof HumanMessage);
  assert.ok(Array.isArray(converted[1].content));
  assert.deepEqual(converted[1].content, [
    { type: "text", text: "Look at this" },
    {
      type: "image_url",
      image_url: { url: "data:image/png;base64,aGVsbG8=" },
    },
  ]);
  assert.deepEqual((converted[2] as AIMessage).tool_calls, [
    { id: "call-1", name: "read_deck", args: { slide: 1 }, type: "tool_call" },
  ]);
  assert.ok(converted[3] instanceof ToolMessage);
  assert.equal((converted[3] as ToolMessage).tool_call_id, "call-1");
});

test("langchain: uses the Anthropic image block shape for Claude", () => {
  const converted = toLangChainMessages(
    [
      {
        role: "user",
        content: "Look",
        images: [{ mime: "image/png", data: "aGVsbG8=" }],
      },
    ],
    "anthropic",
  );

  assert.deepEqual(converted[0].content, [
    { type: "text", text: "Look" },
    { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
  ]);
});

test("langchain: Anthropic keeps system text at the top", () => {
  const converted = toLangChainMessages(
    [
      { role: "system", content: "Rule one." },
      { role: "user", content: "Build a deck." },
      { role: "system", content: "Rule two." },
    ],
    "anthropic",
  );

  assert.equal(converted.length, 2);
  assert.ok(converted[0] instanceof SystemMessage);
  assert.equal(converted[0].content, "Rule one.\n\nRule two.");
  assert.ok(converted[1] instanceof HumanMessage);
});

test("langchain: strips the OpenAI-style /v1 suffix for Anthropic", () => {
  assert.equal(anthropicBaseUrl("https://opencode.ai/zen/go/v1"), "https://opencode.ai/zen/go");
  assert.equal(anthropicBaseUrl("https://opencode.ai/zen/go/v1/"), "https://opencode.ai/zen/go");
  assert.equal(anthropicBaseUrl("https://api.anthropic.com"), "https://api.anthropic.com");
  assert.equal(anthropicBaseUrl(undefined), undefined);
});

test("langchain: formats tool specs for OpenAI and Anthropic", () => {
  const openai = formatToolSpecs([TOOL], "openai");
  assert.deepEqual(openai, [
    {
      type: "function",
      function: {
        name: "read_deck",
        description: "Read the deck manifest.",
        parameters: TOOL.parameters,
      },
    },
  ]);

  const anthropic = formatToolSpecs([TOOL], "anthropic");
  assert.deepEqual(anthropic, [
    {
      name: "read_deck",
      description: "Read the deck manifest.",
      input_schema: TOOL.parameters,
    },
  ]);
});

test("langchain: streams text and returns accumulated tool calls", async () => {
  const model = new FakeStreamingChatModel({
    sleep: 0,
    chunks: [
      new AIMessageChunk({ content: "Building " }),
      new AIMessageChunk({ content: "deck." }),
      new AIMessageChunk({
        content: "",
        tool_calls: [{ id: "call-1", name: "read_deck", args: {}, type: "tool_call" }],
      }),
    ],
  });
  const provider = new LangChainProvider({ model, protocol: "openai" });
  const text: string[] = [];

  const result = await provider.complete(
    [{ role: "user", content: "make a deck" }],
    [TOOL],
    { onText: (delta) => text.push(delta) },
  );

  assert.equal(result.text, "Building deck.");
  assert.equal(result.finishReason, "tool_calls");
  assert.deepEqual(result.toolCalls, [{ id: "call-1", name: "read_deck", args: {} }]);
  assert.equal(text.join(""), "Building deck.");
});

test("langchain: forwards provider reasoning deltas", async () => {
  const model = new FakeStreamingChatModel({
    sleep: 0,
    chunks: [
      new AIMessageChunk({
        content: "",
        additional_kwargs: { reasoning_content: "Plan the deck. " },
      }),
      new AIMessageChunk({ content: "Done." }),
    ],
  });
  const provider = new LangChainProvider({ model, protocol: "openai" });
  const reasoning: string[] = [];

  const result = await provider.complete(
    [{ role: "user", content: "make a deck" }],
    [],
    { onReasoning: (delta) => reasoning.push(delta) },
  );

  assert.equal(result.text, "Done.");
  assert.equal(reasoning.join(""), "Plan the deck. ");
});

test("langchain: malformed tool JSON reaches the tool's BAD_ARGS validation", async () => {
  // FakeStreamingChatModel drops invalid_tool_calls while cloning its chunks.
  // Yield the actual streaming shape from a minimal test model instead.
  class MalformedModel extends FakeStreamingChatModel {
    async *_streamResponseChunks() {
      yield new ChatGenerationChunk({ text: "", message: new AIMessageChunk({ content: "",
        tool_call_chunks: [{ id: "bad-json", name: "patch_slide", index: 0, args: "not-json", type: "tool_call_chunk" }],
      }) });
    }
  }
  const model = new MalformedModel({});
  const provider = new LangChainProvider({ model, protocol: "openai" });
  const result = await provider.complete([{ role: "user", content: "edit" }], []);
  assert.deepEqual(result.toolCalls, [{ id: "bad-json", name: "patch_slide", args: {} }]);
});

test("langchain: maps a truncated response to finishReason length", async () => {
  const model = new FakeListChatModel({
    responses: ["partial output"],
    generationInfo: { finish_reason: "length" },
  });
  const provider = new LangChainProvider({ model, protocol: "openai" });

  const result = await provider.complete([{ role: "user", content: "make a deck" }], []);

  assert.equal(result.text, "partial output");
  assert.equal(result.finishReason, "length");
});

test("langchain: maps content-filter completions", async () => {
  const model = new FakeListChatModel({
    responses: ["blocked"],
    generationInfo: { finish_reason: "content_filter" },
  });
  const provider = new LangChainProvider({ model, protocol: "openai" });

  const result = await provider.complete([{ role: "user", content: "make a deck" }], []);

  assert.equal(result.finishReason, "content_filter");
});

test("langchain: wraps provider failures with a readable message", async () => {
  const model = new FakeStreamingChatModel({
    sleep: 0,
    thrownErrorString: "gateway unavailable",
  });
  const provider = new LangChainProvider({ model, protocol: "openai" });

  await assert.rejects(
    provider.complete([{ role: "user", content: "make a deck" }], []),
    /LangChain provider error: gateway unavailable/,
  );
});

test("langchain: maps an incomplete Responses output to finishReason length", async () => {
  const model = new FakeListChatModel({
    responses: ["partial output"],
    generationInfo: {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
    },
  });
  const provider = new LangChainProvider({ model, protocol: "responses" });

  const result = await provider.complete([{ role: "user", content: "make a deck" }], []);

  assert.equal(result.finishReason, "length");
});

test("provider factory: selects the LangChain adapter for every protocol", () => {
  const previous = {
    provider: process.env.AGENT_PROVIDER,
    key: process.env.OPENCODE_API_KEY,
    agentKey: process.env.AGENT_API_KEY,
    model: process.env.AGENT_MODEL,
    home: process.env.CARPENTER_HOME,
  };
  process.env.AGENT_PROVIDER = "opencode";
  process.env.OPENCODE_API_KEY = "test-key";
  process.env.AGENT_MODEL = "muse-spark-1.3-contributor";
  process.env.CARPENTER_HOME = "/tmp/carpenter-langchain-provider-test";

  try {
    const provider = getProvider("session-1", "muse-spark-1.3-contributor");
    assert.ok(provider instanceof LangChainProvider);

    const claude = getProvider("session-1", "claude-haiku-5-5");
    assert.ok(claude instanceof LangChainProvider);

    const chat = getProvider("session-1", "deepseek-v4.1-flash");
    assert.ok(chat instanceof LangChainProvider);
  } finally {
    for (const [key, value] of Object.entries({
      AGENT_PROVIDER: previous.provider,
      OPENCODE_API_KEY: previous.key,
      AGENT_API_KEY: previous.agentKey,
      AGENT_MODEL: previous.model,
      CARPENTER_HOME: previous.home,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
