import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-svg-"));

const store = await import("../src/state/store.js");
const { assetRoutes } = await import("../src/routes/assets.js");
const { rasterizeSvg } = await import("../src/assets/svg.js");

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">
  <rect width="240" height="120" fill="#2563eb"/>
  <circle cx="60" cy="60" r="40" fill="#fbbf24"/>
  <text x="120" y="70" font-size="24" font-family="Arial" fill="white">Hi</text>
</svg>`;

test("svg: rasterizes to a high-resolution PNG", async () => {
  const out = await rasterizeSvg(new TextEncoder().encode(SVG), "icon.svg");
  assert.deepEqual([...out.bytes.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(out.w > 240);
  assert.ok(out.h > 120);
});

test("svg: uploads through the asset route as a PNG asset", async () => {
  const p = store.createProject("SVG upload");
  const form = new FormData();
  form.append("file", new File([SVG], "diagram.svg", { type: "image/svg+xml" }));

  const res = await assetRoutes.request(`http://localhost/projects/${p.id}/assets`, {
    method: "POST",
    body: form,
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { src: string; mime: string; w: number; h: number };
  assert.match(body.src, /^assets\/diagram.*\.png$/);
  assert.equal(body.mime, "image/png");
  assert.ok(body.w > 0 && body.h > 0);
  assert.ok(p.assets.has(body.src));

  const file = await assetRoutes.request(
    `http://localhost/projects/${p.id}/assets/${body.src.slice("assets/".length)}`,
  );
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "image/png");
  const bytes = new Uint8Array(await file.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test("svg: rejects malformed SVG input", async () => {
  const p = store.createProject("Bad SVG");
  const form = new FormData();
  form.append("file", new File(["not an svg"], "bad.svg", { type: "image/svg+xml" }));
  const res = await assetRoutes.request(`http://localhost/projects/${p.id}/assets`, {
    method: "POST",
    body: form,
  });
  assert.equal(res.status, 415);
});
