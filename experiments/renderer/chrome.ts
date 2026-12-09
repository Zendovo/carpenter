import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { VIEWPORT } from "./fixtures.js";

type CommandResult = Record<string, unknown>;

export class Cdp {
  private nextId = 0;
  private pending = new Map<number, (response: { result?: CommandResult; error?: { message: string } }) => void>();

  private constructor(private socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      this.pending.get(message.id)?.(message);
    });
  }

  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error(`Could not connect to ${url}`)), { once: true });
    });
    return new Cdp(socket);
  }

  async send<T = CommandResult>(method: string, params = {}): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 30_000);
      this.pending.set(id, (response) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (response.error) reject(new Error(`${method}: ${response.error.message}`));
        else resolve(response.result as T);
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const response = await this.send<{ result: { value: T; description?: string }; exceptionDetails?: unknown }>(
      "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true },
    );
    if (response.exceptionDetails) throw new Error(response.result.description ?? JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }

  async screenshotData(optimizeForSpeed = false): Promise<string> {
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", {
      format: "png", fromSurface: true, optimizeForSpeed,
    });
    return data;
  }

  close() {
    this.socket.close();
  }
}

export async function withChrome<T>(chrome: string, gpu: boolean, work: (page: Cdp, gpuInfo: CommandResult) => Promise<T>): Promise<T> {
  const profile = await mkdtemp(join(tmpdir(), "carpenter-render-bench-"));
  const angle = process.env.CARPENTER_BENCH_ANGLE ?? (process.platform === "darwin" ? "metal" : undefined);
  const flags = gpu ? ["--enable-gpu", ...(angle ? [`--use-angle=${angle}`] : [])] : ["--disable-gpu"];
  const child = spawn(chrome, [
    "--headless=new", "--no-sandbox", "--no-first-run", "--disable-extensions", "--disable-background-networking",
    "--hide-scrollbars", "--force-device-scale-factor=1", "--remote-debugging-port=0", ...flags,
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`, `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore" });
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
  let startupError: Error | undefined;
  child.once("error", (error) => { startupError = error; });
  let browser: Cdp | undefined;
  let page: Cdp | undefined;
  try {
    let port = 0;
    const deadline = performance.now() + 10_000;
    while (!port && performance.now() < deadline) {
      if (startupError) throw startupError;
      const portFile = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
      port = Number(portFile.split("\n")[0]);
      if (!port) await delay(30);
    }
    if (!port) throw new Error("Chrome did not open its CDP port");
    const origin = `http://127.0.0.1:${port}`;
    const info = await fetch(`${origin}/json/version`).then((r) => r.json()) as { webSocketDebuggerUrl: string };
    const targets = await fetch(`${origin}/json/list`).then((r) => r.json()) as { type: string; webSocketDebuggerUrl: string }[];
    const target = targets.find((item) => item.type === "page");
    if (!target) throw new Error("Chrome did not expose a page");
    browser = await Cdp.connect(info.webSocketDebuggerUrl);
    page = await Cdp.connect(target.webSocketDebuggerUrl);
    await page.send("Page.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
    const system = await browser.send<{ gpu: CommandResult }>("SystemInfo.getInfo");
    return await work(page, system.gpu);
  } finally {
    browser?.close();
    page?.close();
    child.kill("SIGKILL");
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}
