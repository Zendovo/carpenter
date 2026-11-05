import test from "node:test";
import assert from "node:assert/strict";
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
