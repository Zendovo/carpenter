import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolate the disk store before importing modules that read CARPENTER_HOME.
process.env.CARPENTER_HOME = mkdtempSync(join(tmpdir(), "carpenter-store-test-"));

const store = await import("../src/state/store.js");
const persist = await import("../src/state/persist.js");
const tools = await import("../src/agent/tools.js");

import type { Slide } from "@carpenter/dialect";
import { THEME_PRESETS } from "@carpenter/dialect";

const slidesOf = (p: { manifest: { slides: unknown } }) => p.manifest.slides as Slide[];

test("createProject: seeds a deck and persists it to disk", () => {
  const p = store.createProject("Persisted");
  const file = join(process.env.CARPENTER_HOME!, "projects", p.id, "deck.json");
  assert.ok(existsSync(file));
  assert.equal(slidesOf(p).length, 1);
  assert.equal(p.undoStack.length, 0);
});

test("patch gate: valid patches commit, invalid ones reject without mutating", () => {
  const p = store.createProject("Gate");
  const before = structuredClone(p.manifest);

  const ok = store.tryApplyPatch(p, "s1", [{ op: "replace", path: "/elements/0/box/x", value: 100 }], "user");
  assert.equal(ok.ok, true);
  assert.equal(slidesOf(p)[0]!.elements[0]!.box.x, 100);
  assert.equal(p.undoStack.length, 1);
  assert.equal(store.projectPayload(p).canUndo, true);

  const rejected = store.tryApplyPatch(p, "s1", [{ op: "replace", path: "/elements/0/box/x", value: -50 }], "user");
  assert.equal(rejected.ok, false);
  assert.ok(rejected.diags.some((d) => d.code === "GEOM_OFF_CANVAS"));
  assert.equal(slidesOf(p)[0]!.elements[0]!.box.x, 100);
  assert.equal(p.undoStack.length, 1);

  const undo = store.tryUndo(p);
  assert.equal(undo.ok, true);
  assert.deepEqual(p.manifest, before);
  assert.equal(store.projectPayload(p).canUndo, false);
  assert.equal(store.projectPayload(p).canRedo, true);

  const redo = store.tryRedo(p);
  assert.equal(redo.ok, true);
  assert.equal(slidesOf(p)[0]!.elements[0]!.box.x, 100);
});

test("history: undo/redo on an empty stack is refused", () => {
  const p = store.createProject("Empty history");
  assert.equal(store.tryUndo(p).ok, false);
  assert.equal(store.tryRedo(p).ok, false);
});

test("slides: add, reorder, delete go through the same gate and history", () => {
  const p = store.createProject("Slides");
  const second = store.newSlide(p, "Second");
  assert.equal(store.tryAddSlide(p, second, "user").ok, true);
  assert.equal(slidesOf(p).length, 2);

  const [a, b] = slidesOf(p).map((s) => s.id) as [string, string];
  assert.equal(store.tryReorderSlides(p, [b, a], "user").ok, true);
  assert.deepEqual(slidesOf(p).map((s) => s.id), [b, a]);

  assert.equal(store.tryDeleteSlide(p, a, "user").ok, true);
  assert.equal(slidesOf(p).length, 1);
});

test("slides: guards refuse deleting the last slide and duplicate ids", () => {
  const p = store.createProject("Guards");
  const del = store.tryDeleteSlide(p, "s1", "user");
  assert.equal(del.ok, false);
  assert.ok(del.diags.some((d) => d.code === "BAD_STATE"));

  const dup: Slide = { id: "s1", elements: [] };
  const add = store.tryAddSlide(p, dup, "user");
  assert.equal(add.ok, false);
  assert.ok(add.diags.some((d) => d.code === "ID_DUP"));
});

