import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Slide } from "@carpenter/dialect";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-spatial-"));
process.env.AGENT_PROVIDER = "demo";
const store = await import("../src/state/store.js");
const tools = await import("../src/agent/tools.js");

const ctx = (p: ReturnType<typeof store.createProject>) => ({ p, emit: () => {} });

test("find_elements: point queries return the element under the point", async () => {
  const p = store.createProject("Spatial point");
  const title = (p.manifest.slides[0] as Slide).elements[0]!;
  const r = await tools.executeTool(
    "find_elements",
    { slide: 1, point: { x: title.box.x + 20, y: title.box.y + 20 } },
    ctx(p),
  );
  assert.equal(r.ok, true);
  assert.match(r.summary, new RegExp(`@${title.id.replace(/\./g, "\\.")}`));
  assert.match(r.summary, /distance=0px inside/);
});

test("find_elements: box queries report coverage and z-order", async () => {
  const p = store.createProject("Spatial box");
  const title = (p.manifest.slides[0] as Slide).elements[0]!;
  const r = await tools.executeTool("find_elements", { slide: 1, box: title.box }, ctx(p));
  assert.equal(r.ok, true);
  assert.match(r.summary, /coverage=100%/);
  assert.match(r.summary, /z1/);
});

test("find_elements: empty canvas is reported as such", async () => {
  const p = store.createProject("Spatial empty");
  const r = await tools.executeTool("find_elements", { slide: 1, point: { x: 4, y: 700 }, radius: 2 }, ctx(p));
  assert.equal(r.ok, true);
  assert.match(r.summary, /no elements found/);
});

test("find_elements: requires a point or box", async () => {
  const p = store.createProject("Spatial args");
  const r = await tools.executeTool("find_elements", { slide: 1 }, ctx(p));
  assert.equal(r.ok, false);
  assert.match(r.summary, /point .* or box/);
});

test("find_elements: advertised to the agent", () => {
  assert.ok(tools.toolSpecs().some((t) => t.name === "find_elements"));
});
