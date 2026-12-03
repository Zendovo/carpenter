import type { AgentRuntime, Deck, DeckFurniture, Diagnostic, PatchOp, SlideDoc, Theme } from "@carpenter/dialect";

export async function streamEvents(
  url: string,
  body: unknown,
  onEvent: (event: string, data: Record<string, unknown>) => void,
): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const ct = res.headers.get("content-type") ?? "";
  if (!ct.includes("text/event-stream")) {
    return res.json().catch(() => null);
  }
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (data) {
        try {
          onEvent(event, JSON.parse(data) as Record<string, unknown>);
        } catch {
          /* malformed frame — skip */
        }
      }
    }
  }
  return null;
}

/** Deck-relative `assets/*` paths map to the project's asset endpoint. */
export function assetUrl(projectId: string, src: string): string {
  if (!src.startsWith("assets/")) return src;
  return `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(src.slice("assets/".length))}`;
}

/** Rewrite the composer draft with the configured model; the result is not sent. */
export async function rewritePromptRequest(
  projectId: string,
  prompt: string,
): Promise<{ prompt: string }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/rewrite-prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  const body = (await res.json().catch(() => null)) as { prompt?: string; error?: string } | null;
  if (!res.ok || !body?.prompt) throw new Error(body?.error ?? `prompt rewrite failed (${res.status})`);
  return { prompt: body.prompt };
}

export interface UploadedAsset {
  src: string;
  name: string;
  mime: string;
  w?: number;
  h?: number;
}

export async function uploadAsset(projectId: string, file: File): Promise<UploadedAsset> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/assets`, {
    method: "POST",
    body: form,
  });
  const body = (await res.json().catch(() => null)) as (UploadedAsset & { error?: string }) | null;
  if (!res.ok || !body?.src) throw new Error(body?.error ?? `upload failed (${res.status})`);
  return body;
}

export interface DocumentCard {
  id: string;
  name: string;
  title: string;
  author?: string;
  pages: number;
  chars: number;
  status: "ready" | "partial" | "needs_ocr" | "failed";
  warnings: string[];
  sections: { id: string; title: string; page: number; level: number }[];
  tables: number;
  createdAt: string;
}

export async function uploadDocument(projectId: string, file: File): Promise<DocumentCard> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/documents`, {
    method: "POST",
    body: form,
  });
  const body = (await res.json().catch(() => null)) as (DocumentCard & { error?: string }) | null;
  if (!res.ok || !body?.id) throw new Error(body?.error ?? `PDF upload failed (${res.status})`);
  return body;
}

export interface PatchResult {
  applied: boolean;
  diagnostics: Diagnostic[];
}

export async function patchSlide(
  projectId: string,
  slideId: string,
  ops: PatchOp[],
): Promise<PatchResult> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/slides/${encodeURIComponent(slideId)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ops }),
    },
  );
  const body = (await res.json().catch(() => null)) as (PatchResult & { error?: string }) | null;
  if (typeof body?.applied !== "boolean") {
    throw new Error(body?.error ?? `patch failed (${res.status})`);
  }
  return body;
}

export async function renameProjectRequest(
  projectId: string,
  title: string,
): Promise<PatchResult & { title?: string }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title }),
  });
  const body = (await res.json().catch(() => null)) as
    | (PatchResult & { title?: string; error?: string })
    | null;
  if (typeof body?.applied !== "boolean") {
    throw new Error(body?.error ?? `rename failed (${res.status})`);
  }
  return body;
}

export async function setFurnitureRequest(
  projectId: string,
  furniture: DeckFurniture | null,
): Promise<PatchResult> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/furniture`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ furniture }),
  });
  const body = (await res.json().catch(() => null)) as (PatchResult & { error?: string }) | null;
  if (typeof body?.applied !== "boolean") {
    throw new Error(body?.error ?? `furniture update failed (${res.status})`);
  }
  return body;
}

/** POST the deck and hand the resulting .pptx to the browser's download machinery. */
export async function exportDeck(projectId: string, fallbackName: string): Promise<string> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/export`, { method: "POST" });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `export failed (${res.status})`);
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? `${fallbackName}.pptx`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

export interface ProjectPayload {
  id: string;
  title: string;
  manifest: Deck;
  slideDocs: SlideDoc[];
  assets: string[];
  documents?: DocumentCard[];
  patchCount: number;
  canUndo: boolean;
  canRedo: boolean;
  model?: string;
}

export interface ModelOption {
  id: string;
  name: string;
  description?: string;
  recommended?: boolean;
  available?: boolean;
}

export interface ModelCatalog {
  provider: "opencode" | "openai" | "custom" | "demo" | "codex";
  defaultModel: string;
  models: ModelOption[];
  fetched: boolean;
  error?: string;
}

