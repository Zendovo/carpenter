import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { VIEWPORT, WORKLOADS } from "./fixtures.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { baseline: { type: "string", default: "tmp/renderer-baseline" }, out: { type: "string", default: "tmp/renderer-diff" } },
});
if (!positionals.length) throw new Error("Pass one or more directories containing benchmark PNGs");
const out = resolve(values.out);
await mkdir(out, { recursive: true });

async function rgb(file: string): Promise<Buffer> {
  const { data, info } = await sharp(file).flatten({ background: "white" }).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  if (info.width !== VIEWPORT.width || info.height !== VIEWPORT.height || info.channels !== 3) {
    throw new Error(`Unexpected image dimensions or channel count: ${file}`);
  }
  return data;
}

const results = [];
for (const workload of WORKLOADS) {
  const reference = await rgb(resolve(values.baseline, `html-gpu-${workload}.png`));
  for (const source of positionals) {
    for (const name of (await readdir(source)).sort()) {
      if (!name.endsWith(`-${workload}.png`)) continue;
      const pixels = await rgb(resolve(source, name));
      const heatmap = Buffer.alloc(pixels.length);
      let total = 0;
      let pixelsOver16 = 0;
      for (let i = 0; i < reference.length; i += 3) {
        const r = Math.abs(pixels[i]! - reference[i]!);
        const g = Math.abs(pixels[i + 1]! - reference[i + 1]!);
        const b = Math.abs(pixels[i + 2]! - reference[i + 2]!);
        const peak = Math.max(r, g, b);
        total += r + g + b;
        if (peak > 16) pixelsOver16++;
        heatmap[i] = peak;
      }
      const key = `${basename(resolve(source))}-${name}`;
      await sharp(heatmap, { raw: { ...VIEWPORT, channels: 3 } }).png().toFile(resolve(out, key));
      results.push({
        source: resolve(source, name), heatmap: key,
        meanAbsoluteChannelDifference: Number((total / reference.length).toFixed(3)),
        percentPixelsOver16: Number((100 * pixelsOver16 / (reference.length / 3)).toFixed(3)),
      });
    }
  }
}
await writeFile(resolve(out, "diff.json"), JSON.stringify(results, null, 2) + "\n");
console.table(results.map(({ heatmap, meanAbsoluteChannelDifference, percentPixelsOver16 }) => ({ heatmap, meanAbsoluteChannelDifference, percentPixelsOver16 })));
