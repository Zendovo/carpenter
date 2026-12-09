# Carpenter direct-rendering experiment

**Canvas 2D lead for static PNGs.** The browser painter takes about 8–9 ms including PNG transfer, versus about 50 ms for warm Chrome HTML with compositor capture. The same painter with native CPU Canvas takes about 5–7 ms per warm slide using fast lossless PNG encoding. The next decision is whether this performance holds once layout, diagnostics, assets, and fonts cover real decks.

## Benchmarks

Measured on an Apple M4 with macOS arm64, Node 24.12.0, and Chrome 153.0.8010.53. Each fixture alternates between two 1280×720 slides with Inter, wrapped text, a mixed run, raster images with `cover` and `contain`, and vector shapes. The standard slide has 52 elements and the dense slide has 196. Browser workloads run serially, with five warm-ups and 30–40 recorded captures per case. Native warm cases reuse the surface, decoded assets, and font registration. These results cover two synthetic workloads on one machine.

All timings below are milliseconds. Each pair is standard / dense, with `p50 (p95)` per workload.

| Rendering and capture path | Standard | Dense |
| --- | ---: | ---: |
| Production HTML, fresh Chrome per capture | 516.2 (1106.8) | 515.9 (522.3) |
| Warm HTML, Chrome GPU and compositor capture | 50.1 (54.5) | 50.0 (52.8) |
| Browser Canvas, compositor capture | 50.3 (67.9) | 50.0 (52.4) |
| Browser SVG, compositor capture | 49.4 (51.1) | 50.1 (51.2) |
| Browser Canvas, direct PNG | 7.9 (11.2) | 9.4 (11.8) |
| Browser retained CanvasKit GPU, direct PNG | 8.9 (11.5) | 10.6 (11.8) |
| Local Canvas, default PNG | 16.0 (16.4) | 19.8 (25.8) |
| Local Canvas, fast PNG | 4.6 (5.2) | 6.8 (8.3) |
| Local retained CanvasKit CPU, PNG | 24.1 (24.5) | 27.9 (28.2) |
| Local SVG via librsvg, PNG | 19.5 (39.9) | 35.2 (38.8) |

- The production measurement calls `captureSlide` with its fresh Chrome process, waits, and compositor capture. Its five samples per workload make p95 the observed maximum. A persistent GPU-disabled HTML session also took about 50 ms median. A fresh Node process running the fast local Canvas fixture once, including process startup and disk output, took 222 ms median over five launches.
- Direct browser PNG time includes encoding, base64 transfer over CDP, and Node decoding. The first direct PNG in each workload decoded to the same RGB pixels as that candidate's compositor capture. The CanvasKit browser lane reads the visible WebGL canvas via `toBlob` with its drawing buffer preserved. CanvasKit's own on-screen surface snapshot returned transparent pixels on this setup.
- Local fast PNG produced the same decoded pixels as local default PNG. File size increased from about 63 KiB to 159 KiB on the standard fixture and from 87 KiB to 182 KiB on the dense fixture. Measure payload size separately for deck contact sheets or remote visual agents.
- Compared with the HTML reference, Canvas changed at least one channel by more than 16 levels in 3.5% / 7.1% of pixels in the browser and 3.9% / 7.8% of pixels locally. Some examined text baselines moved by one pixel. The SVG native port had larger differences at 5.7% / 10.2%. Whole-image comparisons help find differences but do not verify line breaks, text overflow, hit testing, or PowerPoint output.

### Capture and transfer controls

A follow-up run used 40 warm samples per case on the same machine. Both Chrome HTML and Canvas were measured through `Page.captureScreenshot` with the same viewport, PNG format, and Node base64 decoding. Submission-only samples use browser-local timing with no PNG capture. Submission includes synchronous DOM layout where applicable and excludes deferred paint.

| Median time in ms | 52 elements | 196 elements |
| --- | ---: | ---: |
| HTML GPU, submit without capture | 0.9 | 1.9 |
| Canvas 2D, submit without capture | 0.1 | 0.6 |
| HTML GPU, draw and compositor PNG to Node | 50.0 | 50.4 |
| Canvas 2D, draw and compositor PNG to Node | 49.6 | 50.1 |
| HTML GPU, compositor PNG of the unchanged slide | 49.0 | 49.9 |
| HTML GPU, compositor PNG of an empty viewport | 33.3 | 33.6 |
| HTML GPU, draw and compositor PNG with `optimizeForSpeed` | 33.5 | 47.2 |
| Canvas 2D, direct PNG and base64 in the page | 4.3 | 5.3 |
| Canvas 2D, direct PNG with metrics-only CDP response | 4.5 | 5.5 |
| Canvas 2D, direct PNG returned and decoded in Node | 7.6 | 9.1 |

The Canvas direct-capture control runs the same draw, `toBlob`, and base64 preparation twice per sample, alternates the ordering, and returns the PNG payload in just one response. Subtracting the measured browser time from each response and comparing the pair gives about 3.0 / 3.6 ms median additional protocol cost for returning the 92 / 112 kB PNGs. This includes response serialization and parsing. Node's explicit `Buffer.from` decode took about 0.01 ms for both capture lanes.

