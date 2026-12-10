import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { CODEX_MODEL, type AgentEvent } from "@carpenter/dialect";
import { saveProjectSession } from "../state/persist.js";
import type { ProjectState } from "../state/store.js";
import { systemPrompt } from "./prompt.js";
import type { ModelCatalog, ProviderImage } from "./provider.js";
import { executeTool, toolSpecs } from "./tools.js";

type Emit = (event: AgentEvent) => void | Promise<void>;
type RpcId = string | number;
type RpcMessage = {
  id?: RpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
};

/** Codex App Server speaks newline-delimited JSON-RPC over stdio. */
class CodexConnection {
  private nextId = 0;
  private pending = new Map<RpcId, (message: RpcMessage) => void>();
  private queue = Promise.resolve();
  private failure?: Error;
  private readonly stopped: Promise<Error>;
  private stop!: (error: Error) => void;
  private readonly child;
  onEvent?: (method: string, params: unknown, id?: RpcId) => Promise<void>;

  constructor() {
    this.stopped = new Promise((resolve) => { this.stop = resolve; });
    const env = { ...process.env };
    // Codex owns the stored ChatGPT credentials. Don't offer API-key fallbacks.
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
    delete env.OPENAI_BASE_URL;
    this.child = spawn(process.env.CARPENTER_CODEX_BIN || "codex", [
      "app-server", "--listen", "stdio://",
      "-c", 'model_provider="openai"',
      "-c", 'web_search="disabled"',
      "-c", "mcp_servers={}",
      "--disable", "apps", "--disable", "plugins",
      "--disable", "shell_tool", "--disable", "unified_exec",
    ], { cwd: tmpdir(), env, stdio: ["pipe", "pipe", "ignore"] });
    this.child.on("error", (error: NodeJS.ErrnoException) => {
      this.close(error.code === "ENOENT"
        ? new Error("Install the Codex CLI and run codex login to use Codex (ChatGPT).")
        : error);
    });
    this.child.on("close", (code, signal) => {
      this.close(new Error(`Codex App Server exited (${code ?? signal}). Check the Codex CLI installation.`));
    });
    this.child.stdin.on("error", (error) => this.close(error));
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      if (this.failure) return;
      let message: RpcMessage;
      try {
        message = JSON.parse(line);
        if (!message || typeof message !== "object" || Array.isArray(message)) {
          throw new Error("Expected an RPC message.");
        }
      } catch {
        this.close(new Error("Codex App Server sent invalid JSON."));
        return;
      }
      if (!message.method && message.id !== undefined) {
        this.pending.get(message.id)?.(message);
      } else if (message.method) {
        const method = message.method;
        this.queue = this.queue.then(async () => {
          if (!this.failure) await this.onEvent?.(method, message.params, message.id);
        }).catch((error: Error) => this.close(error));
      }
    });
  }

  send(message: Record<string, unknown>): void {
    if (this.failure) throw this.failure;
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  async request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const id = ++this.nextId;
    const response = new Promise<RpcMessage>((resolve) => this.pending.set(id, resolve));
    const timer = setTimeout(() => this.close(new Error(`Codex App Server timed out during ${method}.`)), 30_000);
    try {
      this.send({ id, method, params });
      const message = await this.wait(response);
      if (message.error) throw new Error(message.error.message || `Codex RPC failed: ${method}`);
      return message.result as T;
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  wait<T>(result: Promise<T>): Promise<T> {
    return Promise.race([result, this.stopped.then((error) => { throw error; })]);
  }

  close(error = new Error("Codex connection closed.")): void {
    if (this.failure) return;
    this.failure = error;
    this.stop(error);
    this.child.stdin.destroy();
    this.child.kill();
  }

  drain(): Promise<void> {
    return this.queue;
  }
}

interface CodexModel {
  model: string;
  displayName?: string;
  isDefault: boolean;
}

async function readCodexModels(connection: CodexConnection): Promise<CodexModel[]> {
  await connection.request("initialize", {
    clientInfo: { name: "carpenter", title: "Carpenter", version: "0.1.0" },
    capabilities: { experimentalApi: true, requestAttestation: false },
  });
  connection.send({ method: "initialized" });
  const auth = await connection.request<{ account?: { type: string } }>("account/read", { refreshToken: false });
  if (auth.account?.type !== "chatgpt") {
    throw new Error("Codex (ChatGPT) requires a ChatGPT sign-in. Run codex login and try again.");
  }
  const models: CodexModel[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await connection.request<{ data: CodexModel[]; nextCursor?: string | null }>(
      "model/list", { modelProvider: "openai", limit: 100, cursor },
    );
    models.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  if (!models.length) throw new Error("Codex did not return any models for this ChatGPT account.");
  return models;
}

function defaultCodexModel(models: CodexModel[]): CodexModel {
  return models.find((option) => option.isDefault) ?? models[0]!;
}

export async function getCodexModelCatalog(): Promise<ModelCatalog> {
  const connection = new CodexConnection();
  const fallback = { id: CODEX_MODEL, name: "Codex default", recommended: true };
  try {
    const models = await readCodexModels(connection);
    const selected = defaultCodexModel(models);
    return {
      provider: "codex", defaultModel: CODEX_MODEL, fetched: true,
      models: [
        { ...fallback, description: selected.displayName || selected.model },
        ...models.map(({ model, displayName }) => ({ id: `${CODEX_MODEL}:${model}`, name: displayName || model })),
      ],
    };
  } catch (error) {
    return {
      provider: "codex", defaultModel: CODEX_MODEL, fetched: false, models: [fallback],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    connection.close();
  }
}

const imageUrl = (image: ProviderImage) => `data:${image.mime};base64,${image.data}`;
const textInput = (text: string) => ({ type: "text", text, text_elements: [] });

interface TurnEvent {
  threadId?: string;
  turnId?: string;
  itemId?: string;
  delta?: string;
  tool?: string;
  arguments?: unknown;
  item?: { type: string; id: string; phase?: string; text?: string };
  turn?: { id: string; status: string; error?: { message?: string } | null };
}

export async function runCodexTurn(p: ProjectState, emit: Emit): Promise<{ status: "completed" }> {
  const messages = p.session.messages;
  const submitted = messages.length;
  const last = messages.at(-1);
  if (last?.role !== "user") throw new Error("A user message is required to start a Codex turn.");
  const tools = toolSpecs();
  const toolSignature = createHash("sha256").update(JSON.stringify(tools)).digest("hex");
  const approvalTools = new Set((process.env.AGENT_APPROVAL_TOOLS ?? "").split(",").map((name) => name.trim()));
  const instructions = systemPrompt() + "\n\nUse only the Carpenter tools provided for this turn. " +
    "If a requested action is unavailable, explain what you could do with the tools provided.";
  const threadOptions = {
    cwd: tmpdir(), modelProvider: "openai", approvalPolicy: "never", sandbox: "read-only",
    baseInstructions: instructions,
  };
  const timeout = Number(process.env.AGENT_MAX_WALL_MS);
  const connection = new CodexConnection();
  const timer = setTimeout(() => connection.close(new Error("Codex reached the turn time limit.")),
    Number.isFinite(timeout) && timeout > 0 ? timeout : 20 * 60_000);
  let disconnected = false;
  const deliver: Emit = async (event) => {
    if (disconnected) return;
    try { await emit(event); }
    catch { disconnected = true; }
  };
  try {
    const models = await readCodexModels(connection);
    const model = p.model === CODEX_MODEL ? defaultCodexModel(models).model : p.model.slice(CODEX_MODEL.length + 1);
    if (!models.some((option) => option.model === model)) {
      throw new Error(`Codex model "${model}" is unavailable for this account. Choose another model in the chat composer.`);
    }

    const prior = p.session.codexThread;
    let threadId: string | undefined;
    let historyStart = 0;
    // Dynamic tool definitions are registered when the remote thread is created.
    if (prior?.toolSignature === toolSignature && prior.messageCount < submitted) {
      const resumed = await connection.request<{ thread: { id: string } }>("thread/resume", {
        ...threadOptions, model, threadId: prior.id, excludeTurns: true,
      }).catch(() => undefined);
      if (resumed) {
        threadId = resumed.thread.id;
        historyStart = prior.messageCount;
      }
    }
    if (!threadId) {
      const started = await connection.request<{ thread: { id: string } }>("thread/start", {
        ...threadOptions, model, environments: [],
        dynamicTools: tools.map(({ name, description, parameters }) => ({
          type: "function", name, description, inputSchema: parameters,
        })),
      });
      threadId = started.thread.id;
    }

    // Invalidate the continuation before asking Codex to advance its thread.
    // The local transcript still contains the submitted request.
    if (prior) {
      saveProjectSession(p, { ...p.session, codexThread: undefined });
      delete p.session.codexThread;
    }
    const history = messages.slice(historyStart, -1)
      .filter((message) => message.role === "user" || message.role === "assistant")
      .slice(-20)
      .map(({ role, content }) => ({ role, content }));
    const input = [
      ...(history.length ? [textInput("Conversation context before this request (JSON):\n" + JSON.stringify(history))] : []),
      textInput(last.content),
      ...(last.images ?? []).map((image) => ({ type: "image", url: imageUrl(image) })),
    ];
    p.session.visualReviews = 0;
    const advertised = new Set(tools.map(({ name }) => name));
    const streamed = new Set<string>();
    const answers: string[] = [];
    let finish!: (turn: NonNullable<TurnEvent["turn"]>) => void;
    const completed = new Promise<NonNullable<TurnEvent["turn"]>>((resolve) => { finish = resolve; });
    connection.onEvent = async (method, raw, id) => {
      const event = (raw ?? {}) as TurnEvent;
      if (id !== undefined) {
        if (method !== "item/tool/call" || event.threadId !== threadId || !event.tool) {
          connection.send({ id, error: { code: -32601, message: "This request is unavailable in Carpenter." } });
          return;
        }
        const name = event.tool;
        const args = event.arguments;
        await deliver({ type: "tool_call", name, args });
        const result = approvalTools.has(name)
          ? { ok: false, summary: "This tool requires approval. Switch to an API model to use it through Carpenter's run API." }
          : advertised.has(name) && args && typeof args === "object" && !Array.isArray(args)
          ? await executeTool(name, args as Record<string, unknown>, { p, emit: deliver })
          : { ok: false, summary: "This Carpenter tool or its arguments are unavailable in this turn." };
        await deliver({ type: "tool_result", name, ok: result.ok, summary: result.summary,
          images: result.images?.map(({ url, alt, width, height }) => ({ url, alt, width, height })) });
        connection.send({ id, result: { success: result.ok, contentItems: [
          { type: "inputText", text: result.summary },
          ...(result.images ?? []).map((image) => ({ type: "inputImage", imageUrl: imageUrl(image) })),
        ] } });
        return;
      }
      if (event.threadId !== threadId) return;
      if (method === "item/agentMessage/delta" && event.itemId && event.delta) {
        streamed.add(event.itemId);
        await deliver({ type: "assistant_delta", text: event.delta });
      } else if (method === "item/completed" && event.item?.type === "agentMessage" && event.item.text) {
        if (!streamed.has(event.item.id)) await deliver({ type: "assistant_delta", text: event.item.text });
        if (event.item.phase === "commentary") await deliver({ type: "assistant_reasoning" });
        else answers.push(event.item.text);
      } else if (method === "item/reasoning/summaryTextDelta" && event.delta) {
        await deliver({ type: "reasoning_delta", text: event.delta });
      } else if (method === "turn/completed" && event.turn) {
        finish(event.turn);
      }
    };
    const { turn: started } = await connection.request<{ turn: { id: string } }>("turn/start", {
      threadId, model, input, environments: [],
    });
    const turn = await connection.wait(completed);
    if (turn.id !== started.id || turn.status !== "completed") {
      throw new Error(turn.error?.message || `Codex turn ${turn.status}.`);
    }
    const answer = answers.join("\n\n");
    const savedMessages = messages.slice();
    if (answer) savedMessages.splice(submitted, 0, { role: "assistant", content: answer });
    const codexThread = { id: threadId, messageCount: submitted + Number(Boolean(answer)), toolSignature };
    saveProjectSession(p, { ...p.session, messages: savedMessages, codexThread, inFlight: false });
    p.session.messages = savedMessages;
    p.session.codexThread = codexThread;
    return { status: "completed" };
  } finally {
    clearTimeout(timer);
    connection.close();
    await connection.drain();
  }
}
