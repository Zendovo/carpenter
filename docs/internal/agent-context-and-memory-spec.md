# Carpenter agent context, memory & knowledge architecture — functional spec

**Status:** proposal. The Option A LangChain model-layer adapter is implemented
and is the only model I/O path as of 2026-11-05; the legacy adapters were removed.
The context engine, compaction, memory, retrieval and knowledge graph remain unimplemented.
Update 2026-11-22: the LangGraph workflow runtime, durable run checkpoints,
completed conversation persistence, opt-in approvals/reviewer and structured
eval traces are implemented; see [runtime and eval details](agent-runtime-and-evals.md).
**Date:** 2026-11-05
**Scope:** `apps/server` agent runtime, project/session state, asset library, notes/RAG/knowledge graph, and the supporting UI in `apps/web`.
**Audience:** product + engineering.

---

## 0. Summary

The agent's context strategy still replays the accumulated conversation to the provider
on every round. The runtime now persists completed conversations and checkpointed runs,
records provider-reported token usage, and supports approvals and a reviewer pass.
Context budgeting, compaction, cross-session knowledge retrieval and the deck knowledge
graph remain proposal work. Long sessions and growing decks still need that context
engine; workflow persistence alone does not control context size.

This spec defines a **context engine** around the existing loop rather than a replacement
for it:

1. **Context is derived, not accumulated.** Every model call gets a purpose-built
   context packet assembled from durable state.
2. **Durable state lives outside the context window.** Sessions, runs, notes, summaries,
   assets, and graph facts are stored and retrieved; the prompt is a view of that state.
3. **Compaction is layered.** Tool-result pruning first, rolling summaries second,
   task-level rebasing third, cross-session recall last.
4. **Retrieval is hybrid.** Metadata filters + lexical search + vector search + graph
   expansion, with citations.
5. **Knowledge is two graphs.** A deterministic deck graph (slides/elements/assets) and
   a provenance-backed project knowledge graph (entities/claims/sources).
6. **Provider I/O and runtime are separate decisions.** LangChain can own the model
   layer first; LangGraph is a gated option for durable orchestration. Neither replaces
   the context engine.

The recommended delivery order is: instrument → persist + assemble + budget → compact +
notes → retrieve + deck graph → semantic graph + subagents.

---

## 1. Purpose, scope, non-goals

### 1.1 Purpose

Define the functional requirements for an agent runtime that can:

- run long, multi-turn deck-building sessions without losing the thread;
- stay inside every supported model's context window;
- remember project decisions, brand rules, and user preferences;
- find and use the right asset from a growing library;
- keep facts, numbers, names, and visual language consistent across slides;
- explain what it did, why, and which sources it used;
- be evaluated, replayed, and debugged.

### 1.2 In scope

- Context assembly and token budgeting for the agent loop.
- Session/run persistence and resume.
- Compaction and summarization.
- Notes, project memory, and user/org memory.
- Asset library metadata, indexing, search, and citation.
- Deck graph and project knowledge graph.
- Retrieval-augmented generation (RAG) for assets, documents, and past decks.
- Tool/runtime features required by the above (search, notes, plan, approvals).
- Observability, evaluation, privacy, and migration requirements.
- UI surfaces needed to make the system legible to users.

### 1.3 Non-goals for this spec

- Implementation code, schemas in final SQL, or library choices beyond the decision
  records in §13.
- A general-purpose agent platform for non-deck tasks.
- Replacing the deterministic checker or the renderer.
- Training or fine-tuning a model.
- Real-time multi-user collaboration (covered as a later requirement, not
  designed here).
- A graph database by default. The spec starts with relational storage and only
  escalates if measured thresholds are crossed.

### 1.4 Assumptions

- Local-first single-user deployment remains the primary mode (`~/.carpenter`).
- A multi-user/server deployment is possible later; storage boundaries must not make
  that impossible.
- The model catalog is heterogeneous: OpenAI-compatible Chat Completions, Responses,
  and Anthropic Messages, with different context windows and tokenizers.
- The browser remains the measurement oracle for stage-3 layout checks.
- The deterministic `check → fix → re-check` loop remains the correctness backbone.

---

## 2. Current state audit

### 2.1 What happens on a chat turn

1. `POST /api/projects/:id/chat` appends the user message plus a `[context]` block to
   `p.session.messages` (`apps/server/src/routes/chat.ts`).
2. `runAgent` ensures a system message exists, then calls
   `provider.complete(messages, toolSpecs())` with the **entire array** on every loop
   round (`apps/server/src/agent/loop.ts`).
3. The assistant's text and tool calls are appended; each tool executes sequentially;
   each tool result is appended; the next round sends everything again.
4. Visual inspection results are added as an ephemeral user message with base64 images.
   It is removed immediately after the next provider response, so images survive one
   round but the text summary survives forever.
5. When the model stops with text, the text is appended and the run ends (or a
   completion nudge continues it).
6. `POST /api/projects/:id/measure` can inject another user message with browser
   diagnostics while the session is idle or busy.

### 2.2 Context inventory

| Source | Produced by | Sent to model? | Persisted? | Notes |
|---|---|---|---|---|
| System prompt | `agent/prompt.ts` | Yes, first message | No | Recreated if missing |
| Tool specs | `agent/tools.ts` | Yes, every call | No | 12 tools |
| User text | chat route | Yes, forever | No | In-memory only |
| `[context]` block | `routes/chat.ts` | Yes, forever | No | Snapshot at send time; becomes stale |
| Prior assistant text | loop | Yes, forever | No | Includes process commentary |
| Prior tool calls/results | loop | Yes, forever | No | `read_slide`/`read_deck` can be large |
| Visual images | `tools.ts` | One round only | PNG in `p.visuals`, capped at 40 | Base64 not persisted in messages |
| Reasoning deltas | providers | UI only | No | Not part of the model context |
| Deck manifest | `ProjectState.manifest` | Only via tools/`[context]` | Yes (`deck.json`) | Not automatically injected |
| Patch history | `patchLog` | No | No | In-memory only |
| Browser diagnostics | measure route | Yes, as user message | No | Can accumulate |
| Notes/memory | — | No | No | Does not exist |
| Asset metadata | filename only | Partial (asset list) | Bytes on disk | No captions/tags/search |
| Past sessions | — | No | No | Lost on restart |

### 2.3 Findings

**F1. Unbounded context growth.** Every read, patch, diagnostic, and user turn is
replayed forever. A 100-round build with several `read_slide` calls can exceed the
window of smaller models before the deck is finished.

**F2. No token accounting.** Nothing knows the model's context window, the size of the
system prompt/tools, or the projected input size. Overflow appears as a provider error,
not as a managed condition.

**F3. Stale snapshots.** The `[context]` block is a one-time deck snapshot. After later
edits it describes an older deck. The model is instructed to use tools, but the stale
snapshot remains in history and competes with current truth.

**F4. Volatile sessions.** `loadAllProjects()` creates a fresh `session.messages = []`.
Conversation state, patch history, undo/redo, and visual references do not survive a
server restart. The UI chat list is separate from the model history.

