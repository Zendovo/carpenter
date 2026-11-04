import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-chat-"));
const store = await import("../src/state/store.js");
const { contextBlock, chatRoutes } = await import("../src/routes/chat.js");

test("@mentions: referenced elements are injected into the agent context", () => {
  const p = store.createProject("Mentions");
  const ctx = contextBlock(p, undefined, "Please tighten @s1.title and leave the rest.");
  assert.match(ctx, /mention: @s1\.title on pg1/);
  assert.match(ctx, /element json: .*"id":"s1\.title"/);
});

test("@mentions: unknown references are ignored", () => {
  const p = store.createProject("Mentions");
  const ctx = contextBlock(p, undefined, "edit @ghost.element please");
  assert.doesNotMatch(ctx, /mention: @ghost\.element/);
});

test("rewrite-prompt: returns a rewritten draft without touching the deck", async () => {
  process.env.AGENT_PROVIDER = "demo";
  const p = store.createProject("Rewrite");
  const before = JSON.stringify(store.projectPayload(p));
  const res = await chatRoutes.request(`http://localhost/projects/${p.id}/rewrite-prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "make this slide better" }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { prompt?: string };
  assert.equal(body.prompt, "Make this slide better.");
  assert.equal(JSON.stringify(store.projectPayload(p)), before, "rewrite never edits the deck");
});
