# Agent-loop evaluation cycle — 2026-11-22

Status: completed. All three reviewers presented findings; the parent reproduced
the actionable defects, implemented fixes and validated them. Live presentation
quality remains blocked by provider authorization. Review started at 10:15 UTC;
the independent agents finished at 10:17–10:18 UTC on November 22, 2026.

## Objective and setup

Run the three standard presentation cases with exactly three independent
runner/review agents: two GPT-6.1 Terra agents and one GPT-6.2 Sol agent.
The parent reproduces findings, selects improvements, implements them and
validates the changes. Agents do not edit application source or create commits.

Baseline: `f6f8bbb6ff09e40f78f0623a369663f3b7f0071d`, shared dirty checkout.
The preceding LangGraph runtime/eval implementation and unrelated UI/markup
changes were already uncommitted. No worktree isolation was used because the
eval/runtime files under review were not yet in the baseline commit. Each
reviewer owns a separate report and artifact directory.

| Case | Runner/reviewer | Generation model | Findings file |
| --- | --- | --- | --- |
| Narrative | GPT-6.1 Terra | Configured `muse-spark-1.3-contributor` | [terra-narrative.md](terra-narrative.md) |
| Quantitative | GPT-6.1 Terra | Configured `muse-spark-1.3-contributor` | [terra-quantitative.md](terra-quantitative.md) |
| Revision | GPT-6.2 Sol | Configured `muse-spark-1.3-contributor` | [sol-revision.md](sol-revision.md) |

The runner/reviewer model is distinct from the application's generation model.
No substitute live model or credential changes were made. Exactly three agents
were used; the parent performed all verification and fixes, without delegating
additional review/re-check runs.

## Procedure and evidence

For each case, the agent attempts one live run, capped at 40 rounds, 120 tools
and 180 seconds of active execution, with rendered contact sheets enabled.
If gateway authorization blocks generation, the agent records a blocked live
baseline and runs a separate explicitly scripted smoke. It then reviews the
assessment, deck JSON, conversation, trace sequence numbers and rendered image,
and presents prioritized findings with suggested regression tests.

Commands (substitute the assigned case):

```sh
AGENT_LOG=off npm run eval:agent -- --case narrative --max-iter 40 --max-tools 120 --max-wall-ms 180000 --out tmp/agent-evals/2026-11-22-review/narrative/live
AGENT_LOG=off npm run eval:agent -- --case narrative --demo --out tmp/agent-evals/2026-11-22-review/narrative/smoke
```

Raw artifacts remain in ignored `tmp/agent-evals/2026-11-22-review/<case>/`.
They are local evidence, not committed report content. Never include private
account URLs from gateway failures in these reports.

The reviewers preserved their original observations. Source line references in
those reports refer to the reviewed baseline, before the parent's fixes.

| Case | Live outcome | Failed request time in trace | Original smoke checks | Scripted model / tool calls |
| --- | --- | --- | --- | --- |
| Narrative | HTTP 403, no generation | 685 ms | 2/2 | 2 / 5 |
| Quantitative | HTTP 403, no generation | 625 ms | 4/4 | 2 / 6 |
| Revision | HTTP 403, no generation | 697 ms | 7/7 | 2 / 1 |

All six attempts exported PowerPoint and contact sheets. All three live runs
failed before a model completion or tool call; their exports are seed decks.
Usage was unreported for both live failures and scripted completions. Reviewers
inspected rendered images; the parent also inspected quantitative/revision
contact sheets and read the original trace/assessment evidence.

## Parent verification and implemented changes

| Finding | Verification | Decision/change |
| --- | --- | --- |
| Narrative can pass with all six supplied facts absent | Original smoke assessment says `automatedPass:true`, `success:true`; deck and image contain only seed/smoke titles | Confirmed. Assessment v2 adds six visible fact-mention checks and initial-slide replacement. These are partial content checks; semantic correctness still requires review. |
| Completion contains no visual inspection | Original trace has five `add_slide` completions (seq 6/9/12/15/18), final completion seq 21, no inspection | Confirmed for the scripted run, not evidence of a live-model defect. Eval now records screenshot evidence and requires fresh successful inspections for live generation pass. The general editor is not forced to inspect every task. |
| Demo failure branch ignores failed checks | Reproduced in outcome unit tests; the previous branch checked only runtime/export status | Confirmed with qualification: demo is a pipeline test, not a rubric baseline. Explicit smoke structural checks are now enforced; `generationPass` and `success` are null for scripted mode, separately from `smokePass`. |
| Missing token counts appear as zero | Original smoke has `usageReportedCalls:0` but zero-valued token totals | Confirmed. Missing token totals are null; per-field usage coverage distinguishes partial reporting and measured zero. |
| Reusing output can replace prior evidence | Confirmed by CLI regression test | Output must be absent or empty; the runner refuses to overwrite previous evidence. |
| Quantitative cells accept wrong units/negation | A negative fixture with `89 EUR` passed before the fix; regression also covers `8.40%` in a USD cell and `not 89%` | Confirmed. Full-cell, column-specific parsing replaces arbitrary numeric extraction; valid comma formatting, percent signs and USD formatting are supported. |
| Table headers and units are unchecked | Negative fixtures replace/swap headers or omit/change units | Confirmed. Require the four semantic headers, percent and USD-per-delivery units, the correct rows, and placement on slide 3. |
| Extra misleading chart series passes | Negative fixture adds an incorrect second series | Confirmed. Require one delivery series, exact quarters/values, one native column chart on slide 2. |
| Revision text can move into the wrong element | Moving Week 1 into `s3.title` left the old flattened-text check passing | Confirmed with a failing-before/passing-after regression. Check title and three body paragraphs independently by element ID. |
| Torn final trace record corrupts subsequent append | Synthetic partial last record followed by reopening/append reproduces the failure | Confirmed. Preserve the damaged tail separately, truncate only the invalid tail, append `trace.recovered`, and retain monotonic valid sequence numbers. Interior corruption refuses append; eval parsing reports integrity instead of crashing. |
| Failed attempts disappear from timing | Original revision failure trace has 697 ms while old aggregate reports 0 | Confirmed. Completed/failed model and tool durations are separate and included in totals. A deterministic failing-provider test verifies run activity includes the same 697 ms. Reviewer task time is also counted. |
| Crash between completed journal and run-hash replacement blocks recovery | A child process exits immediately after atomically writing completed `tool-1.json`; a fresh process formerly rejects the changed deck | Confirmed, elevated from a concern to a reproduced defect. Reconstruct from cached model/task state and signature-checked journals before permitting new work; require exact equality with the saved deck. The non-idempotent add applies once. Manual edits and repeated attempts to resume them still fail. |

