import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import type { MapElement, Slide } from "@carpenter/dialect";
import { renderSlide } from "@carpenter/renderer";
import { writeDeck } from "@carpenter/writer";
import { importPptx } from "../src/import/pptx.js";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-map-test-"));
const { createProject, slideDocsOf } = await import("../src/state/store.js");
const { executeTool } = await import("../src/agent/tools.js");

test("the agent can resolve ambiguous place names before adding a projected map", async () => {
  const p = createProject("Place lookup");
  const ctx = { p, emit: () => {} };
  const ambiguous = await executeTool("lookup_map_location", { name: "Springfield", country: "US" }, ctx);
  assert.ok(ambiguous.ok);
  assert.ok(JSON.parse(ambiguous.summary).total > 1);
  const result = await executeTool("lookup_map_location", { name: "Springfield", country: "US", region: "Illinois" }, ctx);
  assert.ok(result.ok);
  const { matches } = JSON.parse(result.summary);
  assert.equal(matches.length, 1);
  const { longitude, latitude } = matches[0];
  assert.ok(longitude < -89 && longitude > -90);
  assert.ok(latitude > 39 && latitude < 40);

  const outcome = await executeTool("add_map", { slide: 1, map: { region: "us", pins: [{ longitude, latitude, label: "Springfield" }] } }, ctx);
  assert.ok(outcome.ok, outcome.summary);
  const node = slideDocsOf(p)[0]!.doc.elements.find((el) => el.type === "map");
  assert.deepEqual(node?.map.pins, [{ longitude, latitude, label: "Springfield" }]);
});

test("map contours and picture masks export as native geometry and their paths re-import", () => {
  const map: MapElement = {
    id: "map", type: "map", box: { x: 80, y: 140, w: 780, h: 440 },
    map: {
      region: { country: "Japan" }, projection: "mercator", waterColor: "none",
      pins: [{ longitude: 139.74946, latitude: 35.68696, label: "Tokyo" }],
    },
  };
  const slide: Slide = { id: "s1", elements: [
    map,
    { id: "badge", type: "image", box: { x: 920, y: 180, w: 130, h: 130 }, src: "assets/picture.png", mask: { kind: "diamond" } },
  ] };
  const html = renderSlide(slide, 0);
  assert.match(html, /data-type="map"/);
  assert.match(html, /Tokyo/);
  assert.match(html, /clip-path:polygon\(50% 0%,100% 50%,50% 100%,0% 50%\)/);

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMBAgF/lhAAAAAASUVORK5CYII=", "base64");
  const bytes = writeDeck({ manifest: { version: 1, slides: [slide] }, slideDocs: [{ doc: slide }] },
    new Map([["assets/picture.png", { bytes: png, mime: "image/png" }]]));
  const xml = strFromU8(unzipSync(bytes)["ppt/slides/slide1.xml"]!);
  assert.match(xml, /<p:sp>.*?<a:custGeom>.*?<a:close\/>/);
  assert.match(xml, /<p:pic>.*?<a:custGeom>.*?<a:close\/>/);
  const result = importPptx(bytes, "masked-map.pptx").manifest.slides[0] as Slide;
  const land = result.elements.find((el) => el.type === "shape" && el.shape === "path");
  assert.ok(land?.type === "shape" && land.paths?.length && land.paths.length > 3);
  assert.ok(land.paths.every((geometry) => geometry.closed));
  const image = result.elements.find((el) => el.type === "image");
  assert.ok(image?.mask?.kind === "polygon" && image.mask.points.length === 4);
});
