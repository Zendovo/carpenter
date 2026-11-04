import test from "node:test";
import assert from "node:assert/strict";
import { renderSlide } from "../src/index.js";
import type { Deck, Slide } from "@carpenter/dialect";

test("renderer: draws deck furniture as a non-interactive overlay", () => {
  const slides: Slide[] = [
    { id: "s1", elements: [] },
    { id: "s2", elements: [] },
  ];
  const deck: Deck = {
    version: 1,
    furniture: {
      header: { text: "Q3 review" },
      footer: { text: "Confidential" },
      date: { text: "Nov 2026" },
      slideNumber: { format: "number-total" },
    },
    slides,
  };

  const html = renderSlide(slides[1]!, 1, { deck });
  assert.match(html, /class="furniture"/);
  assert.match(html, /data-furniture="header"/);
  assert.match(html, /Q3 review/);
  assert.match(html, /Confidential/);
  assert.match(html, /Nov 2026/);
  assert.match(html, /2 \/ 2/);
});

test("renderer: hideOnTitle removes all furniture on the first slide", () => {
  const slides: Slide[] = [{ id: "s1", elements: [] }];
  const deck: Deck = {
    version: 1,
    furniture: {
      header: { text: "Header" },
      slideNumber: { format: "number" },
      hideOnTitle: true,
    },
    slides,
  };

  assert.doesNotMatch(renderSlide(slides[0]!, 0, { deck }), /class="furniture"/);
});
