import test from "node:test";
import assert from "node:assert/strict";
import {
  CANVAS,
  checkDeck,
  furnitureElements,
  type Deck,
  type DeckBundle,
  type Slide,
} from "../src/index.js";

function deckWith(furniture: Deck["furniture"], slides: Slide[]): Deck {
  return { version: 1, furniture, slides };
}

const baseSlide = (id: string): Slide => ({ id, elements: [] });

test("furniture: renders header, footer, date and formatted page numbers", () => {
  const slides = [baseSlide("s1"), baseSlide("s2")];
  const deck = deckWith(
    {
      header: { text: "Q3 review" },
      footer: { text: "Confidential · {page}/{total}" },
      date: { text: "Nov 2026" },
      slideNumber: { format: "number-total", start: 1 },
    },
    slides,
  );

  const second = furnitureElements(deck, slides[1]!, 1);
  assert.equal(second.length, 4);
  assert.deepEqual(
    second.map((el) => el.paragraphs[0]!.runs[0]!.text),
    ["Q3 review", "Confidential · 2/2", "Nov 2026", "2 / 2"],
  );
});

test("furniture: title-slide hiding and per-slide hides", () => {
  const slides = [baseSlide("s1"), { ...baseSlide("s2"), furniture: { hide: ["date", "slideNumber"] } }];
  const deck = deckWith(
    {
      header: { text: "Header" },
      footer: { text: "Footer" },
      date: { text: "Date" },
      slideNumber: { format: "page-number" },
      hideOnTitle: true,
    },
    slides,
  );

  assert.equal(furnitureElements(deck, slides[0]!, 0).length, 0);
  assert.deepEqual(
    furnitureElements(deck, slides[1]!, 1).map((el) => el.paragraphs[0]!.runs[0]!.text),
    ["Header", "Footer"],
  );
});

test("furniture: page start offset and page-number formats", () => {
  const slides = [baseSlide("s1")];
  const deck = deckWith({ slideNumber: { format: "page-number", start: 7 } }, slides);
  const [page] = furnitureElements(deck, slides[0]!, 0);
  assert.equal(page!.paragraphs[0]!.runs[0]!.text, "Page 7");
});

test("furniture: checker accepts valid furniture and rejects off-canvas boxes", () => {
  const slides = [baseSlide("s1")];
  const valid: DeckBundle = {
    manifest: deckWith({ footer: { text: "Confidential" } }, slides),
    slideDocs: [{ doc: slides[0]! }],
  };
  assert.equal(checkDeck(valid, { assetExists: () => true }).filter((d) => d.level === "error").length, 0);

  const invalid: DeckBundle = {
    manifest: deckWith(
      { header: { text: "Too low", box: { x: 0, y: CANVAS.h - 10, w: 200, h: 40 } } },
      slides,
    ),
    slideDocs: [{ doc: slides[0]! }],
  };
  assert.ok(
    checkDeck(invalid, { assetExists: () => true }).some((d) => d.code === "FURNITURE_OFF_CANVAS"),
  );
});