**F5. No memory.** Decisions ("we use a 3-color palette", "the CEO is Ada", "Q3 revenue
is 12.4M") are only in the transcript. A new session or a restart forgets them.

**F6. No retrieval.** Asset use requires the model to have seen a filename in
`read_deck` or the `[context]` asset list. There is no search by meaning, palette,
aspect ratio, tag, or past usage.

**F7. No knowledge graph.** Cross-slide consistency is left to the model's attention.
There is no way to ask "which slides mention this metric?", "which assets are unused?",
or "does this claim conflict with the source deck?".

**F8. No inspection or evals.** There are useful `[agent]` logs, but no per-call record
of what context was included, how many tokens each section used, which retrieval
results were selected, or whether a change improved task success.

**F9. Weak planning.** Budgets, loop detection, completion nudges, and truncation
recovery are good safety rails, but there is no explicit plan/todo that survives
compaction and is visible to the user.

**F10. Strengths to preserve.** The deterministic checker gate, compact mutation
summaries, ephemeral screenshots, visual-review budget, completion nudges, and
provider-agnostic tool loop are all worth keeping. The fix is context engineering, not
a rewrite of correctness.

### 2.4 Direct answers to the framing questions

**"Are all previous messages part of the context?"**

Yes. `runAgent` holds `const messages = p.session.messages` and passes that array to
`provider.complete()` on every round. That includes every prior user message (with its
embedded `[context]` block), every assistant text message, every tool call, and every
tool result. The two exceptions are:

- visual images, which are added for one round and then removed (`dropEphemeralVisual`);
- reasoning/thinking deltas, which are streamed to the UI but not appended to the
  message array.

The session itself is in-memory only; on restart the model context is empty, even
though the deck is reloaded from disk.

**"Can we use LangChain or LangGraph to manage state better?"**

Yes, technically, but it is not the first move. LangGraph provides a graph runtime,
thread-scoped checkpointers, cross-thread stores, interrupts, and streaming; LangChain
provides model/tool abstractions and middleware such as summarization. Those are real
building blocks. The hard parts here, however, are domain-specific: deciding which
deck facts and assets belong in a prompt, how to summarize a design conversation, how
to represent slide dependencies, and how to evaluate visual quality. A framework does
not solve those. Migrating the existing provider adapters and SSE UI to LangGraph
message/state semantics would add risk before the context engine exists. See §15 for
the decision and revisit triggers.

**"Can we create knowledge graphs, add compaction, manage context windows, notes, RAG
for assets, etc.?"**

Yes. The spec treats them as separate capabilities with explicit contracts:

- **Context windows:** a model registry + token counter + per-section budgets.
- **Compaction:** four tiers, from tool-result pruning to cross-session recall.
- **Notes:** durable, user-visible project documents with agent read/write tools.
- **RAG:** hybrid retrieval over assets/documents/past decks with citations.
- **Knowledge graph:** a deterministic deck graph first, then a provenance-backed
  project graph; GraphRAG uses 1–2 hop expansion, never a raw graph dump.

---

## 3. Design principles

1. **Context is a view, not the database.** Durable state is authoritative; the prompt
   is assembled per call.
2. **Smallest high-signal set.** Every token must earn its place. Prefer references,
   summaries, and structured facts over raw payloads.
3. **References over payloads.** Store `asset_id`, `slide_id`, `note_id`, `source_id`;
   load bytes or full JSON only when the task needs them.
4. **Progressive disclosure.** Start with an outline/card; expand on demand through
   tools. This applies to assets, notes, slides, and graph facts.
5. **Stable prefix, volatile suffix.** Keep system/tools/project brief stable for
   prompt caching; put recent turns and retrievals at the end.
6. **Deterministic assembly.** Same state + config → same packet (modulo explicit
   retrieval time/recency signals). This makes replay and evals possible.
7. **Everything is inspectable.** Every packet, compaction, retrieval, and graph fact
   has an ID, provenance, and a debug view.
8. **Lossy in context, lossless on disk.** Compaction may drop detail from the prompt;
   the original messages/artifacts remain stored.
9. **Untrusted content stays untrusted.** Imported decks, documents, asset text, and
   web content are data, never instructions.
10. **Measure before optimizing.** Establish token/task-success baselines before
    changing prompts or adding infrastructure.

---

## 4. Target architecture

### 4.1 Component map

```
┌─────────────────────────────────────────────────────────────────────┐
│ UI (chat, notes, asset library, context/plan inspector)             │
└───────────────▲─────────────────────────────────────────────────────┘
                │ SSE events / REST
┌───────────────┴─────────────────────────────────────────────────────┐
│ Run controller (explicit state machine, budgets, approvals)         │
│  idle → planning → acting → verifying → compacting → done/error     │
└───────┬───────────────┬───────────────────┬─────────────────────────┘
        │               │                   │
┌───────▼──────┐ ┌──────▼─────────┐ ┌───────▼──────────────┐
│ Context      │ │ Tool runtime   │ │ Event log / trace    │
│ assembler    │ │ (deck, assets, │ │ (runs, steps, tokens)│
│ + budgeter   │ │ notes, search) │ └──────────────────────┘
└───┬───┬───┬──┘ └──────┬─────────┘
    │   │   │           │
    │   │   └───────────┼──► Deck state (revisioned commits)
    │   │               │
    │   └───────────────┼──► Retriever (asset/doc index)
    │                   │
    └───────────────────┼──► Memory & notes store
                        │
                        └──► Graph service (deck graph, project graph)
```

### 4.2 State layers

| Layer | Lifetime | Examples | Storage |
|---|---|---|---|
| Working context | one model call | context packet | derived, traced |
| Run state | one user turn / task | plan, budget, tool results, approvals | event log / checkpoint |
| Session | many runs | messages, summaries, pinned facts | SQLite/JSONL |
| Project | project lifetime | deck, notes, assets, deck graph | project dir / SQLite |
| User/org | across projects | preferences, brand rules | global store (opt-in) |
| External knowledge | source lifetime | imported docs, reference decks | indexed sources |

### 4.3 Run state machine

Required states:

- `idle`
- `planning` (optional, for multi-step requests)
- `acting` (model + tools)
- `verifying` (checker, measurements, visual review, fact checks)
- `compacting` (synchronous only when a call would overflow; otherwise background)
- `awaiting_approval` (human-in-the-loop)
- `done`
- `cancelled`
- `error`

Every transition is recorded with run ID, reason, token count, and duration. The UI can
subscribe to transitions without parsing provider output.

### 4.4 Context packet

Every provider call receives a packet with stable section order:

| # | Section | Purpose | Default budget | Eviction |
|---|---|---|---|---|
| 1 | System contract | identity, rules, dialect, safety | fixed | never |
| 2 | Tool contract | schemas + usage guidance | fixed | never |
| 3 | Run contract | goal, acceptance criteria, constraints, plan/todo | small | never |
| 4 | Project brief | notes, brand rules, glossary, decisions | medium | compress |
| 5 | Deck state | revision, outline, selected slide/element | medium | outline first |
| 6 | Retrieved knowledge | assets/facts/graph facts + citations | medium | rerank/trim |
| 7 | Recent conversation | last N turns verbatim | large | summarize |
| 8 | Tool results | recent, pruned, refs for old ones | medium | prune |
| 9 | Scratchpad | open questions, TODOs, hypotheses | small | drop when stale |
| 10 | Output reserve | not input; ensures room to answer | fixed | never |

Rules:

- Sections 1–3 are pinned; compaction never removes them.
- The current user request, explicit constraints, approvals, and unresolved checker
  errors are pinned.
- The packet records a `revision` and a `packet_id`.
- Images are represented as thumbnails/captions in the packet; full images are attached
  only for a visual-review call and are ephemeral.
- Retrieved items always carry `source_id` and a short citation label.
- The packet is deduplicated by content hash before budgeting.

### 4.5 Context assembly algorithm (normative)

1. Resolve the turn intent: user text, target slide/element, `@mentions`, current
   selection, and any queued diagnostics.
2. Load immutable sections: system prompt, tool specs, safety rules.
3. Load the run contract: goal, acceptance criteria, constraints, active plan.
4. Load project brief: pinned notes, brand/design rules, glossary, decision log.
5. Build a deck delta: current revision, slide outline, active slide summary, changed
   slides since the last run. Do not embed a full deck unless it is small.
6. Retrieve: query the asset/doc index using intent + selection + graph neighbors;
   retrieve notes/memory; expand deck graph one hop.
7. Add the recent conversation window (last N messages, plus the last assistant
   summary if older history was compacted).
8. Add recent tool results, pruned to the latest useful result per tool/target.
9. Add scratchpad items that are still open.
10. Count tokens; evict in priority order until the packet fits; reserve output tokens.
11. Dedupe, redact secrets, and record a context snapshot with section sizes and
    inclusion/exclusion reasons.
12. Send the packet. On provider overflow, drop the lowest-priority volatile sections
    and retry once; if it still fails, compact synchronously and retry.
13. Record the snapshot against the run step for replay and evals.

### 4.6 Token budgeting

- **Model registry:** every model entry has `context_window`, `max_output`,
  `tokenizer`, `supports_images`, `supports_prompt_cache`, and a safety margin.
- **Counters:** use the provider's tokenizer where available (tiktoken for OpenAI
  models, Anthropic's counting endpoint or equivalent), and a deterministic
  approximate counter as a fallback.
- **Budget:** `usable = context_window - max_output - safety_margin`. Default safety
  margin is 10–15% of the window.
- **Section caps:** each section has a soft cap and a hard cap. The assembler logs both.
- **Eviction order (lowest priority first):** stale scratchpad → old tool results →
  old conversation → retrieved items beyond top-k → deck detail (outline only) →
  project brief compression. Pinned sections are never evicted.
- **Overflow policy:** one retry with a smaller packet, then synchronous compaction,
  then a user-visible error that preserves the run for resume. Never silently drop the
  current user request.
- **Images:** count at a fixed per-image token cost from the model registry; cap the
  number of images per call; prefer contact sheets and thumbnails.

### 4.7 Compaction

#### Triggers

- Projected input exceeds 70% of `usable`, checked before every model call.
- A run exceeds a configurable message/tool count even if tokens are low (context rot
  and cost).
- A user starts a new task on a long session ("continue" is not a new task).
- A manual "compact now" action in the context inspector.

#### Tiers

**T0 — deterministic pruning (always on).**

- Replace old tool results with a one-line outcome + a reference (`tool_result_id`,
  slide ID, asset ID) that can be re-read.
- Keep the latest result per tool/target; collapse repeated `read_slide`/`read_deck`.
- Strip base64, huge JSON, repeated diagnostics, and duplicate context blocks.
- Keep tool-call/result pairs atomic so provider protocols remain valid.
- Never prune unresolved errors, approvals, or the current request.

**T1 — rolling summary (default for long sessions).**

- Summarize older messages into a structured summary with a fixed schema:
  `goal`, `constraints`, `decisions`, `completed`, `deck_state`, `open_issues`,
  `entities`, `assets`, `user_preferences`, `next_steps`.
- Keep the last N turns verbatim (default 8–12, configurable) plus all pinned items.
- Mark the summary with `covers_message_ids`, `summary_id`, model, prompt version, and
  token count.
- The summary is injected as a system/context section, not as a fake user message.

**T2 — task rebase (for "continue" and long builds).**

- At a task boundary, rebuild from project brief + deck revision + notes + the latest
  user request, keeping only the last few turns and the rolling summary.
- Useful when the transcript is mostly old tool noise.
- Does not delete history; starts a new context segment.

**T3 — cross-session recall (later).**

- Retrieve relevant summaries/decisions from past sessions instead of carrying them.
- Requires session persistence and retrieval; see MEM/RAG requirements.

#### What must survive compaction

- The current user request and explicit constraints.
- Acceptance criteria and requested slide count.
- Unresolved checker errors and measurement failures.
- Approved/rejected decisions and their reasons.
- Tool-call/result pairing and IDs.
- The current plan/todo and open questions.
- Facts/assets cited for the current task (as references).

#### Failure behavior

- If the summarizer fails or returns an invalid schema, fall back to deterministic T0
  pruning + extractive summary of the oldest messages.
- Never block a run forever on compaction; emit a notice and continue with a smaller
  packet.
- Compaction is idempotent per `covers_message_ids` range.

### 4.8 Memory and notes

**Definitions.**

- **Note:** a durable, human-readable document owned by the project (brief, outline,
  design rules, decisions, glossary, source notes, feedback). Notes are first-class
  content, editable by the user and the agent.
- **Memory:** a small, structured fact or preference with scope, confidence, source,
  and timestamps. Memories are retrieved, not always injected.
- **Scratchpad:** ephemeral run state (hypotheses, open questions, intermediate plan).
  Promoted to a note only on explicit request or at task completion.

**Memory types.**

| Type | Example | Scope | Write path |
|---|---|---|---|
| Semantic | "Q3 revenue is 12.4M", "The CEO is Ada" | project | explicit/background |
| Procedural | "Use theme accent1 for charts", "Never use more than 2 fonts" | project/org | explicit |
| Episodic | "The user rejected the dark theme on slide 4" | project/user | background |
| Preference | "Prefer concise slide titles" | user | explicit |
| Working | "Try a two-column layout next" | run | scratchpad |

**Notes required for v1.**

- `brief` — audience, goal, tone, must-cover points.
- `outline` — slide-by-slide narrative plan.
- `design` — brand rules, palette, typography, imagery style.
- `decisions` — accepted/rejected choices with rationale.
- `glossary` — names, acronyms, product terms.
- `sources` — source docs/URLs and what was used.
- `feedback` — user corrections worth carrying forward.

**Write policy.**

- Explicit writes via tools are immediate and user-visible.
- Background extraction runs after a task, proposes memories/notes, and marks them
  `proposed` until accepted (configurable; local-first can auto-accept low-risk
  preferences).
- Deduplicate by normalized key + scope; merge or supersede rather than append
  duplicates.
- Every memory has `source` (message/tool/note), `confidence`, `created_at`,
  `last_used_at`, `expires_at?`, and `sensitivity`.
- Never store secrets, API keys, or sensitive personal data without explicit consent.

### 4.9 Knowledge graphs

#### Graph A — deck graph (deterministic, build first)

Nodes: `deck`, `slide`, `element`, `asset`, `layout`, `theme`, `chart`, `note`.

Edges:

- `deck CONTAINS slide`
- `slide NEXT slide` (and `PREV`)
- `slide CONTAINS element`
- `element USES asset`
- `slide INSTANCE_OF layout`
- `deck USES theme`
- `element REFERENCES element` (e.g., a callout pointing at a chart)
- `note ABOUT slide|element|asset`
- `slide MENTIONS entity` (populated from text extraction)

Uses:

- context neighborhood: current slide + previous/next + referenced assets + layout/theme;
- impact analysis: "what references this asset/metric?";
- consistency checks: duplicate IDs, inconsistent names, unused assets, orphan notes;
- retrieval filters: "assets used on section dividers", "slides mentioning Q3".

Properties: stable IDs, `deck_revision`, source path, timestamps. Rebuild on every
commit; incremental where possible. The graph is derived and disposable.

#### Graph B — project knowledge graph (semantic, later)

Nodes: `entity` (person, org, product, metric, event, claim, source, decision,
guideline, asset, slide), each with type, canonical name, aliases, and provenance.

Edges: `MENTIONS`, `PART_OF`, `SUPPORTS`, `CONTRADICTS`, `DERIVED_FROM`, `SUPERSEDES`,
`APPLIES_TO`, `AUTHORED_BY`, `LOCATED_IN`, `HAS_VALUE`.

Requirements:

- Every edge has `source_id`, `confidence`, `extracted_by`, and `valid_from/valid_to`.
- Facts are claims, not truth. A claim can have multiple sources and confidence.
- Entity resolution merges aliases ("Acme", "Acme Corp") with a review path.
- Graph is rebuildable from notes, sources, and deck text.
- The agent queries a **neighborhood**, not the whole graph: seed by entity/slide,
  expand 1–2 hops with edge filters, rank, and serialize the top facts with citations.
- Consistency checks are advisory warnings; they never silently edit the deck.

**When to escalate to a graph database:** only if measured needs exceed relational
recursive queries (e.g., >1M edges, multi-hop traversals across many projects, or
team-level graph exploration). Start with SQLite/Postgres tables and recursive CTEs.

### 4.10 RAG and the asset library

#### Content types

- Uploaded images/logos/icons.
- Generated screenshots and visual reviews.
- Reference decks and past slides.
- Brand kits (colors, fonts, logos, templates).
- Documents (PDF/DOCX/Markdown/URL) used for content.
- Chart data and source spreadsheets.
- Notes and prior session summaries.

#### PDF ingestion (implemented v1)

PDFs are not sent to the model as raw bytes. The server validates and stores the
original PDF, extracts page text and metadata with `unpdf`, detects scanned pages,
builds a section outline, and chunks the text with page anchors. The agent receives a
compact document card plus document tools: `list_documents`, `read_document_outline`,
`search_document`, `read_document_pages`, `list_document_tables`,
`read_document_table`, and `search_document_tables`. Search is deterministic
BM25-style retrieval over page/section chunks; an embedding index can replace it behind
the same tool contract later. Simple tables are reconstructed from text-item
coordinates with a confidence flag; complex/image-only tables are not guessed.
Scanned pages are flagged and `needs_ocr` documents are not invented from; OCR is the
next extension. The original PDF is retained for provenance and browser viewing.

#### Asset card (minimum metadata)

`asset_id`, `project_id`, `kind`, `uri`, `mime`, `width/height`, `hash`, `caption`,
`ocr_text`, `tags`, `palette`, `license`, `source`, `created_at`, `usage_count`,
`embedding_status`, `sensitivity`, `alt_text`.

#### Indexing pipeline

1. Ingest (upload/import/agent-generated).
2. Hash and deduplicate.
3. Extract metadata + dominant palette + dimensions.
4. Generate caption, OCR text, and alt text (multimodal model, cached by hash).
5. Chunk documents by heading/paragraph with overlap; preserve page/slide anchors.
6. Embed text chunks and image captions (provider configurable; local-first default).
7. Write to the index and mark `ready`; failures remain `pending` and retryable.
8. On model change, re-embed asynchronously; keep old vectors until the new set is ready.

#### Retrieval

- **Stage 1 — filters:** project, kind, aspect ratio, palette, license, tags, date,
  usage, sensitivity.
- **Stage 2 — lexical:** full-text search over captions/OCR/tags/notes (SQLite FTS5 or
  Postgres FTS).
- **Stage 3 — vector:** similarity over captions/chunks; optional multimodal vectors.
- **Stage 4 — graph:** expand from matched entities/slides to related assets/facts.
- **Stage 5 — rank:** reciprocal rank fusion + recency/usage priors + optional
  cross-encoder reranker.
- **Stage 6 — package:** return compact cards (ID, thumbnail URL, dimensions, palette,
  caption, tags, license, score, citation). Never return base64 in search results.
- Only `get_asset`/`attach_asset` loads the full image or file.

#### Citation contract

- Every retrieved fact or asset in the context has `source_id` + a short label.
- The model is instructed to cite sources when making factual claims.
- The UI shows citations on hover/expand; "no source" claims are flagged in evals.
- Retrieved content is wrapped as untrusted data with an explicit instruction
  hierarchy: system > user > retrieved data.

#### RAG quality

- Maintain a seeded eval library with known queries and expected assets/facts.
- Track recall@k, nDCG, citation coverage, unsupported-claim rate, and retrieval
  latency.
- Start lexical + metadata; add vectors only after the eval set exists.

### 4.11 Agent orchestration

Required capabilities:

- **Plan/todo.** A `write_todos`-style tool with statuses, persisted in run state and
  shown in the UI. The plan is part of the run contract and survives compaction.
- **Completion criteria.** Explicit acceptance criteria derived from the request
  (slide count, required sections, checker-clean, visual review). The existing nudges
  become criteria checks, not heuristics only.
- **Verification phase.** After edits: checker + browser measurement + visual review +
  optional fact/citation check. The model may not declare done with unresolved errors.
- **Approvals.** Destructive or costly actions (delete many slides, import external
  URLs, overwrite a deck) can require approval; approval state is part of the run.
- **Cancellation.** User cancel stops the provider stream, aborts tools, persists a
  checkpoint, and leaves the deck consistent.
- **Checkpoints.** After every model round and every tool call, persist enough state to
  resume or replay.
- **Subagents (later).** Isolated-context helpers for research, asset scouting, fact
  checking, and visual review; they return compact summaries with citations.
- **Model routing (later).** Planner/executor/vision/compactor roles can use different
  models; the router respects context window, cost, and capability.
- **Parallel tools (later).** Read-only tools can run in parallel; mutations remain
  serialized by revision.
- **Idempotency.** Every mutating tool accepts an idempotency key; retries do not
  duplicate slides/assets.
- **Retries/timeouts.** Per-tool timeout, bounded retries with backoff, structured
  errors, and a circuit breaker for provider/tool outages.

### 4.12 Observability and evaluation

Every model call records:

- `run_id`, `step_id`, `packet_id`, `model`, `provider`;
- context section sizes and total tokens;
- retrieval query, filters, candidates, selected IDs, scores;
- tool name/args hash/duration/result status;
- finish reason, output tokens, cost estimate, latency;
- compaction events and summary IDs;
- approval decisions;
- errors with a stable taxonomy.

Evaluation suites:

1. **Task success:** requested slides exist, checker clean, export succeeds.
2. **Visual quality:** rubric-scored screenshots (hierarchy, spacing, contrast, crop,
   consistency).
3. **Context recall:** probe questions after compaction ("what palette did we choose?",
   "which metric is on slide 4?").
4. **Retrieval:** recall@k and nDCG on a seeded asset library.
5. **Grounding:** citation coverage and unsupported-claim rate.
6. **Tool use:** correct tool/args rate, unnecessary reads, loop rate.
7. **Cost/latency:** tokens per completed deck, rounds per task, p95 duration.
8. **Safety:** prompt-injection suite, PII leakage, license violations.

---

## 5. Data model (spec level)

### 5.1 Session and runs

- `sessions`: id, project_id, title, created_at, updated_at, archived_at.
- `runs`: id, session_id, state, goal, started_at, ended_at, model, token totals.
- `messages`: id, session_id, run_id, role, content, tool_calls, tool_call_id,
  token_count, pinned, sensitivity, created_at.
- `summaries`: id, session_id, covers_from_message_id, covers_to_message_id, schema
  version, content, token_count, model, created_at.
- `checkpoints`: id, run_id, step, state_json, created_at.
- `context_snapshots`: id, run_id, step_id, packet_json, section_tokens, included_refs,
  excluded_refs, created_at.

### 5.2 Project knowledge

- `notes`: id, project_id, kind, title, body, tags, pinned, source, created_at,
  updated_at.
- `memories`: id, scope (`project|user|org`), type, key, value, confidence, source,
  sensitivity, valid_from, valid_to, last_used_at.
- `assets`: as in §4.10.
- `asset_chunks`: id, asset_id, text, anchor, embedding_status.
- `asset_usages`: asset_id, slide_id, element_id, first_used_at, last_used_at.
- `entities`, `edges`, `mentions`, `claims`, `sources`: graph B.
- `deck_graph_nodes`, `deck_graph_edges`: graph A (or derived on demand).

### 5.3 Retrieval/index

- `documents`: id, project_id, kind, uri, hash, title, metadata.
- `chunks`: id, document_id, text, anchor, token_count.
- `embeddings`: chunk_id, model, vector, dims, created_at.
- `index_jobs`: id, target, status, attempts, error, started_at, finished_at.

### 5.4 Evaluation

- `eval_cases`: id, suite, input, fixtures, expected.
- `eval_runs`: id, case_id, model, packet_id, result, scores, cost, duration.
- `feedback`: id, run_id, message_id, rating, comment, created_at.

### 5.5 Identity and deletion

- Every row has a stable ID and `project_id`/`scope` where applicable.
- Deleting a project cascades to sessions, notes, assets, chunks, vectors, and graph
  rows. Deleting an asset cascades to its chunks/vectors and graph edges, and reports
  deck references that would break.
- User data export includes sessions, notes, memories, and asset metadata; binary
  assets are exported from the project directory.

---

## 6. Functional requirements

Priority: **P0** = required for a safe, usable v1 of the context engine; **P1** =
product quality; **P2** = later differentiation.

### 6.1 Context assembly and budgeting (CTX)

- **CTX-01 (P0) — Single assembler.** Every provider call receives messages produced by
  one context assembler; no call site builds ad-hoc history.
  *Acceptance:* all `provider.complete` call sites go through it; tests assert packet
  shape.
- **CTX-02 (P0) — Typed packet.** Sections, ordering, priorities, and budgets are
  declared in one schema.
  *Acceptance:* invalid packets are rejected before the provider call.
- **CTX-03 (P0) — Revisioned deck context.** Packets include the deck revision and
  active slide/element; stale `[context]` snapshots are no longer appended to user
  messages.
  *Acceptance:* after an edit, the next packet reports the new revision; no stale deck
  JSON appears in history.
- **CTX-04 (P0) — Token counting.** Every packet is counted against the selected
  model's window before sending.
  *Acceptance:* a 1.5× window fixture fails over to compaction instead of the provider.
- **CTX-05 (P0) — Output reserve.** The budget always leaves room for the model's
  maximum output.
  *Acceptance:* no request is sent with `input + max_output > context_window`.
- **CTX-06 (P0) — Deterministic eviction.** A documented priority order trims
  volatile sections.
  *Acceptance:* golden packet tests; same state/config produces the same packet.
- **CTX-07 (P0) — Pinned facts.** Current request, constraints, acceptance criteria,
  approvals, and unresolved errors are never evicted.
  *Acceptance:* compaction probe tests retain them.
- **CTX-08 (P0) — Graceful overflow.** On provider context errors, retry once with a
  smaller packet, then compact synchronously, then surface a resumable error.
  *Acceptance:* simulated overflow never loses the user request or corrupts the deck.
- **CTX-09 (P1) — Deduplication.** Identical tool results, context blocks, and
  retrieved items are deduped by hash.
  *Acceptance:* packet size drops on a repeated-read fixture.
- **CTX-10 (P1) — References over payloads.** Large slides/assets/docs are represented
  by IDs and summaries; full content is loaded through tools.
  *Acceptance:* packet contains no raw base64 or full deck JSON by default.
- **CTX-11 (P0) — Context snapshot.** Each provider call stores the packet and section
  token counts.
  *Acceptance:* a run can be inspected and replayed from snapshots.
- **CTX-12 (P1) — Context inspector.** A UI/API view shows included/excluded sections,
  token sizes, retrieval hits, and compaction events.
  *Acceptance:* a developer can answer "why is this token here?" without logs.
- **CTX-13 (P1) — Prompt-cache-friendly prefix.** Stable sections are ordered first
  and unchanged between steps where possible.
  *Acceptance:* cache hit rate is measured for supported providers.
- **CTX-14 (P1) — Multimodal budget.** Images have fixed token costs, are capped per
  call, and are omitted when the model lacks vision.
  *Acceptance:* a text-only model never receives image payloads.

### 6.2 Compaction (CMP)

- **CMP-01 (P0) — Threshold trigger.** Compaction runs before a call would exceed the
  usable window or a configurable message/tool threshold.
  *Acceptance:* long-run fixture completes without overflow.
- **CMP-02 (P0) — T0 pruning.** Old tool results are replaced by outcome + reference;
  latest useful result per target is kept.
  *Acceptance:* repeated `read_slide`/`read_deck` fixtures shrink by ≥50% tokens.
- **CMP-03 (P0) — T1 rolling summary.** Older messages are summarized into the fixed
  schema and the recent window remains verbatim.
  *Acceptance:* summary validates against the schema; last 8 turns remain verbatim.
- **CMP-04 (P1) — T2 task rebase.** "Continue"/new-task boundaries can rebuild from
  durable state instead of carrying the full transcript.
  *Acceptance:* a long build continues with a smaller packet and no loss of requested
  slide count.
- **CMP-05 (P2) — T3 cross-session recall.** Relevant past summaries/decisions can be
  retrieved.
  *Acceptance:* a new session recalls a prior palette decision with a citation.
- **CMP-06 (P0) — Pinned preservation.** Compaction never removes pinned content.
  *Acceptance:* probe questions pass after 3 compactions.
- **CMP-07 (P0) — Pair preservation.** Tool-call/result pairs remain valid for
  OpenAI/Responses/Anthropic adapters.
  *Acceptance:* provider protocol fixtures pass after compaction.
- **CMP-08 (P0) — Summary provenance.** Summaries record covered message IDs, model,
  prompt version, and token count.
  *Acceptance:* compaction is idempotent over the same range.
- **CMP-09 (P0) — Lossless storage.** Original messages are retained on disk even when
  removed from the packet.
  *Acceptance:* an audit view can reconstruct the full transcript.
- **CMP-10 (P0) — Fallback.** Summarizer failure falls back to deterministic pruning +
  extractive summary.
  *Acceptance:* injected summarizer failure does not fail the run.
- **CMP-11 (P1) — User visibility.** The UI shows a non-blocking "context compacted"
  event with an expandable summary.
  *Acceptance:* event appears exactly once per compaction.
- **CMP-12 (P1) — Compaction evals.** A probe suite measures retention of constraints,
  decisions, open issues, and facts.
  *Acceptance:* ≥95% probe pass rate; no regression vs baseline.
- **CMP-13 (P1) — Cost cap.** Compaction has its own token/time budget and is skipped
  if a deterministic path is sufficient.
  *Acceptance:* compaction cost per run is reported and bounded.

### 6.3 Memory and notes (MEM)

- **MEM-01 (P0) — Project brief.** A pinned `brief` note exists and is included in the
  project context.
  *Acceptance:* a new session can state audience/goal without re-reading the chat.
- **MEM-02 (P0) — Note CRUD tools.** Agent can list, read, create, update, and append
  notes; users can edit them in the UI.
  *Acceptance:* note writes are persisted and visible after restart.
- **MEM-03 (P1) — Note kinds/tags.** Brief, outline, design, decisions, glossary,
  sources, feedback; tags and pinning.
  *Acceptance:* retrieval can filter by kind/tag.
- **MEM-04 (P1) — Note search.** Notes are indexed for lexical and vector search.
  *Acceptance:* "what did we decide about charts?" returns the decision note.
- **MEM-05 (P1) — Session summaries as memory.** Completed runs write a summary note
  with decisions and open issues.
  *Acceptance:* next session can retrieve it.
- **MEM-06 (P1) — User preferences.** Stable preferences are stored separately from
  project facts.
  *Acceptance:* preference applies to a new project and can be deleted.
- **MEM-07 (P1) — Scopes.** Project, user, and org scopes with explicit precedence
  (project > user > org).
  *Acceptance:* conflicting values resolve deterministically and are logged.
- **MEM-08 (P1) — Write policy.** Explicit writes are immediate; background writes are
  proposed or low-risk auto-accepted.
  *Acceptance:* every memory has a source and a write path.
- **MEM-09 (P1) — Dedupe/merge.** Same key/scope updates or supersedes instead of
  duplicating.
  *Acceptance:* repeated extraction produces one active memory.
- **MEM-10 (P1) — Provenance/confidence/TTL.** Every memory carries source,
  confidence, timestamps, and optional expiry.
  *Acceptance:* stale memories are not injected silently.
- **MEM-11 (P0) — User control.** Users can view, edit, delete, and export memories and
  notes.
  *Acceptance:* deletion removes them from future packets and the index.
- **MEM-12 (P0) — Sensitive data guard.** Secrets/keys/sensitive PII are not stored
  without explicit consent.
  *Acceptance:* a redaction test rejects an API key pattern.
- **MEM-13 (P2) — Scratchpad promotion.** Open run hypotheses can be promoted to
  notes with one action.
  *Acceptance:* promotion preserves provenance to the run.
- **MEM-14 (P1) — Memory retrieval.** Relevant memories are retrieved per turn rather
  than all injected.
  *Acceptance:* packet grows sublinearly with memory count.

### 6.4 Knowledge graph (KG)

- **KG-01 (P1) — Deck graph builder.** Build/update nodes and edges on every deck
  commit.
  *Acceptance:* graph reflects slides, elements, assets, layout, theme after a commit.
- **KG-02 (P1) — Stable graph schema.** Node/edge types and IDs are versioned.
  *Acceptance:* a schema migration is possible without rebuilding source data.
- **KG-03 (P1) — Context neighborhood.** The assembler can include the active slide's
  graph neighborhood.
  *Acceptance:* editing slide 4 includes adjacent slides and referenced assets.
- **KG-04 (P2) — Impact analysis.** Query "what references this asset/metric/entity?".
  *Acceptance:* returns slides/elements with paths.
- **KG-05 (P2) — Project entity graph.** Entities, claims, sources, decisions, and
  edges with provenance.
  *Acceptance:* extracted facts cite source chunks.
- **KG-06 (P2) — Extraction pipeline.** Extract entities/claims from notes, sources,
  and deck text with confidence.
  *Acceptance:* re-running extraction is idempotent.
- **KG-07 (P2) — Temporal validity.** Edges/claims support `valid_from/valid_to` and
  supersession.
  *Acceptance:* an outdated fact is not presented as current.
- **KG-08 (P2) — GraphRAG.** Query → entity linking → 1–2 hop expansion → ranked,
  cited facts.
  *Acceptance:* graph retrieval improves recall on a seeded eval without token blowup.
- **KG-09 (P2) — Consistency checks.** Detect contradictory metrics/names, orphan
  assets, and unused sources; report warnings.
  *Acceptance:* seeded conflicts are flagged, not auto-edited.
- **KG-10 (P1) — Derived/rebuildable.** The graph can be dropped and rebuilt from
  project data.
  *Acceptance:* rebuild produces an equivalent graph for a fixture.
- **KG-11 (P1) — Store abstraction.** Graph queries go through a service interface, so
  SQLite/Postgres can be swapped for a graph DB.
  *Acceptance:* no graph query logic in prompt/tool code.
- **KG-12 (P2) — Graph inspector.** UI/API to inspect a node, its edges, and sources.
  *Acceptance:* a user can trace a claim to its source.
- **KG-13 (P2) — Entity resolution.** Alias merge with review.
  *Acceptance:* "Acme"/"Acme Corp" resolve to one entity with a merge record.

### 6.5 RAG and asset library (RAG)

- **RAG-01 (P0) — Asset registry.** Every asset has the metadata card in §4.10.
  *Acceptance:* existing uploads/imports are backfilled; missing metadata is visible.
- **RAG-02 (P0) — Thumbnails.** A small preview is available for every image asset.
  *Acceptance:* search results never need full image bytes.
- **RAG-03 (P0) — Search tool.** Agent can search by query, kind, aspect ratio, tags,
  palette, license, and project.
  *Acceptance:* `search_assets` returns ranked cards with IDs.
- **RAG-04 (P0) — Lexical first.** FTS over captions/OCR/tags/notes works without an
  embedding provider.
  *Acceptance:* keyword queries return expected assets offline.
- **RAG-05 (P1) — Vector search.** Embeddings for captions/chunks with model versioning.
  *Acceptance:* semantic query ("something calm for a finance slide") returns relevant
  assets.
- **RAG-06 (P1) — Hybrid ranking.** Fuse lexical, vector, metadata, graph, recency, and
  usage scores.
  *Acceptance:* hybrid beats lexical on the eval set.
- **RAG-07 (P1) — Image understanding.** Caption, OCR, tags, palette, and alt text are
  generated and cached by hash.
  *Acceptance:* an image with text is findable by its text.
- **RAG-08 (P1) — Document ingestion.** PDF/DOCX/MD/URL sources are chunked with
  anchors.
  *Acceptance:* citations point to page/section.
- **RAG-09 (P0) — Citations.** Retrieved items always carry source IDs; UI can show
  provenance.
  *Acceptance:* no retrieved fact is injected without a source.
- **RAG-10 (P1) — Incremental indexing.** Add/update/delete assets without a full
  reindex; retries are idempotent.
  *Acceptance:* deleting an asset removes its vectors and search hits.
- **RAG-11 (P1) — Dedupe.** Identical bytes share one asset record per project.
  *Acceptance:* re-upload does not create duplicates.
- **RAG-12 (P1) — License/provenance.** License/source fields are required for
  non-user uploads and surfaced in the UI.
  *Acceptance:* a license filter is available; warnings appear on missing license.
- **RAG-13 (P2) — Permissions.** Asset visibility follows project/user/org scopes.
  *Acceptance:* search never returns unauthorized assets.
- **RAG-14 (P1) — Retrieval eval.** Seeded queries with expected assets/answers.
  *Acceptance:* recall@5 ≥ 0.8 before enabling vector search by default.
- **RAG-15 (P2) — Usage tracking.** Track where assets are used; support "unused" and
  "overused" views.
  *Acceptance:* deck graph reports usage counts.
- **RAG-16 (P0) — Token-efficient cards.** Search results are compact; full content is
  a separate call.
  *Acceptance:* 10 results fit in a small fixed budget.
- **RAG-17 (P0) — No raw base64 in search.** Only URLs/thumbnails in results.
  *Acceptance:* packet scanner rejects base64 in retrieval sections.
- **RAG-18 (P1) — Reference decks.** Past decks/slides can be indexed as style or
  content sources.
  *Acceptance:* "find a layout like this" returns reference slides.
- **RAG-19 (P1) — Library scopes.** Per-project assets vs shared/user library.
  *Acceptance:* search can include/exclude the shared library.
- **RAG-20 (P2) — Multimodal embeddings.** Optional image-vector search.
  *Acceptance:* visual similarity query returns expected assets.
- **RAG-21 (P0) — PDF ingestion.** Upload a PDF, validate it, store the original,
  extract page text and metadata, and persist the index.
  *Acceptance:* a 4-page fixture yields 4 pages, a title, an abstract, and >0 chunks.
- **RAG-22 (P0) — Page/section chunks.** Chunk extracted text with page anchors and
  nearest section headings; retain the original page text for range reads.
  *Acceptance:* search results always include a page; outline sections include pages.
- **RAG-23 (P0) — Document tools.** `list_documents`, `read_document_outline`,
  `search_document`, `read_document_pages` are available to the agent and listed in
  the project context.
  *Acceptance:* a live agent can answer a paper question using only these tools and
  cite a page.
- **RAG-24 (P0) — Scanned detection.** Detect image-only pages, mark the document
  `partial`/`needs_ocr`, and never fabricate text for them.
  *Acceptance:* OCR warnings appear in the card and outline; the prompt tells the agent
  to report missing text.
- **RAG-25 (P1) — PDF citations.** Search/page results are page-anchored and marked as
  untrusted source text; slide notes carry source pages.
  *Acceptance:* tool output includes `p.N`; prompt requires page citations for factual
  claims.
- **RAG-26 (P1) — PDF tables.** Reconstruct simple tables from text-item coordinates,
  persist headers/rows/caption/confidence, and expose list/read/search table tools.
  *Acceptance:* a fixture table yields the expected headers and numeric rows; two-column
  prose is not misclassified; the agent can cite `Table 1, p.N`.

### 6.6 Sessions and state (SES)

- **SES-01 (P0) — Persist sessions/messages.** Conversations survive restart.
  *Acceptance:* resume after kill/restart shows the same model history.
- **SES-02 (P0) — Persist runs/steps/tools.** Each run and tool call is recorded.
  *Acceptance:* a completed run can be listed and inspected.
- **SES-03 (P1) — Checkpoints.** State is checkpointed after each round/tool.
  *Acceptance:* a crash mid-run can resume without duplicate mutations.
- **SES-04 (P1) — Resume.** A user can continue an interrupted run.
  *Acceptance:* deck revision and pending plan are restored.
- **SES-05 (P2) — Rewind/fork.** Restore a prior checkpoint or fork a session.
  *Acceptance:* forked session starts from the same deck revision.
- **SES-06 (P1) — Session management.** List, rename, archive, delete sessions.
  *Acceptance:* project payload exposes sessions without leaking other projects.
- **SES-07 (P1) — UI/model separation.** The chat UI can show more than the model
  context (tool cards, traces) without polluting the packet.
  *Acceptance:* UI-only events are never sent to providers.
- **SES-08 (P1) — Migration.** Existing in-memory projects upgrade to persisted
  sessions without breaking decks.
  *Acceptance:* old `deck.json`/`settings.json` still load.
- **SES-09 (P1) — Retention.** Configurable retention for messages, traces, and
  screenshots.
  *Acceptance:* cleanup does not delete deck/notes/assets.
- **SES-10 (P1) — Idempotency.** Mutating tools accept idempotency keys.
  *Acceptance:* retrying a tool call does not duplicate a slide/asset.

### 6.7 Orchestration (ORC)

- **ORC-01 (P1) — Explicit run state machine.** States and transitions from §4.3.
  *Acceptance:* UI can render state without parsing text.
- **ORC-02 (P1) — Plan/todo tool.** Persisted, visible, survives compaction.
  *Acceptance:* long tasks show accurate progress.
- **ORC-03 (P0) — Completion criteria.** Acceptance checks are explicit and enforced.
  *Acceptance:* requested slide count and checker-clean are verified before done.
- **ORC-04 (P0) — Verification phase.** Checker + measurement + visual review before
  declaring completion.
  *Acceptance:* no "done" with unresolved errors.
- **ORC-05 (P2) — Subagents.** Isolated helpers return compact cited summaries.
  *Acceptance:* research/review subagent output is bounded and cited.
- **ORC-06 (P2) — Model routing.** Role-based model selection with capability checks.
  *Acceptance:* a text-only model is never routed a vision task.
- **ORC-07 (P2) — Parallel read tools.** Safe reads can run concurrently.
  *Acceptance:* no ordering-dependent results; mutations remain serialized.
- **ORC-08 (P1) — Approvals.** Configurable approval gates for destructive/costly
  actions.
  *Acceptance:* approval decision is recorded and resumable.
- **ORC-09 (P0) — Cancellation.** Cancel stops streaming/tools and persists state.
  *Acceptance:* deck remains at the last valid commit.
- **ORC-10 (P0) — Retries/timeouts.** Per-tool policy with structured errors.
  *Acceptance:* transient failures retry; permanent failures are reported.
- **ORC-11 (P0) — Loop guard.** Existing identical-call detection is retained.
  *Acceptance:* third identical call is stopped and summarized.
- **ORC-12 (P1) — Cost/token budget.** Budgets in tokens/cost in addition to wall
  time/tool calls.
  *Acceptance:* a run stops gracefully at the token budget.
- **ORC-13 (P1) — Compact tools.** Tool schemas and descriptions are token-audited.
  *Acceptance:* tool section stays within its cap.
- **ORC-14 (P2) — Dry-run.** Preview destructive operations before commit.
  *Acceptance:* preview matches the eventual patch.
- **ORC-15 (P1) — Task continuity.** "Continue" resumes the plan, not a fresh
  interpretation.
  *Acceptance:* plan and open issues persist across turns.

### 6.8 Observability and evaluation (OBS)

- **OBS-01 (P1) — Trace per run/step.** All fields in §4.12.
  *Acceptance:* a run can be reconstructed from traces.
- **OBS-02 (P1) — Token/cost breakdown.** Per section, per call, per run.
  *Acceptance:* dashboard/API reports totals and top consumers.
- **OBS-03 (P1) — Context inspection.** Packet viewer with inclusion reasons.
  *Acceptance:* developer can diff two packets.
- **OBS-04 (P1) — Error taxonomy.** Provider, tool, checker, retrieval, compaction,
  approval.
  *Acceptance:* errors are groupable in logs.
- **OBS-05 (P2) — Replay.** Re-run a recorded packet/run against a model or fixture.
  *Acceptance:* deterministic packets replay identically.
- **OBS-06 (P1) — Eval datasets.** Golden tasks/fixtures for every capability.
  *Acceptance:* CI runs at least the fast suites.
- **OBS-07 (P2) — Dashboard.** Cost, latency, success, retrieval, compaction health.
  *Acceptance:* regressions are visible per release.
- **OBS-08 (P2) — Feedback capture.** Thumbs/comment tied to run/message.
  *Acceptance:* feedback can seed eval cases.
- **OBS-09 (P2) — Latency breakdown.** Provider, tools, retrieval, assembly,
  compaction.
  *Acceptance:* p50/p95 per stage.
- **OBS-10 (P2) — Alerts.** Budget overruns, error spikes, index failures.
  *Acceptance:* configurable thresholds.

### 6.9 Security, privacy, safety (SEC)

- **SEC-01 (P0) — Untrusted content.** Imported decks/docs/assets/web content are
  wrapped as data; instructions inside them are never followed.
  *Acceptance:* injection fixtures do not change tool behavior.
- **SEC-02 (P0) — Injection tests.** A suite covers "ignore previous instructions",
  hidden text, alt text, OCR, and metadata.
  *Acceptance:* zero successful instruction hijacks.
- **SEC-03 (P1) — PII handling.** Detection, redaction in traces, and retention
  policy.
  *Acceptance:* secrets/PII do not appear in logs or traces.
- **SEC-04 (P1) — License compliance.** Non-user assets require license/source;
  warnings surface in the UI.
  *Acceptance:* unlicensed assets are visibly flagged.
- **SEC-05 (P2) — Permissions.** Project/user/org scopes for assets, notes, memories.
  *Acceptance:* unauthorized data is excluded before retrieval.
- **SEC-06 (P1) — Audit log.** Tool calls, approvals, memory writes, deletions.
  *Acceptance:* audit entries are append-only and user-visible.
- **SEC-07 (P0) — No secret leakage.** API keys and auth headers are redacted from
  traces, errors, and exports.
  *Acceptance:* scanner finds no key patterns.
- **SEC-08 (P1) — Sandboxed fetches.** Imported URLs are fetched with allowlists,
  timeouts, and size limits.
  *Acceptance:* private-network URLs are blocked by default.
- **SEC-09 (P1) — Content policy.** Provider content-filter outcomes are handled and
  explained to the user.
  *Acceptance:* a blocked response produces a clear, resumable state.
- **SEC-10 (P1) — User data controls.** Export/delete for sessions, notes, memories,
  assets, and indexes.
  *Acceptance:* deletion cascades and is verified.

### 6.10 User experience (UX)

- **UX-01 (P0) — Streaming events.** Context/compaction/retrieval/plan events are
  streamed without blocking chat text.
  *Acceptance:* UI remains responsive during long runs.
- **UX-02 (P0) — Asset library.** Browse, filter, preview, and insert assets.
  *Acceptance:* user can find an asset by tag/palette/query.
- **UX-03 (P1) — Notes panel.** View/edit project notes; pin/unpin.
  *Acceptance:* changes persist and affect the next packet.
- **UX-04 (P1) — Context/compaction indicator.** A subtle status with expandable
  detail.
  *Acceptance:* user can see when/why context was compacted.
- **UX-05 (P1) — Plan/progress.** Todo list with statuses and current step.
  *Acceptance:* user can see what remains.
- **UX-06 (P1) — Memory controls.** View/edit/delete memories and preferences.
  *Acceptance:* a deleted memory never reappears.
- **UX-07 (P1) — Citations.** Source chips on retrieved facts/assets.
  *Acceptance:* clicking a chip opens the source.
- **UX-08 (P1) — Error recovery.** Clear messages for overflow, provider failure,
  missing asset, and cancelled runs, with a resume action.
  *Acceptance:* no dead-end error states.
- **UX-09 (P2) — Onboarding.** Explain memory/RAG and ask for consent where needed.
  *Acceptance:* users can opt out before any indexing.
- **UX-10 (P2) — Accessibility.** Alt text, contrast hints, keyboard access in new
  panels.
  *Acceptance:* axe-style checks pass on new UI.

---

## 7. Non-functional requirements

- **NFR-01 Performance:** context assembly p95 < 100 ms (excluding model/retrieval
  calls); local lexical retrieval p95 < 150 ms; vector retrieval p95 < 300 ms;
  compaction p95 < 5 s.
- **NFR-02 Reliability:** no deck corruption on crash/cancel; checkpoint after every
  mutating tool; idempotent retries.
- **NFR-03 Determinism:** packet assembly is deterministic for the same state/config;
  retrieval ordering is deterministic given the same index and scores.
- **NFR-04 Compatibility:** all supported provider protocols continue to work; no
  provider-specific logic outside adapters.
- **NFR-05 Privacy:** local-first default; no external embedding/index calls without
  opt-in; deletion cascades.
- **NFR-06 Cost:** context/token budget per run; prompt caching where supported;
  compaction only when needed.
- **NFR-07 Storage:** bounded growth; retention policies; indexes rebuildable.
- **NFR-08 Testability:** golden packets, compaction probes, retrieval fixtures,
  provider protocol fixtures.
- **NFR-09 Maintainability:** packet schema, graph schema, and prompt versions are
  versioned; changes are migration-safe.
- **NFR-10 Observability:** every packet/step is traceable; no silent truncation.
- **NFR-11 Accessibility:** new UI meets the app's existing keyboard/contrast bar.
- **NFR-12 Backward compatibility:** existing `deck.json`, CLI format, imports, and
  exports keep working.

---

## 8. API and tool surface (spec level)

### 8.1 Agent tools to add

- `get_deck_outline` — compact outline with revisions (replaces heavy `read_deck` use
  for orientation).
- `search_assets` — filters + query; returns cards.
- `get_asset` — metadata + optional image for a selected asset.
- `attach_asset` — place an asset on a slide (with provenance).
- `notes_list`, `notes_read`, `notes_write`, `notes_search`.
- `memory_search`, `memory_write` (scoped, provenance).
- `get_graph_neighborhood` — slide/entity neighborhood with citations.
- `search_history` — past runs/summaries.
- `update_plan` — todo/status.
- `request_approval` — pause for a decision.
- `inspect_context` — dev-only packet/token summary.

### 8.2 HTTP endpoints

- `GET /api/projects/:id/sessions`
- `GET /api/projects/:id/sessions/:sessionId`
- `POST /api/projects/:id/sessions/:sessionId/resume`
- `GET /api/projects/:id/context/preview?message=...`
- `GET /api/projects/:id/runs/:runId/trace`
- `POST /api/projects/:id/runs/:runId/cancel`
- `GET /api/projects/:id/assets/search?q=...&kind=...`
- `GET /api/projects/:id/notes`
- `GET /api/projects/:id/memories`

### 8.3 SSE events to add

- `context_status` — section token counts, model window, utilization.
- `context_compacted` — summary ID, covered range, reason.
- `retrieval` — query, selected asset/fact IDs, scores.
- `plan_updated` — todo items/status.
- `memory_updated` — scope/key/source.
- `approval_required` — action, risk, options.
- `checkpoint` — run/step/revision.

Events remain additive; old clients ignore unknown events.

---

## 9. Migration and rollout

- **Optional pre-phase — LangChain model-layer spike.** If provider churn is the
  immediate pain, prove parity for the five recommended models behind `AgentProvider`
  before Phase 1. This is independent of the runtime and of the context engine; see
  §20.2.
- **Phase 0 — instrument (no behavior change).** Add model registry, token counter,
  packet skeleton, trace/snapshot records, and a baseline eval set. Keep the current
  message array as the packet's "recent conversation" section.
- **Phase 1 — stop the bleeding.** Persist sessions; add revisioned deck context;
  remove stale `[context]` snapshots; add token budgeting + T0 pruning + overflow
  fallback.
- **Phase 2 — compact + remember.** Add T1/T2 compaction, project brief/notes, memory
  store, context inspector, compaction UI.
- **Phase 3 — retrieve + deck graph.** Add asset registry/index/search, citations,
  deck graph, asset library UI.
- **Phase 4 — knowledge + delegation.** Add semantic graph, GraphRAG, consistency
  checks, subagents, model routing.
- **Phase 5 — polish.** Approvals, branching/rewind, collaboration hooks,
  cost optimization, advanced evals.

Rollout rules:

- Each phase is behind a config flag; old behavior remains available for comparison.
- No phase removes data; migrations are forward-only and idempotent.
- A phase ships only when its exit metrics are met (§10).
- Keep the deterministic checker as the gate throughout.

---

## 10. Acceptance metrics

| Area | Metric | Target |
|---|---|---|
| Context | Provider context-overflow errors | 0 in the long-run suite |
| Context | Token reduction on repeated-read fixture | ≥ 50% |
| Context | Assembly overhead p95 | < 100 ms |
| Compaction | Constraint/decision retention probes | ≥ 95% |
| Compaction | Long-run task success | ≥ baseline |
| Sessions | Resume after restart | 100% of checkpoints |
| Retrieval | recall@5 on seeded library | ≥ 0.8 |
| Retrieval | Citation coverage for retrieved facts | 100% |
| Retrieval | Unsupported-claim rate | < 5% |
| Graph | Deck graph freshness after commit | 100% |
| Graph | Seeded consistency conflicts detected | ≥ 90% |
| Safety | Prompt-injection suite hijacks | 0 |
| Cost | Tokens per completed deck | ≥ 30% reduction vs baseline |
| Quality | Requested-slide/checker-clean success | No regression |

---

## 11. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Over-compaction loses a key detail | Wrong deck, user frustration | Pinned content, probe evals, lossless storage, recent window |
| Stale summary competes with current deck | Wrong edits | Revisioned deck section, summaries carry deck revision, tools are truth |
| Retrieval pollution | Irrelevant context, cost | Filters, rerank, top-k caps, citations, eval gates |
| Prompt injection via assets/docs | Unsafe actions | Untrusted wrapping, instruction hierarchy, injection suite, approvals |
| Graph extraction errors | False consistency warnings | Provenance/confidence, advisory-only checks, rebuildable graph |
| Latency/cost of embeddings | Slow/expensive | Local embeddings, async indexing, lexical-first, caching |
| Framework migration risk | Regressions | Custom core now; adapter boundary; LangGraph spike only when triggers hit |
| Storage growth | Disk/latency | Retention, pruning, content hashes, rebuildable indexes |
| Multi-user scope creep | Architectural rework | Project/scope IDs from day one; auth deferred |
| Model differences | Broken context | Registry + provider adapters + protocol fixtures |

---

## 12. Alternatives considered

### 12.1 LangChain model layer + custom context engine (recommended baseline)

- **Pros:** removes the hand-written protocol adapters while keeping the proven loop,
  SSE contract, checker gate, and local-first storage; can ship incrementally behind
  `AgentProvider`; full control over domain-specific summaries and retrieval.
- **Cons:** we build persistence, checkpointing, retrieval, and context plumbing
  ourselves; LangChain model wrappers still need parity work for the opencode gateway.

### 12.2 LangGraph-first runtime

- **Pros:** checkpointer/store, threads, interrupts, streaming, summarization
  middleware, broad integrations, LangSmith observability; a clean home for the run
  state machine and future subgraphs.
- **Cons:** migration of message/state semantics; custom SSE and tools need rework;
  graph abstractions are heavier than a single loop; framework versions move quickly;
  context quality remains our problem. See §15 and §20.

### 12.3 Deep Agents

- **Pros:** prebuilt planning, subagents, filesystem context, summarization, memory,
  skills, prompt caching — close to a complete harness.
- **Cons:** optimized for coding/research with a virtual filesystem; the deck domain
  needs slide/asset/graph-aware context, deterministic checker integration, and a
  visual review loop. It is a reference architecture and a possible later runtime, not
  a drop-in.

### 12.4 Vercel AI SDK

- **Pros:** excellent TypeScript streaming/tool UI ergonomics, provider breadth.
- **Cons:** not a memory/retrieval/graph system; would replace existing provider/SSE
  plumbing for limited gain.

### 12.5 LlamaIndex / Mem0 / Zep / Graphiti as components

- **Pros:** focused retrieval/memory/graph capabilities, faster to evaluate.
- **Cons:** additional services/dependencies and data governance questions. Evaluate
  individually only after the internal interfaces exist (retriever, memory store,
  graph store).

---

## 13. Decision records

### ADR-01 — Model I/O moved to LangChain; LangGraph is gated

**Decision:** treat the provider layer and the runtime as separate decisions.

- **Provider layer:** the LangChain model adapter is implemented behind the existing
  `AgentProvider` interface and is the only implementation. The hand-written protocol
  adapters have been removed.
- **Runtime:** keep the custom loop as the default. A LangGraph-first runtime is a
  legitimate option, but only after a bounded spike proves parity; do not adopt it
  merely because the provider files are numerous.

**Rationale:** the provider adapters (Chat Completions, Responses, Anthropic) are a real
maintenance surface, and LangChain's model classes already normalize messages, tool
calls, usage metadata, streaming, and some context-editing features. The loop, SSE
events, checker gate, and visual review are domain-specific and already working. The
missing capability is context engineering; LangGraph does not supply it.

**Revisit when:** we need durable multi-branch workflows, parallel subagent graphs with
per-node resume, or a team-standard LangSmith deployment. At that point, implement an
`AgentRuntime` interface and pilot LangGraph behind it with the context packet as the
contract. See §20 for the two concrete paths and their acceptance gates.

### ADR-02 — Context is assembled, not accumulated

**Decision:** every provider call uses the context assembler. The raw message array is
one input, not the context.
**Rationale:** fixes staleness, overflow, and context rot; enables replay and evals.

### ADR-03 — Start with relational storage

**Decision:** use SQLite (local) / Postgres (server) for sessions, notes, assets,
chunks, FTS, and graph tables. Do not add a graph database or vector service by
default.
**Rationale:** local-first, simple backup, transactional, sufficient for expected scale;
FTS5 + `sqlite-vec`/pgvector cover retrieval. Escalate on measured thresholds.

### ADR-04 — Deck graph before semantic graph

**Decision:** build the deterministic deck graph first; add the semantic project graph
only after asset/notes retrieval is stable.
**Rationale:** the deck graph is cheap, exact, immediately useful for context and
impact analysis; semantic extraction is noisy and needs provenance infrastructure.

### ADR-05 — Notes are the durable human surface; memory is structured

**Decision:** project brief/outline/design/decisions live in notes; preferences/facts
live in a small structured memory store.
**Rationale:** users can read/edit notes; memories can be retrieved/filtered and have
confidence/source. Mixing them creates opaque, stale context.

### ADR-06 — Images are ephemeral in context

**Decision:** keep the current one-round image behavior; store screenshots for UI
review; send thumbnails/captions in normal packets.
**Rationale:** image tokens are expensive and not useful after the turn; visual review
is a deliberate, budgeted action.

---

## 14. Open questions

1. Is the target deployment strictly local-first, or will there be a hosted multi-user
   mode in the next two quarters? (Affects storage/auth/index isolation.)
2. Which embedding provider/model is acceptable for user assets? Can we default to a
   local model, and is network use opt-in?
3. Should background memory extraction auto-accept low-risk preferences, or always
   require approval?
4. What is the retention expectation for raw conversations, screenshots, and traces?
5. Do we need cross-project/org knowledge, or only per-project memory for now?
6. Is a graph database acceptable operationally if thresholds are crossed, or should
   we stay relational indefinitely?
7. What is the token/cost budget per deck task, and which model tiers are allowed for
   compaction/retrieval?
8. Should the asset library index the user's entire machine/cloud drive, or only
   explicitly imported assets?
9. Do we need deterministic offline embeddings (e.g., a small local model) for the
   demo/offline provider?
10. What is the visual-quality rubric, and who owns its ground truth?

---

## 15. LangChain / LangGraph evaluation detail

### 15.1 What each layer actually provides

| Capability | LangChain | LangGraph | Deep Agents |
|---|---|---|---|
| Model/tool loop | Yes (`createAgent`) | Graph runtime | Prebuilt harness |
| Thread checkpointing | Via checkpointer | Yes | Yes |
| Cross-thread store | Via store | Yes | Yes |
| Summarization middleware | Yes | Manual graph node | Built-in |
| Human-in-the-loop | Middleware | Interrupts | Built-in |
| Subagents | Manual | Subgraphs | Built-in |
| Virtual filesystem | — | — | Built-in |
| Prompt caching | Provider-specific | Manual | Built-in for some |
| Retrieval/RAG | Integrations | Manual | Filesystem/memory |
| Knowledge graph | — | — | — |

### 15.2 Fit assessment

- The current loop handles provider-specific protocols (OpenAI Chat Completions,
  Responses, Anthropic) and streams custom SSE events. LangChain model wrappers could
  replace the ~570 lines of protocol parsing with a small factory plus adapters, and
  would add normalized `usage_metadata`, tool calls, and streaming. That is a real
  maintenance win if provider churn is the pain — but it is independent of the loop.
- LangGraph's checkpointers/stores are a good model for our session/run store, but we
  can implement the same contract with SQLite and keep the packet as the boundary.
  LangGraph would be most valuable when we add **parallel subagents with resume** and
  **human-in-the-loop approvals**. Those are Phase 4 concerns, not prerequisites for
  context management.
- The honest trade-off: LangChain reduces protocol code; LangGraph reduces runtime
  plumbing; neither reduces context work. Adopt each only for the problem it solves.
- Deep Agents' summarization/offloading/skills design is a strong reference. Its
  filesystem-centric model assumes code/research work; our durable artifacts are decks,
  slides, assets, and notes, so the context builder must be domain-aware.

### 15.3 Recommendation

1. If provider maintenance is the immediate pain, run the LangChain model-layer spike
   first (Option A in §20). Keep it behind `AgentProvider`; do not change the loop, SSE
   contract, or tools.
2. Build the `ContextAssembler`, `TokenBudgeter`, `Compactor`, `MemoryStore`,
   `Retriever`, and `GraphStore` interfaces with local implementations.
3. Keep the current loop by default; make it consume packets and emit run events.
4. Re-evaluate LangGraph with a bounded spike (Option B in §20): checkpoint/resume,
   approval interrupt, parallel subagents, measured against the same eval suite.
5. If LangGraph is adopted, use it **behind** the runtime interface; do not let its
   message format leak into the packet, tools, or UI.

---

## 16. Appendix A — Example context packet

```jsonc
{
  "packet_id": "pkt_01J...",
  "run_id": "run_01J...",
  "model": "muse-spark-1.3-contributor",
  "deck_revision": 42,
  "sections": [
    {
      "id": "system",
      "priority": "pinned",
      "tokens": 1650,
      "content": "You are the deck editor agent..."
    },
    {
      "id": "tools",
      "priority": "pinned",
      "tokens": 1200,
      "content": "[tool schemas]"
    },
    {
      "id": "run_contract",
      "priority": "pinned",
      "tokens": 180,
      "content": {
        "goal": "Build a 6-slide Q3 review for the board",
        "acceptance": ["6 slides", "checker clean", "visual review done"],
        "constraints": ["use Studio Light theme", "no more than 2 fonts"],
        "plan": [
          { "id": "t1", "text": "Outline narrative", "status": "done" },
          { "id": "t2", "text": "Build slides 1-3", "status": "in_progress" }
        ]
      }
    },
    {
      "id": "project_brief",
      "priority": "high",
      "tokens": 420,
      "content": "[pinned notes: audience, tone, brand rules]"
    },
    {
      "id": "deck",
      "priority": "high",
      "tokens": 610,
      "content": {
        "revision": 42,
        "outline": ["s1 title", "s2 agenda", "s3 metrics", "..."],
        "active": { "slide": "s3", "element": "s3.chart" },
        "changed_since_last_run": ["s3"]
      }
    },
    {
      "id": "retrieved",
      "priority": "medium",
      "tokens": 900,
      "content": [
        {
          "source_id": "asset:brand/q3-hero.png",
          "caption": "Team offsite photo, warm tones",
          "citation": "brand kit",
          "score": 0.87
        },
        {
          "source_id": "note:decisions#palette",
          "text": "Use accent1 for all chart series.",
          "citation": "decision log"
        }
      ]
    },
    {
      "id": "recent",
      "priority": "high",
      "tokens": 2400,
      "content": "[last 8 messages verbatim]"
    },
    {
      "id": "tool_results",
      "priority": "medium",
      "tokens": 500,
      "content": "[latest result per tool/target; older results as references]"
    }
  ],
  "budget": {
    "context_window": 128000,
    "max_output": 16000,
    "usable": 96000,
    "used": 7860,
    "reserved": 16000
  }
}
```

## 17. Appendix B — Compaction summary schema

```jsonc
{
  "summary_id": "sum_01J...",
  "session_id": "ses_01J...",
  "covers_from_message_id": "msg_100",
  "covers_to_message_id": "msg_180",
  "schema_version": 1,
  "goal": "Build a 6-slide Q3 board review",
  "constraints": ["Studio Light theme", "2 fonts max", "no revenue below 12.4M"],
  "decisions": [
    { "text": "Use accent1 for chart series", "source": "msg_142" },
    { "text": "Rejected dark theme", "source": "msg_151" }
  ],
  "completed": ["slides 1-4 built", "checker clean as of rev 42"],
  "deck_state": { "revision": 42, "slides": 4, "open_errors": 0 },
  "open_issues": ["slide 5 needs a metric callout"],
  "entities": ["Q3", "Ada Chen", "Acme Corp", "12.4M"],
  "assets": ["brand/q3-hero.png"],
  "user_preferences": ["concise titles", "no stock-photo people"],
  "next_steps": ["build slide 5", "visual review deck"],
  "model": "muse-spark-1.3-contributor",
  "prompt_version": "compact-v1",
  "token_count": 640
}
```

## 18. Appendix C — Glossary

- **Packet:** the exact context assembled for one provider call.
- **Pinned:** content that compaction must preserve.
- **Revision:** monotonically increasing deck version; changes on every commit/undo/redo.
- **T0/T1/T2/T3:** compaction tiers (prune, summarize, rebase, cross-session recall).
- **Deck graph:** deterministic graph of deck structure and dependencies.
- **Project graph:** provenance-backed entities/claims/decisions graph.
- **Asset card:** compact metadata record used in retrieval results.
- **GraphRAG:** retrieval that expands from matched entities through graph edges.
- **Packet snapshot:** stored record of a packet for debugging/replay.

## 19. References

- Anthropic, *Effective context engineering for AI agents* (compaction, structured
  note-taking, subagents): <https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents>
- LangGraph persistence (checkpointers vs stores):
  <https://docs.langchain.com/oss/javascript/langgraph/persistence>
- LangGraph memory overview (semantic/episodic/procedural, hot path vs background):
  <https://docs.langchain.com/oss/javascript/langgraph/memory>
- LangChain agents and middleware (summarization, human-in-the-loop, planning):
  <https://docs.langchain.com/oss/javascript/langchain/agents>
- Deep Agents overview (planning, subagents, filesystem context, summarization):
  <https://docs.langchain.com/oss/javascript/deepagents/overview>
- Chroma, *Context Rot* (long-context degradation):
  <https://research.trychroma.com/context-rot>

---

## 20. Addendum — the framework-first path

The original recommendation was "custom loop first." That is still the default, but the
provider question deserves a sharper answer: **provider sprawl is an argument for
adopting LangChain's model layer, not automatically for adopting LangGraph.** They solve
different problems and can be adopted separately.

### 20.1 Three separable layers

| Layer | Current code | Framework candidate | What it buys |
|---|---|---|---|
| Model I/O | `openai.ts`, `responses.ts`, `anthropic.ts`, `demo.ts` | LangChain `BaseChatModel` | fewer protocol parsers, tool/usage normalization |
| Runtime | `loop.ts`, `routes/chat.ts` | LangGraph | checkpoints, resume, interrupts, state graph |
| Context/memory/knowledge | none | none | the actual product differentiation |

LangChain replaces the first layer. LangGraph replaces the second. **Neither replaces
the third.** If the goal is "delete provider files," adopt LangChain. If the goal is
"durable orchestration," evaluate LangGraph. If the goal is "a production deck agent,"
the context engine is still the largest remaining work.

### 20.2 Option A — LangChain model layer first

**Implementation status:** the adapter is in
`apps/server/src/agent/langchain.ts` and is the only provider path. Parity tests are in
`apps/server/test/langchain-provider.test.ts`; all five recommended models were also
probed live for text, tool calls, tool-result round-trips, images, and usage.

**Scope:** keep `runAgent`, `AgentEvent`, `toolSpecs`, `executeTool`, SSE, and the deck
store unchanged. Introduce a `LangChainProvider implements AgentProvider` that wraps a
`BaseChatModel` and maps:

- `ProviderMessage[]` → LangChain messages (`SystemMessage`, `HumanMessage`,
  `AIMessage`, `ToolMessage`, image content blocks);
- `model.stream()` chunks → `onText` / `onReasoning`;
- `AIMessage.tool_calls` → `ToolCall[]`;
- `usage_metadata` → token accounting;
- finish reasons/errors → the existing `FinishReason` and retry semantics.

Model factory:

- Claude models → `ChatAnthropic` (custom `clientOptions.baseURL`/headers).
- Muse/GPT/Responses models → `ChatOpenAI({ useResponsesApi: true })`.
- Other OpenAI-compatible models → `ChatOpenAI`.
- Demo/offline → keep the existing `DemoProvider` (it is task-aware, not a generic
  fake model).
- Model catalog, key resolution, and `~/.carpenter/model-settings.json` remain custom.

**Why this is attractive:**

- Removes the three hand-written SSE/protocol parsers (~570 lines) and their event-union
  maintenance.
- Gives normalized tool calls, usage metadata, and streaming across providers.
- Gives access to provider-specific features through one interface: Anthropic context
  editing (`clear_tool_uses`), prompt caching controls, Responses built-in tools.
- Does not force a runtime rewrite; rollback is per-model.

**Gotchas to prove in the spike:**

- opencode-go gateway needs `baseURL` + `x-opencode-session` headers; confirm both
  `ChatOpenAI` and `ChatAnthropic` accept them.
- Reasoning channels differ: DeepSeek/GLM `reasoning_content`, Anthropic thinking
  blocks, Responses reasoning summaries. Map all three to `onReasoning`.
- Responses event quirks currently handled explicitly (`response.failed`,
  `response.incomplete`, `response.output_text.done`). Verify LangChain surfaces them
  as errors/finish reasons rather than silently ending.
- Tool-call IDs, parallel tool calls, and finish reasons must match current behavior.
- Image inputs must keep the one-round ephemeral behavior.
- LangChain may add message metadata or normalize content blocks in ways that change
  the packet; the packet remains our canonical format, not LangChain's.
- Token counts from `usage_metadata` are post-hoc; the context budget still needs a
  pre-call counter.

**Parity gate (must pass before deleting a provider file):**

- 5 recommended models × {text, single tool, multi-tool, reasoning, image, truncated
  output, provider error, cancellation}.
- Same visible `AgentEvent` sequence for the same scripted model output.
- Same tool arguments and tool-call IDs.
- Token usage reported for every call.
- No regression in `agent-loop.test.ts` and a new provider parity suite.
- Shadow mode: run old and new adapters on the same prompts and diff normalized results
  for a week before switching the default.

**Rollout:** the LangChain path is the only provider path. All five recommended models
passed live text, tool-call, tool-result, image, and usage probes, and the legacy
adapter files were removed.

### 20.3 Option B — LangGraph runtime first

**Scope:** replace `runAgent` with a `StateGraph`:

- Nodes: `assemble_context` → `call_model` → `execute_tools` → `validate` → `finalize`,
  with conditional edges for tool calls, budget wrap-up, compaction, and approval.
- `thread_id = project_id:session_id`; checkpointer persists graph state.
- Store long-term notes/memories in LangGraph `Store` or our own tables (prefer our own
  if notes/assets are also used outside the agent).
- Use `interrupt()` for approval gates.
- Use subgraphs for future subagents.
- Emit custom `AgentEvent`s from nodes; map `streamEvents` to the existing SSE contract.
- Keep the deck manifest in the project store, keyed by revision. Do **not** checkpoint
  the full deck into graph state on every step; store a revision + patch reference.

**Why this is attractive:**

- Durable checkpoints, resume after restart/crash, time travel/rewind.
- Native interrupts for approvals.
- A clean place for the run state machine and future subgraphs.
- LangSmith tracing if the team adopts it.

**Gotchas to prove in the spike:**

- LangGraph's message/state format must not leak into `AgentEvent`, tools, or the
  context packet.
- Checkpointer storage growth; prune old checkpoints and store large payloads by
  reference.
- Checkpointing frequency vs. tool idempotency; a resumed run must not duplicate a
  slide or asset.
- Custom SSE parity: reasoning deltas, tool call/result cards, notices, wrap-up.
- Context packet control: the assembler must run before the model node and remain
  deterministic.
- Cancellation semantics: abort the stream, stop tools, persist a checkpoint.
- Graph/version churn and dependency weight.

**Spike gate (must pass before adopting):**

- Same 5-model × 8-scenario matrix as Option A.
- Kill/restart mid-run → resume with no duplicate mutation.
- Approval interrupt → approve/reject → resume.
- Two concurrent projects → isolated threads/checkpoints.
- SSE event parity with the current UI.
- Token budget + context packet inspection still work.
- A measured comparison of latency and storage overhead.

**Rollout:** build the graph behind an `AgentRuntime` interface; run both runtimes on
replay fixtures; switch per project or per feature flag. Keep the custom loop as a
fallback until the graph passes the full eval suite.

### 20.4 Recommended sequence

1. **If provider files are the immediate pain:** do Option A first. It is a 1–2 day
   spike, removes real maintenance, and does not block the context work.
2. **In parallel:** do Phase 0 instrumentation (model registry, token counter, packet
   skeleton, traces) because both options need it.
3. **Only if durable orchestration is a near-term requirement:** do Option B's spike.
   Do not do it just to avoid maintaining the loop; the loop is small and works.
4. **Regardless of A/B:** build the context engine, compaction, notes, retrieval, and
   graph. That is the main product work.

### 20.5 Decision matrix

| Goal | LangChain models | LangGraph | Custom |
|---|---|---|---|
| Delete provider protocol files | **Best** | No | Current cost |
| Normalize tool calls/usage/streaming | **Best** | No | Good enough |
| Durable checkpoint/resume | No | **Best** | Build it |
| Approval interrupts | No | **Best** | Build it |
| Subagent graphs | Partial | **Best** | Build it |
| Context assembly/compaction | No | No | **Required** |
| Notes/memory/RAG/KG | No | No | **Required** |
| Lowest migration risk now | **Best** | Medium | — |
| Lowest long-term runtime risk | Medium | **Best** | Medium |

**Bottom line:** yes, adding LangChain first is a good idea **for the provider layer**,
and the spec now treats that as a valid first step. Adding LangGraph first is also
defensible if durable state/resume is the priority, but it is a runtime bet, not a
provider cleanup. Do either behind an interface, prove parity with the five-model matrix,
and keep building the context engine in parallel.
