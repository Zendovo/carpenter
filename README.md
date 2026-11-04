# pptThing

An AI-native deck editor: an agent edits slides in a small JSON dialect, a checker
enforces correctness, and the same IR renders to the browser and exports a real
`.pptx`. Text, images, and charts are first-class in both paths; charts are native
OOXML charts with editable data, never bitmaps. The contract lives in
[`spec/dialect.md`](spec/dialect.md).

```
apps/web        React editor: stage, rail, chat, inspector, diagnostics
apps/server     Hono API: projects, patches, uploads, agent loop, disk store
packages/dialect   types + schema + checker + JSON Patch + fix loop
packages/renderer  IR → HTML (the measurement oracle) and stage-3 diagnostics
packages/writer    IR → OOXML (.pptx), embedded theme, notes, image crop math
packages/cli       check / fix / render / export
examples/hello     a working deck (slides, asset, pptx)
```

## Quick start

Requires Node 22+ (the headless CDP client uses the built-in global `WebSocket`).

```sh
npm install
npm run dev          # server :8787 + editor :5173
```

Open <http://localhost:5173>. Prompt the agent, drag images onto the canvas,
insert native charts with the **Chart** tool, add slides from layouts with the
rail **+** menu, switch deck themes with the palette button, double-click text to
edit it, drag/resize elements, undo with ⌘Z, and use **download .pptx**. Folders
in CLI format import via **import deck**.

The agent runs offline by default (deterministic demo provider). Point it at a
model with `.env`:

```sh
AGENT_PROVIDER=opencode       # or: openai (AGENT_API_KEY, AGENT_BASE_URL optional)
AGENT_MODEL=...
```

### Agent budgets

A deck task needs several reads, patches and checks, so the loop uses budgets
rather than a small turn limit:

| Env | Default | Meaning |
|---|---|---|
| `AGENT_MAX_ITER` | `100` | model rounds per user message |
| `AGENT_MAX_TOOL_CALLS` | `320` | executed tool calls per message |
| `AGENT_MAX_WALL_MS` | `1200000` | wall-clock budget (20 min) |
| `AGENT_MAX_VISUAL_REVIEWS` | `10` | screenshot inspections per run |

The last two rounds are reserved for a **tool-free summary**, so hitting a budget
ends with a report of what was done and what remains — not an error. A third
identical consecutive tool call is stopped as a loop. The limits are per user
message; send “continue” to resume with a fresh budget (the conversation state
persists).

Provider failures are no longer silent: `response.failed`, provider `error`
events, empty turns and output-token truncation all have explicit handling.
Truncated turns continue with a smaller-step instruction; an empty turn is retried;
and a prose-only stop that leaves a requested slide count unfinished is nudged
back into tool use. Server logs are prefixed `[agent]` and include the round,
finish reason and tool-call count.

## Models

- The **model picker** in the chat header selects the agent model per deck.
  Recommendations: **Muse** (default), **DeepSeek v4.1 Flash**, **Haiku 5.5**,
  **GPT-6 Luna** and **MiniMax M3**. The rest of the provider's advertised models
  are available under “More models”; tool support varies outside the
  recommended set.
- **Model settings** (in the picker menu) changes the provider base URL and API
  key. These are global settings, stored locally in
  `~/.pptthing/model-settings.json` with `0600` permissions. The key is
  write-only: the browser receives only `hasApiKey` and its source.
- Key precedence: saved model settings → opencode `auth.json` (for the opencode
  gateway) → environment (`OPENCODE_API_KEY` / `AGENT_API_KEY`). If no key is
  available, the deterministic demo provider is used.
- The catalog is fetched live from the configured endpoint's `/models`
  (`GET /api/models`), with the five recommendations pinned first and a local
  fallback if the endpoint is unreachable.
- Claude/Haiku models use the Anthropic Messages protocol; Muse/GPT use
  Responses; the other recommended models use Chat Completions. All five were
  verified with tool-call round trips.
- **Provider implementation** uses LangChain (`@langchain/openai` /
  `@langchain/anthropic`). It keeps the same loop, tools, SSE events and deck
  store, but normalizes model messages, tool calls, reasoning and token usage.
  All five recommended models were verified with live tool-call probes. Set
  `AGENT_LANGCHAIN_STREAM_USAGE=off` if a gateway rejects streamed usage
  metadata.

## Fonts

- Editor chrome fonts are **self-hosted**: Inter, Plus Jakarta Sans, JetBrains
  Mono and Material Symbols live in `apps/web/public/fonts/`. The app no longer
  makes runtime Google Fonts requests.
- Deck typography uses the shared catalog in `packages/fonts`: Arial, Calibri,
  Calibri Light, Georgia, Cambria, Times New Roman, Courier New, Inter, Plus
  Jakarta Sans, Source Sans 3, Space Grotesk, Lora, Playfair Display and
  JetBrains Mono.
- Office families are loaded through metric-compatible web aliases:
  Arial → Arimo, Calibri → Carlito, Georgia → Gelasio, Cambria → Caladea,
  Times New Roman → Tinos, Courier New → Cousine. If the real Office font is
  installed, `local()` is used first.
