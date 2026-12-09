import type { Deck, Slide } from "@carpenter/dialect";
import { renderSlide, stageCss } from "@carpenter/renderer";
import { fixture, IMAGE_SRC, movingElementIds, type Workload } from "./fixtures.js";

export interface Renderer {
  draw(deck: Deck, slide: Slide, index: number): void;
  metadata?: Record<string, unknown>;
  dispose?(): void;
}

export type RendererFactory = (host: HTMLElement, assets: ReadonlyMap<string, string>) => Promise<Renderer>;

const host = document.querySelector<HTMLElement>("#slide")!;
const sharedStyle = document.createElement("style");
sharedStyle.textContent = stageCss;
document.head.append(sharedStyle);

export const htmlRenderer: RendererFactory = async (target, assets) => ({
  draw(deck, slide, index) {
    target.innerHTML = renderSlide(slide, index, { deck, srcResolver: (src) => assets.get(src) ?? src });
  },
});

async function asDataUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Image load failed: ${response.status}`);
  const blob = await response.blob();
  return dataUrl(blob);
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function install(factory: RendererFactory, html: boolean) {
  let renderer: Renderer;
  let deck: ReturnType<typeof fixture>;

  async function start(workload: Workload) {
    deck = fixture(workload);
    const start = performance.now();
    const asset = await asDataUrl("/hero.png");
    const image = new Image();
    image.src = asset;
    await Promise.all([image.decode(), document.fonts.load('400 20px Inter'), document.fonts.load('700 20px Inter')]);
    const assetsMs = performance.now() - start;
    renderer = await factory(host, new Map([[IMAGE_SRC, asset]]));
    return { assetsMs, rendererInitMs: performance.now() - start - assetsMs, metadata: renderer.metadata };
  }

  function draw(index: number): number {
    const start = performance.now();
    renderer.draw(deck, deck.slides[index]!, index);
    // Force DOM layout for HTML and SVG. Raster/compositor/PNG time is measured by the caller.
    host.firstElementChild?.getBoundingClientRect();
    return performance.now() - start;
  }

  async function drawAndEncode(index: number, transfer: boolean) {
    const start = performance.now();
    const submitMs = draw(index);
    const surface = host.querySelector("canvas");
    if (!surface) throw new Error("Renderer has no raster surface");
    const blob = await new Promise<Blob>((resolve, reject) => {
      surface.toBlob((result) => result ? resolve(result) : reject(new Error("Could not encode the canvas")), "image/png");
    });
    const pngReady = performance.now();
    const url = await dataUrl(blob);
    const base64 = url.slice(url.indexOf(",") + 1);
    return {
      submitMs, toBlobMs: pngReady - start - submitMs, blobToBase64Ms: performance.now() - pngReady,
      browserMs: performance.now() - start, bytes: blob.size, base64: transfer ? base64 : undefined,
    };
  }

  function clear() {
    host.replaceChildren();
  }

  async function animate(frames: number) {
    const slide = deck.slides[0]!;
    draw(0);
    const ids = new Set(movingElementIds(slide));
    const nodes = html ? Array.from(host.querySelectorAll<HTMLElement>(".el")).filter((el) => ids.has(el.dataset.id ?? "")) : [];
    const intervals: number[] = [];
    const submits: number[] = [];
    let first: number | undefined;
    let previous: number | undefined;
    for (let frame = 0; frame <= frames; frame++) {
      const now = await new Promise<number>(requestAnimationFrame);
      first ??= now;
      const dx = Math.sin((now - first) / 240) * 8;
      const start = performance.now();
      if (html) {
        for (const node of nodes) node.style.transform = `translateX(${dx}px)`;
      } else {
        const elements = slide.elements.map((el) => ids.has(el.id) ? { ...el, box: { ...el.box, x: el.box.x + dx } } : el);
        renderer.draw(deck, { ...slide, elements }, 0);
      }
      if (previous !== undefined) {
        intervals.push(now - previous);
        submits.push(performance.now() - start);
      }
      previous = now;
    }
    return { intervals, submits, objects: ids.size };
  }

  Object.assign(window, { rendererBench: { start, draw, drawAndEncode, animate, clear, dispose: () => renderer?.dispose?.() } });
}
