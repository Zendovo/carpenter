import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The self-hosted font assets live in the web app's public directory. */
export function fontsDir(): string {
  return fileURLToPath(new URL("../../../apps/web/public/fonts/", import.meta.url));
}

/**
 * The one font stylesheet used by the editor, with relative public URLs
 * rewritten to local file URLs. Headless screenshot/measurement pages use this
 * so their typography exactly matches the editor.
 */
export function fontCssForFile(): string {
  const dir = fontsDir();
  const css = readFileSync(join(dir, "fonts.css"), "utf8");
  return css.replace(
    /url\((["']?)\.\/([^"')]+)\1\)/g,
    (_match, _quote: string, rel: string) => `url("${pathToFileURL(join(dir, rel)).href}")`,
  );
}

/** Loaded font faces used by a theme, useful for explicit test/assertions. */
export function fontFilesFor(families: string[]): string[] {
  const css = fontCssForFile();
  const files = new Set<string>();
  for (const family of families) {
    const re = new RegExp(
      `@font-face\\s*\\{[^}]*font-family:\\s*["']${family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^}]*\\}`,
      "gi",
    );
    for (const block of css.match(re) ?? []) {
      for (const match of block.matchAll(/url\("file:\/\/[^"]+"\)/g)) {
        files.add(match[0].slice(5, -2));
      }
    }
  }
  return [...files];
}
