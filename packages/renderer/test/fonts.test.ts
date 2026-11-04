import test from "node:test";
import assert from "node:assert/strict";
import { renderSlide } from "../src/index.js";
import type { Deck, Slide } from "@carpenter/dialect";

test("renderer: custom run families override the theme font", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "s1.title",
        type: "text",
        box: { x: 60, y: 60, w: 800, h: 100 },
        paragraphs: [{ runs: [{ text: "Inter title", font: "Inter" }] }],
      },
    ],
  };
  const deck: Deck = { version: 1, slides: [slide] };
  const html = renderSlide(slide, 0, { deck });
  assert.match(html, /font-family:'Inter', Arial, Helvetica, sans-serif/);
});

test("renderer: theme refs still resolve through major/minor variables", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "s1.title",
        type: "text",
        box: { x: 60, y: 60, w: 800, h: 100 },
        paragraphs: [{ runs: [{ text: "Theme title", font: "major" }] }],
      },
    ],
  };
  const deck: Deck = { version: 1, slides: [slide] };
  const html = renderSlide(slide, 0, { deck });
  assert.match(html, /font-family:var\(--font-major\)/);
});