test("assets: imported decks persist their bytes and reload", () => {
  const png = new Uint8Array(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const manifest = {
    version: 1 as const,
    title: "Imported",
    slides: [
      {
        id: "s1",
        elements: [
          { id: "hero", type: "image" as const, box: { x: 0, y: 0, w: 100, h: 100 }, src: "assets/hero.png" },
        ],
      },
    ],
  };
  const assets = new Map([["assets/hero.png", { bytes: png, mime: "image/png", w: 1, h: 1 }]]);
  const p = store.adoptProject(manifest, assets);

  assert.ok(existsSync(join(process.env.CARPENTER_HOME!, "projects", p.id, "assets", "hero.png")));
  const loaded = persist.loadProject(p.id);
  assert.ok(loaded);
  assert.equal(loaded!.assets.size, 1);
  assert.deepEqual([...loaded!.assets.get("assets/hero.png")!.bytes], [...png]);
  assert.equal(loaded!.manifest.title, "Imported");
});

test("payload: exposes slides, assets and history flags", () => {
  const p = store.createProject("Payload");
  store.tryApplyPatch(p, "s1", [{ op: "replace", path: "/elements/0/box/h", value: 130 }], "agent");
  const payload = store.projectPayload(p);
  assert.equal(payload.id, p.id);
  assert.equal(payload.slideDocs.length, 1);
  assert.equal(payload.patchCount, 1);
  assert.equal(payload.canUndo, true);
  assert.equal(payload.canRedo, false);
});

test("agent tool: add_chart commits a native chart element", async () => {
  const p = store.createProject("Chart tool");
  const r = await tools.executeTool(
    "add_chart",
    {
      slide: 1,
      chart: {
        kind: "column",
        title: "Revenue",
        categories: ["Q1", "Q2"],
        series: [{ name: "Revenue", values: [3, 7] }],
      },
    },
    { p, emit: () => {} },
  );
  assert.equal(r.ok, true);
  const el = store.slideDocsOf(p)[0]!.doc.elements.find((e) => e.type === "chart");
  assert.ok(el);
  assert.equal(el!.type === "chart" ? el!.chart.kind : "", "column");
  assert.equal(store.projectPayload(p).canUndo, true);
});

test("agent tool: add_shape and set_transition mutate native slide state", async () => {
  const p = store.createProject("Shape tool");
  const shape = await tools.executeTool(
    "add_shape",
    {
      slide: 1,
      shape: "arrow",
      box: { x: 200, y: 200, w: 400, h: 120 },
      stroke: { color: "accent2", width: 4, dash: "dash" },
      arrow: "both",
    },
    { p, emit: () => {} },
  );
  assert.equal(shape.ok, true);
  const el = store.slideDocsOf(p)[0]!.doc.elements.find((e) => e.type === "shape");
  assert.ok(el);
  assert.equal(el!.type === "shape" ? el!.shape : "", "arrow");
  assert.equal(el!.type === "shape" ? el!.arrow : "", "both");

  const transition = await tools.executeTool(
    "set_transition",
    { slide: 1, transition: { type: "wipe", duration: 700, direction: "up" } },
    { p, emit: () => {} },
  );
  assert.equal(transition.ok, true);
  assert.deepEqual(store.slideDocsOf(p)[0]!.doc.transition, {
    type: "wipe",
    duration: 700,
    direction: "up",
  });

  const cleared = await tools.executeTool(
    "set_transition",
    { slide: 1, transition: { type: "none" } },
    { p, emit: () => {} },
  );
  assert.equal(cleared.ok, true);
  assert.equal(store.slideDocsOf(p)[0]!.doc.transition, undefined);
});

test("agent tools insert exact connectors and validate sequences before committing", async () => {
  const p = store.createProject("Native diagrams");
  const ctx = { p, emit: () => {} };
  const vertical = await tools.executeTool("add_shape", {
    slide: 1, shape: "arrow", from: { x: 400.25, y: 450 }, to: { x: 400.25, y: 300 },
  }, ctx);
  assert.ok(vertical.ok, vertical.summary);
  const horizontal = await tools.executeTool("add_shape", {
    slide: 1, shape: "line", box: { x: 200, y: 280, w: 100, h: 0 },
  }, ctx);
  assert.ok(horizontal.ok, horizontal.summary);
  const shapes = slidesOf(p)[0]!.elements.filter((el) => el.type === "shape");
  assert.deepEqual(shapes[0]?.box, { x: 400.25, y: 300, w: 0, h: 150 });
  assert.equal(shapes[0]?.flipV, true);
  assert.equal(shapes[1]?.box.h, 0);

  const participants = [{ id: "a", label: "Client" }, { id: "b", label: "Server" }];
  const bad = await tools.executeTool("add_sequence_diagram", {
    slide: 1, participants, messages: [{ from: "a", to: "bad", label: "Request" }],
  }, ctx);
  assert.equal(bad.ok, false);
  assert.match(bad.summary, /unknown participant/);
  assert.equal(p.undoStack.length, 2);
  const added = await tools.executeTool("add_sequence_diagram", {
    slide: 1, participants, messages: [{ from: "a", to: "b", label: "Request" }],
  }, ctx);
  assert.ok(added.ok, added.summary);
  const sequence = slidesOf(p)[0]!.elements.find((el) => el.type === "sequenceDiagram");
  assert.deepEqual(sequence?.sequence.participants, participants);
  assert.equal(store.tryUndo(p).ok, true);
  assert.ok(!slidesOf(p)[0]!.elements.some((el) => el.type === "sequenceDiagram"));
});

test("agent tool: add_flowchart inserts one validated diagram and rejects bad edges", async () => {
  const p = store.createProject("Flowchart tool");
  const ctx = { p, emit: () => {} };
  const nodes = [
    { id: "start", label: "Start", kind: "terminator", box: { x: 0.08, y: 0.15, w: 0.2, h: 0.2 } },
    { id: "step", label: "Do work", box: { x: 0.62, y: 0.15, w: 0.25, h: 0.2 } },
  ];
  const bad = await tools.executeTool("add_flowchart", { slide: 1, nodes, edges: [{ from: "start", to: "missing" }] }, ctx);
  assert.equal(bad.ok, false);
  assert.match(bad.summary, /unknown node/);
  assert.equal(p.undoStack.length, 0);
  const edges = [{ from: "start", to: "step", label: "Next" }];
  const added = await tools.executeTool("add_flowchart", { slide: 1, nodes, edges }, ctx);
  assert.ok(added.ok, added.summary);
  const diagram = slidesOf(p)[0]!.elements.find((el) => el.type === "flowchart");
  assert.deepEqual(diagram?.flowchart, { nodes, edges });
  assert.equal(p.undoStack.length, 1);
});

test("agent tool: add_composition validates child ids used by later insertions", async () => {
  const p = store.createProject("Composition tool");
  const ctx = { p, emit: () => {} };
  const args = {
    slide: 1, box: { x: 50, y: 200, w: 400, h: 180 }, layout: { kind: "container" }, padding: 10,
    children: [{ id: "shape-1", type: "shape", shape: "rect", box: { x: 0, y: 0, w: 100, h: 80 } }],
  };
  const added = await tools.executeTool("add_composition", args, ctx);
  assert.ok(added.ok, added.summary);
  const duplicate = await tools.executeTool("add_composition", args, ctx);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.summary, /already used/);
  const shape = await tools.executeTool("add_shape", { slide: 1, shape: "rect" }, ctx);
  assert.ok(shape.ok, shape.summary);
  assert.ok(slidesOf(p)[0]!.elements.some((el) => el.id === "shape-2"));
});

