import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-rename-"));

const store = await import("../src/state/store.js");
const { projectRoutes } = await import("../src/routes/projects.js");

test("rename: deck title updates and is undoable", async () => {
  const p = store.createProject("Old title");
  const res = await projectRoutes.request(`http://localhost/projects/${p.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "  Q3   review  " }),
  });

  assert.equal(res.status, 200);
  const body = (await res.json()) as { applied: boolean; title: string };
  assert.equal(body.applied, true);
  assert.equal(body.title, "Q3 review");
  assert.equal(p.manifest.title, "Q3 review");

  assert.equal(store.tryUndo(p).ok, true);
  assert.equal(p.manifest.title, "Old title");
});

test("rename: empty titles are rejected", async () => {
  const p = store.createProject("Keep me");
  const res = await projectRoutes.request(`http://localhost/projects/${p.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "   " }),
  });

  assert.equal(res.status, 422);
  assert.equal(p.manifest.title, "Keep me");
});
