import { createProject, getProject } from "../../src/state/store.js";
import { runAgent } from "../../src/agent/loop.js";

const [, , projectId, runId] = process.argv;
const p = projectId ? getProject(projectId)! : createProject("Process recovery");
if (!p) throw new Error("Persisted project not found");
const result = await runAgent({ p, emit() {}, approvalTools: ["add_slide"],
  ...(runId ? { runId, approved: true } : {}),
  provider: { async complete(messages) {
    const done = messages.filter((m) => m.role === "tool" && m.name === "add_slide").length;
    return done < 2 ? { toolCalls: [{ id: `process-${done}`, name: "add_slide", args: { layout: "title", title: `Process slide ${done}` } }] }
      : { text: "Completed." };
  } },
});
console.log(JSON.stringify({ ...result, projectId: p.id, slides: p.manifest.slides.length }));
