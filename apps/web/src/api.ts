import type { AgentRuntime, ChatView, Deck, DeckFurniture, Diagnostic, PatchOp, SlideDoc, Theme } from "@carpenter/dialect";
import { useStore } from "./state/store.js";

export async function streamEvents(
  url: string,
  body: unknown,
  onEvent: (event: string, data: Record<string, unknown>) => void,
): Promise<unknown> {
  const res = await projectFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const failure = await res.json().catch(() => null);
    throw new Error(failure?.error ?? `Request failed (${res.status}).`);
  }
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

/** Project files are served by Carpenter under the current project ID. */
export function assetUrl(projectId: string, src: string): string {
  if (src.startsWith("data:")) return src;
  return `/api/projects/${encodeURIComponent(projectId)}/asset?src=${encodeURIComponent(src)}`;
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

function projectFileBody(file: File | string): RequestInit {
  if (typeof file === "string") {
    return { headers: { "content-type": "application/json" }, body: JSON.stringify({ path: file }) };
  }
  const form = new FormData();
  form.append("file", file);
  return { body: form };
}

export interface UploadedAsset {
  src: string;
  name: string;
  mime: string;
  w?: number;
  h?: number;
}

export async function uploadAsset(projectId: string, file: File | string): Promise<UploadedAsset> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/assets`, {
    method: "POST",
    ...projectFileBody(file),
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

export async function uploadDocument(projectId: string, file: File | string): Promise<DocumentCard> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/documents`, {
    method: "POST",
    ...projectFileBody(file),
  });
  const body = (await res.json().catch(() => null)) as (DocumentCard & { error?: string }) | null;
  if (!res.ok || !body?.id) throw new Error(body?.error ?? `PDF upload failed (${res.status})`);
  return body;
}

export interface PatchResult {
  applied: boolean;
  diagnostics: Diagnostic[];
}

export function patchSlide(projectId: string, slideId: string, ops: PatchOp[]): Promise<PatchResult> {
  return mutation(projectId, `/slides/${encodeURIComponent(slideId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ops }),
  });
}

export function renameProjectRequest(projectId: string, title: string): Promise<PatchResult & { title?: string }> {
  return mutation(projectId, "", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

export function setFurnitureRequest(projectId: string, furniture: DeckFurniture | null): Promise<PatchResult> {
  return mutation(projectId, "/furniture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ furniture }),
  });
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
  folder: string;
  managed: boolean;
  saveError: string | null;
  manifest: Deck;
  slideDocs: SlideDoc[];
  assets: string[];
  documents?: DocumentCard[];
  patchCount: number;
  canUndo: boolean;
  canRedo: boolean;
  model?: string;
  chat?: ChatView;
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

async function mutation(
  projectId: string,
  endpoint: string,
  init: RequestInit,
): Promise<MutationResult & { title?: string }> {
  const bump = (delta: number) => {
    if (useStore.getState().projectId === projectId) {
      useStore.setState((state) => ({ pendingSaves: Math.max(0, state.pendingSaves + delta) }));
    }
  };
  bump(1);
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}${endpoint}`, init);
    const body = (await res.json().catch(() => null)) as (MutationResult & { title?: string; error?: string }) | null;
    if (typeof body?.applied !== "boolean") {
      throw new Error(body?.error ?? `request failed (${res.status})`);
    }
    const failure = body.diagnostics.find((item) => item.code === "PROJECT_SAVE_FAILED");
    if (useStore.getState().projectId === projectId) {
      if (failure) useStore.setState({ saveError: failure.message, saveRequestError: null });
      else if (body.applied) useStore.setState({ saveRequestError: null });
    }
    return body;
  } catch (error) {
    if (useStore.getState().projectId === projectId) {
      useStore.setState({ saveRequestError: error instanceof Error ? error.message : "The edit could not be saved." });
    }
    throw error;
  } finally {
    bump(-1);
  }
}

export function addSlideRequest(projectId: string, layout?: string): Promise<MutationResult> {
  return mutation(projectId, "/slides", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(layout ? { layout } : {}),
  });
}

export function setThemeRequest(projectId: string, theme: Theme): Promise<MutationResult> {
  return mutation(projectId, "/theme", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ theme }),
  });
}

export function deleteSlideRequest(projectId: string, slideId: string): Promise<MutationResult> {
  return mutation(
    projectId, `/slides/${encodeURIComponent(slideId)}`, { method: "DELETE" },
  );
}

export function reorderSlidesRequest(projectId: string, order: string[]): Promise<MutationResult> {
  return mutation(projectId, "/slides/reorder", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ order }),
  });
}

export function undoRequest(projectId: string): Promise<MutationResult> {
  return mutation(projectId, "/undo", { method: "POST" });
}

export function redoRequest(projectId: string): Promise<MutationResult> {
  return mutation(projectId, "/redo", { method: "POST" });
}

