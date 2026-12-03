import { Hono } from "hono";
import { agentRuntime, checkDeck, CODEX_MODEL, slideImageSources, type Deck, type DeckFurniture, type Slide } from "@carpenter/dialect";
import {
  adoptProject,
  createProject,
  getProject,
  listProjects,
  projectPayload,
  tryRenameDeck,
  trySetFurniture,
  trySetTheme,
  type ProjectAsset,
} from "../state/store.js";
import { EXT_MIME, MIME_EXT, saveProject, saveProjectSettings } from "../state/persist.js";
import { imageSize } from "@carpenter/writer";
import { importPptx } from "../import/pptx.js";
import { defaultApiModel, getModelCatalog, invalidateModelCatalog } from "../agent/provider.js";
import { getCodexModelCatalog } from "../agent/codex.js";
import { publicModelSettings, saveModelSettings } from "../state/model-settings.js";

export const projectRoutes = new Hono();

projectRoutes.get("/projects", (c) => c.json(listProjects()));

projectRoutes.post("/projects", async (c) => {
  const body = await c.req.json<{ title?: string }>().catch(() => ({}) as { title?: string });
  const title =
    typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : "Untitled deck";
  const p = createProject(title);
  return c.json(projectPayload(p), 201);
});

projectRoutes.get("/projects/:id", (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  return c.json(projectPayload(p));
});

/** Rename the deck/project. */
projectRoutes.patch("/projects/:id", async (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const body = await c.req.json<{ title?: unknown }>().catch(() => ({} as { title?: unknown }));
  if (typeof body.title !== "string") return c.json({ error: "title must be a string" }, 400);
  const r = tryRenameDeck(p, body.title, "user");
  return c.json(
    { applied: r.ok, title: p.manifest.title, diagnostics: r.diags },
    r.ok ? 200 : 422,
  );
});

/** Model catalog for the picker: curated recommendations + live provider models. */
projectRoutes.get("/models", async (c) => {
  const runtime = c.req.query("runtime");
  if (runtime === "codex") return c.json(await getCodexModelCatalog());
  const refresh = c.req.query("refresh") === "1";
  const catalog = await getModelCatalog(refresh);
  return c.json(runtime === "api"
    ? { ...catalog, models: catalog.models.filter(({ id }) => agentRuntime(id) === "api") }
    : catalog);
});

/** Public (key-free) view of the model connection settings. */
projectRoutes.get("/settings/model", (c) => c.json(publicModelSettings()));

/**
 * Update the provider URL / API key. Keys are write-only: responses only expose
 * hasApiKey + keySource, never the secret. Leave apiKey blank to keep the saved
 * key; send clearApiKey:true (or an empty URL) to reset.
 */
projectRoutes.post("/settings/model", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    baseUrl?: unknown;
    apiKey?: unknown;
    clearApiKey?: unknown;
  };

  let baseUrl: string | null | undefined;
  if (body.baseUrl !== undefined) {
    if (body.baseUrl === null) baseUrl = null;
    else if (typeof body.baseUrl !== "string") return c.json({ error: "baseUrl must be a string" }, 400);
    else {
      const raw = body.baseUrl.trim();
      if (!raw) baseUrl = null;
      else {
        if (raw.length > 2000) return c.json({ error: "baseUrl is too long" }, 400);
        try {
          const url = new URL(raw);
          if (!["http:", "https:"].includes(url.protocol)) {
            return c.json({ error: "baseUrl must use http or https" }, 400);
          }
        } catch {
          return c.json({ error: "baseUrl is not a valid URL" }, 400);
        }
        baseUrl = raw.replace(/\/+$/, "");
      }
    }
  }

  let apiKey: string | null | undefined;
  if (body.apiKey !== undefined && body.apiKey !== null) {
    if (typeof body.apiKey !== "string") return c.json({ error: "apiKey must be a string" }, 400);
    if (body.apiKey.length > 10000) return c.json({ error: "apiKey is too long" }, 400);
    apiKey = body.apiKey;
  } else if (body.apiKey === null) {
    apiKey = null;
  }

  saveModelSettings({
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(apiKey !== undefined ? { apiKey } : {}),
    clearApiKey: body.clearApiKey === true,
  });
  invalidateModelCatalog();
  return c.json(publicModelSettings());
});

