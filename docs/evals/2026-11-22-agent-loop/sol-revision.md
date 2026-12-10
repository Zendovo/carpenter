# Revision evaluation

Live quality is **BLOCKED**. The configured gateway model, `muse-spark-1.3-contributor`, returned HTTP 403 for OpenCode Go subscription/payment authorization. The reviewer and runner was `gpt-6.2-sol`. The rendered scripted smoke passed 7/7 automated checks and exercised one scoped patch.

Baseline Git HEAD was `f6f8bbb6ff09e40f78f0623a369663f3b7f0071d`. The shared checkout was already dirty, with tracked changes in the runtime, server and web code, packages and lockfile, and untracked eval, runtime, tests and docs files. Results apply to that worktree plus its existing changes. No application source, Git index or provider settings were changed for this review.

## Commands and results

```sh
AGENT_LOG=off npm run eval:agent -- --case revision --max-iter 40 --max-tools 120 --max-wall-ms 180000 --out tmp/agent-evals/2026-11-22-review/revision/live
AGENT_LOG=off npm run eval:agent -- --case revision --demo --out tmp/agent-evals/2026-11-22-review/revision/smoke
node --import tsx tmp/agent-evals/2026-11-22-review/revision/repro.mts
unzip -t tmp/agent-evals/2026-11-22-review/revision/smoke/revision-1/presentation.pptx
```

- **Live, exit 1.** Seq 2 began the only gateway request, seq 3 recorded HTTP 403 after 697 ms, and seq 4 ended the run. The persisted run timestamps span 717 ms. No token usage was reported and no tools ran. Six checks passed on the untouched seed deck. The requested revision check failed. Both exports were written.
- **Smoke, exit 0.** Shell elapsed time was 4.036 s. Seq 9 reports 4 ms active time, two scripted model turns and one successful tool call. No token usage was reported. Both exports were written and the PPTX ZIP integrity check passed.
- Each mode has `suite.json` and `summary.json` under its output root. The `revision-1/` subdirectory contains `case.json`, `run.json`, `assessment.json`, `conversation.json`, `events.jsonl`, `deck-before.json`, `deck-after.json`, `presentation.pptx`, `contact-sheet-1.png` and `review-prompt.txt`. Recovery state and intermediate snapshots are under each mode's `_state/`. The reproduction script and synthetic torn trace are also under the assigned tmp root. Raw artifacts are local.

## Verified findings

### 1. Medium — Revision assessment can pass with text in the wrong element

`apps/server/src/agent/eval/assess.ts:39–42` checks ordered element IDs and boxes, then compares flattened paragraph text. The latter loses which element owns each paragraph. A drastic style change also passes, despite making the requested title hard to read. Smoke seq 4 shows the intended text changes, and seq 6 confirms the successful patch on the Atlas onboarding deck.

**Reproduction.** Run `repro.mts` against the smoke artifacts. Moving Week 1 from `s3.body` to the end of `s3.title` leaves `automatedPass=true`. Independently, shrinking the title from 44 pt to 1 pt also passes.

**Suggested change.** Compare expected title and body paragraphs by element ID. Explicitly check slide layout, furniture and other fixture properties required by scope. Preserve the original title styling for this fixture or add a separate visual/readability criterion if style edits are allowed.

**Regression test.** Start from a passing revision and move Week 1 into the title while keeping both IDs, boxes and flattened text intact. Assert that the revised assessment rejects it and still accepts the clean revision. Add a style-only mutation test if style preservation becomes an automated requirement. **Confidence high** for paragraph ownership and the observed style blind spot.

### 2. Medium — A torn trace record corrupts the next appended event

`apps/server/src/agent/run-store.ts:58–60,71–76` counts lines and appends without validating the tail. `apps/server/src/agent/eval/run.ts:86` parses every line unconditionally.

**Reproduction.** The tmp script creates a trace with a valid seq 1, appends a partial seq 2 with no trailing newline, reopens the trace and writes `run.resumed`. The code appends seq 3 to the malformed line and the file still fails JSONL parsing.

**Suggested change.** On reopen, recover the last complete event, preserve the damaged tail as separate diagnostic evidence, and record a trace recovery event. Surface trace integrity failures in the eval assessment while retaining accessible artifacts.

**Regression test.** Introduce a truncated final record, resume and assert that earlier complete events retain their seqs, recovery is visible, the next event parses, and the assessment can consume the trace. **Confidence high** for the synthetic torn-write case. Actual process interruption during an append was outside this run.

### 3. Low — Failed provider time disappears from aggregate timing

Live seq 3 records 697 ms, but seq 4 reports `activeMs=0` and `assessment.json` shows `modelDurationMs=0` alongside one failed model call. The model task throws after recording its duration, and the driver adds elapsed time only after the task resolves (`apps/server/src/agent/runtime.ts:122–125,193–196,237`). The assessment sums completed calls only (`apps/server/src/agent/eval/assess.ts:51–62`).

**Reproduction.** Inspect the existing live trace and assessment. No second gateway call is needed.

**Suggested change.** Make aggregate timing explicit about completed and failed attempts, and include both categories in run activity telemetry. Apply the same accounting to failed tools.

**Regression test.** Use a stub provider with a deterministic elapsed time that throws. Assert the failure duration matches trace and summary, completed calls remain zero and usage is marked unreported. **Confidence high** for telemetry. Effects on resumed budgets were untested.

## Durability concern pending a crash test

### 4. High — The deck-hash guard may prevent journal recovery after an interrupted write sequence

A patch persists the changed deck during tool execution (`apps/server/src/state/store.ts:217–222,230–246`). The runtime then persists the project and completed journal before updating the run-record deck hash (`apps/server/src/agent/runtime.ts:138–160`). Resume checks only that run-record hash before opening the journal or checkpoint (line 66). A process exit after journal completion and before replacing `run.json` can therefore leave a changed deck and a completed journal behind an older resume hash.

**Targeted reproduction and regression test.** Inject a child-process exit immediately after atomic replacement of `tool-1.json` with the completed result, before the new run hash is saved. Reopen in a fresh process and attempt resume. Assert the journal result is reused exactly once and the `s3` patch survives. Repeat with an intervening manual edit and assert resume still refuses it. Also test the earlier started-only boundary and require the uncertain-outcome diagnostic.

**Suggested change.** Reconcile the persisted deck against a completed journal with a matching call signature and deck hash for the expected pending call before rejecting a stale run hash. Keep refusing ambiguous started-only mutations and independently edited decks. **Confidence medium-high** from source order. No crash was injected for this review.

## Strengths and limits

Smoke seqs 4–6 show one `patch_slide` on `s3` with only the two expected text operations. The before and after deck hashes match seqs 4 and 6 respectively. Slides `s1`, `s2`, and `s4` and deck settings passed the preservation checks. `s3.title` retained its box `(60,40,1160,90)` and `s3.body` retained `(60,180,1160,420)`. The tool validated the candidate and emitted deck diagnostics at seq 5. The final scripted response at seq 8 made no visual verification claim.

I inspected both PNG contact sheets. The live image showed the seed text “Old rollout.” The smoke image showed the revised title and three legible lines with no apparent clipping or overlap at contact-sheet scale. The other slides appeared unchanged. The smoke trace contains no slide-inspection tool call, so it exercises patching and external rendering only. This review establishes no LLM quality baseline, crash-recovery result, or PowerPoint rendering compatibility result. The full test suite was outside this run.
