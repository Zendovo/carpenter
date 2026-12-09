import type { AgentProvider, ToolCall } from "../provider.js";
import type { EvalCase } from "./cases.js";

/** Exercises the pipeline offline; it is deliberately not a quality baseline. */
export function smokeProvider(testCase: EvalCase): AgentProvider {
  let turn = 0;
  return { async complete(_messages, tools) {
    if (!tools.length) return { text: '{"verdict":"needs_work","findings":[],"limitations":["Scripted smoke fixture, not model output"]}' };
    if (++turn > 1) return { text: "Completed the scripted smoke fixture. Presentation quality has not been evaluated." };
    const calls: ToolCall[] = [];
    const add = (name: string, args: Record<string, unknown>) => calls.push({ id: `smoke-${calls.length + 1}`, name, args });
    if (testCase.id === "revision") {
      add("patch_slide", { slide: "s3", ops: [
        { op: "replace", path: "/elements/0/paragraphs/0/runs/0/text", value: "Pilot rollout" },
        { op: "replace", path: "/elements/1/paragraphs", value: ["Week 1: recruit 20 volunteers", "Week 2: run guided onboarding", "Week 3: review completion and feedback"].map((text) => ({ runs: [{ text, size: 28 }] })) },
      ] });
    } else {
      for (let i = 1; i < testCase.slideCount; i++) add("add_slide", { layout: "title-body", title: `Smoke slide ${i + 1}` });
      if (testCase.id === "quantitative") {
        add("add_chart", { slide: 2, chart: { kind: "column", categories: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "Deliveries", values: [1200, 1500, 1800, 2100] }] } });
        add("add_table", { slide: 3, headers: ["Quarter", "Deliveries", "On-time %", "Cost / delivery USD"], rows: [
          ["Q1", "1200", "89", "8.40"], ["Q2", "1500", "91", "8.10"], ["Q3", "1800", "94", "7.60"], ["Q4", "2100", "96", "7.20"],
        ] });
      }
    }
    return { toolCalls: calls };
  } };
}
