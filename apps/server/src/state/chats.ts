import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AgentEvent, ChatMessage, ChatView } from "@carpenter/dialect";
import { listRuns, runChatId } from "../agent/run-store.js";
import type { ProviderMessage } from "../agent/provider.js";
import { privateProjectPath, readProjectSession, saveProjectSession } from "./persist.js";
import { missingFile, ProjectFileError, writeAtomic } from "./project-files.js";
import type { ProjectState, SessionState } from "./store.js";

interface ChatIndex {
  version: 1;
  activeId: string;
  ids: string[];
}

function readIndex(p: ProjectState): ChatIndex {
  try {
    const index = JSON.parse(readFileSync(privateProjectPath(p.id, "chats.json"), "utf8")) as ChatIndex;
    if (index.version !== 1 || !Array.isArray(index.ids) || !index.ids.includes("default") ||
        !index.ids.includes(index.activeId)) throw new ProjectFileError("Could not read the chat index.", 422);
    return index;
  } catch (error) {
    if (!missingFile(error)) throw error;
    return { version: 1, activeId: "default", ids: ["default"] };
  }
}

function writeIndex(p: ProjectState, index: ChatIndex): void {
  writeAtomic(privateProjectPath(p.id, "chats.json"), JSON.stringify(index, null, 2) + "\n");
}

export function getChat(p: ProjectState, id?: string): SessionState {
  const index = readIndex(p);
  const chatId = id ?? index.activeId;
  if (!index.ids.includes(chatId)) throw new ProjectFileError("Chat not found.", 404);
  let session = p.chatSessions.get(chatId);
  if (!session) {
    session = readProjectSession(p.id, chatId);
    p.chatSessions.set(chatId, session);
  }
  return session;
}

function legacyHistory(messages: ProviderMessage[]): ChatMessage[] {
  const results = new Map(messages.filter((m) => m.role === "tool").map((m) => [m.toolCallId, m]));
  return messages.flatMap((m): ChatMessage[] => {
    if (m.role === "user" && !m.content.startsWith("Browser measurement report (fix these):")) {
      const text = m.content.split("\n[context]")[0] ?? m.content;
      return [{ kind: "user", text }];
    }
    if (m.role !== "assistant") return [];
    const items: ChatMessage[] = m.content
      ? [{ kind: m.toolCalls?.length ? "reasoning" : "assistant", text: m.content, collapsed: true }]
      : [];
    for (const call of m.toolCalls ?? []) {
      items.push({ kind: "tool", tool: { name: call.name, args: call.args, summary: results.get(call.id)?.content } });
    }
    return items;
  });
}

export function chatHistory(session: SessionState): ChatMessage[] {
  return session.history ?? legacyHistory(session.messages);
}

export function pendingChatRun(p: ProjectState, chatId: string) {
  const session = getChat(p, chatId);
  return listRuns(p.id).find((run) => runChatId(run) === chatId && run.id !== session.completedRunId &&
    (!run.turnId || run.turnId === session.turnId) &&
    (run.status === "paused" || run.status === "running"));
}

export function chatView(p: ProjectState, id?: string): ChatView {
  const index = readIndex(p);
  const session = getChat(p, id);
  const pending = pendingChatRun(p, session.chatId);
  return {
    id: session.chatId,
    chats: index.ids.map((chatId, i) => {
      const first = chatHistory(getChat(p, chatId)).find((m) => m.kind === "user")?.text?.trim();
      return { id: chatId, title: first ? first.replace(/\s+/g, " ").slice(0, 64) : `Chat ${i + 1}` };
    }),
    messages: [...chatHistory(session), ...(session.inFlight && !session.busy && !pending
      ? [{ kind: "system" as const, text: "The previous agent turn was interrupted. Saved deck changes are still available." }]
      : [])].map((message) => message.kind === "reasoning" ? { ...message, collapsed: true } : message),
    busy: p.session.busy,
    ...(p.session.busy && { runningChatId: p.session.chatId }),
    ...(pending && { pendingRun: { id: pending.id, status: pending.status as "running" | "paused",
      approvals: (pending.pending ?? []).flatMap((value) => {
        const tool = value as { name?: unknown; args?: unknown } | null;
        return typeof tool?.name === "string" ? [{ name: tool.name, args: tool.args }] : [];
      }) } }),
  };
}

export function createChat(p: ProjectState): ChatView {
  const index = readIndex(p);
  const session: SessionState = { chatId: randomUUID(), messages: [], history: [], busy: false };
  saveProjectSession(p, session);
  writeIndex(p, { ...index, activeId: session.chatId, ids: [...index.ids, session.chatId] });
  p.chatSessions.set(session.chatId, session);
  return chatView(p, session.chatId);
}

export function selectChat(p: ProjectState, id: string): ChatView {
  getChat(p, id);
  const index = readIndex(p);
  if (index.activeId !== id) writeIndex(p, { ...index, activeId: id });
  return chatView(p, id);
}

/** Session is stable during an invocation, even when a different chat is selected. */
export function bindChat(p: ProjectState, session: SessionState, user?: ProviderMessage, display?: ChatMessage): void {
  if (p.session.busy) throw new ProjectFileError("Wait for the current agent run to finish.", 409);
  const history = [...chatHistory(session)];
  if (session.inFlight && !pendingChatRun(p, session.chatId)) {
    history.push({ kind: "system", text: "The previous agent turn was interrupted. Saved deck changes are still available." });
  }
  if (display) history.push(display);
  const pending: SessionState = {
    ...session, history, busy: true, inFlight: true,
    messages: user ? [...session.messages, user] : session.messages,
    turnId: user ? randomUUID() : session.turnId,
  };
  saveProjectSession(p, pending);
  Object.assign(session, pending);
  p.session = session;
}

export function recordChatEvent(history: ChatMessage[], event: AgentEvent): boolean {
  const last = history.at(-1);
  switch (event.type) {
    case "assistant_delta":
    case "reasoning_delta": {
      const kind = event.type === "assistant_delta" ? "assistant" : "reasoning";
      if (last?.kind === kind) last.text = (last.text ?? "") + event.text;
      else history.push({ kind, text: event.text });
      return true;
    }
    case "assistant_reasoning": {
      const answer = [...history].reverse().find((m) => m.kind === "assistant");
      if (answer) answer.kind = "reasoning";
      return Boolean(answer);
    }
    case "tool_call":
      history.push({ kind: "tool", tool: { name: event.name, args: event.args } });
      return true;
    case "tool_result": {
      const call = [...history].reverse().find((m) => m.tool?.name === event.name && m.tool.ok === undefined);
      if (call?.tool) Object.assign(call.tool, { ok: event.ok, summary: event.summary, images: event.images });
      return Boolean(call);
    }
    case "notice":
    case "error":
      history.push({ kind: "system", text: event.type === "error" ? `Error: ${event.message}` : event.message });
      return true;
    default:
      return false;
  }
}
