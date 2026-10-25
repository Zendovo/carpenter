import type { Asset } from "./write.js";
import { imageSize } from "./xml.js";

/** Parse a `data:image/...;base64,` URI into an exportable Asset (with dimensions). */
export function dataUriAsset(src: string): Asset | null {
  const m = src.match(/^data:(image\/[\w.+-]+);base64,(.+)$/s);
  if (!m || !m[1] || !m[2]) return null;
  const bytes = new Uint8Array(Buffer.from(m[2], "base64"));
  const d = imageSize(bytes);
  return { bytes, mime: m[1], ...(d ?? {}) };
}
