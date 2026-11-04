import { Hono } from "hono";
import { checkDeck, type Slide } from "@carpenter/dialect";
import { bundleOf, getProject, tryRedo, tryUndo } from "../state/store.js";
import { dataUriAsset, writeDeck, type Asset } from "@carpenter/writer";

export const opRoutes = new Hono();

opRoutes.post("/projects/:id/check", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  return c.json({
    diagnostics: checkDeck(bundleOf(p.manifest), {
      assetExists: (src) => src.startsWith("data:") || p.assets.has(src),
    }),
  });
});

opRoutes.post("/projects/:id/export", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);

  const assets = new Map<string, Asset>();
  for (const s of p.manifest.slides as Slide[]) {
    const srcs = [
      s.bg?.image,
      ...s.elements.map((el) => (el.type === "image" ? el.src : undefined)),
    ].filter((x): x is string => !!x);
    for (const src of srcs) {
      const asset = src.startsWith("data:") ? dataUriAsset(src) : p.assets.get(src);
      if (!asset) {
        return c.json(
          { error: src.startsWith("data:") ? `unreadable data URI: ${src.slice(0, 48)}…` : `missing asset: ${src}` },
          400,
        );
      }
      assets.set(src, asset);
    }
  }

  const bytes = writeDeck(bundleOf(p.manifest), assets);
  const name = (p.manifest.title ?? "deck").replace(/[^\w-]+/g, "-").toLowerCase() || "deck";
  return new Response(bytes as unknown as BodyInit, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "content-disposition": `attachment; filename="${name}.pptx"`,
    },
  });
});

opRoutes.post("/projects/:id/undo", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const r = tryUndo(p);
  return c.json({ applied: r.ok, diagnostics: r.diags }, r.ok ? 200 : 409);
});

opRoutes.post("/projects/:id/redo", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const r = tryRedo(p);
  return c.json({ applied: r.ok, diagnostics: r.diags }, r.ok ? 200 : 409);
});
