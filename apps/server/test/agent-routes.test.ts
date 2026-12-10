import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-runs-api-"));
process.env.AGENT_LOG = "off";
process.env.AGENT_PROVIDER = "demo";
const { createProject } = await import("../src/state/store.js");
const { runAgent } = await import("../src/agent/loop.js");
const { chatRoutes } = await import("../src/routes/chat.js");

test("run API: list, trace export, explicit approval validation, busy lock and cancellation", async () => {
  const p = createProject("API");
  const run = await runAgent({ p, emit() {}, approvalTools: ["add_slide"], provider: {
    async complete() { return { toolCalls: [{ id: "api-add", name: "add_slide", args: { layout: "title" } }] }; },
  } });
  const root = `/projects/${p.id}`;
  const list = await chatRoutes.request(`${root}/runs`);
  assert.equal(list.status, 200);
  assert.equal((await list.json())[0].status, "paused");
  const events = await chatRoutes.request(`${root}/runs/${run.runId}/events`);
  assert.match(await events.text(), /run.paused/);
  const missing = await chatRoutes.request(`${root}/runs/${run.runId}/resume`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  assert.equal(missing.status, 400);
  const blocked = await chatRoutes.request(`${root}/chat`, { method: "POST", body: JSON.stringify({ message: "new task" }), headers: { "Content-Type": "application/json" } });
  assert.equal(blocked.status, 409);
  p.session.busy = true;
  const busy = await chatRoutes.request(`${root}/runs/${run.runId}/cancel`, { method: "POST" });
  assert.equal(busy.status, 409);
  p.session.busy = false;
  const cancelled = await chatRoutes.request(`${root}/runs/${run.runId}/cancel`, { method: "POST" });
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).status, "cancelled");
  const terminal = await chatRoutes.request(`${root}/runs/${run.runId}/resume`, { method: "POST", body: '{"approved":true}', headers: { "Content-Type": "application/json" } });
  assert.equal(terminal.status, 409);
  assert.equal(p.session.messages.length, 0);
  assert.equal(p.manifest.slides.length, 1);
});

test("a paused run follows its chat through selection, resume and cancellation", async (t) => {
  const previous = process.env.AGENT_APPROVAL_TOOLS;
  process.env.AGENT_APPROVAL_TOOLS = "add_slide";
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_APPROVAL_TOOLS;
    else process.env.AGENT_APPROVAL_TOOLS = previous;
  });
  const p = createProject("Shared deck");
  const root = `/projects/${p.id}`;
  const post = (path: string, body: unknown = {}) => chatRoutes.request(root + path, {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
  });
  const send = await post("/chats/default/messages", { message: "Make me a 3-slide deck about testing." });
  assert.match(await send.text(), /waiting for tool approval/);
  const original = await (await chatRoutes.request(`${root}/chats/default`)).json();
  const runId = original.pendingRun.id;
  assert.equal(original.pendingRun.approvals[0].name, "add_slide");

  const other = await (await post("/chats")).json();
  assert.equal(other.pendingRun, undefined);
  const unrelated = await post(`/chats/${other.id}/messages`, { message: "Inspect the deck." });
  assert.match(await unrelated.text(), /Demo provider/);
  assert.equal((await post("/chats/default/messages", { message: "Unfinished turn" })).status, 409);

  const resume = await post(`/runs/${runId}/resume`, { approved: true });
  assert.match(await resume.text(), /waiting for tool approval/);
  assert.equal(p.manifest.slides.length, 2);
  const cancelled = await post(`/runs/${runId}/cancel`);
  assert.equal(cancelled.status, 200);
  const defaultView = await (await chatRoutes.request(`${root}/chats/default`)).json();
  const otherView = await (await chatRoutes.request(`${root}/chats/${other.id}`)).json();
  assert.equal(defaultView.pendingRun, undefined);
  assert.match(JSON.stringify(defaultView.messages), /Run cancelled/);
  assert.doesNotMatch(JSON.stringify(otherView.messages), /Run cancelled|Make me a 3-slide deck/);
  assert.match(JSON.stringify(otherView.messages), /Inspect the deck/);
});
