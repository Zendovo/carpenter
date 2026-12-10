<p align="center">
  <img src="docs/assets/carpenter-banner.png" alt="Carpenter" width="100%" />
</p>

Carpenter is an AI deck editor. The agent edits slides in a small JSON dialect,
a checker enforces the contract, and the same deck renders to HTML or exports
to a real `.pptx`.

![Carpenter editor with a three-card launch plan and milestone timeline on the canvas, and the project chat and files open in the sidebar](docs/assets/carpenter-app.png)

*A launch plan with the project conversation and files open in the sidebar.*

```
apps/web        React editor: project library, canvas, slide strip, chat, diagnostics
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
npm start            # build and serve the local editor at http://127.0.0.1:8787
```

Open <http://127.0.0.1:8787>. The Project library opens at startup. Create a
project or add a deck to a folder you already use. Open a folder containing
`deck.json` in place, or import PowerPoint and CLI decks with separate slide
files as new projects. Click the deck title in the editor to rename it.
Open **Project files** from the sidebar folder button to insert an existing
project image or attach a PDF.
Dragging an image in from elsewhere copies it into the project.

The picker starts in `~/Carpenter`. Use **Change location** to browse your
home folder or enter a folder path. You can also set the starting workspace
at launch or open a specific deck directly.

```sh
npm start -- --workspace "$HOME/Work/Presentations"
npm start -- --open "/path/to/project/deck.json"
```

For development, run `npm run dev` and open <http://127.0.0.1:5173>.
Set `CARPENTER_WORKSPACE` to use a different workspace in development.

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
Choose an API model for LangGraph checkpoints, the run API, approval pauses, or
the independent reviewer. Codex mode declines tools listed in
`AGENT_APPROVAL_TOOLS`.

## Agent runtime

- LangChain model adapters for Chat Completions, Responses, and Anthropic
  Messages.
- LangGraph tasks with local SQLite checkpoints for durable model/tool replay,
  optional tool approvals, and a separate read-only reviewer pass.
- Budgets are per user message: `AGENT_MAX_ITER` (100),
  `AGENT_MAX_TOOL_CALLS` (320), `AGENT_MAX_WALL_MS` (20 min), and
  `AGENT_MAX_VISUAL_REVIEWS` (12).
- The last two rounds are reserved for a tool-free summary.
- Repeated identical tool calls are stopped; empty turns are retried; truncated
  output continues with a smaller step; incomplete decks are nudged back into
  tool use.
- Versioned JSONL traces, conversations, deck snapshots, tool outcomes, usage
  and timings are saved under `~/.carpenter/projects/<id>/runs/<runId>/`.
  `AGENT_TRACE=off` disables trace artifacts; private execution checkpoints
  remain available. Completed conversations also survive server restarts.
- `AGENT_APPROVAL_TOOLS=delete_slide` pauses matching calls for approval through
  the run API. `AGENT_REVIEW=1` adds an independent reviewer with no tools.

Run the three standard presentation evals with `npm run eval:agent -- --review`.
Use `--demo` for an offline pipeline smoke test, `--case revision` for one case,
or `--model <id> --repeat 3` for repeated runs. Artifacts include PowerPoint,
contact sheets, traces, deterministic checks, and a model-review prompt.
Keep recurring review reports in [docs/evals](docs/evals/README.md); raw eval
artifacts stay under ignored `tmp/agent-evals/`.
See [runtime and eval details](docs/internal/agent-runtime-and-evals.md) for
approval/resume endpoints, the artifact schema, and current limits.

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
- Per-text font: select or annotate a text element and ask Carpenter to change
  its font.
- Runs may reference the theme (`major` / `minor`) or any catalog family:
  Inter, Plus Jakarta Sans, Source Sans 3, Space Grotesk, Lora, Playfair
  Display, JetBrains Mono, and the Office-safe families.
- The PPTX writer emits the selected family name. A viewer without that font
  will substitute it.

To add a family, add WOFF2 files under `apps/web/public/fonts/deck/`, add
`@font-face` blocks to `apps/web/public/fonts/fonts.css`, and add it to
`packages/fonts/src/catalog.ts`.

## Presentation design

- Open **Deck theme → Design guidelines** to edit reusable direction for the agent.
- Open **Deck theme → Project design** to read or edit the design brief the agent
  writes for a new deck or full restyle. The brief travels with the project as
  `carpenter.design.md`. The active palette and fonts live in `deck.json`.
- The agent can review full-size slide renders and a whole-deck contact sheet.
  Full-size review includes measured text overflow and native sequence label clearance.

[Design research, OAuth review and follow-through](docs/internal/presentation-design-follow-up.md)

## Slide features

- Themes: 12 color slots and major/minor fonts. Theme color refs survive theme
  switches; explicit hex does not.
- Layouts: title, title-body, section, two-column, blank, with baked geometry
  and PowerPoint layout parts.
- Text, images, native charts, native tables, shapes, connectors, freeforms,
  transitions, SVG uploads, and an inline speaker-notes panel docked to the
  bottom of the canvas above the horizontal slide strip. Open **Speaker notes**
  to edit them. Notes save to the slide and export as PowerPoint notes slides.
  Tables built from PDF data use `add_table` and export as editable PowerPoint
  tables.
- Header, footer, date, and page-number furniture, with title-slide and
  per-slide hiding.
