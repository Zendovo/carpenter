import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "../src/components/Markdown.js";

const html = (text: string): string => renderToStaticMarkup(React.createElement(Markdown, { text }));

test("markdown: headings, lists, bold, inline code and links", () => {
  const out = html(
    "## Plan\n\n- **Bold** item\n- `code` item\n\nSee [the spec](https://example.com/x).",
  );
  assert.match(out, /<h2>Plan<\/h2>/);
  assert.match(out, /<ul>/);
  assert.match(out, /<strong>Bold<\/strong>/);
  assert.match(out, /<code>code<\/code>/);
  assert.match(out, /href="https:\/\/example\.com\/x"/);
});

test("markdown: fenced code blocks", () => {
  const out = html("```ts\nconst x = 1;\n```");
  assert.match(out, /<pre class="lang-ts">/);
  assert.match(out, /const x = 1;/);
});

test("markdown: unsafe links are neutralised", () => {
  const out = html("[click](javascript:alert(1))");
  assert.doesNotMatch(out, /javascript:/);
  assert.match(out, /href="#"/);
});

test("markdown: quotes and horizontal rules", () => {
  const out = html("> quoted\n\n---\n");
  assert.match(out, /<blockquote>quoted<\/blockquote>/);
  assert.match(out, /<hr\/>/);
});
