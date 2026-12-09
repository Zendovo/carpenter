import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { deckLayouts, type AgentEvent, type Slide } from "@carpenter/dialect";
import { writeDeck } from "@carpenter/writer";
import { resolveConnection } from "../../../state/model-settings.js";
import { bundleOf, createProject, resolveSlide } from "../../../state/store.js";
import { driveLoop } from "../../loop.js";
import { defaultAgentModel, getProvider, type AgentProvider, type ToolCall } from "../../provider.js";
import { hash, parseTrace, RunTrace, transcript, writeJson, type RunRecord } from "../../run-store.js";
import { asRef, executeTool, type ToolResult } from "../../tools.js";
import { metrics } from "../assess.js";
import { EVAL_CASES, revisionFixture, type EvalCase } from "../cases.js";
import { smokeProvider } from "../smoke-provider.js";
import { gradePptx } from "./grade.js";
import { DirectDeck, type DirectSeed } from "./package.js";
import { contactSheets, pptxRenderer, toolImage } from "./render.js";
import { deckWideMutations, deferredTools, executeDirectTool, inspectionTools, mutationTools, pilotPrompt, pilotTools } from "./tools.js";

const { values } = parseArgs({ options: {
  case: { type: "string", default: "all" }, repeat: { type: "string", default: "1" },
  model: { type: "string" }, out: { type: "string" }, demo: { type: "boolean" },
  "no-render": { type: "boolean" }, soffice: { type: "string", default: "soffice" },
  pdftoppm: { type: "string", default: "pdftoppm" }, help: { type: "boolean" },
  "max-iter": { type: "string", default: "60" }, "max-tools": { type: "string", default: "200" },
  "max-wall-ms": { type: "string", default: "600000" },
} });
if (values.help) {
  console.log("npm run eval:pptx -- [--case all|narrative|quantitative|revision] [--repeat N] [--model ID] [--out DIR] [--demo] [--no-render] [--soffice PATH] [--pdftoppm PATH] [--max-iter N] [--max-tools N] [--max-wall-ms N]");
  process.exit(0);
}

const cases = EVAL_CASES.filter((testCase) => values.case === "all" || values.case === testCase.id).map((testCase) =>
  testCase.id !== "revision" ? testCase : { ...testCase, version: 2, prompt: testCase.prompt.replace(
    "Keep slides 1, 2 and 4 byte-for-byte equivalent in deck JSON", "Keep the content, geometry and appearance of slides 1, 2 and 4 unchanged",
  ) });
type PilotCase = Omit<EvalCase, "version"> & { version: number };
type Arm = "json-export" | "direct-pptx";
const demo = values.demo === true;
const repeats = Number(values.repeat);
const limits = { maxIter: Number(values["max-iter"]), maxToolCalls: Number(values["max-tools"]), maxWallMs: Number(values["max-wall-ms"]) };
if (!cases.length || !Number.isInteger(repeats) || repeats < 1 || repeats > 20) throw new Error("Choose a known case and a repeat count from 1 to 20");
if (Object.values(limits).some((value) => !Number.isInteger(value) || value < 1)) throw new Error("Run limits must be positive integers");

const connection = resolveConnection();
if (!demo && !connection.apiKey) throw new Error("No live provider configured. Use --demo for a scripted smoke run.");
const model = demo ? "demo" : values.model ?? defaultAgentModel();
const providers = demo ? undefined : {
  "json-export": getProvider(`pptx-pilot-json-${randomUUID()}`, model),
  "direct-pptx": getProvider(`pptx-pilot-direct-${randomUUID()}`, model),
};
const renderer = values["no-render"] ? undefined : pptxRenderer(values.soffice!, values.pdftoppm!, Math.min(limits.maxWallMs, 60_000));
const rendererVersions = await renderer?.versions().catch(() => {
  throw new Error("Common rendering requires LibreOffice (soffice) and Poppler (pdftoppm). Use --no-render for structural smoke or live diagnostics only.");
});
const out = resolve(values.out ?? join("tmp", "pptx-eval", new Date().toISOString().replace(/[:.]/g, "-")));
if (existsSync(out) && readdirSync(out).length) throw new Error("Choose an empty --out directory");
mkdirSync(out, { recursive: true, mode: 0o700 });
process.env.CARPENTER_HOME = join(out, "_state");
process.env.AGENT_TRACE = "on";