/** Upload a whole deck folder (webkitdirectory); field names carry relative paths. */
export async function importDeckRequest(files: File[], destination: string, location?: string): Promise<ProjectPayload> {
  const form = new FormData();
  for (const f of files) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    form.append(rel, f);
  }
  form.append("destination", destination);
  if (location !== undefined) form.append("location", location);
  const res = await projectFetch("/api/projects/import", { method: "POST", body: form });
  const body = (await res.json().catch(() => null)) as (ProjectPayload & { error?: string }) | null;
  if (!res.ok || !body?.id) throw new Error(body?.error ?? `import failed (${res.status})`);
  return body;
}

/** Import an existing .pptx (theme, text, images, charts, notes). */
export async function importPptxRequest(
  file: File,
  destination: string,
  location?: string,
): Promise<ProjectPayload & { warnings?: string[] }> {
  const form = new FormData();
  form.append("file", file);
  form.append("destination", destination);
  if (location !== undefined) form.append("location", location);
  const res = await projectFetch("/api/projects/import-pptx", { method: "POST", body: form });
  const body = (await res.json().catch(() => null)) as
    | (ProjectPayload & { error?: string; warnings?: string[] })
    | null;
  if (!res.ok || !body?.id) throw new Error(body?.error ?? `pptx import failed (${res.status})`);
  return body;
}

export interface ProjectSummary {
  id: string;
  title: string;
  slides: number;
  folder: string;
  managed: boolean;
  missing: boolean;
  thumbnail?: string;
  previewPending: boolean;
}

export interface ProjectFileListing {
  folders: string[];
  files: { name: string; kind: "image" | "pdf" }[];
}

async function projectFetch(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, init);
  if (response.status !== 401 || url === "/api/session") return response;
  const session = await fetch("/api/session");
  return session.ok ? fetch(url, init) : response;
}

async function projectRequest<T>(path: string, body?: unknown, method = "POST"): Promise<T> {
  const res = await projectFetch(`/api${path}`, body === undefined ? undefined : {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result?.error ?? `Request failed (${res.status}).`);
  return result as T;
}

export interface DesignDocument {
  markdown: string;
  revision: string | null;
}

export function deckDesignRequest(projectId?: string, edit?: DesignDocument): Promise<DesignDocument> {
  const path = projectId ? `/projects/${encodeURIComponent(projectId)}/design` : "/settings/design-guidelines";
  return projectRequest<DesignDocument>(path, edit, "PUT");
}

export const connectProjectSession = () => projectRequest<{ launchProjectId?: string }>("/session");
export const listProjects = () => projectRequest<ProjectSummary[]>("/projects");
export interface WorkspaceLocation {
  root: string;
  id?: string;
}

export const selectWorkspaceLocation = (path: string) =>
  projectRequest<{ root: string; id: string }>("/workspace/location", { path });
export const listWorkspace = (path: string, location?: string) => {
  const query = new URLSearchParams({ path });
  if (location !== undefined) query.set("location", location);
  return projectRequest<{ root: string; folders: string[] }>(`/workspace?${query}`);
};
export const newProject = (path: string, title: string, useExistingFolder = false, location?: string) =>
  projectRequest<ProjectPayload>("/projects", { path, title, useExistingFolder, location });
export const openProjectFolder = (path: string, relocateId?: string, location?: string) =>
  projectRequest<ProjectPayload>("/projects/open", { path, relocateId, location });
export const openRecentProject = (id: string) =>
  projectRequest<ProjectPayload>(`/projects/${encodeURIComponent(id)}/open`, {});
export const reloadProject = (id: string) =>
  projectRequest<ProjectPayload>(`/projects/${encodeURIComponent(id)}/reload`, {});
export const copyProject = (id: string, path: string, location?: string) =>
  projectRequest<ProjectPayload>(`/projects/${encodeURIComponent(id)}/copy`, { path, location });
export const importProjectFolder = (source: string, path: string, sourceLocation?: string, location?: string) =>
  projectRequest<ProjectPayload>("/projects/import-folder", { source, path, sourceLocation, location });
export const listProjectFiles = (id: string, path: string) =>
  projectRequest<ProjectFileListing>(`/projects/${encodeURIComponent(id)}/files?path=${encodeURIComponent(path)}`);


export const chatPath = (projectId: string, chatId: string) =>
  `/projects/${encodeURIComponent(projectId)}/chats/${encodeURIComponent(chatId)}`;
export const getChat = (projectId: string, chatId: string) =>
  projectRequest<ChatView>(chatPath(projectId, chatId));
export const createChat = (projectId: string) =>
  projectRequest<ChatView>(`/projects/${encodeURIComponent(projectId)}/chats`, {});
export const selectChat = (projectId: string, chatId: string) =>
  projectRequest<ChatView>(`${chatPath(projectId, chatId)}/select`, {});
export const cancelRun = (projectId: string, runId: string) =>
  projectRequest(`/projects/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(runId)}/cancel`, {});

export async function deleteProject(id: string, managed: boolean): Promise<void> {
  const response = await projectFetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ managed }),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new Error(failure?.error ?? `Request failed (${response.status}).`);
  }
}
