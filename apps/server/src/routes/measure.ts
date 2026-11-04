import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { Diagnostic, MeasureRequest } from "@carpenter/dialect";
import { getProject } from "../state/store.js";
import { runSession } from "./chat.js";

export const measureRoutes = new Hono();

/**
 * The browser's measurement report flows back into the agent session.
 * If the session is idle, we run a continuation turn immediately (SSE);
 * if it's mid-loop, the message lands in the live array and is seen next iteration.
 */
measureRoutes.post("/projects/:id/measure", async (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  const body = await c.req.json<MeasureRequest>().catch(() => ({}) as MeasureRequest);
  const errors = (body.diagnostics ?? []).filter((d: Diagnostic) => d.level === "error");

  if (p.session.messages.length === 0 || errors.length === 0) {
    return c.json({ injected: false }, 202);
  }

  p.session.messages.push({
    role: "user",
    content: "Browser measurement report (fix these):\n" + JSON.stringify(errors, null, 2),
  });

  if (p.session.busy) return c.json({ injected: true, queued: true }, 202);
  return streamSSE(c, async (stream) => {
    await runSession(stream, p);
  });
});
