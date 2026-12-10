import { Hono } from "hono";
import type { PatchOp, Slide } from "@carpenter/dialect";
import {
  getProject,
  newSlide,
  tryAddSlide,
  tryApplyPatch,
  tryDeleteSlide,
  tryReorderSlides,
} from "../state/store.js";

export const slideRoutes = new Hono();

/** The human write path — same patch pipeline and the same checker gate as the agent. */
slideRoutes.patch("/projects/:id/slides/:slideId", async (c) => {
  const body = await c.req.json<{ ops?: unknown }>().catch(() => ({}) as { ops?: unknown });
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  if (!Array.isArray(body.ops)) return c.json({ error: "body must be {ops: PatchOp[]}" }, 400);
  const r = tryApplyPatch(p, c.req.param("slideId"), body.ops as PatchOp[], "user");
  return c.json({ applied: r.ok, diagnostics: r.diags }, r.ok ? 200 : 422);
});

/** Append a slide from a layout (default: title-body), or a full supplied document. */
slideRoutes.post("/projects/:id/slides", async (c) => {
  const body = await c.req
    .json<{ slide?: unknown; title?: unknown; layout?: unknown }>()
    .catch(() => ({}) as { slide?: unknown; title?: unknown; layout?: unknown });
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const slide =
    body.slide && typeof body.slide === "object"
      ? (body.slide as Slide)
      : newSlide(
          p,
          typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined,
          typeof body.layout === "string" && body.layout.trim() ? body.layout.trim() : undefined,
        );
  const r = tryAddSlide(p, slide, "user");
  return c.json({ applied: r.ok, diagnostics: r.diags, slideId: slide.id }, r.ok ? 201 : 422);
});

slideRoutes.post("/projects/:id/slides/reorder", async (c) => {
  const body = await c.req.json<{ order?: unknown }>().catch(() => ({}) as { order?: unknown });
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  if (!Array.isArray(body.order) || body.order.some((x) => typeof x !== "string")) {
    return c.json({ error: "body must be {order: string[]}" }, 400);
  }
  const r = tryReorderSlides(p, body.order as string[], "user");
  return c.json({ applied: r.ok, diagnostics: r.diags }, r.ok ? 200 : 422);
});

slideRoutes.delete("/projects/:id/slides/:slideId", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  if (p.manifest.slides.length <= 1) {
    return c.json(
      {
        applied: false,
        diagnostics: [{ level: "error", code: "BAD_STATE", target: "deck", message: "a deck needs at least one slide", fixes: [] }],
      },
      422,
    );
  }
  const r = tryDeleteSlide(p, c.req.param("slideId"), "user");
  return c.json({ applied: r.ok, diagnostics: r.diags }, r.ok ? 200 : 422);
});