- Select a shape on the canvas, drag it to move it, or drag its bottom-right
  handle to resize it. Ask the agent to change the preset, fill, stroke,
  or arrowheads. Filled presets, connectors, and freeform paths export as
  editable PowerPoint objects.
- Selection actions add an element reference to the chat draft or hold it as an
  annotation chip. Annotations send with the next message, even when the message
  itself is empty.
- Stage-3 measurement uses headless Chrome. Text overflow is an error, not a
  silent shrink.

![Slide editor with a selected review diamond, its resize handle and annotation controls, and solid and dashed connectors between publishing steps](docs/assets/carpenter-geometry.png)

*A selected review shape shows its resize handle and chat controls.*

## Diagrams and composition

Ask the agent to build these directly on a slide. Use a configured model for
open-ended authoring.

| To build | Ask for | Agent tool |
| --- | --- | --- |
| A precise connector | A horizontal arrow from (220, 300) to (520, 300) in slide pixels | `add_shape` with `from` and `to` |
| A sequence diagram | Client calls API, API calls Worker, and replies return along dashed arrows | `add_sequence_diagram` |
| A flowchart | Three process steps with a decision and labelled Yes and No branches | `add_flowchart` |
| A set of cards or panels | A two-column grid of padded cards containing text and images | `add_composition` |
| A milestone timeline | A timeline for 2026-01-05, 2026-01-12, and 2026-03-01, with two milestones on January 12 | `add_timeline` |

Give sequence participants and messages in display order. Return messages use
dashed arrows, and a message to the same participant draws a self-loop.
Carpenter routes flowchart edges around node boxes and recalculates routes when
those boxes change. Compositions support rows, columns, equal-track grids,
positioned groups, and styled single-child containers. Timelines sort calendar dates
chronologically, space markers by elapsed time, and combine same-day
milestones at one date marker. Keep labels short and give the diagram room
for its labels and routes.

Carpenter retains the authored diagram or layout structure in the deck.
PowerPoint receives the resolved contents as individual editable objects.
When moving a flowchart node in PowerPoint, adjust its connector segments as
needed. [Dialect examples](spec/dialect.md#48-sequence-diagram-flowchart-and-timeline)

![Presentation view comparing a branching approval flowchart with a sequence diagram showing participant lifelines and dashed responses](docs/assets/carpenter-diagrams.png)

*An approval flowchart and a sequence diagram with dashed replies.*

## Geographic maps

Ask the agent to show locations on a map, or add a `map` element directly.
For example, ask for a JAPAC map with Tokyo, Singapore, and Auckland, then
ask for a borderless Equal Earth view of the same pins. The agent can look up
city coordinates offline and ask for a country or state when names are ambiguous.
For an address or a site outside the city catalog, supply verified coordinates.

Maps support world, contiguous US, North America, JAPAC, country-only and
custom-bound views, and automatic fitting around supplied data. Choose Equal
Earth, equirectangular, Mercator, or a centered orthographic globe. Borders,
colors, coarse elevation bands, and relative heat contours are independent
styling choices. Use an ellipse, diamond, or polygon mask on a map, picture,
or filled shape to reveal the layers below outside the silhouette.

HTML and PowerPoint share the geometry. The exported map consists of editable
vector shapes and labels. Region, projection, and data edits take place in
Carpenter. [Map authoring and data sources](spec/dialect.md#410-geographic-map)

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

Each project folder is the source of truth. New projects store inline slides
in `deck.json`. Image references are relative to the folder. Uploaded images
go into `assets/`, and `documents/` holds attached PDFs alongside their text
index. Copy or move the entire folder to keep the deck and its files together.
Use **Locate folder** on a missing library entry to reconnect it after a move.
Use **Change location** to find it outside the starting workspace.

Carpenter autosaves accepted edits to disk. If it detects an external change
while saving, **Reload** opens the disk version and **Save a copy** saves the
attempted edit in a new workspace folder. The attempted edit is held in memory
until you reload or stop the local server.

The **Project library** shows registered folders and presentations stored by
Carpenter. Search by title or folder path. Each card shows the location and a
preview of its first slide.
Use **Delete project** to remove its Carpenter history. The confirmation
explains whether the deck files will also be deleted.

![Project library with search, Open folder and New project buttons, and three demo decks with first-slide previews, folder paths, and slide counts](docs/assets/carpenter-project-library.png)

*The Project library shows first-slide previews and folder locations.*

Each project can have multiple conversations. Use the chat picker to switch
between them and **New chat** to start a conversation about the same deck.
The sidebar's folder button opens the file browser below the conversation.
Project registrations, model settings, conversations, and agent run data
live under `~/.carpenter/`. Use **Save a copy** to place a profile-managed
presentation in your workspace. Undo history resets when the server restarts.
A configured remote model can receive deck content and attached document
excerpts when used through chat.

See the [local project and chat storage model](docs/internal/local-projects-and-chats.md)
for migration, run ownership, and deletion details.

Set `CARPENTER_HOME` to isolate a profile. Existing `~/.pptthing` profiles are
moved to `~/.carpenter` on first run when possible. `PPTTHING_HOME` and
`PPTTHING_CHROME` remain accepted as compatibility fallbacks.

## Tests

```sh
npm test
npm run typecheck
```

The suite covers the dialect checker and fix loop, connector and layout
geometry, diagram validation, renderer furniture and fonts, native OOXML
output, server persistence and history, the agent loop, PDF extraction and
search, tables, SVG rasterization, and the web chat store.
