import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LAYOUTS, DEFAULT_THEME, layoutPlaceholderElements, type Deck, type Slide } from "@carpenter/dialect";
import { renderSlide } from "@carpenter/renderer";
import { FONT_OPTIONS, fontFallbackStack, fontFamilyCss } from "../src/index.js";
import { fontCssForFile, fontsDir } from "../src/server.js";

test("fonts: fallback stacks stay category-correct and HTML-attribute-safe", () => {
  const serif = fontFallbackStack("Lora");
  assert.match(serif, /serif/);
  assert.match(serif, /Times New Roman/);
  assert.doesNotMatch(fontFamilyCss("Lora"), /"/, "double quotes break the stage style attribute");

  const mono = fontFallbackStack("JetBrains Mono");
  assert.match(mono, /mono/);
  assert.doesNotMatch(fontFamilyCss("JetBrains Mono"), /"/);

  assert.match(fontFamilyCss("Inter"), /Arial/);
});

test("fonts: every advertised family is self-hosted and present", () => {
  const css = readFileSync(join(fontsDir(), "fonts.css"), "utf8");
  for (const family of ["Inter", "Plus Jakarta Sans", "JetBrains Mono", "Material Symbols Outlined"]) {
    assert.match(css, new RegExp(`font-family:\\s*"${family}"`));
  }
  for (const font of FONT_OPTIONS) {
    assert.ok(css.includes(`font-family: "${font.family}"`), `missing CSS face for ${font.family}`);
  }
  for (const match of css.matchAll(/url\("?\.\/([^"')]+)"?\)/g)) {
    assert.ok(existsSync(join(fontsDir(), match[1]!)), `missing font file ${match[1]}`);
  }
});

test("fonts: headless CSS uses local file URLs", () => {
  const css = fontCssForFile();
  assert.match(css, /url\("file:\/\//);
  assert.doesNotMatch(css, /url\("\.\//);
});

test("fonts: rendered stage style does not truncate serif fallbacks", () => {
  const layout = DEFAULT_LAYOUTS.find((l) => l.id === "title")!;
  const slide: Slide = { id: "s1", layout: layout.id, elements: layoutPlaceholderElements(layout, "s1") };
  const deck: Deck = {
    version: 1,
    title: "Font test",
    theme: { ...DEFAULT_THEME, fonts: { major: "Lora", minor: "Source Sans 3" } },
    layouts: DEFAULT_LAYOUTS,
    slides: [slide],
  };
  const html = renderSlide(slide, 0, { deck });
  const style = html.match(/<div class="stage"[^>]*style="([^"]*)"/)?.[1] ?? "";
  assert.match(style, /--font-major:'Lora', Georgia, 'Times New Roman', serif/);
  assert.match(style, /--font-minor:'Source Sans 3', Arial, Helvetica, sans-serif/);
  assert.doesNotMatch(style, /"/);
});
