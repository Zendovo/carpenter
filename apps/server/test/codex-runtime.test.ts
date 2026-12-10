import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODEX_MODEL } from "@carpenter/dialect";
import { chatRoutes } from "../src/routes/chat.js";
import { projectRoutes } from "../src/routes/projects.js";
import { readProject, readProjectSession } from "../src/state/persist.js";
import { readProjectDesign } from "../src/state/deck-design.js";
import { createProject } from "../src/state/store.js";

test("Codex chat streams deck edits, enforces tool approval settings and resumes its thread", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "carpenter-codex-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const executable = join(home, "codex");
  for (const [key, value] of Object.entries({
    CARPENTER_HOME: home,
    CARPENTER_CODEX_BIN: executable,
    AGENT_APPROVAL_TOOLS: "delete_slide",
  })) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  writeFileSync(executable, `#!/usr/bin/env node
const assert = require("node:assert/strict");
const lines = require("node:readline").createInterface({ input: process.stdin });
let threadId = "test-codex-thread-" + process.pid;
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const tool = (id, name, args) => send({ id, method: "item/tool/call", params: { threadId, tool: name, arguments: args } });
const done = (text) => {
  send({ method: "item/completed", params: { threadId, item: { id: "final", type: "agentMessage", phase: "final_answer", text } } });
  send({ method: "turn/completed", params: { threadId, turn: { id: "turn", status: "completed" } } });
};
let resumed = false;
lines.on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (method === "initialize") reply({});
  if (method === "account/read") reply({ account: { type: "chatgpt" } });
  if (method === "model/list") reply({ data: [
    { model: "default-test-model", isDefault: true },
    { model: "alternate-test-model", displayName: "Alternate", isDefault: false },
  ] });
  if (method === "thread/start") {
    assert.equal(params.model, "default-test-model");
    assert.ok(params.dynamicTools.some((tool) => tool.name === "add_slide"));
    assert.ok(params.dynamicTools.some((tool) => tool.name === "set_project_design"));
    assert.match(params.baseInstructions, /read_deck_design/);
    reply({ thread: { id: threadId } });
  }
  if (method === "thread/resume") {
    assert.match(params.threadId, /^test-codex-thread-/);
    threadId = params.threadId;
    assert.equal(params.model, "alternate-test-model");
    resumed = true;
    reply({ thread: { id: threadId } });
  }
  if (method === "turn/start") {
    assert.deepEqual(params.environments, []);
    assert.equal(params.model, resumed ? "alternate-test-model" : "default-test-model");
    reply({ turn: { id: "turn" } });
    if (resumed) {
      assert.equal(params.input.length, 1);
      done("Same thread.");
    } else if (params.input.at(-1).text.includes("Second chat.")) {
      assert.equal(params.input.length, 1);
      setTimeout(() => done("An independent answer."), 150);
    } else tool("design-read", "read_deck_design", {});
  }
  if (id === "design-read" && result) {
    const design = JSON.parse(result.contentItems[0].text);
    assert.match(design.guidelines, /one primary accent/);
    tool("design-write", "set_project_design", { markdown: "# Codex deck design", revision: design.projectDesign.revision });
  }
  if (id === "design-write" && result) {
    assert.equal(result.success, true);
    tool("add", "add_slide", { layout: "title", title: "Via Codex" });
  }
  if (id === "add" && result) {
    assert.equal(result.success, true);
    tool("delete", "delete_slide", { slide: 1 });
  }
  if (id === "delete" && result) {
    assert.equal(result.success, false);
    assert.match(result.contentItems[0].text, /requires approval/);
    done("Added one slide.");
  }
});
`, { mode: 0o700 });

  const p = createProject("Codex test");
  p.model = CODEX_MODEL;
  const alternate = `${CODEX_MODEL}:alternate-test-model`;
  const catalog = await projectRoutes.request("/models?runtime=codex");
  assert.equal(catalog.status, 200);
  const { models } = await catalog.json();
  assert.ok(models.some((model: { id: string; name: string }) => model.id === alternate && model.name === "Alternate"));
  const send = async (message: string) => {
    const response = await chatRoutes.request(`/projects/${p.id}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    });
    const events = await response.text();
    assert.equal(response.status, 200);
    assert.doesNotMatch(events, /event: error/);
    assert.match(events, /event: done/);
    return events;
  };
  const first = await send("Add a slide.");
  assert.match(first, /event: patch_applied/);
  assert.match(first, /Added one slide/);
  assert.equal(readProjectDesign(p).markdown, "# Codex deck design");
  assert.equal(p.manifest.slides.length, 2);
  assert.match(JSON.stringify(p.manifest.slides[1]), /Via Codex/);
  const firstThread = readProject(p.id).codexThread?.id;
  assert.match(firstThread ?? "", /^test-codex-thread-/);

  const second = await (await chatRoutes.request(`/projects/${p.id}/chats`, { method: "POST" })).json();
  const secondTurn = await chatRoutes.request(`/projects/${p.id}/chats/${second.id}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Second chat." }),
  });
  const selected = await chatRoutes.request(`/projects/${p.id}/chats/default/select`, { method: "POST" });
  assert.equal((await selected.json()).busy, true);
  const blocked = await chatRoutes.request(`/projects/${p.id}/chats/default/messages`, { method: "POST" });
  assert.equal(blocked.status, 429);
  assert.match(await secondTurn.text(), /An independent answer/);
  const secondThread = readProjectSession(p.id, second.id).codexThread?.id;
  assert.match(secondThread ?? "", /^test-codex-thread-/);
  assert.notEqual(secondThread, firstThread);
  assert.equal(readProject(p.id).codexThread?.id, firstThread);
  const changed = await projectRoutes.request(`/projects/${p.id}/model`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: alternate }),
  });
  assert.equal(changed.status, 200);
  assert.match(await send("Follow up."), /Same thread/);
  assert.equal(p.manifest.slides.length, 2);
});
