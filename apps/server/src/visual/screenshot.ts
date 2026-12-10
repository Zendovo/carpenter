import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { renderSlide, renderMarkupSvg, stageCss } from "@carpenter/renderer";
import { fontCssForFile } from "@carpenter/fonts/server";
import type { Deck, DrawMark, Slide } from "@carpenter/dialect";
import { renderedInspection } from "./inspection.js";

const CHROME_CANDIDATES = [
  process.env.CARPENTER_CHROME ?? process.env.PPTTHING_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

export function findChrome(): string | null {
  for (const p of CHROME_CANDIDATES) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

interface AssetLike {
  bytes: Uint8Array;
  mime: string;
}

export interface CaptureInput {
  manifest: Deck;
  slide: Slide;
  slideIndex: number;
  assets: Map<string, AssetLike>;
  /** Sketch markup to composite over the slide (never part of the deck). */
  marks?: DrawMark[];
}

export interface DeckCaptureInput {
  manifest: Deck;
  slides: Slide[];
  assets: Map<string, AssetLike>;
}

export interface Capture {
  bytes: Uint8Array;
  width: number;
  height: number;
  findings?: string[];
}

interface SocketLike {
  addEventListener(type: string, fn: (ev: { data?: unknown }) => void, opts?: { once?: boolean }): void;
  send(data: string): void;
  close(): void;
}

interface CdpResponse {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

class Cdp {
  private nextId = 1;
  private pending = new Map<number, (msg: CdpResponse) => void>();

  private constructor(private readonly ws: SocketLike) {
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as CdpResponse;
      if (msg.id !== undefined) {
        const resolve = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        resolve?.(msg);
      }
    });
  }

  static async open(url: string): Promise<Cdp> {
    const Ctor = (globalThis as unknown as { WebSocket: new (u: string) => SocketLike }).WebSocket;
    const ws = new Ctor(url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("CDP connection failed")), { once: true });
    });
    return new Cdp(ws);
  }

  call(method: string, params?: unknown): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (msg) =>
        msg.error ? reject(new Error(msg.error.message ?? "CDP error")) : resolve(msg.result ?? {}),
      );
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForPort(profileDir: string, timeoutMs: number): Promise<number> {
  const file = join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const port = Number(readFileSync(file, "utf8").split("\n")[0]);
      if (port > 0) return port;
    } catch {
      /* not written yet */
    }
    await sleep(50);
  }
  throw new Error("Chrome did not open a debugging port");
}

async function waitForPageSocket(port: number, marker: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())) as {
        type?: string;
        url?: string;
        webSocketDebuggerUrl?: string;
      }[];
      const page = targets.find((t) => t.type === "page" && t.url?.includes(marker) && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* devtools endpoint not ready */
    }
    await sleep(100);
  }
  throw new Error("Chrome did not expose the visual page");
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function assetResolver(assets: Map<string, AssetLike>, localOnly = false): (src: string) => string {
  return (src) => {
    if (src.startsWith("data:")) return src;
    const asset = assets.get(src);
    if (!asset) return localOnly ? "data:," : src;
    return `data:${asset.mime};base64,${Buffer.from(asset.bytes).toString("base64")}`;
  };
}

function slideTitle(slide: Slide): string {
  if (slide.name?.trim()) return slide.name.trim();
  for (const el of slide.elements) {
    if (el.type !== "text") continue;
    const text = el.paragraphs[0]?.runs.map((r) => r.text).join("").trim();
    if (text) return text;
  }
  return slide.id;
}

function pageHtml(body: string, width: number, height: number): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>visual</title>` +
    `<style>${fontCssForFile()}${stageCss}` +
    `html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:#fff}` +
    `.capture{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:#fff}` +
    `</style></head><body><div class="capture">${body}</div></body></html>`
  );
}

function singleSlideHtml(input: CaptureInput, width = 1280): { html: string; width: number; height: number } {
  const height = width * 9 / 16;
  const stage = renderSlide(input.slide, input.slideIndex, {
    deck: input.manifest,
    srcResolver: assetResolver(input.assets, width !== 1280),
  });
  const overlay = input.marks?.length ? renderMarkupSvg(input.marks) : "";
  return {
    html: pageHtml(`<div class="frame">${stage}${overlay}</div>`, width, height).replace(
      "</style>",
      `.frame{position:relative;width:1280px;height:720px;overflow:hidden}.frame>.stage{transform:scale(${width / 1280});transform-origin:top left}</style>`,
    ),
    width,
    height,
  };
}