- Only families used by the deck are downloaded by the browser. The theme menu
  has **Typography** selectors for headings and body; non-portable web fonts
  show an export-substitution warning.
- Selecting a text element also exposes an inline **font picker** in the stage
  toolbar. Runs can reference the theme (`major`/`minor`) or any catalog family
  such as `Inter`, `Lora`, `Space Grotesk`, or `JetBrains Mono`. The same
  families are loaded in headless screenshots and written to the PPTX as latin
  typefaces.
- The same `@font-face` CSS is injected into headless screenshots and CLI
  stage-3 measurement, and the app explicitly waits for the theme fonts before
  measuring. The text editor also uses the actual slide font, weight and style.
- Font licenses are included under `apps/web/public/fonts/licenses/`.
- PPTX export still references font names. The web preview is exact for bundled
  fonts; a recipient without a chosen web font will see a substitution in
  PowerPoint/Keynote.
- To add a family, add its WOFF2 faces under `apps/web/public/fonts/deck/`, add
  the `@font-face` blocks to `apps/web/public/fonts/fonts.css`, and add the
  family to `packages/fonts/src/catalog.ts`. The theme and text font pickers are
  generated from that catalog.

## Visual inspection

The agent has two visual tools:

- `inspect_slide {slide}` renders the finished slide through the same
  theme/layout renderer in headless Chrome and returns a **1280×720 PNG** plus
  compact checker facts.
- `inspect_deck` renders contact sheets of up to 12 slides per image for
  narrative and visual-coherence review.

Screenshots are returned to the model as real image inputs (not HTML), kept in
project memory and served at `/api/projects/:id/visuals/:name`, so they can be
opened from the expanded action card. The image is only kept in the model
context for that turn; subsequent turns use the tool result and can re-inspect
if needed.

Visual reviews are budgeted at **10 per run** (`AGENT_MAX_VISUAL_REVIEWS`) and
require headless Chrome (`PPTTHING_CHROME` override). The prompt tells the agent
to inspect after a slide is visually finished and once near the end — not after
every tiny patch.

## Chat copilot

- Assistant replies are plain Markdown (no agent card or “DeckAgent” identity).
- Tool actions are compact rows, collapsed by default and expandable to show
  arguments and results.
- Model reasoning is streamed into a collapsible **Reasoning** block. It is
  visible while working and auto-collapses when the final response finishes;
  clicking the header reopens it.
- **Rewrite** rewrites the draft in the composer with the configured model. It
  never sends or edits the deck.

The deterministic `fix` loop is separate: it is convergence-based, stops as soon
as there are no fixable errors or no progress, and uses 8 iterations as a safety
net.

## PDFs

Attach a PDF from the chat composer (the paperclip accepts images and PDFs).
The server extracts page text, metadata, section headings and page-anchored
chunks, stores the original PDF under the project, and gives the agent compact
document tools:

- `list_documents` — attached PDFs and extraction status
- `read_document_outline` — title, abstract, section outline and table list
- `search_document` — BM25-style retrieval over page/section chunks
- `read_document_pages` — read a narrow page range
- `list_document_tables` — extracted tables with captions, dimensions and confidence
- `read_document_table` — structured headers and rows
- `search_document_tables` — search captions, headers and cells

The agent never receives raw PDF bytes or an entire paper at once. It reads an
outline, searches for evidence, then pulls small page ranges and cites page
numbers in slide notes. Simple tables are reconstructed from PDF text positions;
complex or image-only tables are not guessed. Scanned pages are detected and
reported; OCR is not enabled yet, so image-only PDFs are marked `needs_ocr`
instead of producing invented text.

## Headers, footers & page numbers

The top-bar **Header & footer** button sets deck-wide furniture:

- header text
- footer text (`{page}` and `{total}` tokens work in header/footer/date text)
- a date line (with a **Today** button)
- page numbers: `1`, `1 / 12`, or `Page 1`, with a configurable start
- **Hide on title slide**
- per-slide hiding of each item

Furniture is rendered as a non-interactive overlay in the editor, presenter and
screenshots, and exported as real text boxes on every slide in the `.pptx`.
The agent can set it with `set_furniture` and hide items per slide through
`patch_slide` at `/furniture/hide`.

## SVG

SVG files can be inserted from the toolbar, attached in chat, or dropped on the
stage. Uploads are sanitized and rasterized to a high-resolution PNG, so the
existing renderer, measurement checks and PPTX image pipeline all work
unchanged. Deck-folder and PPTX imports also accept native SVG media, which
stays vector and needs a modern PowerPoint/Keynote viewer.

## CLI

```sh
npm run check              # schema + static checks + measured checks (headless Chrome)
npm run fix                # dry-run the checker's own JSON Patch repairs
npm run export             # write examples/hello/deck.pptx
npm run render             # write examples/hello/preview.html

tsx packages/cli/src/index.ts fix <deckDir> --write   # persist repairs
tsx packages/cli/src/index.ts check <deckDir> --no-measure
```

