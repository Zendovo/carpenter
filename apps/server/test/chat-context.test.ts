import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Slide } from "@carpenter/dialect";

process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-chat-"));
const store = await import("../src/state/store.js");
const { contextBlock, chatRoutes, normalizeMarks } = await import("../src/routes/chat.js");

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

test("annotations: attached elements and notes are injected into the agent context", () => {
  const p = store.createProject("Annotations");
  const element = (p.manifest.slides[0] as { elements: { id: string }[] }).elements[0]!;
  const ctx = contextBlock(p, undefined, "", [
    { slide: 1, elementId: element.id, text: "Fix the contrast on this title." },
  ]);
  assert.match(ctx, new RegExp(`annotation: @${element.id.replace(/\./g, "\\.")} on pg1`));
  assert.match(ctx, /annotation text: "Fix the contrast on this title\."/);
  assert.match(ctx, /element json: .*"id":"/);
});

test("annotations: notes survive when the element is also the chat target", () => {
  const p = store.createProject("Annotations");
  const element = (p.manifest.slides[0] as { elements: { id: string }[] }).elements[0]!;
  const ctx = contextBlock(p, { slide: 1, elementId: element.id }, "", [
    { slide: 1, elementId: element.id, text: "Make this shorter." },
  ]);
  assert.match(ctx, /annotation text: "Make this shorter\."/);
});

test("annotations: unknown elements are ignored", () => {
  const p = store.createProject("Annotations");
  const ctx = contextBlock(p, undefined, "", [{ slide: 1, elementId: "ghost.element" }]);
  assert.doesNotMatch(ctx, /annotation: @ghost\.element/);
});

test("markup: drawn marks resolve targets and appear in the agent context", () => {
  const p = store.createProject("Markup");
  const slides = p.manifest.slides as Slide[];
  const title = slides[0]!.elements[0]!;
  const marks = normalizeMarks(
    [
      {
        id: "m1",
        n: 1,
        slide: 1,
        intent: "destructive",
        tool: "pen",
        box: title.box,
        points: [
          { x: title.box.x, y: title.box.y },
          { x: title.box.x + title.box.w, y: title.box.y + title.box.h },
        ],
        label: "replace this title",
        // Client-supplied targets must be discarded and re-resolved.
        targets: [{ elementId: "ghost.element", relation: "inside" }],
      },
    ],
    slides,
  );
  assert.equal(marks.length, 1);
  const ctx = contextBlock(p, undefined, "", [], marks);
  assert.match(ctx, /\[markup\]/);
  assert.match(ctx, /red = destructive/);
  assert.match(ctx, /#1 red pen/);
  assert.match(ctx, new RegExp(`targets=@${title.id.replace(/\./g, "\\.")}`));
  assert.match(ctx, /label="replace this title"/);
  assert.doesNotMatch(ctx, /ghost\.element/);
});

test("markup: invalid marks are dropped and duplicate numbers are made unique", () => {
  const p = store.createProject("Markup normalization");
  const slides = p.manifest.slides as Slide[];
  const title = slides[0]!.elements[0]!;
  const marks = normalizeMarks(
    [
      { slide: 99, intent: "destructive", tool: "pen", box: title.box },
      { slide: 1, intent: "not-an-intent", tool: "pen", box: title.box },
      { slide: 1, intent: "change", tool: "pen", n: 1, box: title.box, points: [{ x: 1, y: 1 }, { x: 9, y: 9 }] },
      { slide: 1, intent: "change", tool: "pen", n: 1, box: title.box, points: [{ x: 1, y: 1 }, { x: 9, y: 9 }] },
    ],
    slides,
  );
  assert.equal(marks.length, 2);
  assert.deepEqual(marks.map((m) => m.n).sort(), [1, 2]);
});

test("chat: an empty message with only invalid markup is rejected", async () => {
  const p = store.createProject("Empty markup");
  const res = await chatRoutes.request(`http://localhost/projects/${p.id}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      message: "   ",
      marks: [{ slide: 99, intent: "change", tool: "pen", box: { x: 0, y: 0, w: 10, h: 10 } }],
    }),
  });
  assert.equal(res.status, 400);
});

test("chat: an empty message without annotations is rejected", async () => {
  const p = store.createProject("Empty chat");
  const res = await chatRoutes.request(`http://localhost/projects/${p.id}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "   " }),
  });
  assert.equal(res.status, 400);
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
