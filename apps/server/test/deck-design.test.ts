import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_THEME } from "@carpenter/dialect";
import { runAgent } from "../src/agent/loop.js";
import { projectRoutes } from "../src/routes/projects.js";
import { PROJECT_DESIGN_FILE } from "../src/state/deck-design.js";
import { ProjectFileError } from "../src/state/project-files.js";
import { copyProject, createProject, reloadProject } from "../src/state/store.js";

test("design guidelines and project brief stay independent across editing, generation, reload and copy", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "carpenter-design-test-")));
  const original = process.env.CARPENTER_HOME;
  process.env.CARPENTER_HOME = join(root, "home");
  t.after(() => {
    if (original === undefined) delete process.env.CARPENTER_HOME;
    else process.env.CARPENTER_HOME = original;
    rmSync(root, { recursive: true, force: true });
  });

  // Mirror the app's error handling to exercise the route status on a stale write.
  const { Hono } = await import("hono");
  const app = new Hono();
  app.onError((error, c) => {
    if (!(error instanceof ProjectFileError)) throw error;
    return c.json({ error: error.message }, error.status);
  });
  app.route("/", projectRoutes);
  const put = (path: string, body: unknown) => app.request(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const settings = "/settings/design-guidelines";
  const initial = await (await app.request(settings)).json();
  assert.match(initial.markdown, /one primary accent/);
  assert.equal(initial.revision, null);
  const guidelines = "# Shared preference\nUse warm charcoal and quiet rules.";
  assert.equal((await put(settings, { markdown: guidelines, revision: null })).status, 200);

  const p = createProject("A guided deck", join(root, "project"));
  const other = createProject("Another deck");
  const design = `/projects/${p.id}/design`;
  assert.deepEqual(await (await app.request(design)).json(), { markdown: "", revision: null });
  const brief = "# Engineering review\nUse a two-column diagram and 40px titles.";
  const theme = { ...DEFAULT_THEME, name: "Engineering review", colors: { ...DEFAULT_THEME.colors, accent1: "#AD531D" } };
  p.session.messages.push({ role: "system", content: "Old saved instructions" }, { role: "user", content: "Create a deck." });
  let calls = 0;
  const result = await runAgent({ p, emit() {}, provider: { async complete(messages, tools) {
    assert.match(messages[0]!.content, /read_deck_design/);
    assert.doesNotMatch(messages[0]!.content, /Old saved instructions/);
    if (++calls === 1) {
      assert.ok(tools.some(({ name }) => name === "set_project_design"));
      return { toolCalls: [{ id: "read", name: "read_deck_design", args: {} }] };
    }
    if (calls === 2) {
      const context = JSON.parse(messages.at(-1)!.content);
      assert.equal(context.guidelines, guidelines);
      assert.equal(context.projectDesign.revision, null);
      return { toolCalls: [
        { id: "theme", name: "set_deck_theme", args: { theme } },
        { id: "design", name: "set_project_design", args: { markdown: brief, revision: context.projectDesign.revision } },
      ] };
    }
    return { text: "Created the design brief and theme." };
  } } });
  assert.equal(result.status, "completed");
  assert.equal(p.patchLog.at(-1)?.actor, "agent");
  assert.deepEqual(p.manifest.theme, theme);
  const saved = await (await app.request(design)).json();
  assert.equal(saved.markdown, brief);
  assert.equal(readFileSync(join(p.folder!, PROJECT_DESIGN_FILE), "utf8"), brief);
  assert.deepEqual(await (await app.request(`/projects/${other.id}/design`)).json(), { markdown: "", revision: null });

  const revised = "# Updated direction\nKeep the two-column composition.";
  assert.equal((await put(design, { markdown: revised, revision: saved.revision })).status, 200);
  assert.equal((await put(design, { markdown: "Stale revision", revision: saved.revision })).status, 409);
  assert.equal((await put(design, { markdown: "é".repeat(4097), revision: saved.revision })).status, 422);
  const path = join(p.folder!, PROJECT_DESIGN_FILE);
  writeFileSync(path, `${revised}\nUse quiet dividers.`);
  const reloaded = reloadProject(p);
  assert.deepEqual(reloaded.manifest.theme, theme);
  const copied = copyProject(reloaded, join(root, "copy"));
  assert.deepEqual(await (await app.request(`/projects/${copied.id}/design`)).json(), await (await app.request(design)).json());
  const form = new FormData();
  form.set("shared/deck.json", new File([JSON.stringify(reloaded.manifest)], "deck.json"));
  form.set(`shared/${PROJECT_DESIGN_FILE}`, new File([readFileSync(path, "utf8")], PROJECT_DESIGN_FILE));
  const imported = await app.request("/projects/import", { method: "POST", body: form });
  assert.equal(imported.status, 201);
  const importedProject = await imported.json();
  assert.deepEqual(await (await app.request(`/projects/${importedProject.id}/design`)).json(), await (await app.request(design)).json());
  assert.equal((await (await app.request(settings)).json()).markdown, guidelines);
});
