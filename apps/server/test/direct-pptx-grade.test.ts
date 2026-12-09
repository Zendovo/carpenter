import assert from "node:assert/strict";
import test from "node:test";
import { type Deck, type Slide } from "@carpenter/dialect";
import { writeDeck } from "@carpenter/writer";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { revisionFixture } from "../src/agent/eval/cases.js";
import { gradePptx } from "../src/agent/eval/direct/grade.js";

const fixture = revisionFixture({ version: 1, title: "Seed", slides: [] });
const exportDeck = (manifest: Deck) => writeDeck({ manifest,
  slideDocs: (manifest.slides as Slide[]).map((doc) => ({ doc })) }, new Map());
const seed = exportDeck(fixture);

function replacePart(parts: Record<string, Uint8Array>, part: string, from: string, to: string) {
  const xml = strFromU8(parts[part]!);
  assert.ok(xml.includes(from), `${part} contains ${from}`);
  parts[part] = strToU8(xml.replace(from, to));
}

test("PPTX grading compares exact target objects and other slides' shared dependencies", () => {
  const output = structuredClone(fixture);
  const [title, body] = (output.slides as Slide[])[2]!.elements;
  assert.equal(title?.type, "text");
  assert.equal(body?.type, "text");
  title.paragraphs = [{ runs: [{ text: "Pilot rollout" }] }];
  body.paragraphs = ["Week 1: recruit 20 volunteers", "Week 2: run guided onboarding", "Week 3: review completion and feedback"]
    .map((text) => ({ runs: [{ text }] }));
  const exported = exportDeck(output);
  const valid = gradePptx("revision", seed, exported);
  assert.equal(valid.automatedPass, true, JSON.stringify(valid));

  const parts = unzipSync(exported);
  replacePart(parts, "ppt/theme/theme1.xml", "Studio Light", "Different theme");
  const changedTheme = gradePptx("revision", seed, zipSync(parts));
  assert.equal(changedTheme.checks.find((check) => check.id === "other_slides_unchanged")?.pass, false);
  assert.equal(changedTheme.checks.find((check) => check.id === "deck_settings_unchanged")?.pass, false);

  title.paragraphs.push(body.paragraphs.shift()!);
  const wrongObject = gradePptx("revision", seed, exportDeck(output));
  assert.equal(wrongObject.checks.find((check) => check.id === "element_ids_and_boxes")?.pass, true);
  assert.equal(wrongObject.checks.find((check) => check.id === "requested_revision")?.pass, false);
});

test("PPTX grading detects an edited workbook value hidden by a correct chart cache", () => {
  const output = structuredClone(fixture);
  const slides = output.slides as Slide[];
  const first = slides[0]!.elements[0]!;
  assert.equal(first.type, "text");
  first.paragraphs = [{ runs: [{ text: "Quarterly operating review" }] }];
  slides.push({ ...structuredClone(slides[3]!), id: "s5" });
  slides[1]!.elements.push({ id: "volume", type: "chart", box: { x: 100, y: 200, w: 1000, h: 450 },
    chart: { kind: "column", categories: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "Deliveries", values: [1200, 1500, 1800, 2100] }] } });
  slides[2]!.elements.push({ id: "quarterly", type: "table", box: { x: 100, y: 200, w: 1000, h: 450 }, rows: [
    ["Quarter", "Deliveries", "On-time (%)", "Cost per delivery (USD)"],
    ["Q1", "1,200", "89%", "$8.40"], ["Q2", "1,500", "91%", "$8.10"],
    ["Q3", "1,800", "94%", "$7.60"], ["Q4", "2,100", "96%", "$7.20"],
  ].map((row) => row.map((text) => ({ text }))) });
  const original = (fixture.slides as Slide[])[0]!;
  const start = exportDeck({ ...fixture, slides: [{ ...original, elements: original.elements.slice(0, 1) }] });
  const exported = exportDeck(output);
  const valid = gradePptx("quantitative", start, exported);
  assert.equal(valid.automatedPass, true, JSON.stringify(valid));

  const parts = unzipSync(exported);
  const embedded = "ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx";
  const workbook = unzipSync(parts[embedded]!);
  replacePart(workbook, "xl/worksheets/sheet1.xml", "<v>1200</v>", "<v>999</v>");
  parts[embedded] = zipSync(workbook);
  const changedWorkbook = gradePptx("quantitative", start, zipSync(parts));
  assert.equal(changedWorkbook.checks.find((check) => check.id === "native_volume_chart")?.pass, true);
  assert.equal(changedWorkbook.checks.find((check) => check.id === "editable_volume_workbook")?.pass, false);
});
