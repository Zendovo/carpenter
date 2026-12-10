import { Hono, type Handler } from "hono";
import { streamSSE } from "hono/streaming";
import type { MeasureRequest } from "@carpenter/dialect";
import { bindChat, getChat, pendingChatRun } from "../state/chats.js";
import { getProject } from "../state/store.js";
import { runSession } from "./chat.js";

export const measureRoutes = new Hono();

const measure: Handler = async (c) => {
  const body = await c.req.json<MeasureRequest>().catch(() => ({}) as MeasureRequest);
  const p = getProject(c.req.param("id") ?? "");
  if (!p) return c.json({ error: "project not found" }, 404);
  const session = getChat(p, c.req.param("chatId"));
  const errors = Array.isArray(body.diagnostics) ? body.diagnostics.filter((d) => d?.level === "error") : [];
  if (session.messages.length === 0 || errors.length === 0 || p.session.busy || pendingChatRun(p, session.chatId)) {
    return c.json({ injected: false }, 202);
  }
  bindChat(p, session, {
    role: "user",
    content: "Browser measurement report (fix these):\n" + JSON.stringify(errors, null, 2),
  });
  return streamSSE(c, (stream) => runSession(stream, p));
};

measureRoutes.post("/projects/:id/measure", measure);
measureRoutes.post("/projects/:id/chats/:chatId/measure", measure);
