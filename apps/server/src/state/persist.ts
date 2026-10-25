import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { imageSize } from "@pptthing/writer";
import type { Deck, Slide } from "@pptthing/dialect";
import type { ProjectAsset, ProjectState } from "./store.js";

export const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
};

export const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
};

/** `PPTTHING_HOME` keeps tests (and alternate profiles) away from the real store. */
export function projectsRoot(): string {
  return join(process.env.PPTTHING_HOME ?? join(homedir(), ".pptthing"), "projects");
}

export function projectDir(id: string): string {
  return join(projectsRoot(), id);
}

/**
 * Resolve a deck-relative asset path inside the project directory, refusing
 * traversal outside it.
 */
function assetPath(id: string, src: string): string {
  const root = projectDir(id);
  const abs = join(root, src);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`unsafe asset path: ${src}`);
  }
  return abs;
}

export function saveProject(p: ProjectState): void {
  const dir = projectDir(p.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "deck.json"), JSON.stringify(p.manifest, null, 2) + "\n");
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ model: p.model }, null, 2) + "\n");
}

export function saveAsset(p: ProjectState, src: string, asset: ProjectAsset): void {
  const abs = assetPath(p.id, src);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, asset.bytes);
}

export interface LoadedProject {
  id: string;
  manifest: Deck;
  assets: Map<string, ProjectAsset>;
  model?: string;
}

function loadAssets(id: string, manifest: Deck): Map<string, ProjectAsset> {
  const assets = new Map<string, ProjectAsset>();
  const srcs = new Set<string>();
  for (const s of manifest.slides) {
    if (typeof s === "string") continue;
    if (s.bg?.image) srcs.add(s.bg.image);
    for (const el of s.elements) if (el.type === "image") srcs.add(el.src);
  }

  for (const src of srcs) {
    if (src.startsWith("data:")) continue;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      const buf = readFileSync(assetPath(id, src));
      bytes = new Uint8Array(buf.byteLength);
      bytes.set(buf);
    } catch {
      continue; // checker reports the dangling reference
    }
    const ext = src.split(".").pop()?.toLowerCase() ?? "";
    const mime = EXT_MIME[ext] ?? "application/octet-stream";
    assets.set(src, { bytes, mime, ...(imageSize(bytes) ?? {}) });
  }
  return assets;
}

/** CLI-format decks keep slides in files; inline them for the server's model. */
function inlineSlides(dir: string, manifest: Deck): Deck {
  const slides = manifest.slides.map((s) => {
    if (typeof s !== "string") return s;
    const p = join(dir, s);
    return JSON.parse(readFileSync(p, "utf8")) as Slide;
  });
  return { ...manifest, slides };
}

export function loadProject(id: string): LoadedProject | null {
  const dir = projectDir(id);
  try {
    const raw = JSON.parse(readFileSync(join(dir, "deck.json"), "utf8")) as Deck;
    const manifest = inlineSlides(dir, raw);
    let model: string | undefined;
    try {
      const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as { model?: unknown };
      if (typeof settings.model === "string" && settings.model.trim()) model = settings.model.trim();
    } catch {
      /* older projects have no settings.json */
    }
    return { id, manifest, assets: loadAssets(id, manifest), ...(model ? { model } : {}) };
  } catch {
    return null;
  }
}

export function loadAllProjects(): LoadedProject[] {
  const root = projectsRoot();
  if (!existsSync(root)) return [];
  const out: LoadedProject[] = [];
  for (const entry of readdirSync(root)) {
    try {
      if (!statSync(join(root, entry)).isDirectory()) continue;
    } catch {
      continue;
    }
    const p = loadProject(entry);
    if (p) out.push(p);
  }
  return out;
}
