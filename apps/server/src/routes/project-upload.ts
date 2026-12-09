import { basename, extname } from "node:path";
import type { HonoRequest } from "hono";
import { deckFolder, EXT_MIME, readProjectFile } from "../state/persist.js";
import { ProjectFileError, projectFileKind } from "../state/project-files.js";
import type { ProjectState } from "../state/store.js";

export async function projectUpload(
  request: HonoRequest,
  project: ProjectState,
  kind: "image" | "pdf",
  limit: number,
): Promise<{ file: File; source?: string }> {
  if (request.header("content-type")?.startsWith("application/json")) {
    const body = await request.json<{ path?: unknown }>().catch(() => ({}));
    const path = (body as { path?: unknown }).path;
    if (typeof path !== "string" || projectFileKind(path) !== kind) {
      throw new ProjectFileError(`Select a project ${kind} file.`);
    }
    const bytes = new Uint8Array(readProjectFile(deckFolder(project), path, limit));
    const type = kind === "pdf" ? "application/pdf" : EXT_MIME[extname(path).slice(1).toLowerCase()];
    return { file: new File([bytes], basename(path), { type }), source: path };
  }

  const body = await request.parseBody().catch(() => ({}));
  const raw = (body as Record<string, unknown>).file;
  const file = Array.isArray(raw) ? raw[0] : raw;
  if (!(file instanceof File)) throw new ProjectFileError("Select a file to upload.");
  return { file };
}
