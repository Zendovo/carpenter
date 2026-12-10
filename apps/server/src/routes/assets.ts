import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { imageSize } from "@carpenter/writer";
import { getProject } from "../state/store.js";
import { MIME_EXT, privateProjectPath, projectEntryExists, saveAsset } from "../state/persist.js";
import { rasterizeSvg } from "../assets/svg.js";
import { projectUpload } from "./project-upload.js";
import type { ProjectState } from "../state/store.js";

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

  const { file, source } = await projectUpload(c.req, p, "image", MAX_BYTES);

  if (file.size > MAX_BYTES) {
    return c.json({ error: `image too large (max ${MAX_BYTES / 1024 / 1024} MB)` }, 413);
  }

  const isSvg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const base = sanitize(file.name);

  let asset;
  if (isSvg) {
    try {
      const png = await rasterizeSvg(bytes, file.name);
      asset = { ...png, mime: "image/png" };
    } catch (e) {
      return c.json(
        { error: `SVG could not be rendered: ${e instanceof Error ? e.message : String(e)}` },
        415,
      );
    }
  } else {
    if (!MIME_EXT[file.type]) {
      return c.json({ error: `unsupported image type '${file.type || "unknown"}' (png, jpeg, gif, svg)` }, 415);
    }
    const dim = imageSize(bytes);
    if (!dim) return c.json({ error: "image could not be decoded" }, 415);
    asset = { bytes, mime: file.type, ...dim };
  }

  let name = file.name;
  let src = source;
  if (!src || isSvg) {
    const ext = MIME_EXT[asset.mime];
    name = `${base}.${ext}`;
    for (let n = 2; p.assets.has(assetSrc(name)) || projectEntryExists(p, assetSrc(name)); n++) {
      name = `${base}-${n}.${ext}`;
    }
    src = assetSrc(name);
    saveAsset(p, src, asset);
  }
  p.assets.set(src, asset);
  return c.json({ src, name, mime: asset.mime, w: asset.w, h: asset.h }, 201);
});

function serveAsset(p: ProjectState | undefined, src: string): Response {
  const asset = p?.assets.get(src);
  if (!asset) return new Response("Asset not found.", { status: 404 });
  return new Response(asset.bytes, {
    headers: {
      "content-type": asset.mime,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
    },
  });
}

assetRoutes.get("/projects/:id/asset", (c) => {
  return serveAsset(getProject(c.req.param("id")), c.req.query("src") ?? "");
});

assetRoutes.get("/projects/:id/assets/:name", (c) => {
  return serveAsset(getProject(c.req.param("id")), assetSrc(c.req.param("name")));
});

/** Screenshots produced by the agent's visual inspection tools. */
assetRoutes.get("/projects/:id/visuals/:name", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  const name = c.req.param("name");
  if (!/^\d+-[a-f0-9]{8}\.png$/.test(name)) return c.json({ error: "visual not found" }, 404);
  const cached = p.visuals.get(name)?.bytes;
  try {
    const bytes = cached ?? new Uint8Array(readFileSync(privateProjectPath(p.id, `visuals/${name}`)));
    return c.body(bytes, 200, { "content-type": "image/png", "cache-control": "no-store" });
  } catch {
    return c.json({ error: "visual not found" }, 404);
  }
});
