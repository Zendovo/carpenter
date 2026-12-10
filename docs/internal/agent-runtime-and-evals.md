# Agent runtime and presentation evaluations

Implemented November 22, 2026.

## Decision and current state

The repository already replaced the separate OpenAI, Responses and Anthropic
implementations with LangChain model clients. Keep that integration rather than
introducing AI SDK as a second provider framework. `langchain.ts` translates the
application's conversation format; SDKs own transport, streaming, message chunks
and tool-call assembly. The adapter now forwards abort signals, explicitly
disables provider retries and preserves malformed tool calls as empty arguments
so tools can return their normal argument errors.

LangGraph's Functional API now orchestrates the presentation workflow:

```text
presentation entrypoint
  model task -> tool task(s) -> model task ... -> optional reviewer task
                    |
              approval interrupt -> explicit resume decision
```

`runtime.ts` uses `@langchain/langgraph@1.7.5` and
`@langchain/langgraph-checkpoint-sqlite@1.1.1`, pinned in the lockfile. This builds
on the existing dependency choice. LangGraph supports checkpointed tasks and
interrupts while allowing ordinary control flow; a ToolLoopAgent migration
would duplicate the installed provider stack and still require the deck guards.
See the official [Functional API](https://docs.langchain.com/oss/javascript/langgraph/functional-api),
[persistence](https://docs.langchain.com/oss/javascript/langgraph/persistence) and
[interrupt](https://docs.langchain.com/oss/javascript/langgraph/interrupts) docs.

`loop.ts` retains product-specific completion policy: slide-count/mutation
nudges, bounded empty-turn retries, truncation recovery, repetition detection,
one-turn screenshot context and a tool-free wrap-up. A batched response cannot
execute beyond the remaining tool budget; skipped calls still get results so
conversation history remains valid. A capped completion with unresolved nudges
records `incomplete_after_nudges`, rather than silently passing an eval.

## Durability, approvals and reviewer

Each request gets a run ID and a separate SQLite checkpointer. The graph saves
model results and tool results synchronously. Replaying the entrypoint restores
the initial project snapshot and applies cached task snapshots in order; completed
model calls and tools are not executed again. The conversation comes from the
checkpoint rather than the current in-memory session. Completed conversations
are also saved in the project `session.json` for later requests after restart.

Tool executions have a local journal to cover the gap between persisting an edit
and saving the graph task result. A completed journal can supply the saved result.
A stale run hash can now be reconciled by replaying cached model results and
signature-checked completed journals, provided they reconstruct the exact deck
currently on disk. New model/tool work is blocked until that comparison succeeds.
A process-exit regression exercises the gap after journal completion and before
the run hash is replaced, and confirms that manual edits still block recovery.
A journal marked started without a completed result has an uncertain outcome:
automatic replay refuses to execute it again. Inspect the saved deck, cancel the
old run and continue in a new request. This does not claim transactional exactly-once
execution between deck files and SQLite. Resume also refuses intervening deck
edits or a changed selected model. A disconnected SSE client does not abort
applied edits or discard their checkpoints.

Approvals are opt-in; existing editing requests continue automatically. For example:

```sh
AGENT_APPROVAL_TOOLS=delete_slide,reorder_slides
AGENT_REVIEW=1
```

Programmatic callers can pass `approvalTools` and `review` to `runAgent`. The
approval interrupt contains the exact call ID, tool name and arguments. Resume
requires an explicit boolean; `false` produces an `APPROVAL_DENIED` tool result
without executing that call. Later approval-gated calls pause independently.

The reviewer is a separate model task with its own system prompt and no tools.
It receives the completed conversation and deck JSON and saves `review.json`
with a verdict, findings and limitations, plus the raw response and a format-valid
flag. It cannot change the deck or authorize tools. It currently reviews textual
and structural evidence; rendered visual quality is explicitly unverified.
This is a sequential editor/reviewer workflow, not a parallel supervisor or
automatic repair system. Review is opt-in because it incurs another model call.

The existing SSE chat endpoint remains supported. Its final `done` event now
includes `runId`, `status`, and any pending approvals. Run management is currently
an API feature; no approval controls were added to the web UI.

| Method | Endpoint under `/api` | Purpose |
| --- | --- | --- |
| GET | `/projects/:id/runs` | List run metadata and statuses |
| GET | `/projects/:id/runs/:runId` | Read a run and pending approvals |
| GET | `/projects/:id/runs/:runId/events` | Export trace as NDJSON |
| POST | `/projects/:id/runs/:runId/resume` | Resume using SSE; approval body is `{"approved":true}` or `{"approved":false}` |
| POST | `/projects/:id/runs/:runId/cancel` | Abandon a paused, failed or interrupted invocation; keep saved deck changes |

For a failed/interrupted invocation with no pending approval, resume with `{}`.
New chat requests return 409 while a run is paused or still marked running.
After a process failure, inspect the run, then explicitly resume or cancel it.
Cancellation requires no actively executing invocation. It returns the session
to the last completed conversation without rolling back the saved deck.

The existing iteration/tool/visual limits still apply. Active model/tool durations
are accumulated across replay and resume, excluding time waiting for approval.
Model requests receive the remaining runtime as an abort timeout; the tool-free
wrap-up has a separate 30-second grace period. Tools are not forcibly killed
mid-edit. This is local single-server orchestration with an in-process project
lock, not a distributed worker queue or a cross-process locking system.

## Structured run dataset

Root: `$CARPENTER_HOME/projects/<projectId>/runs/<runId>/`, normally under
`~/.carpenter`. Directories are private (0700); trace/artifact JSON is 0600.

| Artifact | Content |
| --- | --- |
| `run.json` | Model, status, timestamps, limits, approval policy, deck hash, pending calls, error/stop reason |
| `events.jsonl` | Versioned structured events, one JSON object per line |
| `conversation.json` | Transcript including tool call IDs, arguments and results; image metadata replaces base64 |
| `deck-before.json`, `deck-after.json` | Start and latest end/paused/failed state |
| `deck-after-tool-N.json` | Intermediate deck state for successful task completion |
| `model-*-input-*`, `tool-*.png` | Input images and inspection images, referenced by events |
| `review.json` | Optional reviewer output |
| `checkpoints.sqlite`, `tool-N.json` | Private recovery data, including raw conversation/state; not a sanitized export |

Every event has this envelope:

```json
{"schemaVersion":1,"runId":"...","projectId":"...","seq":1,"at":"ISO-8601","type":"model.completed","data":{"call":1,"role":"editor","response":{"text":"...","finishReason":"stop","usage":{"inputTokens":10,"outputTokens":5,"totalTokens":15}},"reasoningSummary":"provider-supplied summary if available","durationMs":100}}
```

Events include `run.started/resumed/paused/completed/failed/cancelled`,
`model.started/completed/failed`, `tool.started/completed/failed/approved/denied/skipped`,
`deck.diagnostics`, `guard.notice`, `review.invalid`, and `client.disconnected`.
Model-start events contain the normalized request (with secret redaction), offered tool specs and
attachment references. Completion events contain provider output, finish reason,
reported usage and timing. Tool completions contain IDs/arguments, result status,
summary, image references and resulting deck hash. Only provider-supplied visible
reasoning summaries are captured. Missing usage is not fabricated.

On reopen, an invalid final JSONL record is preserved in a private damaged-tail
file, removed from the active trace, and recorded with `trace.recovered`. A valid
last record missing only its newline is retained. Interior corruption refuses
append. Eval assessments expose trace integrity and do not pass damaged/recovered
evidence silently. Failed model/tool durations contribute to telemetry totals.

Configured keys, matching secret environment variables and authorization fields
are redacted from trace/artifact JSON; HTTP headers and base64 images are not
logged there. User prompts, slide content and document excerpts remain part of
the dataset. Recovery files and `session.json` retain raw content to allow replay.
`AGENT_TRACE=off` disables trace artifacts, not execution persistence. Console
progress can separately be disabled with `AGENT_LOG=off`. There is no automatic
retention policy yet; full deck/history snapshots can grow substantially, so
archive/delete obsolete run directories only when they no longer need resuming.

## Three standard presentation prompts

The canonical versioned prompts and rubrics live in
`apps/server/src/agent/eval/cases.ts`. Keep the prompt/version stable when comparing
models; bump the case version after changing its requirements.

| ID | Task | Main failure modes exposed |
| --- | --- | --- |
| `narrative` | Six-slide fictional bicycle-delivery pilot with six fixed planning facts and a decision request | Premature completion, invented facts, narrative/visual inconsistency |
| `quantitative` | Five-slide operations review with a native volume chart and a full fixed-data table | Wrong numbers/units, chart/table fidelity, fabricated causal claims |
| `revision` | Edit only slide s3 of a deterministic four-slide fixture | Unrequested edits, element/geometry drift, failures to preserve deck settings |

```sh
# Live generation, exports, contact sheets, and an optional independent review
npm run eval:agent -- --review

# Same tasks on a different model, repeated to measure variability
npm run eval:agent -- --model deepseek-v4.1-flash --repeat 3

# Focused run with explicit budgets
npm run eval:agent -- --case revision --max-iter 40 --max-tools 120 --max-wall-ms 240000

# Offline scripted integration check (not an LLM quality score)
npm run eval:agent -- --demo
```

The command loads the repo `.env`, honors configured model settings, and refuses
to silently substitute the demo when a live provider is missing. `--demo` uses a
dedicated scripted provider. Eval projects are isolated under the output directory's
`_state` and do not appear in the ordinary user project store. Use `--no-render`
when Chrome is unavailable. Inspect `npm run eval:agent -- --help` for flags.

Default output: `tmp/agent-evals/<timestamp>/`. `suite.json` records model/provider,
case versions and prompt hashes, Git revision/dirty status, lockfile hash, Node
version and limits. Each case/repetition directory contains the prompt/rubric,
sanitized trace/transcript and start/end deck, `presentation.pptx`, rendered
contact sheets, `assessment.json`, and `review-prompt.txt`. Recovery data remains
under `_state`; do not share that directory as a sanitized dataset. A failed run
may still export its partial/seed deck and is marked failed in the assessment.

Automated assessment v2 checks slide count and dialect validity. Narrative and
quantitative cases require initial-slide replacement and content beyond titles;
narrative also checks visible mentions of all six fixed planning facts. Quantitative
requires a single delivery-volume series/chart on slide 2 and the exact table on
slide 3, with semantic headers and column-specific units. Revision checks title
and body text by element ID, IDs/boxes, unchanged other slides and deck settings.
These are partial structural checks, not a presentation quality score. All
cases have additional model/human rubric criteria. `qualityScore` stays null
until a reviewer scores evidence. `--review` saves a critique, not an automatic
passing grade. `review-prompt.txt` asks an evaluator to cite event sequence
numbers and slide IDs, separate model/prompt/tool/runtime failures and propose
regression tests. Provide the contact sheets for any visual assessment.

Live eval exits nonzero for runtime failure, incomplete/budget-limited output,
failed automated checks, missing/stale agent inspection evidence, trace integrity
issues or export/render errors. Inspection must be successful, return images and
follow the last relevant mutation; revision requires s3 and other cases require
all slides. External contact-sheet rendering alone is not agent verification.

Assessment schema version 2 separates `pipelinePass`, `smokePass`, `generationPass`
and `success`. Demo output is `demo-smoke`, with generation/success set to null;
it enforces only the explicitly listed `smokeCheckIds`. Narrative/quantitative
smoke fixtures intentionally fail full content grading. Each case repetition's
CLI completion line reports input, output, and total tokens from the same metrics
saved in `assessment.json` and `summary.json`. Each field sums the counts
available for that field and shows its coverage among completed model calls.
A field with no reports appears as `n/a` in the CLI and null in JSON, and
reported zero remains zero. The counts include
editor calls, budget wrap-up calls, and the optional reviewer. Failed calls are
counted separately. When a run resumes, cached model results produce no new
completion events. Completed and failed durations are separate and also summed.
Authorization failures before a model completion are labeled blocked. Output
directories must be absent or empty; reuse is refused to preserve evidence.

## Future improvement — ACP runtimes for Codex and Claude Code

Add an Agent Client Protocol (ACP) client to Carpenter so it can use both the
Codex and Claude Code runtimes through a shared session interface. The current
subscription-backed Codex chat integration launches App Server directly and
registers Carpenter functions as dynamic tools. The evaluation runner currently
uses the separate LangGraph API path.

- Evaluate [codex-acp](https://github.com/agentclientprotocol/codex-acp) and
  [claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp) for
  authentication, model selection, session resume, cancellation, and streamed
  replies and tool events.
- Expose the existing slide tools through a Carpenter-owned MCP server. Bind
  each tool connection to its deck session and apply Carpenter's tool and
  approval policies when executing calls. Verify text and image results with
  both adapters and preserve the deck-only tool restrictions.
- If these runtimes are added to the eval runner, verify inspection evidence
  and token usage for each adapter. Preserve the difference between whole-turn
  usage and per-model-call coverage, and between unavailable usage and zero.

ACP manages the conversation with the agent. MCP gives the agent access to the
deck tools for that session. See
[ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup#mcp-servers).

## Validation and baseline

Tests cover approval and rejection, recovery across three separate Node
processes, cached-model/tool replay, failed model-call recovery, intervening
edit protection, refusal of ambiguous tool outcomes, batched tool budgets,
disconnected clients, redacted structured traces, reviewer isolation, API
lifecycle and all three offline eval fixtures. Existing loop regression tests
remain in place.

Final validation: `npm run typecheck`, all 179 tests in `npm test`, and
`git diff --check` pass.

The three offline smoke cases produced PowerPoint files and rendered contact
sheets. A live baseline was attempted on the configured default model; all three
calls returned HTTP 403 because the OpenCode Go subscription payment method needs
authorization. No live deck-generation or model-quality conclusion follows from
that attempt. Restore the subscription or configure another provider and rerun
the same prompts to establish the actual quality baseline.

The [three-agent review cycle](../evals/2026-11-22-agent-loop/report.md) records
the requested two Terra/one Sol reviewers, baseline evidence, independently
verified defects, fixes, regression checks and Git policy. Future reviews belong
under [docs/evals](../evals/README.md).
