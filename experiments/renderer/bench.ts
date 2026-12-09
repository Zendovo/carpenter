import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { arch, cpus, release } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { captureSlide, findChrome } from "../../apps/server/src/visual/screenshot.js";
import { withChrome, type Cdp } from "./chrome.js";
import { fixture, IMAGE_SRC, VIEWPORT, WORKLOADS, type Workload } from "./fixtures.js";
import { stats } from "./stats.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(dir, "../..");
const modes = ["html-cpu", "html-gpu", "canvas", "svg", "skia-cpu", "skia-gpu", "skia-cpu-retained", "skia-gpu-retained"] as const;
type Mode = typeof modes[number];

const { values } = parseArgs({ options: {
  modes: { type: "string", default: "html-cpu,html-gpu" },
  samples: { type: "string", default: "30" },
  cold: { type: "string", default: "5" },
  frames: { type: "string", default: "90" },
  out: { type: "string", default: "tmp/renderer-bench" },
  canvaskit: { type: "string" },
  "direct-png": { type: "boolean" },
} });

function count(value: string, min: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min) throw new Error(`Expected an integer >= ${min}, got '${value}'`);
  return parsed;
}

const requested = [...new Set(values.modes.split(","))].map((value) => {
  if (!modes.includes(value as Mode)) throw new Error(`Unknown backend '${value}'`);
  return value as Mode;
});
const samples = count(values.samples, 1);
const cold = count(values.cold, 0);
const frames = count(values.frames, 0);
const out = resolve(root, values.out);
const chrome = findChrome();
if (!chrome) throw new Error("Set CARPENTER_CHROME to a Chrome executable");

const image = await readFile(resolve(root, "examples/hello/assets/hero.png"));
const font = await readFile(resolve(root, "apps/web/public/fonts/ui/inter-latin-wght-normal.woff2"));
const metadata = {
  date: new Date().toISOString(),
  cpu: cpus()[0]?.model, architecture: arch(), osRelease: release(), node: process.version,
  chrome: execFileSync(chrome, ["--version"], { encoding: "utf8" }).trim(),
  angle: process.env.CARPENTER_BENCH_ANGLE ?? (process.platform === "darwin" ? "metal" : undefined),
  viewport: VIEWPORT, samples, cold, frames, directPng: Boolean(values["direct-png"]),
  workloads: Object.fromEntries(WORKLOADS.map((name) => [name, fixture(name).slides[0]!.elements.length])),
};

async function makeBundle(mode: Mode): Promise<Uint8Array> {
  const factory = mode.startsWith("html") ? "import {htmlRenderer as factory} from './browser.js';"
    : mode === "canvas" ? "import {createCanvas as factory} from './canvas.js';"
    : mode === "svg" ? "import {createSvg as factory} from './svg.js';"
    : `import {createSkia} from './skia.js';
const factory = (host, assets) => createSkia(host, assets, {
  mode: ${JSON.stringify(mode.startsWith("skia-cpu") ? "cpu" : "gpu")}, cacheLayout: ${mode.endsWith("-retained")},
  preserveDrawingBuffer: ${Boolean(values["direct-png"])},
  jsUrl: '/canvaskit.js', wasmUrl: '/canvaskit.wasm', fontUrls: ['/inter.woff2']
});`;
  const result = await build({
    stdin: { contents: `import {install} from './browser.js';\n${factory}\ninstall(factory, ${mode.startsWith("html")});`, resolveDir: dir },
    bundle: true, platform: "browser", write: false, logLevel: "silent",
  });
  return result.outputFiles[0]!.contents;
}

async function loadCase(page: Cdp, base: string, mode: Mode, workload: Workload) {
  const url = `${base}/${mode}/${workload}`;
  await page.send("Page.navigate", { url });
  const deadline = performance.now() + 6_000;
  while (performance.now() < deadline) {
    const ready = await page.evaluate<boolean>(`location.href === ${JSON.stringify(url)} && Boolean(window.rendererBench)`).catch(() => false);
    if (ready) return page.evaluate<{
      assetsMs: number; rendererInitMs: number; metadata?: Record<string, unknown>;
    }>(`rendererBench.start(${JSON.stringify(workload)})`);
    await delay(15);
  }
  throw new Error(`Benchmark page did not load: ${url}`);
}

async function capture(page: Cdp, optimizeForSpeed = false) {
  const start = performance.now();
  const data = await page.screenshotData(optimizeForSpeed);
  const received = performance.now();
  const png = Buffer.from(data, "base64");
  const end = performance.now();
  return { png, requestToResponseMs: received - start, nodeDecodeMs: end - received, roundTripMs: end - start };
}