export interface ModelSettingsInfo {
  provider: "opencode" | "openai" | "custom" | "demo";
  baseUrl: string;
  configuredBaseUrl?: string;
  defaultBaseUrl: string;
  hasApiKey: boolean;
  keySource: "settings" | "opencode-auth" | "env" | "none";
  updatedAt?: string;
}

export async function fetchModelSettings(): Promise<ModelSettingsInfo> {
  const res = await fetch("/api/settings/model");
  const body = (await res.json().catch(() => null)) as (ModelSettingsInfo & { error?: string }) | null;
  if (!res.ok || !body?.baseUrl) throw new Error(body?.error ?? `model settings failed (${res.status})`);
  return body;
}

export async function saveModelSettingsRequest(input: {
  baseUrl?: string | null;
  apiKey?: string | null;
  clearApiKey?: boolean;
}): Promise<ModelSettingsInfo> {
  const res = await fetch("/api/settings/model", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => null)) as (ModelSettingsInfo & { error?: string }) | null;
  if (!res.ok || !body?.baseUrl) throw new Error(body?.error ?? `model settings failed (${res.status})`);
  return body;
}

export async function fetchModelCatalog(runtime: AgentRuntime, refresh = false): Promise<ModelCatalog> {
  const query = new URLSearchParams({ runtime, ...(refresh ? { refresh: "1" } : {}) });
  const res = await fetch(`/api/models?${query}`);
  const body = (await res.json().catch(() => null)) as (ModelCatalog & { error?: string }) | null;
  if (!res.ok || !body?.models) throw new Error(body?.error ?? `model catalog failed (${res.status})`);
  return body;
}

export type AgentSelection = { model: string } | { runtime: AgentRuntime };

export async function setModelRequest(projectId: string, selection: AgentSelection): Promise<{ model: string }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/model`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(selection),
  });
  const body = (await res.json().catch(() => null)) as { model?: string; error?: string } | null;
  if (!res.ok || !body?.model) throw new Error(body?.error ?? `could not change model (${res.status})`);
  return { model: body.model };
}

interface MutationResult {
  applied: boolean;
  diagnostics: Diagnostic[];
  slideId?: string;
}

async function mutation(url: string, init: RequestInit): Promise<MutationResult> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => null)) as (MutationResult & { error?: string }) | null;
  if (typeof body?.applied !== "boolean") {
    throw new Error(body?.error ?? `request failed (${res.status})`);
  }
  return body;
}

export function addSlideRequest(projectId: string, layout?: string): Promise<MutationResult> {
  return mutation(`/api/projects/${encodeURIComponent(projectId)}/slides`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(layout ? { layout } : {}),
  });
}

export function setThemeRequest(projectId: string, theme: Theme): Promise<MutationResult> {
  return mutation(`/api/projects/${encodeURIComponent(projectId)}/theme`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ theme }),
  });
}

export function deleteSlideRequest(projectId: string, slideId: string): Promise<MutationResult> {
  return mutation(
    `/api/projects/${encodeURIComponent(projectId)}/slides/${encodeURIComponent(slideId)}`,
    { method: "DELETE" },
  );
}

export function reorderSlidesRequest(projectId: string, order: string[]): Promise<MutationResult> {
  return mutation(`/api/projects/${encodeURIComponent(projectId)}/slides/reorder`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ order }),
  });
}

export function undoRequest(projectId: string): Promise<MutationResult> {
  return mutation(`/api/projects/${encodeURIComponent(projectId)}/undo`, { method: "POST" });
}

export function redoRequest(projectId: string): Promise<MutationResult> {
  return mutation(`/api/projects/${encodeURIComponent(projectId)}/redo`, { method: "POST" });
}

/** Upload a whole deck folder (webkitdirectory); field names carry relative paths. */
export async function importDeckRequest(files: File[]): Promise<ProjectPayload> {
  const form = new FormData();
  for (const f of files) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    form.append(rel, f);
  }
  const res = await fetch("/api/projects/import", { method: "POST", body: form });
  const body = (await res.json().catch(() => null)) as (ProjectPayload & { error?: string }) | null;
  if (!res.ok || !body?.id) throw new Error(body?.error ?? `import failed (${res.status})`);
  return body;
}

/** Import an existing .pptx (theme, text, images, charts, notes). */
export async function importPptxRequest(
  file: File,
): Promise<ProjectPayload & { warnings?: string[] }> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/projects/import-pptx", { method: "POST", body: form });
  const body = (await res.json().catch(() => null)) as
    | (ProjectPayload & { error?: string; warnings?: string[] })
    | null;
  if (!res.ok || !body?.id) throw new Error(body?.error ?? `pptx import failed (${res.status})`);
  return body;
}
