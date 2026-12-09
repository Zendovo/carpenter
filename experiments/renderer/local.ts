import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { arch, cpus, release } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { CanvasKit } from "canvaskit-wasm";
import { createCanvasPainter, createCanvasTextLayout, type CanvasPainterContext } from "./canvas.js";
import { fixture, IMAGE_SRC, VIEWPORT, WORKLOADS } from "./fixtures.js";
import { createSkiaRenderer } from "./skia.js";
import { stats } from "./stats.js";
import { renderSvg } from "./svg.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { values } = parseArgs({ options: {
  mode: { type: "string" },
  "native-canvas": { type: "string" },
  canvaskit: { type: "string" },
  "fast-png": { type: "boolean" },
  "retain-layout": { type: "boolean" },
  samples: { type: "string", default: "30" },
  workload: { type: "string" },
  out: { type: "string", default: "tmp/renderer-local" },
} });
const mode = values.mode;
if (mode !== "canvas" && mode !== "svg" && mode !== "skia") throw new Error("Pass --mode canvas, svg, or skia");
if (values["fast-png"] && mode !== "canvas") throw new Error("--fast-png applies to native Canvas");
if (values["retain-layout"] && mode !== "skia") throw new Error("--retain-layout applies to CanvasKit");
const label = `${mode}${values["fast-png"] ? "-fast-png" : ""}${values["retain-layout"] ? "-retained" : ""}`;
const samples = Number(values.samples);
if (!Number.isInteger(samples) || samples < 0) throw new Error("--samples must be a non-negative integer");
const workloads = values.workload === undefined ? WORKLOADS : WORKLOADS.filter((workload) => workload === values.workload);
if (!workloads.length) throw new Error("--workload must be standard or dense");

interface NativeImage { width: number; height: number }
interface NativeCanvas {
  getContext(kind: "2d"): CanvasPainterContext<NativeImage>;
  encodeSync(format: "png", options?: { compressionLevel: number; filters: number }): Buffer;
}
interface CanvasModule {
  createCanvas(width: number, height: number): NativeCanvas;
  loadImage(bytes: Uint8Array): Promise<NativeImage>;
  GlobalFonts: { registerFromPath(path: string, family: string): unknown };
}
interface LocalPainter {
  draw(deck: ReturnType<typeof fixture>, index: number): void;
  png(): Uint8Array | Promise<Uint8Array>;
  dispose?(): void;
}

const out = resolve(root, values.out);
await mkdir(out, { recursive: true });
const require = createRequire(import.meta.url);
const start = performance.now();
const fontPath = resolve(root, "apps/web/public/fonts/ui/inter-latin-wght-normal.woff2");
const image = await readFile(resolve(root, "examples/hello/assets/hero.png"));

async function makePainter(): Promise<LocalPainter> {
  if (mode === "skia") {
    if (!values.canvaskit) throw new Error("Pass --canvaskit with the path to canvaskit-wasm/bin");
    const kitPath = resolve(values.canvaskit, "canvaskit.js");
    const init = require(kitPath) as (opts: { locateFile(file: string): string }) => Promise<CanvasKit>;
    const kit = await init({ locateFile: (file) => resolve(dirname(kitPath), basename(file)) });
    const surface = kit.MakeSurface(VIEWPORT.width, VIEWPORT.height);
    if (!surface) throw new Error("CanvasKit could not create a local raster surface");
    const skia = createSkiaRenderer(kit, surface, new Map([[IMAGE_SRC, image]]), [await readFile(fontPath)], {
      cacheLayout: values["retain-layout"],
    });
    return { draw: (deck, index) => skia.draw(deck, deck.slides[index]!, index), png: skia.png, dispose: skia.dispose };
  }
  if (!values["native-canvas"]) throw new Error("Pass --native-canvas with the path to @napi-rs/canvas");
  const native = require(resolve(values["native-canvas"])) as CanvasModule;
  if (!native.GlobalFonts.registerFromPath(fontPath, "Inter")) throw new Error("Could not register Inter WOFF2");
  if (mode === "svg") {
    if (!process.env.FONTCONFIG_FILE) throw new Error("Set FONTCONFIG_FILE to a config that selects the matching Inter font for librsvg");
    const { default: sharp } = await import("sharp");
    const layout = createCanvasTextLayout(native.createCanvas(1, 1).getContext("2d"));
    const sources = new Map([[IMAGE_SRC, `data:image/png;base64,${image.toString("base64")}`]]);
    let svg = "";
    return {
      draw(deck, index) { svg = renderSvg(deck, deck.slides[index]!, index, sources, layout); },
      png() { return sharp(Buffer.from(svg)).png().toBuffer(); },
    };
  }
  const surface = native.createCanvas(VIEWPORT.width, VIEWPORT.height);
  const decoded = await native.loadImage(image);
  const painter = createCanvasPainter(surface.getContext("2d"), new Map([
    [IMAGE_SRC, { source: decoded, width: decoded.width, height: decoded.height }],
  ]));
  return {
    draw: (deck, index) => painter.draw(deck, deck.slides[index]!, index),
    png: () => values["fast-png"]
      ? surface.encodeSync("png", { compressionLevel: 1, filters: 0x08 })
      : surface.encodeSync("png"),
  };
}

const painter = await makePainter();
const initMs = performance.now() - start;
const results = [];
try {
  for (const workload of workloads) {
    const deck = fixture(workload);
    const firstStart = performance.now();
    painter.draw(deck, 0);
    const first = await painter.png();
    const firstDrawPngMs = performance.now() - firstStart;
    await writeFile(resolve(out, `${label}-${workload}.png`), first);
    if (!samples) {
      results.push({ workload, firstDrawPngMs, firstPngBytes: first.length });
      continue;
    }
    for (let i = 0; i < 5; i++) {
      painter.draw(deck, i % 2);
      await painter.png();
    }
    const submit: number[] = [];
    const png: number[] = [];
    const total: number[] = [];
    for (let i = 0; i < samples; i++) {
      const turn = performance.now();
      painter.draw(deck, i % 2);
      const capture = performance.now();
      await painter.png();
      const end = performance.now();
      submit.push(capture - turn);
      png.push(end - capture);
      total.push(end - turn);
    }
    const measured = { workload, firstDrawPngMs, firstPngBytes: first.length, submitMs: stats(submit), pngMs: stats(png), drawAndPngMs: stats(total) };
    results.push(measured);
    console.log(label, workload, measured.drawAndPngMs);
  }
} finally {
  painter.dispose?.();
}

await writeFile(resolve(out, `${label}.json`), JSON.stringify({
  mode, label, initMs, samples, cpu: cpus()[0]?.model, architecture: arch(), osRelease: release(), node: process.version,
  viewport: VIEWPORT, results,
}, null, 2) + "\n");