type CaptureTiming = Omit<Awaited<ReturnType<typeof capture>>, "png"> & { bytes: number };

function summarizeCaptures(captures: CaptureTiming[]) {
  return {
    requestToResponseMs: stats(captures.map((sample) => sample.requestToResponseMs)),
    nodeDecodeMs: stats(captures.map((sample) => sample.nodeDecodeMs)),
    roundTripMs: stats(captures.map((sample) => sample.roundTripMs)),
    pngBytes: stats(captures.map((sample) => sample.bytes)),
  };
}

async function captureSeries(page: Cdp, prepare?: (i: number) => Promise<number>, optimizeForSpeed = false) {
  const captures: CaptureTiming[] = [];
  const submit: number[] = [];
  const wall: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    if (prepare) submit.push(await prepare(i));
    const { png, ...timing } = await capture(page, optimizeForSpeed);
    captures.push({ ...timing, bytes: png.length });
    wall.push(performance.now() - start);
  }
  return { ...summarizeCaptures(captures), submitMs: prepare && stats(submit), wallMs: stats(wall) };
}

interface DirectPngSample {
  submitMs: number;
  toBlobMs: number;
  blobToBase64Ms: number;
  browserMs: number;
  bytes: number;
  base64?: string;
}

async function directPngSeries(page: Cdp, file: string) {
  const retained: number[] = [];
  const transferred: number[] = [];
  const beforeDecode: number[] = [];
  const nodeDecode: number[] = [];
  const transferOverhead: number[] = [];
  const browser: DirectPngSample[] = [];
  let first: Buffer | undefined;
  for (let i = 0; i < samples; i++) {
    let retainedProtocolMs = 0;
    let transferredProtocolMs = 0;
    for (const transfer of i % 2 === 0 ? [false, true] : [true, false]) {
      const start = performance.now();
      const result = await page.evaluate<DirectPngSample>(`rendererBench.drawAndEncode(${i % 2}, ${transfer})`);
      const responseMs = performance.now() - start;
      const protocolMs = responseMs - result.browserMs;
      if (!transfer) {
        retained.push(responseMs);
        retainedProtocolMs = protocolMs;
        continue;
      }
      const decodeStart = performance.now();
      const png = Buffer.from(result.base64 ?? "", "base64");
      const end = performance.now();
      if (png.length !== result.bytes || png.toString("ascii", 1, 4) !== "PNG") throw new Error("Direct capture did not return the complete PNG");
      first ??= png;
      transferred.push(end - start);
      beforeDecode.push(responseMs);
      nodeDecode.push(end - decodeStart);
      transferredProtocolMs = protocolMs;
      browser.push({ ...result, base64: undefined });
    }
    transferOverhead.push(transferredProtocolMs - retainedProtocolMs);
  }
  await writeFile(file, first!);
  return {
    submitMs: stats(browser.map((sample) => sample.submitMs)),
    toBlobMs: stats(browser.map((sample) => sample.toBlobMs)),
    blobToBase64Ms: stats(browser.map((sample) => sample.blobToBase64Ms)),
    browserMs: stats(browser.map((sample) => sample.browserMs)),
    pngBytes: stats(browser.map((sample) => sample.bytes)),
    metricsOnlyRoundTripMs: stats(retained),
    responseWithBytesMs: stats(beforeDecode),
    nodeDecodeMs: stats(nodeDecode),
    roundTripMs: stats(transferred),
    extraProtocolMs: stats(transferOverhead),
  };
}

async function benchmarkCase(page: Cdp, base: string, mode: Mode, workload: Workload) {
  const init = await loadCase(page, base, mode, workload);
  const draw = (i: number) => page.evaluate<number>(`rendererBench.draw(${i % 2})`);
  const firstStart = performance.now();
  const firstDraw = await draw(0);
  const first = await capture(page);
  const firstDrawPngMs = performance.now() - firstStart;
  await writeFile(resolve(out, `${mode}-${workload}.png`), first.png);
  for (let i = 0; i < 5; i++) {
    await draw(i);
    await capture(page);
  }
  const compositor = await captureSeries(page, draw);
  const unchanged = await captureSeries(page);
  const submitOnly: number[] = [];
  for (let i = 0; i < samples; i++) submitOnly.push(await draw(i));
  const animation = frames ? await page.evaluate<{ intervals: number[]; submits: number[]; objects: number }>(`rendererBench.animate(${frames})`) : undefined;
  const directPng = values["direct-png"] && (mode === "canvas" || mode.startsWith("skia"))
    ? await directPngSeries(page, resolve(out, `${mode}-direct-png-${workload}.png`)) : undefined;
  const optimized = await captureSeries(page, draw, true);
  await page.evaluate("rendererBench.dispose()");
  await page.evaluate("rendererBench.clear()");
  const blank = await captureSeries(page);
  return {
    ...init, firstDraw, firstDrawPngMs,
    submitMs: compositor.submitMs, pngRoundTripMs: compositor.roundTripMs, drawAndPngMs: compositor.wallMs,
    submitOnlyMs: stats(submitOnly), compositor, unchanged, optimized, blank, directPng,
    animation: animation && {
      objects: animation.objects, frameIntervalMs: stats(animation.intervals),
      submitMs: stats(animation.submits), framesOver20Ms: animation.intervals.filter((ms) => ms > 20).length,
    },
  };
}