The unchanged slide still cost almost as much to capture as a newly submitted one in the GPU-enabled HTML session. Even an empty viewport took about 33 ms, so element layout explains little of the observed compositor-capture wall time on these fixtures. CDP capture combines frame scheduling, readback, encoding, and response delivery. These controls do not attribute the remaining time to a single phase. `optimizeForSpeed` increased output size and did not consistently close the latency gap. Use the same-capture results to compare renderer overhead and the complete direct-to-Node results to compare screenshot delivery paths.

## GPU and object animation

The accelerated CanvasKit lane verified a GPU surface and reported WebGL2 through ANGLE Metal on the Apple M4 with four samples. Without retained paragraph and path layout, median dense draw submission was about 105 ms on both GPU and software rendering. With retained layout it fell to 1.0 ms on GPU and 4.8 ms on CanvasKit software. Browser Canvas 2D submitted the same dense workload in 0.7 ms median in the retained-run comparison. Submission times include synchronous DOM layout where applicable and exclude deferred GPU rasterization.

The motion workload animates the horizontal position of 12 shapes on a live slide. HTML updates element transforms. The direct renderers evaluate the same position and submit a full frame, with retained CanvasKit reusing text layouts and local paths. On the dense slide, p95 frame submission was 0.1 ms for HTML, 1.9 ms for Canvas 2D, 2.7 ms for SVG, 5.7 ms for software CanvasKit, 1.4 ms for GPU CanvasKit, and about 109 ms for uncached GPU CanvasKit. These are simple `requestAnimationFrame` measurements. They do not cover effects, click sequencing, high DPI, editing, or GPU frame completion time.

Keep authored boxes stable when adding object animations. Evaluate animation state at a supplied time and click step, keyed by element ID, with explicit duration, delay, easing, transform origin, opacity, and clip. A timeline shared by the editor and presenter can cover entrance, emphasis, exit, and motion paths. Cache text on layout inputs and pass evaluated transforms and masks to painting and hit testing. PPTX timing XML and PowerPoint or Google Slides behavior need separate fixture comparisons. This experiment implements one moving-object workload and does not define a persisted animation schema.

## Local tool and rollout

Use the direct Canvas painter behind a Node entry point for `deck.json → PNG`, with the same geometry, fonts, and asset policy as browser Canvas. `local.ts` exercises that painter and the alternatives on benchmark fixtures. A product CLI would add deck loading, font fallback, and supported-feature checks. Native Canvas packages require per-platform binaries. Browser Canvas and native Canvas also showed measurable raster differences, so validate actual visual evidence before switching the agent or export previews. CanvasKit in Node is currently a CPU renderer. A native Metal or Skia GPU port would need a separate batching and animation benchmark that includes GPU readback and encoding.

Keep the existing HTML path available while adding real-deck fixtures, native charts and tables, SVG assets, long words, mixed scripts and font fallback, text overflow diagnostics, and selection and editor behavior. Compare full warm and fresh-process times, output bytes, p95 frame intervals, and text layout deltas. Start adoption with a supported-subset PNG path once diagnostics and screenshots agree. Keep native DrawingML export on the writer path and measure its visual fidelity separately. The experiments are isolated from application entry points.

## Reproduce

Run from the repository root. Node and Chrome are required for the browser cases (`CARPENTER_CHROME` overrides the executable). The GPU case selects ANGLE Metal on macOS and supports `CARPENTER_BENCH_ANGLE` on other systems. No optional renderer dependencies are added to the workspace.

```sh
node --import tsx experiments/renderer/bench.ts --out tmp/renderer-baseline

npm install --prefix tmp/renderer-deps canvaskit-wasm@0.42.0 @napi-rs/canvas@1.2.1
kit="$PWD/tmp/renderer-deps/node_modules/canvaskit-wasm/bin"
native="$PWD/tmp/renderer-deps/node_modules/@napi-rs/canvas"

node --import tsx experiments/renderer/bench.ts \
  --modes html-cpu,html-gpu,canvas,svg,skia-cpu,skia-gpu,skia-cpu-retained,skia-gpu-retained \
  --canvaskit "$kit" --cold 0 --out tmp/renderer-comparison

node --import tsx experiments/renderer/bench.ts \
  --modes html-gpu,canvas,skia-gpu-retained --canvaskit "$kit" \
  --direct-png --cold 0 --frames 0 --samples 40 --out tmp/renderer-capture-controls

node --import tsx experiments/renderer/local.ts --mode canvas --native-canvas "$native"
node --import tsx experiments/renderer/local.ts --mode canvas --native-canvas "$native" --fast-png
node --import tsx experiments/renderer/local.ts --mode skia --canvaskit "$kit" --retain-layout

node --import tsx experiments/renderer/compare.ts \
  tmp/renderer-comparison tmp/renderer-capture-controls tmp/renderer-local
```

For local SVG, decompress the bundled Inter font to TTF with FontTools `ttLib.woff2 decompress` and set `FONTCONFIG_FILE` to a config with that font directory. Check `fc-match Inter` before running `local.ts --mode svg --native-canvas "$native"`. This host's `fontconfig` did not recognize the WOFF2 directly. For a single native cold capture, use `local.ts --samples 0 --workload standard` and measure the whole process. JSON timings, first-frame PNGs, and optional diff maps go under `tmp/` by default.
