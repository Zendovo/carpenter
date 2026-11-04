import { Hono } from "hono";
import { imageSize } from "@carpenter/writer";
import { getProject } from "../state/store.js";
import { MIME_EXT, saveAsset } from "../state/persist.js";
import { rasterizeSvg } from "../assets/svg.js";

export const assetRoutes = new Hono();

const MAX_BYTES = 8 * 1024 * 1024;

/** Deck-relative asset path, e.g. `assets/hero.png`. */
function assetSrc(name: string): string {
  return `assets/${name}`;
}

function sanitize(name: string): string {
  return (
    name
      .replace(/\.[^.]*$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "image"
  );
}

/**
 * Upload an image into the project. The response `src` is the deck-relative
 * path that slide JSON stores; the bytes stay server-side and are resolved at
 * render/export time, so documents stay small and agent-readable.
 */
assetRoutes.post("/projects/:id/assets", async (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);

  let body: Record<string, unknown>;
  try {
    body = (await c.req.parseBody()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "expected multipart/form-data with a 'file' field" }, 400);
  }

  const raw = body["file"];
  const file = Array.isArray(raw) ? raw[0] : raw;
  if (!(file instanceof File)) {
    return c.json({ error: "multipart field 'file' is required" }, 400);
  }

  if (file.size > MAX_BYTES) {
    return c.json({ error: `image too large (max ${MAX_BYTES / 1024 / 1024} MB)` }, 413);
  }

  const isSvg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const base = sanitize(file.name);

  if (isSvg) {
    let png;
    try {
      png = await rasterizeSvg(bytes, file.name);
    } catch (e) {
      return c.json(
        { error: `SVG could not be rendered: ${e instanceof Error ? e.message : String(e)}` },
        415,
      );
    }
    let name = `${base}.png`;
    for (let n = 2; p.assets.has(assetSrc(name)); n++) name = `${base}-${n}.png`;
    const src = assetSrc(name);
    p.assets.set(src, { bytes: png.bytes, mime: "image/png", w: png.w, h: png.h });
    saveAsset(p, src, p.assets.get(src)!);
    return c.json({ src, name, mime: "image/png", w: png.w, h: png.h }, 201);
  }

  const ext = MIME_EXT[file.type];
  if (!ext) {
    return c.json({ error: `unsupported image type '${file.type || "unknown"}' (png, jpeg, gif, svg)` }, 415);
  }

  const dim = imageSize(bytes);
  if (!dim) return c.json({ error: "image could not be decoded" }, 415);

  let name = `${base}.${ext}`;
  for (let n = 2; p.assets.has(assetSrc(name)); n++) name = `${base}-${n}.${ext}`;
  const src = assetSrc(name);

  p.assets.set(src, { bytes, mime: file.type, ...dim });
  saveAsset(p, src, p.assets.get(src)!);
  return c.json({ src, name, mime: file.type, ...dim }, 201);
});

assetRoutes.get("/projects/:id/assets/:name", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  const asset = p.assets.get(assetSrc(c.req.param("name")));
  if (!asset) return c.json({ error: "asset not found" }, 404);
  return c.body(asset.bytes, 200, {
    "content-type": asset.mime,
    // Names are unique per upload, so the bytes behind a URL never change.
    "cache-control": "public, max-age=31536000, immutable",
  });
});

/** Transient screenshots produced by the agent's visual inspection tools. */
assetRoutes.get("/projects/:id/visuals/:name", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  const visual = p.visuals.get(c.req.param("name"));
  if (!visual) return c.json({ error: "visual not found" }, 404);
  return c.body(visual.bytes, 200, {
    "content-type": visual.mime,
    "cache-control": "no-store",
  });
});
