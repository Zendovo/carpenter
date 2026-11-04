import fs from "node:fs";
import path from "node:path";
import {
  applyDiagnosticFixes,
  checkDeck,
  fixableErrors,
  type Deck,
  type DeckBundle,
  type Diagnostic,
  type Slide,
  type SlideDoc,
} from "@carpenter/dialect";
import { writeDeck, imageSize, dataUriAsset, type Asset } from "@carpenter/writer";
import { renderPage } from "@carpenter/renderer";
import esbuild from "esbuild";
import { measureDeckHeadless } from "./headless.js";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

function loadBundle(target: string): { bundle: DeckBundle; dir: string } {
  const deckPath = /deck\.json$/.test(target) ? target : path.join(target, "deck.json");
  const dir = path.dirname(deckPath);
  const manifest = JSON.parse(fs.readFileSync(deckPath, "utf8")) as Deck;
  const slideDocs: SlideDoc[] = manifest.slides.map((s, i) =>
    typeof s === "string"
      ? { file: s, doc: JSON.parse(fs.readFileSync(path.resolve(dir, s), "utf8")) as Slide }
      : { file: `#inline-${i}`, doc: s },
  );
  return { bundle: { manifest, slideDocs }, dir };
}

function dim(bytes: Uint8Array): { w?: number; h?: number } {
  const d = imageSize(bytes);
  return d ?? {};
}

function collectAssets(bundle: DeckBundle, dir: string): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  const srcs = new Set<string>();
  for (const sd of bundle.slideDocs) {
    if (sd.doc.bg?.image) srcs.add(sd.doc.bg.image);
    for (const el of sd.doc.elements) if (el.type === "image") srcs.add(el.src);
  }
  for (const src of srcs) {
    const inline = dataUriAsset(src);
    if (inline) { assets.set(src, inline); continue; }
    const p = path.resolve(dir, src);
    if (!fs.existsSync(p)) continue;
    const bytes = new Uint8Array(fs.readFileSync(p));
    const mime = MIME[path.extname(p).toLowerCase()] ?? "image/png";
    assets.set(src, { bytes, mime, ...dim(bytes) });
  }
  return assets;
}

function exists(dir: string) {
  return (src: string) => fs.existsSync(path.resolve(dir, src));
}

const byLevel = (a: Diagnostic, b: Diagnostic) =>
  (a.level === "error" ? 0 : 1) - (b.level === "error" ? 0 : 1);

function printDiags(diags: Diagnostic[]): number {
  for (const d of [...diags].sort(byLevel)) {
    const mark = d.level === "error" ? "✗" : "⚠";
    const where = d.slide !== undefined ? ` [pg${d.slide + 1}]` : "";
    console.log(`${mark} ${d.code}${where} ${d.target}: ${d.message}`);
    for (const f of d.fixes) console.log(`    fix: ${f.op} ${f.path} = ${JSON.stringify(f.value)}`);
  }
  const errors = diags.filter((d) => d.level === "error").length;
  console.log(`\n${errors} error(s), ${diags.length - errors} warning(s)`);
  return errors;
}

interface CheckAll {
  diagnostics: Diagnostic[];
  measured: boolean;
  note?: string;
}

/** Stages 1+2 always; stage 3 via headless Chrome when available. */
async function checkAll(bundle: DeckBundle, dir: string, measure: boolean): Promise<CheckAll> {
  const diagnostics = checkDeck(bundle, { assetExists: exists(dir) });
  if (!measure) return { diagnostics, measured: false, note: "stage 3 skipped (--no-measure)" };
  const m = await measureDeckHeadless(bundle, dir);
  return {
    diagnostics: [...diagnostics, ...m.diagnostics],
    measured: !m.skipped,
    note: m.skipped,
  };
}

async function cmdCheck(target: string, measure: boolean): Promise<number> {
  const { bundle, dir } = loadBundle(target);
  const { diagnostics, note } = await checkAll(bundle, dir, measure);
  if (note) console.log(`note: ${note}\n`);
  return printDiags(diagnostics) > 0 ? 1 : 0;
}

/** Write fixed slides back: slide files stay slide files, inline slides stay inline. */
function writeBundle(bundle: DeckBundle, dir: string): void {
  const manifest: Deck = structuredClone(bundle.manifest);
  manifest.slides = bundle.slideDocs.map((sd) => {
    if (sd.file && !sd.file.startsWith("#inline-")) {
      fs.writeFileSync(path.resolve(dir, sd.file), JSON.stringify(sd.doc, null, 2) + "\n");
      return sd.file;
    }
    return sd.doc;
  }) as Deck["slides"];
  fs.writeFileSync(path.join(dir, "deck.json"), JSON.stringify(manifest, null, 2) + "\n");
}

