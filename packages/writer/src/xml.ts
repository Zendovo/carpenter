export const EMU_PER_PX = 9525;
export const CENTIPOINTS_PER_PX = 75;

export const emu = (px: number) => Math.round(px * EMU_PER_PX);
export const cpt = (px: number) => Math.round(px * CENTIPOINTS_PER_PX);

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);

export const hex = (c: string) => c.replace(/^#/, "").toUpperCase();

export const NS = {
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  c: "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
};

export function rel(id: string, type: string, target: string): string {
  return `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
}

export function relsXml(entries: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.join("")}</Relationships>`;
}

export const RT = {
  officeDocument: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
  coreProperties: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
  slide: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
  slideLayout: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout",
  slideMaster: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster",
  notesMaster: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster",
  notesSlide: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide",
  theme: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme",
  image: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
  chart: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart",
  package: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/package",
};

/** Minimal PNG/JPEG dimension sniffing. */
export function imageSize(bytes: Uint8Array): { w: number; h: number } | null {
  const u8 = (i: number) => bytes[i]!;
  const be = (i: number) => (u8(i) << 24) | (u8(i + 1) << 16) | (u8(i + 2) << 8) | u8(i + 3);
  if (bytes.length > 24 && u8(0) === 0x89 && u8(1) === 0x50) {
    return { w: be(16), h: be(20) };
  }
  if (bytes.length > 4 && u8(0) === 0xff && u8(1) === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (u8(i) !== 0xff) { i++; continue; }
      const marker = u8(i + 1);
      const len = (u8(i + 2) << 8) | u8(i + 3);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: (u8(i + 5) << 8) | u8(i + 6), w: (u8(i + 7) << 8) | u8(i + 8) };
      }
      i += 2 + len;
    }
  }
  return null;
}
