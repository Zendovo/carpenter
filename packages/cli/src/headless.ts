import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { renderSlide, stageCss } from "@carpenter/renderer";
import { fontCssForFile } from "@carpenter/fonts/server";
import type { DeckBundle, Diagnostic } from "@carpenter/dialect";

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

export interface HeadlessMeasure {
  diagnostics: Diagnostic[];
  /** Set when stage 3 could not run; static checks still apply. */
  skipped?: string;
}

/* ---- minimal CDP client (Node ships a global WebSocket) ---- */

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

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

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

/** Chrome writes the chosen debugging port here once it is up. */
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
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = (await res.json()) as { type?: string; url?: string; webSocketDebuggerUrl?: string }[];
      const page = targets.find(
        (t) => t.type === "page" && t.url?.includes(marker) && t.webSocketDebuggerUrl,
      );
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* devtools endpoint not ready */
    }
    await sleep(100);
  }
  throw new Error("Chrome did not expose the measurement page");
}

/**
 * Stage-3 measurement without a UI: render the deck to a throwaway page, drive
 * headless Chrome over CDP, and read diagnostics back as JSON. The renderer
 * stays the single oracle — no second font-metric implementation.
 */
export async function measureDeckHeadless(
  bundle: DeckBundle,
  deckDir: string,
): Promise<HeadlessMeasure> {
  const chrome = findChrome();
  if (!chrome) {
    return {
      diagnostics: [],
      skipped: "headless Chrome not found (set CARPENTER_CHROME) — stage 3 skipped",
    };
  }

  const tmp = mkdtempSync(join(tmpdir(), "carpenter-measure-"));
  let child: ChildProcess | null = null;
  let cdp: Cdp | null = null;

  try {
    await esbuild.build({
      entryPoints: [new URL("./measure-client.ts", import.meta.url).pathname],
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: join(tmp, "client.js"),
      logLevel: "silent",
    });

    const stages = bundle.slideDocs
      .map((sd, i) =>
        renderSlide(sd.doc, i, {
          srcResolver: (src) =>
            src.startsWith("data:")
              ? src
              : pathToFileURL(isAbsolute(src) ? src : join(deckDir, src)).href,
          deck: bundle.manifest,
        }),
      )
      .join("");

    const html =
      `<!doctype html><html><head><meta charset="utf-8"><title>measure</title>` +
      `<style>${fontCssForFile()}${stageCss}html,body{margin:0;background:#fff}.stage{box-shadow:none}</style></head><body>` +
      `<div id="stages">${stages}</div>` +
      `<script>window.__BUNDLE__=${JSON.stringify(JSON.stringify(bundle))};</script>` +
      `<script src="client.js"></script></body></html>`;
    const htmlPath = join(tmp, "measure.html");
    writeFileSync(htmlPath, html);

    const profileDir = join(tmp, "profile");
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
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir}`,
        pathToFileURL(htmlPath).href,
      ],
      { stdio: "ignore" },
    );

    const port = await waitForPort(profileDir, 10000);
    const socketUrl = await waitForPageSocket(port, "measure.html", 10000);
    cdp = await Cdp.open(socketUrl);

    const res = await withTimeout(
      cdp.call("Runtime.evaluate", {
        expression:
          `(async () => {` +
          `  for (let i = 0; i < 400 && !window.__runMeasure; i++) await new Promise(r => setTimeout(r, 25));` +
          `  if (!window.__runMeasure) throw new Error("measure client did not load");` +
          `  return await window.__runMeasure();` +
          `})()`,
        awaitPromise: true,
        returnByValue: true,
      }),
      20000,
      "stage-3 measurement",
    );

    if (res.exceptionDetails) {
      const details = res.exceptionDetails as { text?: string; exception?: { description?: string } };
      return {
        diagnostics: [],
        skipped: `measurement error: ${details.exception?.description ?? details.text ?? "unknown"}`,
      };
    }

    const value = res.result as { value?: unknown } | undefined;
    if (typeof value?.value !== "string" || !value.value) {
      return { diagnostics: [], skipped: "measurement returned no data" };
    }
    return { diagnostics: JSON.parse(value.value) as Diagnostic[] };
  } catch (e) {
    return {
      diagnostics: [],
      skipped: `headless measurement failed: ${e instanceof Error ? e.message : String(e)}`,
    };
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
      // Chrome may still be releasing its profile directory; it is under tmp.
    }
  }
}