/** Select the agent model for this deck. Persisted with the project. */
projectRoutes.post("/projects/:id/model", async (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  const body = await c.req.json<{ model?: unknown; runtime?: unknown }>().catch(() => null) ?? {};
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const { runtime } = body;
  if (runtime !== undefined && ((runtime !== "codex" && runtime !== "api") || body.model !== undefined)) {
    return c.json({ error: "invalid runtime selection" }, 400);
  }
  const previousRuntime = agentRuntime(p.model);
  const modelsByRuntime = { ...p.modelsByRuntime, [previousRuntime]: p.model };
  const model = runtime
    ? modelsByRuntime[runtime] ?? (runtime === "codex" ? CODEX_MODEL : defaultApiModel())
    : typeof body.model === "string" ? body.model.trim() : "";
  const modelId = agentRuntime(model) === "codex" && model !== CODEX_MODEL ? model.slice(CODEX_MODEL.length + 1) : model;
  if (modelId.length > 120 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(modelId)) {
    return c.json({ error: "invalid model id" }, 400);
  }
  modelsByRuntime[agentRuntime(model)] = model;
  saveProjectSettings({ ...p, model, modelsByRuntime });
  p.model = model;
  p.modelsByRuntime = modelsByRuntime;
  return c.json({ model: p.model });
});

/** Change the deck theme. Slides referencing theme colors update automatically. */
projectRoutes.post("/projects/:id/theme", async (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const body = await c.req.json<{ theme?: unknown }>().catch(() => ({}) as { theme?: unknown });
  if (!body.theme || typeof body.theme !== "object") {
    return c.json({ error: "body must be {theme: Theme}" }, 400);
  }
  const r = trySetTheme(p, body.theme);
  return c.json({ applied: r.ok, diagnostics: r.diags }, r.ok ? 200 : 422);
});

/** Set or clear deck-wide header/footer/date/slide-number furniture. */
projectRoutes.post("/projects/:id/furniture", async (c) => {
  const p = getProject(c.req.param("id"));
  if (!p) return c.json({ error: "project not found" }, 404);
  if (p.session.busy) return c.json({ error: "agent session busy" }, 429);
  const body = await c.req.json<{ furniture?: unknown }>().catch(() => ({} as { furniture?: unknown }));
  if (body.furniture === undefined) return c.json({ error: "body must be {furniture: DeckFurniture | null}" }, 400);
  if (body.furniture !== null && (typeof body.furniture !== "object" || body.furniture === undefined)) {
    return c.json({ error: "furniture must be an object or null" }, 400);
  }
  const r = trySetFurniture(
    p,
    body.furniture === null ? undefined : (body.furniture as DeckFurniture),
    "user",
  );
  return c.json({ applied: r.ok, diagnostics: r.diags }, r.ok ? 200 : 422);
});

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/{2,}/g, "/");

/**
 * Import a deck folder uploaded by the browser (`webkitdirectory`), or any
 * CLI-format deck. Multipart field names are relative paths; slide files and
 * assets are resolved against the directory containing deck.json.
 */
