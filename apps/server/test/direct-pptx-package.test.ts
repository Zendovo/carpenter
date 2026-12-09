import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LAYOUTS, DEFAULT_THEME, type Slide } from "@carpenter/dialect";
import { writeDeck } from "@carpenter/writer";
import { unzipSync } from "fflate";
import { revisionFixture } from "../src/agent/eval/cases.js";
import { DirectDeck, UnsupportedDirectCapability } from "../src/agent/eval/direct/package.js";

function fixture() {
  const manifest = revisionFixture({ title: "Fixture", version: 1, theme: DEFAULT_THEME, layouts: DEFAULT_LAYOUTS, slides: [] });
  const slides = manifest.slides as Slide[];
  const bytes = writeDeck({ manifest, slideDocs: slides.map((doc) => ({ doc })) }, new Map());
  const layouts = DEFAULT_LAYOUTS.map(({ id, slots }) => ({ id, slots: slots.map((slot) => slot.id) }));
  return { bytes, deck: new DirectDeck(bytes, { layouts, slides }) };
}

test("direct PPTX revision preserves native object identities and every unrelated package part", () => {
  const { bytes, deck } = fixture();
  const before = deck.readSlide("s3");
  assert.equal(deck.patchSlide("s3", [
    { op: "replace", path: "/elements/0/paragraphs/0/runs/0/text", value: 'Pilot rollout & "feedback" <3' },
    { op: "replace", path: "/elements/1/paragraphs", value: [
      { runs: [{ text: "Recruit", size: 28 }] }, { runs: [{ text: "Review", size: 28 }] },
    ] },
  ]), "s3");
  const after = deck.readSlide("s3");
  assert.deepEqual(after.elements.map(({ id, box }) => ({ id, box })), before.elements.map(({ id, box }) => ({ id, box })));
  const [title, body] = after.elements;
  assert.deepEqual(title?.paragraphs, [{ runs: [{ text: 'Pilot rollout & "feedback" <3', size: 44, bold: true, font: "minor" }] }]);
  assert.deepEqual(body?.paragraphs, [{ runs: [{ text: "Recruit", size: 28, font: "minor" }] }, { runs: [{ text: "Review", size: 28, font: "minor" }] }]);
  const partsBefore = unzipSync(bytes);
  const partsAfter = unzipSync(deck.bytes());
  assert.deepEqual(Object.keys(partsAfter), Object.keys(partsBefore));
  for (const [name, content] of Object.entries(partsBefore)) {
    if (name !== "ppt/slides/slide3.xml") assert.deepEqual(partsAfter[name], content, name);
  }
});

test("direct PPTX atomically rolls back failed patches and preserves slide IDs through add/reorder/delete", () => {
  const { deck } = fixture();
  const bytes = deck.bytes();
  assert.throws(() => deck.patchSlide("s3", [
    { op: "add", path: "/notes", value: "Do not commit these notes." },
    { op: "replace", path: "/furniture/hide", value: ["date"] },
  ]), UnsupportedDirectCapability);
  assert.deepEqual(deck.bytes(), bytes);

  const added = deck.addSlide({ layout: "title-body", title: "Native slide" });
  assert.equal(added, "s5");
  assert.equal(deck.readDeck().slides[4]?.elements[0]?.text, "Native slide");
  assert.equal(deck.readSlide(5).elements[0]?.id, "s5.title");
  deck.patchSlide("s5", [
    { op: "add", path: "/notes", value: "Source table, page 4\nSecond note" },
    { op: "add", path: "/elements/-", value: { id: "s5.note", type: "text", box: { x: 100, y: 200, w: 110, h: 90 }, paragraphs: [{ runs: [{ text: "New text" }] }] } },
  ]);
  assert.equal(deck.setBg("s5", { color: "#aabbcc" }), "s5");
  assert.deepEqual(deck.readSlide("s5").bg, { color: "#AABBCC" });
  assert.equal(deck.readSlide("s5").notes, "Source table, page 4\nSecond note");
  assert.equal(deck.readDeck().slides[4]?.elements.at(-1)?.text, "New text");
  deck.reorderSlides(["s5", "s2", "s1", "s3", "s4"]);
  assert.equal(deck.resolveId(1), "s5");
  assert.equal(deck.readSlide(1).elements.at(-1)?.id, "s5.note");
  assert.throws(() => deck.reorderSlides(["s5", "s5", "s1", "s3", "s4"]), /every slide id/);
  assert.equal(deck.deleteSlide(1), "s5");
  assert.equal(deck.resolveId(1), "s2");
  assert.ok(!unzipSync(deck.bytes())["ppt/slides/slide5.xml"]);
  assert.ok(!unzipSync(deck.bytes())["ppt/notesSlides/notesSlide1.xml"]);
});
