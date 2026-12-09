import fs from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";

// Fault injection lives only in this child-process fixture, not production code.
const phase = process.argv[2];
if (phase === "crash") {
  const rename = fs.renameSync;
  fs.renameSync = (source, destination) => {
    rename(source, destination);
    if (String(destination).endsWith("/tool-1.json") && JSON.parse(fs.readFileSync(destination, "utf8")).status === "completed") process.exit(86);
  };
  syncBuiltinESMExports();
}
const { createProject, getProject } = await import("../../src/state/store.js");
const { runAgent } = await import("../../src/agent/loop.js");
const { listRuns } = await import("../../src/agent/run-store.js");
const p = phase === "crash" ? createProject("Journal recovery") : getProject(process.argv[3]!)!;
if (phase === "edit") {
  p.manifest.title = "Intervening manual edit";
  const { saveProject } = await import("../../src/state/persist.js");
  saveProject(p);
}
if (phase === "crash") console.log(JSON.stringify({ projectId: p.id }));
const record = phase === "crash" ? undefined : listRuns(p.id)[0]!;
const result = await runAgent({ p, emit() {}, review: false, approvalTools: [], ...(record ? { runId: record.id } : {}),
  provider: { async complete(messages) {
    return messages.some((m) => m.role === "tool") ? { text: "Recovered." }
      : { toolCalls: [{ id: "journal-add", name: "add_slide", args: { layout: "title", title: "Added exactly once" } }] };
  } },
});
console.log(JSON.stringify({ ...result, slides: p.manifest.slides.length,
  deck: JSON.parse(fs.readFileSync(join(process.env.CARPENTER_HOME!, "projects", p.id, "deck.json"), "utf8")) }));