function contactSheetHtml(
  input: DeckCaptureInput,
  pageSlides: { slide: Slide; index: number }[],
): { html: string; width: number; height: number } {
  const width = 1280;
  const pad = 20;
  const gap = 16;
  const cols = 3;
  const cellW = Math.floor((width - pad * 2 - gap * (cols - 1)) / cols);
  const scale = cellW / 1280;
  const cellH = Math.round(720 * scale);
  const labelH = 20;
  const rows = Math.ceil(pageSlides.length / cols);
  const height = pad * 2 + rows * (cellH + labelH) + Math.max(0, rows - 1) * gap;
  const cells = pageSlides
    .map(({ slide, index }) => {
      const stage = renderSlide(slide, index, {
        deck: input.manifest,
        srcResolver: assetResolver(input.assets),
      });
      return (
        `<div class="cell"><div class="label">${String(index + 1).padStart(2, "0")} · ${esc(slideTitle(slide).slice(0, 44))}</div>` +
        `<div class="thumb" style="width:${cellW}px;height:${cellH}px">${stage}</div></div>`
      );
    })
    .join("");
  const html = pageHtml(`<div class="grid">${cells}</div>`, width, height).replace(
    "</style>",
    `html,body{background:#f2f2f2}.capture{background:#f2f2f2}` +
      `.grid{display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:${gap}px;padding:${pad}px;width:${width}px;height:${height}px;box-sizing:border-box;background:#f2f2f2}` +
      `.cell{width:${cellW}px;overflow:hidden}.label{margin-bottom:4px;color:#555;font:11px/16px Arial,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}` +
      `.thumb{position:relative;overflow:hidden;border:1px solid #d4d4d8;background:#fff}.thumb>.stage{transform:scale(${scale});transform-origin:top left}` +
      `</style>`,
  );
  return { html, width, height };
}

/** Serialize Chrome runs; screenshots can be requested by multiple tools at once. */
let captureQueue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = captureQueue.then(fn, fn);
  captureQueue = run.catch(() => undefined);
  return run;
}

async function renderHtml(html: string, width: number, height: number, inspect = false): Promise<Capture> {
  const chrome = findChrome();
  if (!chrome) throw new Error("headless Chrome not found (set CARPENTER_CHROME)");
  const tmp = mkdtempSync(join(tmpdir(), "carpenter-visual-"));
  let child: ChildProcess | null = null;
  let cdp: Cdp | null = null;
  const htmlPath = join(tmp, "visual.html");
  writeFileSync(htmlPath, html);

  try {
    child = spawn(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--no-first-run",
        "--disable-extensions",
        "--disable-background-networking",
        "--allow-file-access-from-files",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        "--run-all-compositor-stages-before-draw",
        `--window-size=${width},${height}`,
        "--remote-debugging-port=0",
        `--user-data-dir=${join(tmp, "profile")}`,
        pathToFileURL(htmlPath).href,
      ],
      { stdio: "ignore" },
    );

    const port = await waitForPort(join(tmp, "profile"), 10_000);
    const socketUrl = await waitForPageSocket(port, "visual.html", 10_000);
    cdp = await Cdp.open(socketUrl);
    await cdp.call("Page.enable");
    await cdp.call("Runtime.enable");
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await withTimeout(
      cdp.call("Runtime.evaluate", {
        expression:
          `(async()=>{await document.fonts.ready;` +
          `await Promise.all(Array.from(document.images).map(img=>img.complete?Promise.resolve():` +
          `new Promise(r=>{img.onload=r;img.onerror=r}))));return true})()`,
        awaitPromise: true,
        returnByValue: true,
      }),
      12_000,
      "visual page assets",
    );
    await sleep(120);
    let findings: string[] | undefined;
    if (inspect) {
      const inspection = await withTimeout(
        cdp.call("Runtime.evaluate", { expression: renderedInspection, returnByValue: true }),
        5_000,
        "rendered layout inspection",
      );
      const result = (inspection.result as { value?: unknown } | undefined)?.value;
      if (!Array.isArray(result)) throw new Error("Chrome returned no rendered layout findings");
      findings = result;
    }
    const shot = await withTimeout(
      cdp.call("Page.captureScreenshot", { format: "png", fromSurface: true }),
      20_000,
      "visual screenshot",
    );
    const data = shot.data;
    if (typeof data !== "string") throw new Error("Chrome returned no screenshot data");
    return { bytes: new Uint8Array(Buffer.from(data, "base64")), width, height, findings };
  } finally {
    cdp?.close();
    try {
      child?.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      /* Chrome may still hold the temp profile; it is temporary */
    }
  }
}

export function captureSlide(input: CaptureInput): Promise<Capture> {
  return serial(async () => {
    const { html, width, height } = singleSlideHtml(input);
    return renderHtml(html, width, height, true);
  });
}

export function captureThumbnail(input: CaptureInput): Promise<Uint8Array> {
  return serial(async () => {
    const { html, width, height } = singleSlideHtml(input, 384);
    return (await renderHtml(html, width, height)).bytes;
  });
}

/** Capture up to 12 slides per contact-sheet page. */
export function captureDeck(input: DeckCaptureInput): Promise<Capture[]> {
  return serial(async () => {
    const pages: { slide: Slide; index: number }[][] = [];
    for (let i = 0; i < input.slides.length; i += 12) {
      pages.push(input.slides.slice(i, i + 12).map((slide, j) => ({ slide, index: i + j })));
    }
    const out: Capture[] = [];
    for (const page of pages) {
      const { html, width, height } = contactSheetHtml(input, page);
      out.push(await renderHtml(html, width, height));
    }
    return out;
  });
}