const visualLimit = 10;
const bytesHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const record = (path: string, bytes: Uint8Array) => writeFileSync(path, bytes, { mode: 0o600 });
const report = { schemaVersion: 1, model, provider: demo ? "scripted-smoke" : connection.provider,
  mode: demo ? "scripted-smoke" : "live", nodeVersion: process.version,
  codeRevision: spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim() ?? null,
  worktreeDirty: Boolean(spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" }).stdout?.trim()),
  lockfileHash: bytesHash(readFileSync(new URL("../../../../../../package-lock.json", import.meta.url))),
  promptHash: hash(pilotPrompt), toolContractVersion: 1, toolSpecsHash: hash(pilotTools),
  toolNames: pilotTools.map((tool) => tool.name), deferredTools, limits, visualLimit,
  renderer: rendererVersions ?? null, repetitions: repeats,
  cases: cases.map((testCase) => ({ id: testCase.id, version: testCase.version, promptHash: hash(testCase.prompt) })),
};
writeJson(join(out, "suite.json"), report);

type SlideRef = { id: string; elementIds: string[] };

async function runArm(testCase: PilotCase, pairId: string, arm: Arm, fixture: ReturnType<typeof createProject>,
  before: Uint8Array, identities: DirectSeed) {
  const dir = join(out, pairId, arm);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const direct = arm === "direct-pptx" ? new DirectDeck(before, identities) : undefined;
  const project = direct ? undefined : fixture;
  const session = { id: randomUUID(), model, session: { messages: [] as Parameters<typeof transcript>[0], busy: false } };
  const modelProvider = providers?.[arm] ?? smokeProvider({ ...testCase, version: 1 });
  const liveSlides = (): SlideRef[] => direct
    ? direct.readDeck().slides.map((s) => ({ id: s.id, elementIds: s.elements.map((e) => e.id) }))
    : (project!.manifest.slides as Slide[]).map((s) => ({ id: s.id, elementIds: s.elements.map((e) => e.id) }));
  const slideCount = () => direct ? direct.slideIds().length : project!.manifest.slides.length;
  const lookupSlide = (ref: unknown) => direct ? direct.resolveId(asRef(ref)) : resolveSlide(project!, asRef(ref))?.slide.id;
  const startedAt = new Date().toISOString();
  const traceRun: RunRecord = { schemaVersion: 1, id: session.id, projectId: fixture.id, status: "running", createdAt: startedAt,
    updatedAt: startedAt, deckHash: bytesHash(before), model, approvalTools: [], review: false, limits };
  const trace = new RunTrace(dir, traceRun, [connection.apiKey ?? ""]);
  trace.artifact("case.json", { ...testCase, pairId, arm, model, mode: report.mode });
  record(join(dir, "before.pptx"), before);
  const initialContext = liveSlides().map((s, index) => `pg${index + 1} ${s.id}(${s.elementIds.join(", ")})`).join("; ");
  session.session.messages.push({ role: "user", content: `${testCase.prompt}\n[context]\ndeck: ${slideCount()} slide(s): ${initialContext}` });

  let revision = 0;
  let snapshot = { revision, bytes: before, hash: bytesHash(before) };
  const currentArtifact = () => {
    if (snapshot.revision !== revision) {
      const bytes = direct ? direct.bytes() : writeDeck(bundleOf(project!.manifest), project!.assets);
      snapshot = { revision, bytes, hash: bytesHash(bytes) };
    }
    return snapshot;
  };
  let lastDeckMutation = -1;
  let inspections = 0;
  const lastSlideMutation = new Map<string, number>();
  const inspected = new Map<string, { revision: number; artifactHash: string; images: string[]; firstModelCall: number }>();
  const deliveredImages = new Map<string, number>();
  const capabilityGaps = new Set<string>();
  const started = Date.now();
  let stopReason: string | undefined;
  let executionError: string | undefined;
  let modelCalls = 0;
  let toolCalls = 0;
  const emit = (event: AgentEvent) => {
    if (event.type === "notice") trace.event("guard.notice", { message: event.message });
    if (event.type === "diagnostics") trace.event("deck.diagnostics", event);
  };
  const provider: AgentProvider = { async complete(messages, tools, options) {
    const call = ++modelCalls;
    const time = Date.now();
    trace.event("model.started", { call, role: "editor", messages: transcript(messages), tools: tools.map((tool) => tool.name) });
    try {
      const response = await modelProvider.complete(messages, tools, {
        ...options, signal: AbortSignal.timeout(Math.max(1, limits.maxWallMs - (Date.now() - started))),
      });
      for (const message of messages) for (const image of message.images ?? []) deliveredImages.set(hash(image.data), call);
      trace.event("model.completed", { call, role: "editor", response, durationMs: Date.now() - time });
      return response;
    } catch (error) {
      trace.event("model.failed", { call, role: "editor", error: trace.cleanError(error), durationMs: Date.now() - time });
      throw error;
    }
  } };

  async function inspect(tc: ToolCall, slideId?: string): Promise<ToolResult> {
    if (!renderer) return { ok: false, summary: "VISUAL_UNAVAILABLE: common PPTX renderer is disabled for this run." };
    if (tc.name === "inspect_slide" && !slideId) return { ok: false, summary: "BAD_ARGS: slide not found" };
    if (inspections >= visualLimit) return { ok: false, summary: `VISUAL_BUDGET: limit ${visualLimit} images requests reached.` };
    inspections++;
    try {
      const artifact = currentArtifact();
      const slides = liveSlides();
      const pages = await renderer.pages(artifact.bytes, artifact.hash, slides.length);
      const coverage = slideId ? [slideId] : slides.map((slide) => slide.id);
      const images = slideId ? [pages[slides.findIndex((slide) => slide.id === slideId)]!] : await contactSheets(pages);
      const evidence = await Promise.all(images.map(async (bytes, i) => {
        const file = `inspection-${inspections}-${i + 1}.png`;
        trace.binary(file, bytes);
        return toolImage(bytes, file);
      }));
      const delivery = { revision, artifactHash: artifact.hash, images: evidence.map((image) => hash(image.data)), firstModelCall: modelCalls + 1 };
      for (const [i, id] of coverage.entries()) {
        inspected.set(id, { ...delivery, images: [delivery.images[Math.floor(i / 12)]!] });
      }
      trace.event("artifact.inspected", { slides: coverage, revision, artifactHash: artifact.hash, files: evidence.map((image) => image.url) });
      return { ok: true, summary: `Rendered ${slideId ?? `${slides.length} slides`} from the committed PPTX. Inspect readability, clipping, contrast and spacing.`, images: evidence };
    } catch (error) {
      return { ok: false, summary: `VISUAL_UNAVAILABLE: ${trace.cleanError(error)}` };
    }
  }

  async function execute(tc: ToolCall): Promise<ToolResult> {
    const call = ++toolCalls;
    const time = Date.now();
    let slideId: string | undefined;
    try { if (tc.args.slide !== undefined && tc.name !== "add_slide") slideId = lookupSlide(tc.args.slide); }
    catch { /* Tool reports an invalid slide reference. */ }
    trace.event("tool.started", { call, toolCall: tc, slideId, revision });
    try {
      let result: ToolResult;
      if (!pilotTools.some((tool) => tool.name === tc.name)) {
        result = { ok: false, summary: `UNSUPPORTED_CAPABILITY: ${tc.name} is outside the matched pilot surface` };
      } else if (inspectionTools.has(tc.name)) {
        result = await inspect(tc, slideId);
      } else if (direct) {
        result = executeDirectTool(direct, tc, fixture);
      } else {
        result = await executeTool(tc.name, tc.args, { p: project!, emit });
      }
      if (!result.ok && result.summary.startsWith("UNSUPPORTED_CAPABILITY")) capabilityGaps.add(tc.name);
      if (result.ok && mutationTools.has(tc.name)) {
        revision++;
        if (slideId && !deckWideMutations.has(tc.name)) lastSlideMutation.set(slideId, revision);
        else lastDeckMutation = revision;
      }
      trace.event("tool.completed", { call, toolCall: tc, slideId, revision, ok: result.ok, summary: result.summary,
        images: result.images?.map(({ data: _data, ...image }) => image), durationMs: Date.now() - time });
      return result;
    } catch (error) {
      trace.event("tool.failed", { call, toolCall: tc, slideId, revision, error: trace.cleanError(error), durationMs: Date.now() - time });
      throw error;
    }
  }

  trace.event("run.started", { arm, caseId: testCase.id, limits });
  try {
    await driveLoop({ p: session, provider, emit, ...limits, execute,
      backend: { prompt: pilotPrompt, tools: pilotTools, slideCount },
      onStop: (reason) => { stopReason = reason; },
    });
  } catch (error) {
    executionError = trace.cleanError(error);
  }
  trace.artifact("conversation.json", transcript(session.session.messages));
  let artifactError: string | undefined;
  let renderStatus: "written" | "skipped" | "failed" = renderer ? "failed" : "skipped";
  let after: Uint8Array | undefined;
  let artifactHash: string | undefined;
  try {
    const artifact = currentArtifact();
    record(join(dir, "presentation.pptx"), artifact.bytes);
    after = artifact.bytes;
    artifactHash = artifact.hash;
    if (renderer) {
      const pages = await renderer.pages(after, artifact.hash, slideCount());
      pages.forEach((page, i) => record(join(dir, `slide-${i + 1}.png`), page));
      (await contactSheets(pages)).forEach((sheet, i) => record(join(dir, `contact-sheet-${i + 1}.png`), sheet));
      renderStatus = "written";
    }
  } catch (error) {
    artifactError = trace.cleanError(error);
  }
  const assessment = after ? gradePptx(testCase.id, before, after) : undefined;
  const verification = (testCase.id === "revision" ? ["s3"] : liveSlides().map((s) => s.id)).map((slideId) => {
    const evidence = inspected.get(slideId);
    const lastMutation = Math.max(lastDeckMutation, lastSlideMutation.get(slideId) ?? -1);
    const delivered = Boolean(evidence?.images.every((digest) => (deliveredImages.get(digest) ?? 0) >= evidence.firstModelCall));
    return { slideId, evidence: evidence ?? null, lastMutation, delivered,
      fresh: Boolean(evidence && delivered && evidence.revision >= lastMutation) };
  });
  trace.event(executionError || artifactError ? "run.failed" : "run.completed", { stopReason, executionError, artifactError, artifactHash, revision });
  const parsed = parseTrace(readFileSync(join(dir, "events.jsonl"), "utf8"));
  const usage = metrics(parsed.events);
  const blocked = !demo && usage.modelCalls === 0 && /\b(?:401|403)\b/.test(executionError ?? "");
  const eligible = stopReason === "completed" && !executionError && !artifactError && parsed.integrity === "valid";
  const smokeChecks = assessment?.checks.filter(({ id }) =>
    !id.startsWith("fact_mention_") && id !== "seed_slide_replaced" && id !== "slide_content_present") ?? [];
  const smokePass = demo ? eligible && assessment?.artifactGradable === true && usage.toolErrors === 0 &&
    smokeChecks.length > 0 && smokeChecks.every((check) => check.pass) : null;
  const generationPass = demo || !renderer || blocked ? null : eligible && assessment?.automatedPass === true && verification.every((item) => item.fresh);
  const result = { schemaVersion: 1, pairId, arm, caseId: testCase.id, caseVersion: testCase.version, mode: report.mode, model,
    status: blocked ? "blocked" : eligible ? "completed" : "failed", stopReason: stopReason ?? null,
    executionError: executionError ?? null, artifactError: artifactError ?? null, artifactHash: artifactHash ?? null,
    beforeHash: traceRun.deckHash, assessment: assessment ?? null, metrics: usage, traceIntegrity: parsed.integrity,
    verification, renderStatus, visualQuality: null, editability: null, capabilityGaps: [...capabilityGaps],
    smokePass, smokeCheckIds: demo ? smokeChecks.map((check) => check.id) : null, generationPass };
  writeJson(join(dir, "assessment.json"), result);
  console.log(`${pairId} ${arm} ${result.status}, checks ${assessment?.checks.filter((check) => check.pass).length ?? 0}/${assessment?.checks.length ?? 0}, reported tokens ${usage.totalTokens ?? "n/a"} (${usage.usageCoverage.totalTokens}/${usage.modelCalls} model calls)`);
  return result;
}

const pairs = [];
let failed = false;
let pairNumber = 0;
for (const testCase of cases) for (let i = 1; i <= repeats; i++) {
  const pairId = `${testCase.id}-${i}`;
  const fixture = createProject(`Eval: ${testCase.title}`);
  if (testCase.id === "revision") fixture.manifest = revisionFixture(fixture.manifest);
  const before = writeDeck(bundleOf(fixture.manifest), fixture.assets);
  const identities: DirectSeed = {
    slides: (fixture.manifest.slides as Slide[]).map((slide) => ({
      id: slide.id,
      elements: slide.elements.map((el) => ({ id: el.id, role: el.role, slot: "slot" in el ? el.slot : undefined })),
    })),
    layouts: deckLayouts(fixture.manifest).map((layout) => ({ id: layout.id, slots: layout.slots.map((slot) => slot.id) })),
  };
  const order: Arm[] = pairNumber++ % 2 === 0 ? ["json-export", "direct-pptx"] : ["direct-pptx", "json-export"];
  const arms = [];
  for (const arm of order) arms.push(await runArm(testCase, pairId, arm, fixture, before, identities));
  const json = arms.find((result) => result.arm === "json-export")!;
  const pptx = arms.find((result) => result.arm === "direct-pptx")!;
  const fullyReported = [json, pptx].every(({ metrics: m }) =>
    m.modelCalls > 0 && m.usageCoverage.totalTokens === m.modelCalls && m.failedModelCalls === 0);
  const totalTokenDelta = fullyReported ? pptx.metrics.totalTokens! - json.metrics.totalTokens! : null;
  pairs.push({ id: pairId, order, arms, totalTokenDelta });
  if (arms.some((result) => demo ? !result.smokePass : result.generationPass !== true)) failed = true;
}
writeJson(join(out, "summary.json"), { ...report, pairs });
console.log(`Paired PPTX evaluation artifacts: ${out}`);
if (failed) process.exitCode = 1;
