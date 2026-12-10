import test from "node:test";
import assert from "node:assert/strict";
import type { DrawMark } from "@carpenter/dialect";
import { useStore } from "../src/state/store.js";

test("chat store: streaming prose on a tool turn folds into reasoning", () => {
  useStore.setState({ chat: [] });
  const s = useStore.getState();
  s.appendReasoning("Designing the deck.");
  s.appendDelta("Now I'll add the slide.");
  s.assistantToReasoning();
  s.collapseReasoning();

  const chat = useStore.getState().chat;
  assert.equal(chat.length, 1);
  assert.equal(chat[0]!.kind, "reasoning");
  assert.equal(chat[0]!.collapsed, true);
  assert.match(chat[0]!.text ?? "", /Designing the deck\.\n\nNow I'll add the slide\./);

  useStore.getState().toggleReasoning(chat[0]!.id);
  assert.equal(useStore.getState().chat[0]!.collapsed, false);
});

test("chat store: a final assistant message stays out of reasoning", () => {
  useStore.setState({ chat: [] });
  const s = useStore.getState();
  s.appendReasoning("Planning.");
  s.appendDelta("Final answer.");
  s.collapseReasoning();

  const chat = useStore.getState().chat;
  assert.equal(chat.length, 2);
  assert.equal(chat[0]!.kind, "reasoning");
  assert.equal(chat[1]!.kind, "assistant");
  assert.equal(chat[1]!.text, "Final answer.");
});

test("chat store: annotations dedupe, remove and clear", () => {
  useStore.setState({ annotations: [] });
  const s = useStore.getState();
  s.addAnnotation({ slide: 1, elementId: "s1.title" });
  s.addAnnotation({ slide: 1, elementId: "s1.title", text: "Tighten this" });
  s.addAnnotation({ slide: 2, elementId: "s2.body" });
  assert.deepEqual(useStore.getState().annotations, [
    { slide: 1, elementId: "s1.title", text: "Tighten this" },
    { slide: 2, elementId: "s2.body" },
  ]);

  s.removeAnnotation(1, "s1.title");
  assert.deepEqual(useStore.getState().annotations, [{ slide: 2, elementId: "s2.body" }]);
  s.clearAnnotations();
  assert.deepEqual(useStore.getState().annotations, []);
});

test("chat store: markup adds, updates, undoes and clears", () => {
  useStore.setState({ marks: [], editingMarkId: null, markupMode: false, drawTool: null });
  const mark = (n: number): DrawMark => ({
    id: `m${n}`,
    n,
    slide: 1,
    slideId: "s1",
    intent: "change",
    tool: "pen",
    box: { x: 10, y: 10, w: 40, h: 20 },
    points: [{ x: 10, y: 10 }, { x: 50, y: 30 }],
  });
  const s = useStore.getState();
  s.addMark(mark(2));
  s.addMark(mark(1));
  assert.deepEqual(useStore.getState().marks.map((m) => m.n), [1, 2]);

  s.updateMark("m1", { intent: "destructive", action: "remove", label: "delete" });
  assert.deepEqual(
    useStore.getState().marks.find((m) => m.id === "m1"),
    { ...mark(1), intent: "destructive", action: "remove", label: "delete" },
  );

  s.editMark("m1");
  assert.equal(useStore.getState().editingMarkId, "m1");
  s.removeMark("m1");
  assert.deepEqual(useStore.getState().marks.map((m) => m.id), ["m2"]);
  assert.equal(useStore.getState().editingMarkId, null);

  s.undoMark();
  assert.deepEqual(useStore.getState().marks, []);

  s.addMark(mark(3));
  s.clearMarks();
  assert.deepEqual(useStore.getState().marks, []);
});

test("chat store: entering markup clears selection and the shape tool", () => {
  useStore.setState({ markupMode: false, drawTool: "scribble", selectedId: "s1.title" });
  useStore.getState().setMarkupMode(true);
  assert.equal(useStore.getState().markupMode, true);
  assert.equal(useStore.getState().drawTool, null);
  assert.equal(useStore.getState().selectedId, null);
  useStore.getState().setDrawTool("line");
  assert.equal(useStore.getState().markupMode, false);
  assert.equal(useStore.getState().drawTool, "line");
});

test("switching slides clears the chat target and keeps attached annotations", () => {
  const annotation = { slide: 1, elementId: "s1.title", text: "Shorten this" };
  useStore.setState({ activeSlide: 0, selectedId: "s1.title", annotations: [annotation] });

  useStore.getState().setActive(0);
  assert.equal(useStore.getState().selectedId, "s1.title");

  useStore.getState().setActive(1);
  assert.equal(useStore.getState().activeSlide, 1);
  assert.equal(useStore.getState().selectedId, null);
  assert.deepEqual(useStore.getState().annotations, [annotation]);
});
