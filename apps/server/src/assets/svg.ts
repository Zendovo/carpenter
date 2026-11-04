import sharp from "sharp";
import { imageSize } from "@carpenter/writer";

const MAX_SVG_BYTES = 4 * 1024 * 1024;
const MAX_RASTER_DIM = 2048;

export interface RasterizedSvg {
  bytes: Uint8Array<ArrayBuffer>;
  w: number;
  h: number;
}

/**
 * SVG can contain scripts, event handlers, foreign HTML and external
 * references. Rasterizing through librsvg should not execute scripts, but strip
 * the obvious active/external content anyway.
 */
function sanitize(svg: string): string {
  return svg
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/@import\s+[^;]+;/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\s(?:xlink:)?href\s*=\s*("|')(?!#|data:)[^"']*\1/gi, "");
}

/** Rasterize an SVG to a high-resolution PNG so the deck/renderer/writer all use one proven path. */
export async function rasterizeSvg(bytes: Uint8Array, filename: string): Promise<RasterizedSvg> {
  if (bytes.length > MAX_SVG_BYTES) {
    throw new Error(`SVG too large (max ${MAX_SVG_BYTES / 1024 / 1024} MB)`);
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!/<svg\b/i.test(text)) throw new Error(`'${filename}' is not an SVG`);
  const dim = imageSize(bytes);
  if (!dim) throw new Error("SVG needs width/height or a viewBox");
  const scale = Math.min(32, Math.max(1, MAX_RASTER_DIM / Math.max(dim.w, dim.h)));
  const png = await sharp(Buffer.from(sanitize(text)), {
    density: 72 * scale,
    limitInputPixels: 100_000_000,
  })
    .png()
    .toBuffer();
  const meta = await sharp(png).metadata();
  if (!meta.width || !meta.height) throw new Error("SVG produced an empty image");
  const outBytes: Uint8Array<ArrayBuffer> = new Uint8Array(png.byteLength);
  outBytes.set(png);
  return { bytes: outBytes, w: meta.width, h: meta.height };
}