await mkdir(out, { recursive: true });
const production = [];
for (const workload of WORKLOADS) {
  if (!cold) break;
  const deck = fixture(workload);
  const durations: number[] = [];
  for (let i = 0; i < cold; i++) {
    const start = performance.now();
    const png = await captureSlide({ manifest: deck, slide: deck.slides[i % 2]!, slideIndex: i % 2, assets: new Map([[IMAGE_SRC, { bytes: image, mime: "image/png" }]]) });
    durations.push(performance.now() - start);
    if (i === 0) await writeFile(resolve(out, `production-html-${workload}.png`), png.bytes);
  }
  const measurements = { workload, fullCaptureMs: stats(durations) };
  production.push(measurements);
  console.log("production Chrome", measurements);
}

const files = new Map<string, { type: string; bytes: Uint8Array }>([
  ["/inter.woff2", { type: "font/woff2", bytes: font }],
  ["/hero.png", { type: "image/png", bytes: image }],
]);
if (requested.some((mode) => mode.startsWith("skia"))) {
  if (!values.canvaskit) throw new Error("Pass --canvaskit with the path to canvaskit-wasm/bin");
  files.set("/canvaskit.js", { type: "text/javascript", bytes: await readFile(resolve(values.canvaskit, "canvaskit.js")) });
  files.set("/canvaskit.wasm", { type: "application/wasm", bytes: await readFile(resolve(values.canvaskit, "canvaskit.wasm")) });
}
for (const mode of requested) files.set(`/entry-${mode}.js`, { type: "text/javascript", bytes: await makeBundle(mode) });

const server = createServer((req, res) => {
  const url = req.url ?? "";
  const file = files.get(url);
  if (file) {
    res.writeHead(200, { "Content-Type": file.type, "Cache-Control": "max-age=3600" }).end(file.bytes);
    return;
  }
  const mode = url.split("/")[1];
  if (!mode || !requested.includes(mode as Mode)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><meta charset="utf-8">
    <style>@font-face{font-family:Inter;src:url('/inter.woff2');font-weight:100 900}
    html,body{margin:0;overflow:hidden}.slide{width:1280px;height:720px;overflow:hidden;position:relative}
    canvas,svg{display:block}</style><div id="slide" class="slide"></div><script src="/entry-${mode}.js"></script>`);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Benchmark origin failed to start");

const results: { mode: Mode; workload: Workload; measures?: Awaited<ReturnType<typeof benchmarkCase>>; error?: string }[] = [];
const browsers: Record<string, unknown> = {};
try {
  for (const gpu of [false, true]) {
    const selected = requested.filter((mode) => (mode !== "html-cpu" && !mode.startsWith("skia-cpu")) === gpu);
    if (!selected.length) continue;
    await withChrome(chrome, gpu, async (page, gpuInfo) => {
      browsers[gpu ? "gpu-enabled" : "gpu-disabled"] = gpuInfo;
      for (const mode of selected) {
        for (const workload of WORKLOADS) {
          const entry: typeof results[number] = { mode, workload };
          try {
            entry.measures = await benchmarkCase(page, `http://127.0.0.1:${address.port}`, mode, workload);
            console.log(mode, workload, entry.measures.drawAndPngMs, entry.measures.animation?.submitMs);
          } catch (error) {
            entry.error = error instanceof Error ? error.message : String(error);
            console.error(mode, workload, entry.error);
          }
          results.push(entry);
        }
      }
    });
  }
} finally {
  server.close();
  await writeFile(resolve(out, "browser.json"), JSON.stringify({ metadata, production, browsers, results }, null, 2) + "\n");
}
if (results.some((entry) => entry.error)) process.exitCode = 1;
