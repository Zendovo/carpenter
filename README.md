<p align="center">
  <img src="docs/assets/carpenter-banner.png" alt="Carpenter" width="100%" />
</p>

Carpenter is an AI deck editor. The agent edits slides in a small JSON dialect,
a checker enforces the contract, and the same deck renders to HTML or exports
to a real `.pptx`.

![Carpenter editor](docs/assets/carpenter-app.png)

```
apps/web        React editor: stage, rail, chat, inspector, diagnostics
apps/server     Hono API: projects, patches, uploads, agent loop, disk store
packages/dialect   types + schema + checker + JSON Patch + fix loop
packages/renderer  IR -> HTML (the measurement oracle)
packages/writer    IR -> OOXML (.pptx), native charts, theme, notes
packages/cli       check / fix / render / export
examples/hello     a working deck
```

## Quick start

Requires Node 22+.

```sh
npm install
npm run dev          # server :8787 + editor :5173
```

Open <http://localhost:5173>. Prompt the agent, drag images onto the canvas,
insert charts and shapes, edit text, export a `.pptx`, or import an existing
deck. Click the deck title in the top bar to rename the project.

The agent uses a deterministic demo provider until a model is configured in
`.env`:

```sh
AGENT_PROVIDER=opencode    # or: openai
AGENT_MODEL=muse-spark-1.3-contributor
```

The chat header switches between Codex and API. The picker next to Send changes
the model for the selected runtime, and Carpenter remembers each choice per deck. API settings
(base URL and API key) live in the picker menu and are stored in
`~/.carpenter/model-settings.json` with `0600` permissions. Keys are write-only
in the UI.

Choose **Codex** in the chat header to let the local Codex CLI run
the conversation and call Carpenter's slide tools. Install a recent Codex CLI
(tested with 0.171.0), then run `codex login` and sign in with ChatGPT. Carpenter uses that
account's Codex usage allowance. The composer offers the account's available
models and a **Codex default** option that follows its catalog default. Set
`CARPENTER_CODEX_BIN` if the server needs an explicit path to the executable.
The selection is saved per deck, and follow-ups resume the deck's Codex thread.
Codex mode declines tools listed in `AGENT_APPROVAL_TOOLS`.

## Agent runtime

- LangChain model adapters for Chat Completions, Responses, and Anthropic
  Messages.
- Budgets are per user message: `AGENT_MAX_ITER` (100),
  `AGENT_MAX_TOOL_CALLS` (320), `AGENT_MAX_WALL_MS` (20 min), and
  `AGENT_MAX_VISUAL_REVIEWS` (10).
- The last two rounds are reserved for a tool-free summary.
- Repeated identical tool calls are stopped; empty turns are retried; truncated
  output continues with a smaller step; incomplete decks are nudged back into
  tool use.
- Server logs are prefixed `[agent]` and include round, finish reason, tool
  count, and token usage.

## PDFs

Attach a PDF from the chat paperclip. The server extracts page text, metadata,
sections, and simple tables; the original PDF stays in the project.

The agent gets:

- `list_documents`, `read_document_outline`
- `search_document`, `read_document_pages`
- `list_document_tables`, `read_document_table`,
  `search_document_tables`

Search is deterministic BM25 over page/section chunks. Tables are reconstructed
from text positions with a confidence flag. Scanned pages are detected and
marked `needs_ocr`; OCR and page-image inspection are not enabled yet, so the
agent does not invent content for image-only pages.

## Fonts

Fonts are self-hosted. The editor, headless screenshots, and exports use the
same files.

- Theme fonts: palette menu -> Typography.
- Per-text font: select a text element and use the font picker in the stage
  toolbar.
- Runs may reference the theme (`major` / `minor`) or any catalog family:
  Inter, Plus Jakarta Sans, Source Sans 3, Space Grotesk, Lora, Playfair
  Display, JetBrains Mono, and the Office-safe families.
- The PPTX writer emits the selected family name. A viewer without that font
  will substitute it.

To add a family, add WOFF2 files under `apps/web/public/fonts/deck/`, add
`@font-face` blocks to `apps/web/public/fonts/fonts.css`, and add it to
`packages/fonts/src/catalog.ts`.

## Slide features

- Themes: 12 color slots and major/minor fonts. Theme color refs survive theme
  switches; explicit hex does not.
- Layouts: title, title-body, section, two-column, blank, with baked geometry
  and PowerPoint layout parts.
- Text, images, native charts, native tables, shapes, connectors, freeforms,
  transitions, SVG uploads, and an inline speaker-notes panel docked to the
  bottom of the canvas. Notes save to the slide and export as PowerPoint notes
  slides. Tables built from PDF data use `add_table` and export as editable
  PowerPoint tables.
- Header, footer, date, and page-number furniture, with title-slide and
  per-slide hiding.
- Selection actions add an element reference to the chat draft or open an
  annotation note editor. Notes stay on the annotation chip and send with the
  next message, even when the message itself is empty.
- Stage-3 measurement uses headless Chrome. Text overflow is an error, not a
  silent shrink.

## Images and SVG

Raster images are PNG, JPEG, and GIF. SVG uploads are sanitized and rasterized
to a high-resolution PNG so rendering, measurement, and PPTX export share one
path. Deck-folder and PPTX imports may keep native SVG media, which requires a
modern viewer.

## CLI

```sh
npm run check              # schema + static checks + measured checks
npm run fix                # dry-run checker repairs
npm run render             # write examples/hello/preview.html
npm run export             # write examples/hello/deck.pptx

tsx packages/cli/src/index.ts check examples/hello --no-measure
tsx packages/cli/src/index.ts fix examples/hello --write
```

Stage-3 checks need Chrome. Set `CARPENTER_CHROME` if it is not in a standard
location. Without Chrome, stage 3 is skipped and static checks still run.

## Persistence

Projects are stored under `~/.carpenter/projects/<id>/`:

```
deck.json       manifest with inline slides
settings.json   selected model
assets/*        uploaded image bytes
documents/*     original PDFs + extracted index
```

Set `CARPENTER_HOME` to isolate a profile. Existing `~/.pptthing` profiles are
moved to `~/.carpenter` on first run when possible; `PPTTHING_HOME` and
`PPTTHING_CHROME` remain accepted as compatibility fallbacks.

Undo history is in memory and resets when the server restarts.

## Tests

```sh
npm test
npm run typecheck
```

The suite covers the dialect checker and fix loop, renderer furniture/fonts,
writer OOXML output, server store/history/persistence, agent loop, PDF
extraction/search/tables, SVG rasterization, and the web chat store.
