import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Deck, Slide } from "@carpenter/dialect";
import { renderSlide, stageCss } from "@carpenter/renderer";
import { captureThumbnail } from "../visual/screenshot.js";
import { EXT_MIME, loadProjectLocation, privateProjectDir, privateProjectPath, readProjectFile } from "./persist.js";
import { writeAtomic } from "./project-files.js";
import type { ProjectAsset } from "./store.js";

const checkInterval = 15_000;
const failureInterval = 60_000;
const debounceMs = 700;
const cacheName = /^preview-([a-f0-9]{64})\.png$/;
const previews = new Map<string, { key?: string; due?: number; nextCheck: number }>();
let timer: ReturnType<typeof setTimeout> | undefined;
let rendering = false;

function sources(id: string) {
  const entry = privateProjectDir(id);
  const folder = loadProjectLocation(id)?.folder ?? entry;
  const manifest = JSON.parse(readProjectFile(folder, "deck.json").toString("utf8")) as Deck;
  const first = manifest.slides?.[0];
  if (!first) return;
  const slide = typeof first === "string"
    ? JSON.parse(readProjectFile(folder, first).toString("utf8")) as Slide
    : first;
  const paths = new Set<string>();
  const html = renderSlide(slide, 0, { deck: manifest, srcResolver: (src) => {
    if (!src.startsWith("data:")) paths.add(src);
    return src;
  } });
  const hash = createHash("sha256").update("first-slide-384-v1\0").update(stageCss).update(html);
  const assets = new Map<string, ProjectAsset>();
  for (const src of paths) {
    const mime = EXT_MIME[src.split(".").pop()?.toLowerCase() ?? ""];
    if (!mime) continue;
    try {
      const bytes = new Uint8Array(readProjectFile(folder, src, 25 * 1024 * 1024));
      hash.update(JSON.stringify([src, mime, createHash("sha256").update(bytes).digest("hex")]));
      assets.set(src, { bytes, mime });
    } catch { /* A missing or unsupported asset renders as a placeholder. */ }
  }
  return { manifest, slide, slideIndex: 0, assets, key: hash.digest("hex") };
}

function discardOldFiles(id: string, except?: string): void {
  const dir = privateProjectDir(id);
  for (const name of readdirSync(dir)) {
    const key = cacheName.exec(name)?.[1];
    if (key && key !== except) rmSync(join(dir, name), { force: true });
  }
}

function schedule(): void {
  if (rendering) return;
  clearTimeout(timer);
  const due = Math.min(...[...previews.values()].map((preview) => preview.due ?? Infinity));
  if (!Number.isFinite(due)) return;
  timer = setTimeout(() => void refreshNext(), Math.max(0, due - Date.now()));
  timer.unref();
}

async function refreshNext(): Promise<void> {
  const next = [...previews].find(([, preview]) => preview.due !== undefined && preview.due <= Date.now());
  if (!next) return schedule();
  const [id, preview] = next;
  rendering = true;
  const startedDue = preview.due;
  let retry = checkInterval;
  try {
    const input = sources(id);
    if (!input) {
      discardOldFiles(id);
      preview.key = undefined;
    } else if (input.key !== preview.key || !existsSync(privateProjectPath(id, `preview-${input.key}.png`))) {
      const bytes = await captureThumbnail(input);
      // Compare again before publishing a potentially stale capture. An entry
      // removed while Chrome was rendering can never be recreated by this job.
      if (previews.get(id) === preview && sources(id)?.key === input.key) {
        writeAtomic(privateProjectPath(id, `preview-${input.key}.png`), bytes);
        preview.key = input.key;
        discardOldFiles(id, input.key);
      } else if (previews.get(id) === preview) {
        preview.due = Date.now() + debounceMs;
      }
    }
  } catch {
    retry = failureInterval;
    // Keep the last successful preview when Chrome or a temporary input fails.
  } finally {
    if (preview.due === startedDue) preview.due = undefined;
    preview.nextCheck = Date.now() + retry;
    rendering = false;
    schedule();
  }
}

export function projectPreview(id: string, missing: boolean): { thumbnail?: string; previewPending: boolean } {
  let preview = previews.get(id);
  if (!preview) {
    const key = readdirSync(privateProjectDir(id), { withFileTypes: true })
      .find((file) => file.isFile() && cacheName.test(file.name))?.name.match(cacheName)?.[1];
    preview = { key, nextCheck: 0 };
    previews.set(id, preview);
  }
  if (!missing && preview.due === undefined && Date.now() >= preview.nextCheck) {
    preview.due = Date.now() + debounceMs;
    schedule();
  }
  return {
    thumbnail: preview.key ? `/api/projects/${encodeURIComponent(id)}/thumbnail/${preview.key}` : undefined,
    previewPending: preview.due !== undefined,
  };
}

export function invalidateProjectPreview(id: string): void {
  const preview = previews.get(id);
  if (!preview) return; // First library visit schedules projects without a preview.
  preview.due = Date.now() + debounceMs;
  schedule();
}

export function forgetProjectPreview(id: string): void {
  previews.delete(id);
  schedule();
}

export function readProjectPreview(id: string, key: string): Buffer {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Object.assign(new Error("Preview not found"), { code: "ENOENT" });
  return readFileSync(privateProjectPath(id, `preview-${key}.png`));
}