projectRoutes.post("/projects/import", async (c) => {
  let form: Record<string, unknown>;
  try {
    form = (await c.req.parseBody()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "expected multipart/form-data with deck files" }, 400);
  }

  const files = new Map<string, File>();
  for (const [key, raw] of Object.entries(form)) {
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value instanceof File) files.set(norm(key), value);
  }

  const deckKeys = [...files.keys()]
    .filter((k) => k === "deck.json" || k.endsWith("/deck.json"))
    .sort((a, b) => a.split("/").length - b.split("/").length);
  const deckKey = deckKeys[0];
  if (!deckKey) return c.json({ error: "no deck.json found in the import" }, 400);
  const base = deckKey.slice(0, -"deck.json".length);

  const resolveKey = (rel: string): string | null => {
    const key = norm(base + rel);
    if (!key || key.startsWith("/") || key.startsWith("..") || key.includes("/../")) return null;
    return key;
  };

  let manifest: Deck;
  try {
    manifest = JSON.parse(await files.get(deckKey)!.text()) as Deck;
  } catch (e) {
    return c.json({ error: `deck.json is not valid JSON: ${e instanceof Error ? e.message : String(e)}` }, 400);
  }

  const slides: Slide[] = [];
  for (const entry of manifest.slides ?? []) {
    if (typeof entry !== "string") {
      slides.push(entry);
      continue;
    }
    const key = resolveKey(entry);
    const file = key ? files.get(key) : undefined;
    if (!file) return c.json({ error: `slide file missing from import: ${entry}` }, 400);
    try {
      slides.push(JSON.parse(await file.text()) as Slide);
    } catch (e) {
      return c.json(
        { error: `slide ${entry} is not valid JSON: ${e instanceof Error ? e.message : String(e)}` },
        400,
      );
    }
  }
  manifest = { ...manifest, slides };
  if (slides.length === 0) return c.json({ error: "deck has no slides" }, 400);

  const assets = new Map<string, ProjectAsset>();
  const srcs = new Set<string>();
  for (const s of slides) {
    for (const src of slideImageSources(s)) srcs.add(src);
  }
  for (const src of srcs) {
    if (src.startsWith("data:")) continue;
    const key = resolveKey(src);
    const file = key ? files.get(key) : undefined;
    if (!file) return c.json({ error: `asset missing from import: ${src}` }, 400);
    const ext = src.split(".").pop()?.toLowerCase() ?? "";
    const mime = EXT_MIME[ext] ?? file.type;
    if (!MIME_EXT[mime]) {
      return c.json({ error: `unsupported asset type for ${src} (${mime || "unknown"})` }, 415);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    assets.set(src, { bytes, mime, ...(imageSize(bytes) ?? {}) });
  }

  const diags = checkDeck(
    { manifest, slideDocs: slides.map((doc) => ({ doc })) },
    { assetExists: (src) => src.startsWith("data:") || assets.has(src) },
  );
  const errors = diags.filter((d) => d.level === "error");
  if (errors.length) {
    return c.json({ error: "imported deck failed the checker", diagnostics: errors }, 422);
  }

  const p = adoptProject(manifest, assets);
  return c.json(projectPayload(p), 201);
});

/**
 * Import an existing PowerPoint file. Basic conversion: theme, slides, text,
 * images, charts and notes; original masters/layouts are not preserved (new
 * slides use the app's layouts, styled by the imported theme).
 */
projectRoutes.post("/projects/import-pptx", async (c) => {
  let form: Record<string, unknown>;
  try {
    form = (await c.req.parseBody()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "expected multipart/form-data with a 'file' field" }, 400);
  }
  const raw = form["file"];
  const file = Array.isArray(raw) ? raw[0] : raw;
  if (!(file instanceof File)) return c.json({ error: "multipart field 'file' is required" }, 400);
  if (file.size > 50 * 1024 * 1024) return c.json({ error: "pptx too large (max 50 MB)" }, 413);

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const imported = importPptx(bytes, file.name);
    const slideDocs = (imported.manifest.slides as Slide[]).map((doc) => ({ doc }));
    const diags = checkDeck(
      { manifest: imported.manifest, slideDocs },
      { assetExists: (src) => src.startsWith("data:") || imported.assets.has(src) },
    );
    const errors = diags.filter((d) => d.level === "error");
    if (errors.length > 0) {
      return c.json(
        { error: "imported deck failed the checker", diagnostics: errors, warnings: imported.warnings },
        422,
      );
    }
    const p = adoptProject(imported.manifest, imported.assets);
    return c.json({ ...projectPayload(p), warnings: imported.warnings }, 201);
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});