test("agent tool: add_timeline commits a typed element only for valid milestones", async () => {
  const p = store.createProject("Timeline tool");
  const ctx = { p, emit: () => {} };
  const bad = await tools.executeTool("add_timeline", { slide: 1, milestones: [{ date: "2026-04-31", label: "Bad date" }] }, ctx);
  assert.equal(bad.ok, false);
  assert.match(bad.summary, /invalid calendar date/);
  assert.equal(p.undoStack.length, 0);
  const milestones = [{ date: "2026-04-30", label: "Launch" }, { date: "2026-04-01", label: "Kickoff" }];
  const added = await tools.executeTool("add_timeline", { slide: 1, milestones }, ctx);
  assert.ok(added.ok, added.summary);
  const el = slidesOf(p)[0]!.elements.find((el) => el.type === "timeline");
  assert.deepEqual(el?.milestones, milestones);
  assert.equal(store.tryUndo(p).ok, true);
});

test("themes/layouts: seeded decks, layout slides, and theme switching", () => {
  const p = store.createProject("Themed");
  assert.equal(p.manifest.theme?.name, "Studio Light");
  assert.ok((p.manifest.layouts?.length ?? 0) >= 5);
  assert.equal(store.slideDocsOf(p)[0]!.doc.layout, "title");
  assert.equal(store.slideDocsOf(p)[0]!.doc.elements[0]!.slot, "title");

  const slide = store.newSlide(p, undefined, "two-column");
  assert.equal(slide.layout, "two-column");
  assert.deepEqual(
    slide.elements.map((e) => ("slot" in e ? e.slot : null)),
    ["title", "left", "right"],
  );
  assert.equal(store.tryAddSlide(p, slide, "user").ok, true);

  const dark = THEME_PRESETS.find((t) => t.name === "Studio Dark")!;
  assert.equal(store.trySetTheme(p, dark).ok, true);
  assert.equal(store.projectPayload(p).manifest.theme?.name, "Studio Dark");
  assert.equal(store.tryUndo(p).ok, true);
  assert.equal(store.projectPayload(p).manifest.theme?.name, "Studio Light");
});

test("agent tool: add_slide can create a slide from a layout", async () => {
  const p = store.createProject("Agent layout");
  const r = await tools.executeTool(
    "add_slide",
    { layout: "two-column", title: "Team" },
    { p, emit: () => {} },
  );
  assert.equal(r.ok, true);
  const slides = store.slideDocsOf(p);
  assert.equal(slides.length, 2);
  const added = slides[1]!.doc;
  assert.equal(added.layout, "two-column");
  assert.deepEqual(
    added.elements.map((e) => ("slot" in e ? e.slot : null)),
    ["title", "left", "right"],
  );
  assert.equal(added.elements[0]!.type === "text" ? added.elements[0]!.paragraphs[0]?.runs[0]?.text : "", "Team");
});
