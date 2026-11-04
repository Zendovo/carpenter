import test from "node:test";
import assert from "node:assert/strict";
import { checkDeck, subschemaErrors, type DeckBundle, type Slide } from "../src/index.js";

test("fonts: custom run families pass schema and checker", () => {
  const slide: Slide = {
    id: "s1",
    elements: [
      {
        id: "s1.title",
        type: "text",
        box: { x: 60, y: 60, w: 600, h: 100 },
        paragraphs: [{ runs: [{ text: "Custom font", font: "Inter", size: 40 }] }],
      },
    ],
  };
  const bundle: DeckBundle = {
    manifest: { version: 1, slides: [slide] },
    slideDocs: [{ doc: slide }],
  };

  assert.equal(subschemaErrors("run", { text: "x", font: "Inter" }).length, 0);
  assert.equal(subschemaErrors("run", { text: "x", font: "" }).length, 1);
  assert.equal(checkDeck(bundle, { assetExists: () => true }).filter((d) => d.level === "error").length, 0);
});

test("fonts: custom families are accepted in layout slot and furniture styles", () => {
  assert.equal(subschemaErrors("slotStyle", { font: "Plus Jakarta Sans" }).length, 0);
  assert.equal(subschemaErrors("furnitureText", { text: "Footer", font: "Inter" }).length, 0);
  assert.equal(subschemaErrors("slideNumberFurniture", { font: "Inter" }).length, 0);
});
