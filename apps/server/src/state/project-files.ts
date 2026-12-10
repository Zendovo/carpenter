import { randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";

export class ProjectFileError extends Error {
  constructor(message: string, public readonly status: 400 | 404 | 409 | 422 | 500 = 400) {
    super(message);
  }
}

export function missingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

/** Project references are portable, relative paths. Never follow symlinks inside a project. */
export function projectPath(root: string, path: string, allowMissing = false): string {
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\:\u0000]/.test(part))) {
    throw new ProjectFileError("Invalid project-relative path.");
  }
  if (realpathSync(root) !== root) throw new ProjectFileError("The project folder has changed location.");
  let current = root;
  for (const part of parts) {
    if (process.platform === "win32" && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) {
      throw new ProjectFileError("Invalid project-relative path.");
    }
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new ProjectFileError("Symbolic links are outside project access.");
    } catch (error) {
      if (!allowMissing || !missingFile(error)) throw error;
    }
  }
  return current;
}

export function writeAtomic(path: string, bytes: string | Uint8Array, beforeReplace?: () => void): void {
  const temporary = join(dirname(path), `.carpenter-${randomUUID()}.tmp`);
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    beforeReplace?.();
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

let workspace: { path: string; root: string } | undefined;

export function workspaceRoot(): string {
  const configured = process.env.CARPENTER_WORKSPACE;
  const path = resolve(configured || join(homedir(), "Carpenter"));
  if (workspace?.path === path) {
    if (realpathSync(workspace.root) !== workspace.root) {
      throw new ProjectFileError("The workspace folder has changed location.");
    }
    return workspace.root;
  }
  if (!configured) mkdirSync(path, { recursive: true });
  const root = realpathSync(path);
  if (!lstatSync(root).isDirectory()) throw new ProjectFileError("The workspace must be a folder.");
  workspace = { path, root };
  return root;
}

const folderLocations = new Map<string, string>();

/** Explicitly chosen browser locations last for the lifetime of the local server. */
export function selectWorkspaceLocation(input: string): { id: string; root: string } {
  const path = input === "~" ? homedir() : input.startsWith("~/") ? join(homedir(), input.slice(2)) : input;
  if (!isAbsolute(path)) throw new ProjectFileError("Enter an absolute folder path or a path starting with ~/.");
  const root = realpathSync(path);
  if (!lstatSync(root).isDirectory()) throw new ProjectFileError("Select a folder.");
  const id = randomUUID();
  folderLocations.set(id, root);
  return { id, root };
}

export function workspaceLocation(id?: string): string {
  if (id === undefined) return workspaceRoot();
  const root = folderLocations.get(id);
  if (!root) throw new ProjectFileError("This location expired. Choose the folder again.", 404);
  if (realpathSync(root) !== root) throw new ProjectFileError("The selected folder has changed location.");
  return root;
}

export function workspaceFolder(path: string, location?: string): string {
  const root = workspaceLocation(location);
  if (path === "") return root;
  const folder = projectPath(root, path);
  if (!lstatSync(folder).isDirectory()) throw new ProjectFileError("Select a folder.");
  return folder;
}

export function workspaceDestination(path: string, location?: string): string {
  const root = workspaceLocation(location);
  const dest = projectPath(root, path, true);
  if (!lstatSync(dirname(dest)).isDirectory()) throw new ProjectFileError("The parent folder must exist.");
  return dest;
}

export function listFolders(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

export const projectFileKind = (name: string): "image" | "pdf" | undefined => {
  const ext = extname(name).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if ([".png", ".jpg", ".jpeg", ".gif", ".svg"].includes(ext)) return "image";
};

export function listProjectFiles(root: string, path: string) {
  const dir = path ? projectPath(root, path) : root;
  if (realpathSync(root) !== root) throw new ProjectFileError("The project folder has changed location.");
  return {
    folders: listFolders(dir),
    files: readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) => {
        const kind = projectFileKind(entry.name);
        return entry.isFile() && kind && !entry.name.startsWith(".") ? [{ name: entry.name, kind }] : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
