import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-furniture-"));

const store = await import("../src/state/store.js");
const { projectRoutes } = await import("../src/routes/projects.js");
const { executeTool } = await import("../src/agent/tools.js");

test("furniture: deck route sets header/footer and slide numbers", async () => {
  const p = store.createProject("Furniture");
  const res = await projectRoutes.request(`http://localhost/projects/${p.id}/furniture`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      furniture: {
        header: { text: "Q3 review" },
        footer: { text: "Confidential" },
        slideNumber: { format: "number-total" },
        hideOnTitle: true,
      },
    }),
  });

  assert.equal(res.status, 200);
  const body = (await res.json()) as { applied: boolean };
  assert.equal(body.applied, true);
  assert.equal(p.manifest.furniture?.header?.text, "Q3 review");
  assert.equal(p.manifest.furniture?.slideNumber?.format, "number-total");
});

test("furniture: invalid off-canvas furniture is rejected", async () => {
  const p = store.createProject("Bad furniture");
  const res = await projectRoutes.request(`http://localhost/projects/${p.id}/furniture`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      furniture: { header: { text: "Too low", box: { x: 0, y: 710, w: 200, h: 40 } } },
    }),
  });

  assert.equal(res.status, 422);
  const body = (await res.json()) as { applied: boolean; diagnostics: { code: string }[] };
  assert.equal(body.applied, false);
  assert.ok(body.diagnostics.some((d) => d.code === "FURNITURE_OFF_CANVAS"));
});

test("furniture: agent tool sets and clears furniture", async () => {
  const p = store.createProject("Agent furniture");
  const emit = () => {};

  const set = await executeTool(
    "set_furniture",
    { furniture: { footer: { text: "Confidential" }, slideNumber: { format: "number" } } },
    { p, emit },
  );
  assert.equal(set.ok, true);
  assert.equal(p.manifest.furniture?.footer?.text, "Confidential");

  const clear = await executeTool("set_furniture", { furniture: null }, { p, emit });
  assert.equal(clear.ok, true);
  assert.equal(p.manifest.furniture, undefined);
});