Stage-3 (measured) checks need Chrome. The CLI finds the standard macOS/Linux
paths; override with `PPTTHING_CHROME=/path/to/chrome`. When Chrome is absent,
stage-3 checks are skipped with a note and the static checker still runs.

`fix` is the spec's loop made executable: **check → apply diagnostic fixes →
re-check**, until zero errors or no progress. It only writes when the deck
converges.

## Tests

```sh
npm test        # dialect checker/fix/patch, writer OPC output, server store/history/persistence
npm run typecheck
```

## Charts

Column, bar, line, area, pie and doughnut charts are native in both directions:

- The browser draws them as SVG from the same spec.
- The writer emits `p:graphicFrame` → `c:chart` with cached categories/values,
  native plot types, axis styling, and an embedded `.xlsx` workbook, so
  PowerPoint/Keynote can edit the data. No chart is ever rasterized.
- Series default to theme accent colors, so a theme switch recolors charts.
- Insert from the **Chart** button in the canvas toolbar, or ask the agent
  (`add_chart`). The chart element schema is in the dialect spec.

## Themes & layouts

- A deck has a PowerPoint-native **theme** (12 color slots + major/minor fonts).
  Runs and backgrounds can reference slots (`"accent1"`, `"dk1"`) instead of hex;
  switching themes recolors everything theme-referenced while explicit hex stays
  fixed. The palette button in the top bar switches between **Studio Light**,
  **Studio Dark**, **Warm Paper** and **No theme** (Office-default colors/Calibri).
- **Layouts** define named placeholder slots (title, body, section, two columns,
  blank). The rail **+** menu inserts a slide from a layout; placeholders are
  empty and editable, and inherit the layout's box/typography. The writer emits
  real `slideLayoutN.xml` parts with `p:ph` placeholders and a layout relationship
  on each slide, so PowerPoint's New Slide gallery shows the same layouts and new
  slides arrive already themed.
- Layout geometry is **baked** into each slide for deterministic rendering and
  checking; a "reset to layout" pass can re-bake later.
- Default backgrounds resolve slide → layout → deck default → theme `lt1` and are
  emitted as `bg1`, so they follow theme changes.
- The default deck theme uses Arial for portability; the editor chrome uses its
  own Inter/Plus Jakarta styling.
- Deeper notes, research and the redesign backlog live in
  [`docs/internal/themes.md`](docs/internal/themes.md).

## Shapes & lines

The **Shape** toolbar menu inserts preset shapes (rectangle, rounded, ellipse,
triangle, diamond, hexagon, star) and line tools:

- **Line / Arrow / Elbow connector / Curved connector** — drag on the slide.
- **Polyline** — click points, double-click to finish.
- **Scribble** — drag freehand.

Shapes carry theme-aware fill and stroke; connectors and freeforms carry stroke,
dash and optional arrowheads. They are selectable, draggable and resizable like
other elements. Exports stay native: presets use `a:prstGeom`, connectors use
`p:cxnSp` (`line` / `bentConnector3` / `curvedConnector3`), and polyline/scribble
use `p:sp` + `a:custGeom`. The agent can create them with `add_shape`.

## Transitions & Present

- **Transition** in the canvas toolbar sets the active slide's transition:
  None, Fade, Push, Wipe or Zoom, with duration and direction. Transitions are
  written to the PPTX (`p:transition`) and used by the in-app presenter.
- **Present** in the top bar enters a fullscreen slideshow starting at the
  active slide (`F5` starts at the first slide; `Shift+F5` at the active one).
  Arrow keys / Space / Page Up/Down / click navigate; Home/End jump; Esc or the
  close button exits. The exact ms duration plays in the app; PowerPoint
  quantises it to fast/medium/slow.
- The agent can set transitions with `set_transition`.

## PowerPoint import

**Import → PowerPoint (.pptx)** converts an existing deck into the editable
dialect: theme colors/fonts, slide backgrounds, text, images, shapes/lines
(including ungrouped connectors and freeforms), native charts, slide transitions
and speaker notes. Imported slides use the blank layout and the app's default
layouts are available for new slides.

The importer is intentionally basic for now: original masters/layouts, grouped
shapes, tables, SmartArt, animation timelines and most effects are not preserved.
Charts are rebuilt from their cached data; image crops are not reproduced (images
use `fit:"fill"`). Import warnings are shown in the chat.

## Persistence

Projects autosave to `~/.pptthing/projects/<id>/`:

```
deck.json       manifest with inline slides (CLI-compatible)
assets/*        uploaded image bytes, addressed as assets/<name>
```

Set `PPTTHING_HOME` to isolate a profile (tests and scratch instances do).
Undo history is in-memory and resets when the server restarts.

## Units & geometry

1280×720 px canvas, absolute boxes. `emu = px × 9525`, `centipoints = px × 75`,
both exact by construction. Text overflow is an **error** — never silently
shrunk — so the agent (or `fix`) has to resolve it.
