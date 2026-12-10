import test from "node:test";
import assert from "node:assert/strict";
import { checkDeck, resolveTimeline, type Slide, type TimelineElement } from "../src/index.js";

const timeline: TimelineElement = {
  id: "timeline", type: "timeline", box: { x: 100, y: 120, w: 624, h: 480 },
  milestones: [
    { date: "2024-03-01", label: "Launch" },
    { date: "2024-02-28", label: "Kickoff" },
    { date: "2024-02-29", label: "Pilot" },
    { date: "2024-02-29", label: "Review" },
    { date: "2024-03-05", label: "Ship" },
  ],
};

test("timeline sorts and spaces dates proportionally, grouping milestones on a leap day", () => {
  const layout = resolveTimeline(timeline);
  assert.ok("elements" in layout);
  const markers = layout.elements.filter((el) => el.type === "shape" && el.shape === "ellipse");
  assert.deepEqual(markers.map(({ box }) => box.x + box.w / 2), [112, 212, 312, 712]);
  const labels = layout.elements.filter((el) => el.type === "text");
  assert.deepEqual(labels[1]?.paragraphs.map((p) => p.runs[0]?.text), ["2024-02-29", "Pilot", "Review"]);

  for (const [i, { box: a }] of labels.entries()) {
    for (const { box: b } of labels.slice(i + 1)) {
      assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
    }
  }
  const single = resolveTimeline({ ...timeline, milestones: [timeline.milestones[0]!] });
  assert.ok("elements" in single);
  assert.equal(single.elements.find((el) => el.type === "shape" && el.shape === "ellipse")!.box.x + 4, 412);
});

test("timeline validation rejects impossible dates and undersized boxes", () => {
  function check(el: TimelineElement) {
    const doc: Slide = { id: "s1", elements: [el] };
    return checkDeck({ manifest: { version: 1, slides: [doc] }, slideDocs: [{ doc }] });
  }
  assert.deepEqual(check(timeline), []);
  const invalid = { ...timeline, milestones: [{ date: "2023-02-29", label: "Invalid leap day" }] };
  assert.ok(check(invalid).some((d) => d.code === "TIMELINE_LAYOUT" && /invalid calendar date/.test(d.message)));
  assert.ok(check({ ...timeline, box: { ...timeline.box, w: 100 } }).some((d) => /px wide/.test(d.message)));
  assert.ok(check({ ...timeline, box: { ...timeline.box, h: 50 } }).some((d) => /more vertical space/.test(d.message)));
  assert.ok(check({ ...timeline, milestones: [] }).some((d) => d.code === "SCHEMA"));
});
