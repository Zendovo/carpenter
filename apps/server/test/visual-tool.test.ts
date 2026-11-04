import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-visual-"));
process.env.AGENT_PROVIDER = "demo";
const store = await import("../src/state/store.js");
const tools = await import("../src/agent/tools.js");
const { findChrome } = await import("../src/visual/screenshot.js");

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
