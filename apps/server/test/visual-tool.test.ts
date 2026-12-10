import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Slide } from "@carpenter/dialect";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-visual-"));
process.env.AGENT_PROVIDER = "demo";
const store = await import("../src/state/store.js");
const tools = await import("../src/agent/tools.js");
const { captureSlide, findChrome } = await import("../src/visual/screenshot.js");

test("visual tool: inspect_slide returns a rendered screenshot", async (t) => {
  if (!findChrome()) {
    t.skip("headless Chrome not available");
    return;
  }
  const p = store.createProject("Visual inspection");
  const r = await tools.executeTool("inspect_slide", { slide: 1 }, { p, emit: () => {} });
  assert.equal(r.ok, true);
  assert.match(r.summary, /Screenshot attached/);
  assert.equal(r.images?.length, 1);
  const image = r.images![0]!;
  assert.equal(image.width, 1280);
  assert.equal(image.height, 720);
  assert.ok(image.data.length > 1000);
  assert.match(image.url, /\/visuals\/[^/]+\.png$/);
  assert.equal(p.visuals.size, 1);
  assert.equal(p.session.visualReviews, 1);
});

test("visual tools: advertised and budgeted", () => {
  const names = tools.toolSpecs().map((t) => t.name);
  assert.ok(names.includes("inspect_slide"));
  assert.ok(names.includes("inspect_deck"));
});

test("visual: markup is composited into a capture", async (t) => {
  if (!findChrome()) {
    t.skip("headless Chrome not available");
    return;
  }
  const p = store.createProject("Visual markup");
  const slide = (p.manifest.slides as Slide[])[0]!;
  const title = slide.elements[0]!;
  const capture = await captureSlide({
    manifest: p.manifest,
    slide,
    slideIndex: 0,
    assets: p.assets,
    marks: [
      {
        id: "m1",
        n: 1,
        slide: 1,
        slideId: slide.id,
        intent: "change",
        tool: "pen",
        box: { ...title.box },
        points: [
          { x: title.box.x, y: title.box.y },
          { x: title.box.x + title.box.w, y: title.box.y + title.box.h },
        ],
      },
    ],
  });
  assert.equal(capture.width, 1280);
  assert.equal(capture.height, 720);
  assert.ok(capture.bytes.length > 1000);
});

test("visual tool measures text at presentation size and preserves a clear native sequence", async (t) => {
  if (!findChrome()) {
    t.skip("headless Chrome not available");
    return;
  }
  const p = store.createProject("Client Credentials");
  const slide = (p.manifest.slides as Slide[])[0]!;
  slide.elements = [
    {
      id: "too-short", type: "text", box: { x: 60, y: 38, w: 900, h: 10 },
      paragraphs: [{ runs: [{ text: "Client Credentials", size: 48 }] }],
    },
    {
      id: "flow", type: "sequenceDiagram", box: { x: 80, y: 180, w: 1120, h: 350 },
      sequence: {
        participants: [{ id: "client", label: "Client" }, { id: "server", label: "Authorization server" }],
        messages: [{ from: "client", to: "server", label: "Request access token" }],
      },
    },
  ];
  const result = await tools.executeTool("inspect_slide", { slide: 1 }, { p, emit: () => {} });
  assert.equal(result.ok, true, result.summary);
  assert.match(result.summary, /too-short: rendered text extends beyond its box/);
  assert.doesNotMatch(result.summary, /flow\./);
});