Narrative/quantitative assessment also checks that later slides contain content
beyond titles; an empty placeholder deck cannot pass solely by reaching the
requested slide count. These remain partial checks, not semantic/visual grades.

The crash regression uses `add_slide`, rather than only an idempotent text patch,
to detect accidental duplicate execution. Recovery is permitted only when replay
reconstructs the exact on-disk deck before a new model/tool call. A failed manual
edit reconciliation does not update the trusted hash; the next attempt still
refuses it. Started-only tool journals continue to require inspection rather
than automatic re-execution. A recovered trace is explicitly marked incomplete
evidence by eval metadata and prevents a passing eval result.

Source changes for this cycle: `apps/server/src/agent/eval/{assess,outcome,run}.ts`,
`apps/server/src/agent/{run-store,runtime}.ts`, and the approval-resume validation
in `apps/server/src/routes/chat.ts`. New/extended regression coverage lives in
`agent-assessment.test.ts`, `agent-eval.test.ts`, `agent-trace.test.ts`,
`agent-runtime.test.ts`, and `fixtures/crash-journal-run.ts`.

## Validation and comparison

```sh
AGENT_LOG=off npm run eval:agent -- --demo --out tmp/agent-evals/2026-11-22-review/after-fixes
AGENT_LOG=off npm test
npm run typecheck
git diff --check
```

All 179 tests pass, including the subprocess crash, repeated manual-edit refusal,
torn-trace recovery, negative data fixtures, title/body ownership, missing-token
and failed-duration tests. Typecheck and whitespace checks pass. The rendered
smoke rerun completed all three cases and exported PowerPoint/contact sheets.

| Case | New full automated checks | Explicit smoke checks | Generation result | Visual verification |
| --- | --- | --- | --- | --- |
| Narrative | 2/10, fails content/fact requirements | Pass | null, scripted | Missing |
| Quantitative | 5/7, fails seed replacement/content | Pass | null, scripted | Missing |
| Revision | 7/7 | Pass | null, scripted | Missing |

This is the intended result: the same sparse fixtures still demonstrate a
working pipeline but no longer appear to be completed presentation generations.
`pipelinePass`, `smokePass`, `smokeCheckIds`, `generationPass`, `verification`,
`traceIntegrity` and `usageCoverage` make those distinctions machine-readable.
Assessment schema/logic version is 2; case prompt versions remain 1. Different
check denominators reflect stricter grading, not improved model output. No new
live attempt was made after the fixes because authorization was already blocked.

## Current limits

All three live attempts returned HTTP 403 for subscription/payment
authorization. Live generation quality remains blocked. Offline smoke exposes
evaluation/runtime behavior and never establishes model quality. A keyword/fact
mention check cannot establish absence of contradictory claims. Verification
evidence establishes a successful fresh screenshot call, not a good design.

The reviewer demonstrated that shrinking a title to 1 pt could still pass the
old structural checks. Style/readability scoring remains model/human work: the
revision prompt permits fixes within its scope and does not require preserving
every style property. We did not invent a blanket no-style-change constraint.
The scoped fixture's unchanged slides, IDs, boxes, order and deck settings remain
checked. More semantic/numeric contradiction tests and visual rubric scoring are
follow-up work once real generations are available. Actual power-loss/fsync
guarantees, distributed locking, arbitrary crash boundaries and external
PowerPoint rendering compatibility were not established by this cycle.

## Repeat the process

Create a fresh dated cycle directory under `docs/evals/` and a fresh ignored
artifact directory. Preserve the runner/reviewer and generation-model distinction,
record source revision/dirty status and prompt/grader versions, run the standard
cases, and have reviewers cite event sequence numbers and slide IDs. Reproduce
findings before editing source, add meaningful negative regressions, rerun the
same fixtures and record the outcome. Never turn an authorization failure into
a claimed live baseline, or a smoke pass into a quality score. No recurring job
was scheduled; this is a documented manual review process.

## Git decision

Keep sanitized cycle reports in `docs/evals/` under version control alongside
the regression tests and implementation they explain. Do not commit raw traces,
decks, contact sheets, SQLite checkpoints, private session data or secrets.
No commit has been created: this checkout contains preceding implementation
and unrelated user changes, so the cycle should be included in a deliberate
implementation commit after verification rather than bundling the whole tree.
See [the recurring review policy](../README.md).
