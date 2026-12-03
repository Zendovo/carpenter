import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODEX_MODEL } from "@carpenter/dialect";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-models-"));
process.env.AGENT_PROVIDER = "demo";
const store = await import("../src/state/store.js");
const settings = await import("../src/state/model-settings.js");
const { getModelCatalog } = await import("../src/agent/provider.js");
const { loadProject, saveProject } = await import("../src/state/persist.js");
const { projectRoutes } = await import("../src/routes/projects.js");

const RECOMMENDED = [
  "muse-spark-1.3-contributor",
  "deepseek-v4.1-flash",
  "claude-haiku-5-5",
  "gpt-6-luna",
  "minimax-m3",
];

test("model catalog: demo mode offers Codex and the curated five", async () => {
  const catalog = await getModelCatalog(true);
  assert.equal(catalog.provider, "demo");
  assert.equal(catalog.fetched, false);
  assert.deepEqual(
    catalog.models.filter((m) => m.recommended).map((m) => m.id),
    [CODEX_MODEL, ...RECOMMENDED],
  );
});

test("model settings: URL and key persist without leaking the key", async () => {
  const saved = settings.saveModelSettings({
    baseUrl: "https://example.test/v1/",
    apiKey: "sk-test-secret-value",
  });
  assert.equal(saved.baseUrl, "https://example.test/v1");
  const pub = settings.publicModelSettings();
  assert.equal(pub.provider, "custom");
  assert.equal(pub.baseUrl, "https://example.test/v1");
  assert.equal(pub.hasApiKey, true);
  assert.equal(pub.keySource, "settings");
  assert.doesNotMatch(JSON.stringify(pub), /sk-test-secret-value/);
  assert.equal(statSync(settings.modelSettingsPath()).mode & 0o777, 0o600);

  const cleared = settings.saveModelSettings({ clearApiKey: true, baseUrl: null });
  assert.equal(cleared.apiKey, undefined);
  assert.equal(cleared.baseUrl, undefined);
});

test("model settings API: save returns masked status only", async () => {
  const res = await projectRoutes.request("http://localhost/settings/model", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      baseUrl: "https://example.test/v1",
      apiKey: "sk-another-secret",
    }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.doesNotMatch(text, /sk-another-secret/);
  const body = JSON.parse(text) as { hasApiKey?: boolean; baseUrl?: string; keySource?: string };
  assert.equal(body.hasApiKey, true);
  assert.equal(body.baseUrl, "https://example.test/v1");
  assert.equal(body.keySource, "settings");

  const bad = await projectRoutes.request("http://localhost/settings/model", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseUrl: "ftp://example.test" }),
  });
  assert.equal(bad.status, 400);

  settings.saveModelSettings({ clearApiKey: true, baseUrl: null });
});

test("project model: changes persist with the project", () => {
  const p = store.createProject("Model persistence");
  p.model = "deepseek-v4.1-flash";
  saveProject(p);
  const loaded = loadProject(p.id);
  assert.equal(loaded?.model, "deepseek-v4.1-flash");
});

test("project model API: selection updates and persists the project model", async () => {
  const p = store.createProject("Model API");
  const select = (choice: { model: string } | { runtime: string }) => projectRoutes.request(`/projects/${p.id}/model`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(choice),
  });
  const res = await select({ model: "minimax-m3" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { model: "minimax-m3" });
  assert.equal(loadProject(p.id)?.model, "minimax-m3");

  assert.deepEqual(await (await select({ runtime: "codex" })).json(), { model: CODEX_MODEL });
  const codexModel = `${CODEX_MODEL}:example-model`;
  assert.equal((await select({ model: codexModel })).status, 200);
  assert.deepEqual(await (await select({ runtime: "api" })).json(), { model: "minimax-m3" });
  assert.deepEqual(await loadProject(p.id)?.modelsByRuntime, { api: "minimax-m3", codex: codexModel });
  assert.deepEqual(await (await select({ runtime: "codex" })).json(), { model: codexModel });
});
