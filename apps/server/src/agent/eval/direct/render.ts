import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import type { ToolImage } from "../../tools.js";

const exec = promisify(execFile);

/** Use a single external PPTX renderer for both experimental arms. */
export function pptxRenderer(soffice: string, pdftoppm: string, timeout: number) {
  let cached: { revision: string; pages: Buffer[] } | undefined;
  return {
    async versions() {
      const office = await exec(soffice, ["--version"], { timeout });
      const rasterizer = await exec(pdftoppm, ["-v"], { timeout });
      return { soffice: office.stdout.trim(), pdftoppm: (rasterizer.stderr || rasterizer.stdout).trim() };
    },
    async pages(bytes: Uint8Array, revision: string, slideCount: number) {
      if (cached?.revision === revision) return cached.pages;
      const dir = await mkdtemp(join(tmpdir(), "carpenter-pptx-eval-"));
      try {
        const pptx = join(dir, "presentation.pptx");
        const pdf = join(dir, "presentation.pdf");
        await writeFile(pptx, bytes);
        await exec(soffice, [`-env:UserInstallation=${pathToFileURL(join(dir, "profile")).href}`,
          "--headless", "--convert-to", "pdf", "--outdir", dir, pptx], { timeout });
        await exec(pdftoppm, ["-png", "-scale-to-x", "1280", "-scale-to-y", "-1", pdf, join(dir, "slide")], { timeout });
        const pngs = (await readdir(dir)).filter((file) => /^slide-\d+\.png$/.test(file))
          .sort((a, b) => Number(a.slice(6, -4)) - Number(b.slice(6, -4)));
        if (pngs.length !== slideCount) throw new Error(`Expected ${slideCount} rendered slides, got ${pngs.length}`);
        const pages = await Promise.all(pngs.map((name) => readFile(join(dir, name))));
        cached = { revision, pages };
        return pages;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

export async function contactSheets(pages: Buffer[]): Promise<Buffer[]> {
  const sheets = [];
  const tile = { width: 320, height: 180 };
  const gap = 8;
  const columns = Math.min(pages.length, 3);
  for (let offset = 0; offset < pages.length; offset += 12) {
    const page = pages.slice(offset, offset + 12);
    const rows = Math.ceil(page.length / columns);
    const tiles = await Promise.all(page.map(async (input, index) => ({
      input: await sharp(input).resize({ ...tile, fit: "contain", background: "white" }).png().toBuffer(),
      left: gap + (index % columns) * (tile.width + gap),
      top: gap + Math.floor(index / columns) * (tile.height + gap),
    })));
    sheets.push(await sharp({ create: {
      width: gap + columns * (tile.width + gap), height: gap + rows * (tile.height + gap), channels: 3, background: "#dedede",
    } }).composite(tiles).png().toBuffer());
  }
  return sheets;
}

export async function toolImage(bytes: Buffer, file: string): Promise<ToolImage> {
  const { width, height } = await sharp(bytes).metadata();
  return { mime: "image/png", data: bytes.toString("base64"), width, height, url: file };
}