/**
 * The spec's eval loop made executable: check (incl. measured) → apply the
 * diagnostics' own JSON Patch fixes → re-check, until zero errors or no
 * progress. Nothing is written unless the deck converges.
 */
async function cmdFix(
  target: string,
  opts: { write: boolean; measure: boolean },
): Promise<number> {
  const { bundle: original, dir } = loadBundle(target);
  let bundle = original;
  let iterations = 0;
  const applied: string[] = [];

  for (let i = 0; i < 8; i++) {
    const { diagnostics } = await checkAll(bundle, dir, opts.measure);
    const fixable = fixableErrors(diagnostics);
    if (fixable.length === 0) break;

    const pass = applyDiagnosticFixes(bundle, fixable);
    for (const f of pass.failed) {
      console.log(`skipped fix for ${f.diagnostic.code} ${f.diagnostic.target}: ${f.error}`);
    }
    if (pass.applied === 0) break;

    for (const d of fixable) {
      for (const op of d.fixes) {
        applied.push(`${d.code} ${d.target}: ${op.op} ${op.path} = ${JSON.stringify(op.value)}`);
      }
    }
    bundle = pass.bundle;
    iterations++;
  }

  if (applied.length === 0) console.log("no fixable diagnostics.\n");
  else {
    console.log(`applied ${applied.length} fix op(s) in ${iterations} iteration(s):`);
    for (const a of applied) console.log(`  ${a}`);
    console.log("");
  }

  const { diagnostics, note } = await checkAll(bundle, dir, opts.measure);
  if (note) console.log(`note: ${note}\n`);
  const errors = printDiags(diagnostics);

  if (opts.write) {
    if (errors > 0) console.log("not written — errors remain.");
    else {
      writeBundle(bundle, dir);
      console.log(`wrote fixed deck to ${dir}`);
    }
  } else if (applied.length > 0) {
    console.log("dry run — pass --write to persist the fixes.");
  }

  return errors > 0 ? 1 : 0;
}

async function cmdRender(target: string): Promise<number> {
  const { bundle, dir } = loadBundle(target);
  const outDir = path.join(dir, ".preview");
  fs.mkdirSync(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [new URL("../../renderer/src/client.ts", import.meta.url).pathname],
    bundle: true, format: "iife", platform: "browser",
    outfile: path.join(outDir, "client.js"), logLevel: "silent",
  });
  fs.writeFileSync(path.join(dir, "preview.html"), renderPage(bundle, ".preview/client.js"));
  console.log(`preview: ${path.join(dir, "preview.html")}`);
  return 0;
}

function cmdExport(target: string, out: string | undefined): number {
  const { bundle, dir } = loadBundle(target);
  const pptx = writeDeck(bundle, collectAssets(bundle, dir));
  const outPath = path.resolve(out ?? path.join(dir, "deck.pptx"));
  fs.writeFileSync(outPath, pptx);
  console.log(`wrote ${outPath} (${(pptx.length / 1024).toFixed(1)} kB)`);
  return 0;
}

const args = process.argv.slice(2);
const cmd = args[0];
let target: string | undefined;
let out: string | undefined;
let write = false;
let measure = true;
for (let i = 1; i < args.length; i++) {
  const a = args[i]!;
  if (a === "-o") out = args[++i];
  else if (a === "--write") write = true;
  else if (a === "--no-measure") measure = false;
  else if (!target) target = a;
}

const usage = () =>
  console.log(
    "usage: carpenter <check|fix|render|export> <deckDir> [--no-measure] [--write] [-o out]",
  );

switch (cmd) {
  case "check":
    if (!target) { usage(); process.exit(2); }
    process.exit(await cmdCheck(target, measure));
    break;
  case "fix":
    if (!target) { usage(); process.exit(2); }
    process.exit(await cmdFix(target, { write, measure }));
    break;
  case "render":
    if (!target) { usage(); process.exit(2); }
    process.exit(await cmdRender(target));
    break;
  case "export":
    if (!target) { usage(); process.exit(2); }
    process.exit(cmdExport(target, out));
    break;
  default:
    usage();
    process.exit(2);
}
