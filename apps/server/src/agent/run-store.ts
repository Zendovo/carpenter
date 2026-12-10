import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../state/project-files.js";
import { privateProjectPath } from "../state/persist.js";
import type { ProjectState } from "../state/store.js";

export type RunStatus = "running" | "paused" | "completed" | "failed" | "cancelled";
export interface RunRecord {
  schemaVersion: 1;
  id: string;
  projectId: string;
  chatId?: string;
  turnId?: string;
  model: string;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  approvalTools: string[];
  review: boolean;
  limits: { maxIter: number; maxToolCalls: number; maxWallMs: number };
  deckHash: string;
  pending?: unknown[];
  error?: string;
  stopReason?: string;
}

export const runChatId = (record: RunRecord): string => record.chatId ?? "default";

export const hash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const newRunId = (): string => randomUUID();
export function runDir(projectId: string, runId: string): string {
  if (![projectId, runId].every((id) => /^[a-zA-Z0-9_-]+$/.test(id))) throw new Error("Invalid run identifier");
  return privateProjectPath(projectId, `runs/${runId}`);
}

/** Atomic replacement also keeps a terminated process from leaving partial JSON. */
export function writeJson(path: string, value: unknown): void {
  writeAtomic(path, JSON.stringify(value, null, 2) + "\n");
}
export function saveRun(record: RunRecord): void {
  const dir = runDir(record.projectId, record.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeJson(join(dir, "run.json"), record);
}
export function loadRun(projectId: string, id: string): RunRecord {
  const record = JSON.parse(readFileSync(privateProjectPath(projectId, `runs/${id}/run.json`), "utf8")) as RunRecord;
  if (record.id !== id || record.projectId !== projectId) throw new Error("Run identifier mismatch");
  return record;
}
export function listRuns(projectId: string): RunRecord[] {
  const root = privateProjectPath(projectId, "runs");
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((id) => {
    try { return [loadRun(projectId, id)]; } catch { return []; }
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface TraceEntry { seq: number; type: string; data: Record<string, unknown> }
export function parseTrace(raw: string) {
  const lines = raw.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const events: TraceEntry[] = [];
  let prefix = "";
  for (const [i, line] of lines.entries()) {
    try {
      const event = JSON.parse(line);
      if (!Number.isInteger(event.seq) || event.seq <= (events.at(-1)?.seq ?? 0) || typeof event.type !== "string" ||
          !event.data || typeof event.data !== "object" || Array.isArray(event.data)) throw new Error("Invalid event shape");
      events.push(event);
      prefix += line + "\n";
    } catch {
      return { events, integrity: i === lines.length - 1 ? "truncated_tail" as const : "corrupt" as const,
        prefix, tail: lines.slice(i).join("\n"), errorLine: i + 1 };
    }
  }
  return { events, integrity: "valid" as const, prefix, tail: "", errorLine: null };
}

/** Logs are a local dataset: no credentials/headers or base64 image bodies. */
export class RunTrace {
  private seq: number;
  private readonly path: string;
  constructor(readonly dir: string, readonly run: RunRecord, private readonly secrets: string[] = []) {
    this.path = join(dir, "events.jsonl");
    const raw = existsSync(this.path) ? readFileSync(this.path, "utf8") : "";
    const parsed = parseTrace(raw);
    this.seq = parsed.events.at(-1)?.seq ?? 0;
    if (process.env.AGENT_TRACE === "off") return;
    if (parsed.integrity === "corrupt") throw new Error(`Trace is corrupt at line ${parsed.errorLine}; inspect it before resuming`);
    if (parsed.integrity === "truncated_tail") {
      const file = `events-damaged-${randomUUID()}.jsonl`;
      writeFileSync(join(dir, file), parsed.tail, { mode: 0o600 });
      truncateSync(this.path, Buffer.byteLength(parsed.prefix));
      this.event("trace.recovered", { damagedTailFile: file, discardedBytes: Buffer.byteLength(parsed.tail) });
    } else if (raw && !raw.endsWith("\n")) appendFileSync(this.path, "\n");
  }
  clean(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value, (key, v: unknown) => {
      if (/^(authorization|api[_-]?key|password|secret|headers)$/i.test(key)) return "[REDACTED]";
      if (typeof v !== "string") return v;
      let text = v.replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]");
      for (const secret of this.secrets) if (secret) text = text.split(secret).join("[REDACTED]");
      return text;
    }));
  }
  event(type: string, data: unknown): void {
    if (process.env.AGENT_TRACE === "off") return;
    appendFileSync(this.path, JSON.stringify(this.clean({
      schemaVersion: 1, runId: this.run.id, projectId: this.run.projectId,
      seq: ++this.seq, at: new Date().toISOString(), type, data,
    })) + "\n", { mode: 0o600 });
  }
  binary(name: string, bytes: Uint8Array): void {
    if (process.env.AGENT_TRACE !== "off") writeFileSync(join(this.dir, name), bytes, { mode: 0o600 });
  }
  cleanError(error: unknown): string {
    return this.clean(error instanceof Error ? error.message : String(error)) as string;
  }
  artifact(name: string, value: unknown): void {
    if (process.env.AGENT_TRACE !== "off") writeJson(join(this.dir, name), this.clean(value));
  }
}

export function transcript(messages: ProjectState["session"]["messages"]) {
  return messages.map(({ images, ...message }) => ({
    ...message,
    ...(images?.length ? { images: images.map((img) => ({ mime: img.mime, sha256: hash(img.data), base64Length: img.data.length })) } : {}),
  }));
}
