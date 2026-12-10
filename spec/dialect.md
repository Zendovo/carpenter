# Carpenter Dialect Spec — v1

The interchange format between AI agents, the renderer, and the pptx writer.
Everything here is designed around one principle: **correctness is enforced by construction wherever possible; the checker catches the rest.**

> Canonical schema (the enforceable contract): `packages/dialect/schema/deck.schema.json`

## 1. Goals / Non-goals (v1)

**Goals:** background (color/image) · text boxes (titles, paragraphs, bullets) · images (PNG/JPEG/GIF/SVG) · native shapes/lines/connectors/freeforms · charts (column/bar/line/area/pie/doughnut) · native tables · sequence diagrams, flowcharts, milestone timelines, and composition layouts · themes (12-slot colors + fonts) · layouts with placeholders · deck header/footer/date/page-number furniture · slide transitions · speaker notes · deterministic rendering · checker with agent-actionable diagnostics · pptx export.

**Non-goals (deferred):** animation keyframes, multi-canvas sizes, autofit/shrink, shape rotation and boolean operations, native PowerPoint group objects, SmartArt, chart types beyond the six v1 kinds, arbitrary theme/layout import and theme authoring UI, presenter notes view.

## 2. Units & Canvas

| Quantity | Dialect unit | pptx unit | Conversion |
|---|---|---|---|
| Position/size | px | EMU | `emu = round(px × 9525)` |
| Font size | px | centipoints | `sz = round(px × 75)` |

- Canvas is **fixed at 1280×720 px** (16:9). This maps to `12192000 × 6858000` EMU exactly — every integer px is an exact integer EMU. No drift by construction.
- Fractional px are allowed in the dialect; the writer rounds once, at the boundary. The renderer never rounds.
- 1px = 0.75pt on this canvas, always. Sizes in this doc are px.

## 3. Document model

```
deck.json                    ← manifest (deck-level state)
slides/1.json ...            ← one file per slide
assets/...                   ← images, referenced by relative path
```

- **Manifest** owns: version, size, deck title/author (→ docProps), theme, layouts, default background, slide list.
- **Slide list entries** are either a relative path string or an inline slide object (single-file decks allowed — cheap for agent context).
- **Slide order = array order.** Ordinals are positional, 1-based: `@pg3` = third entry. Never stored, always derived.
- **Slide names** are optional (`slide.name`), used as the rail label and written to the slide's `p:cSld@name`; content titles remain separate.
- **Slide transitions** are optional (`slide.transition`): `{type:"none"|"fade"|"push"|"wipe"|"zoom", duration?:ms, direction?:"left"|"right"|"up"|"down"}`. `direction` applies to push/wipe. PowerPoint quantises duration to fast/med/slow; the app plays the exact ms duration.
- **Deck furniture** is optional (`deck.furniture`): header/footer/date text and slide numbers. It is deck-wide, rendered/exported as overlays, and can be hidden per slide with `slide.furniture.hide`. `hideOnTitle` omits it on the first slide. `{page}` / `{total}` work in header/footer/date text.
- **Element ids** are explicit, slug-shaped (`s1.title`, `hero-img`), unique per deck, and stable across edits. They are the addressing substrate for `@`-references, inspect-element, diagnostics, and patches. JSON Pointer (`/elements/2/box/h`) is the structural address; ids are the semantic address. The checker maintains the id→pointer map.
- **z-order = element array order** (painter's algorithm). No z-index property.

### 3.1 Themes and layouts

PowerPoint-style inheritance, with the dialect staying deterministic:

```
theme (12 color slots + major/minor fonts)
  └─ slide master (background, text styles, clrMap)
       └─ layout (named slots: title/body/ctrTitle/subTitle/pic/chart + boxes + style)
            └─ slide (layout id + content bound to slots)
```

- `theme.colors` uses the native 12 slots (`dk1`, `lt1`, `dk2`, `lt2`, `accent1..6`, `hlink`, `folHlink`); `theme.fonts` is `{major, minor}`. A run color may be a hex value **or** a theme slot (`"accent1"`), and the writer emits `a:schemeClr` so theme switches recolor existing content.
- `layouts[]` defines named placeholder slots with a baked box and optional typography. `slide.layout` selects one; `element.slot` binds content to a slot. Boxes are **baked into the slide** so the renderer and checker remain absolute and deterministic.
- The writer emits real `themeN.xml`, `slideMasterN.xml` and `slideLayoutN.xml` parts plus `p:ph` placeholder shapes, so PowerPoint's **New Slide** gallery uses these layouts and new slides inherit the theme. Existing slides keep their baked geometry (equivalent to direct formatting); "reset to layout" can re-bake.
- A layout slot that has no element is an **empty placeholder**: text elements may have `paragraphs: []` when they carry a `slot`, and `TEXT_EMPTY` ignores slotted placeholders.
- Effective background resolution: slide `bg` → layout background → manifest `defaultBackground` → theme `lt1`. The default is emitted as `bg1`, so it follows theme changes; explicit hex stays fixed.
- The renderer resolves the same theme/layout chain, including slot typography and per-deck fonts.

### 3.2 Header, footer and slide-number furniture

```jsonc
"furniture": {
  "header": { "text": "Q3 review", "size": 12, "color": "dk1" },
  "footer": { "text": "Confidential · {page}/{total}" },
  "date":   { "text": "Nov 2026" },
  "slideNumber": { "format": "number-total", "start": 1 }, // number | number-total | page-number
  "hideOnTitle": true
}
```

- `deck.furniture` is the source of truth; it is not duplicated into `slide.elements`.
- Each item may override `box`, `size`, `color`, `font`, `align`, `bold`. Defaults sit in the 20–26 px margins.
- `slide.furniture.hide` is `["header"|"footer"|"date"|"slideNumber"]` for per-slide exceptions.
- Page numbers are `start + slideIndex`; hiding on the title slide does not renumber the rest.
- Renderer and writer render the same resolved text. The writer emits real text boxes; the renderer uses `.furniture` overlays and the checker validates their boxes and warns on overlong text.

## 4. Elements

### 4.1 `text`

```jsonc
{
  "id": "s1.body", "type": "text", "role": "body",
  "box": { "x": 60, "y": 160, "w": 560, "h": 420 },
  "vAlign": "top",                    // top | middle | bottom
  "paragraphs": [
    { "runs": [{ "text": "Agenda" }], "align": "left", "level": 0, "bullet": "none" },
    { "runs": [{ "text": "Growth" }, { "text": " (core)", "bold": true }],
      "level": 1, "bullet": "dot" }
  ]
}
```

- `paragraphs[]` → `a:p`; `runs[]` → `a:r`. A run is `{text, bold?, italic?, underline?, size?, color?, font?}`.
- `bullet`: `none | dot | dash | number` → `buNone / buChar "•" / buChar "–" / buAutoNum`.
- `level`: 0–4 → `a:pPr lvl`, indent/bullet metrics inherited from the shipped master's 5-level `lstStyle`.
- `font`: `major | minor` (theme slots) or a font family name such as `Inter`. The editor's picker offers the self-hosted catalog; imports may carry other family names and fall back by category. The writer emits the family as `a:latin@typeface`.
- Measured text overflow is a checker **error**. Text retains its authored font size.
- `role` is a free-form semantic hint (`title`, `subtitle`, `body`, `caption`, …) for defaults and checker context. Compositions resolve child boxes from their declared layout.

### 4.2 `image`

```jsonc
{ "id": "hero-img", "type": "image", "role": "image",
  "box": { "x": 660, "y": 160, "w": 560, "h": 420 },
  "src": "assets/hero.png",           // deck-relative path or data: URI
  "fit": "contain", "alt": "…" }
```

- Raster formats: PNG, JPEG, GIF. SVG is accepted as input; the server upload path rasterizes it to a high-resolution PNG, while deck-folder/PPTX imports may keep native SVG media (the writer emits `image/svg+xml` plus an `svg` content-type default). Native SVG needs a modern PowerPoint/Keynote viewer; uploaded SVGs are rasterized for maximum compatibility.

`fit` semantics shared by renderer (`object-fit`) and writer (`srcRect` crop math): `fill` = stretch to box, `contain` = fit inside, letterbox, `cover` = fill box, crop. `alt` → `descr` attribute.

### 4.3 `chart`

```jsonc
{ "id": "s2.market", "type": "chart", "role": "chart",
  "box": { "x": 80, "y": 160, "w": 1120, "h": 480 },
  "chart": {
    "kind": "column",                       // column | bar | line | area | pie | doughnut
    "title": "Hours saved per quarter",
    "categories": ["Q1", "Q2", "Q3", "Q4"],
    "series": [
      { "name": "Hours saved", "values": [12, 19, 24, 31] },
      { "name": "Meetings avoided", "values": [4, 7, 9, 12] }
    ],
    "stacked": false,                       // bar/column/area only
    "legend": true, "dataLabels": false,
    "colors": ["#6366F1", "#8B5CF6"]        // optional series palette
  } }
```

- `series[i].values.length` must equal `categories.length`; every series is numbers.
- Pie/doughnut render the **first series only**; additional series are a warning.
- The chart is a **native chart**, never a bitmap: the writer emits a `c:chart` part with cached categories/values, series styling, a native plot type, and an embedded workbook (so PowerPoint can edit the data). The HTML renderer draws an equivalent SVG from the same spec.
- Chart text colors adapt to the slide background so labels stay readable on light and dark slides.

### 4.4 `shape` / lines

```jsonc
{ "id": "s1.box", "type": "shape", "role": "shape",
  "box": { "x": 80, "y": 120, "w": 320, "h": 200 },
  "shape": "roundRect",                 // rect | roundRect | ellipse | triangle | diamond | hexagon | star5
  "fill": "accent1",                    // color ref, hex, or "none"
  "stroke": { "color": "dk1", "width": 2, "dash": "solid" },
  "flipH": false, "flipV": false }

{ "id": "s1.arrow", "type": "shape", "role": "line",
  "box": { "x": 440, "y": 200, "w": 360, "h": 0 },
  "shape": "arrow",                     // line | arrow | elbow | curve | polyline | scribble
  "fill": "none",
  "stroke": { "color": "accent2", "width": 3, "dash": "dash" },
  "arrow": "end" }                      // end | start | both

{ "id": "s1.wave", "type": "shape",
  "box": { "x": 200, "y": 400, "w": 500, "h": 180 },
  "shape": "polyline",
  "points": [{ "x": 0, "y": 0.8 }, { "x": 0.4, "y": 0.1 }, { "x": 1, "y": 0.5 }] }
```

- Filled presets map to native `a:prstGeom`. `line`/`arrow`/`elbow`/`curve` map to native **connectors** (`p:cxnSp` with `line` / `bentConnector3` / `curvedConnector3`) and arrowheads (`a:headEnd`/`a:tailEnd`). A connector can have zero width or zero height and uses straight geometry in either case. The other span must be positive.
- To author exact endpoints with `add_shape`, pass `from: {x, y}` and `to: {x, y}` in slide pixels. The tool derives the stored box and flips from those points. Equal y values make a horizontal line and equal x values make a vertical line. The `end` arrowhead points toward `to`.
- `polyline`/`scribble` map to native **freeforms** (`p:sp` + `a:custGeom` path); `points` are normalised to the box and must contain at least two points.
- `flipH`/`flipV` map to `a:xfrm@flipH/@flipV`, so a connector drawn right-to-left/top-to-bottom keeps its arrow end.
- Stroke width is px (writer rounds to EMU). `dash` maps to `solid` / `dash` / `sysDot`.
- Shapes are decorative in v1 (no text body); use a text element for labels.

### 4.5 `table`

```jsonc
{
  "id": "s3.results", "type": "table",
  "box": { "x": 80, "y": 160, "w": 1120, "h": 420 },
  "columns": [2, 1, 1],              // relative weights; equal when omitted
  "rowHeights": [1, 1, 1, 1, 1],     // relative weights; equal when omitted
  "header": true,
  "rows": [
    [{ "text": "Model" }, { "text": "nDCG" }, { "text": "Memory" }],
    [{ "text": "Sparse-1B" }, { "text": "42.1" }, { "text": "38%" }]
  ],
  "style": { "headerFill": "accent1", "headerColor": "lt1", "borderColor": "dk2" }
}
```

- Cells are simple text with optional `bold`, `italic`, `color`, `fill`, `size`, `font`, `align`, `vAlign`. Rich paragraphs in cells are not in v1.
- `columns` and `rowHeights` are relative weights normalized to `box.w` / `box.h`; equal weights are the default.
- Every row must have the same cell count. Cell text overflow is a measured warning, not a silent resize.
- Tables export as native DrawingML `a:tbl` inside `p:graphicFrame` and remain editable in PowerPoint/Keynote.
- The agent tool `add_table` accepts `headers` + `rows`, or `document` + `table` to copy an extracted PDF table.

### 4.6 Background (slide-level)

```jsonc
"bg": { "color": "#0F172A" }                       // solid
"bg": { "image": "assets/bg.jpg", "fit": "cover" } // image (color behind = defaultBackground)
```

Absent `bg` → layout background → manifest `defaultBackground` → theme `lt1`. Renderer and writer implement identical semantics. **Both always resolve the effective background** — the exporter writes an explicit `p:bg` (`bg1` for the theme default) so viewers that ignore the master background (e.g. Keynote) still show the right color, and theme switches still recolor it.

### 4.7 Notes

`"notes": "string"` on a slide → notesSlide part. Plain text, no runs, v1.

### 4.8 Sequence diagram, flowchart, and timeline

The checker, HTML renderer, and PowerPoint writer use the same diagram geometry.
Carpenter stores the authored data, and PowerPoint export writes individually
editable shapes, connectors, and text boxes. Re-importing the PowerPoint file
into Carpenter brings back those objects as ordinary slide elements.

#### `sequenceDiagram`

```json
{
  "id": "s1.sequence", "type": "sequenceDiagram",
  "box": { "x": 100, "y": 150, "w": 1080, "h": 480 },
  "sequence": {
    "participants": [{"id": "client", "label": "Client"}, {"id": "api", "label": "API"}],
    "messages": [
      {"from": "client", "to": "api", "label": "Request"},
      {"from": "api", "to": "api", "label": "Validate"},
      {"from": "api", "to": "client", "label": "Response", "kind": "return"}
    ]
  }
}
```

Participants appear left to right and messages top to bottom, both in array
order. Message endpoints reference participant IDs. A message back to the same
participant draws a self-loop, and `kind: "return"` draws a dashed arrow.
`add_sequence_diagram` takes `participants` and `messages` as tool arguments.

#### `flowchart`

```json
{
  "id": "s2.flow", "type": "flowchart",
  "box": { "x": 100, "y": 150, "w": 1080, "h": 480 },
  "flowchart": {
    "nodes": [
      {"id": "ready", "label": "Ready?", "kind": "decision", "box": {"x": 0.1, "y": 0.3, "w": 0.22, "h": 0.24}},
      {"id": "ship", "label": "Ship", "kind": "process", "box": {"x": 0.66, "y": 0.31, "w": 0.22, "h": 0.22}}
    ],
    "edges": [{"from": "ready", "to": "ship", "label": "Yes"}]
  }
}
```

Node boxes use fractions of the enclosing flowchart box and must fit inside it.
Nodes can be processes, decisions, or terminators. Edges reference node IDs.
Carpenter chooses entry and exit sides and routes right-angle arrows around
node boxes. Set `fromSide` or `toSide` to `top`, `right`, `bottom`, or `left`
to pin an endpoint to that side. Leave room for routing and for edge labels.
`add_flowchart` takes `nodes` and `edges` as tool arguments.

#### `timeline`

```json
{
  "id": "s3.timeline", "type": "timeline",
  "box": { "x": 100, "y": 150, "w": 1080, "h": 480 },
  "milestones": [
    {"date": "2026-03-01", "label": "Launch"},
    {"date": "2026-01-05", "label": "Kickoff"},
    {"date": "2026-01-12", "label": "Draft ready"},
    {"date": "2026-01-12", "label": "Review begins"}
  ]
}
```

Use calendar dates in `YYYY-MM-DD` format. Input may be unsorted. The timeline
sorts dates and spaces markers in proportion to elapsed time. Milestones on the
same day share a marker. Labels use separate lanes when needed. Increase the box
or shorten labels when Carpenter reports a fit error. `add_timeline` takes
`milestones` and an optional `box`.

### 4.9 `composition`

```json
{
  "id": "s4.cards", "type": "composition",
  "box": { "x": 120, "y": 150, "w": 1040, "h": 400 },
  "layout": {"kind": "grid", "columns": 2, "gap": 20},
  "padding": 16,
  "children": [
    {
      "id": "s4.card", "type": "composition",
      "box": {"x": 0, "y": 0, "w": 400, "h": 200},
      "layout": {"kind": "container"},
      "padding": 20, "fill": "lt2", "stroke": {"color": "accent1"},
      "children": [{
        "id": "s4.card.title", "type": "text",
        "box": {"x": 0, "y": 0, "w": 340, "h": 50},
        "paragraphs": [{"runs": [{"text": "Next steps"}]}]
      }]
    },
    {
      "id": "s4.panel", "type": "shape",
      "box": {"x": 0, "y": 0, "w": 400, "h": 200},
      "shape": "rect", "fill": "accent2"
    }
  ]
}
```

| Layout kind | Placement |
| --- | --- |
| `row`, `column` | Use child sizes with optional `gap`, `wrap`, cross-axis `align`, and main-axis `justify`. |
| `grid` | Fill equal tracks in row order. Set `columns` and optionally `gap` and `align`. |
| `group` | Interpret child `x` and `y` as pixel offsets from the padded content origin. Array order sets stacking. |
| `container` | Align or stretch one child inside the padded content area. |

Where available, `align` accepts `start`, `center`, `end`, or `stretch`.
Rows and columns default to `start`. Grids and containers default to
`stretch`. Row and column `justify` accepts `start`, `center`, `end`, or
`space-between`. All layouts accept uniform `padding` and optional `fill`
and `stroke`. Children can be ordinary slide elements, diagrams, or nested
compositions. Each child's ID is unique across the deck. Slide placeholder
slots are available on top-level elements. `add_composition` takes the outer
box, layout, children, and optional styling.

### 4.10 Geographic map

```json
{
  "id": "s1.locations", "type": "map",
  "box": {"x": 100, "y": 145, "w": 1080, "h": 500},
  "map": {
    "region": "japac", "projection": "equalEarth", "style": "land",
    "pins": [{"longitude": 139.74946, "latitude": 35.68696, "label": "Tokyo"}]
  }
}
```

- `region` accepts `world`, `us` (contiguous states), `northAmerica`, `japac`,
  `pins` (fit to pins and heat points), `{country}` (Natural Earth name or numeric
  ISO code), or `{bounds:{west,south,east,north}}`. West greater than east means
  the bounds cross the antimeridian. Use the country view when only that country's
  land should appear. The coastline allowance keeps nearby harbor pins visible
  at their supplied coordinates on generalized country outlines.
- `projection` accepts `equalEarth`, `equirectangular`, `mercator`, and
  `orthographic`. The world defaults to Equal Earth and regional views default to
  equirectangular. An optional `center:{longitude,latitude}` sets the world view's
  center meridian and, for the globe, its center latitude. Mercator is limited to
  approximately ±85.05° latitude. The checker warns when the view hides a pin or
  overlapping labels leave too little room to display all of them.
- `style` accepts `political`, `land`, `elevation`, or `heat`. `borders` overrides
  the default country border visibility. Optional `landColor`, `waterColor`,
  `borderColor`, and `pinColor` accept theme slots or hex colors. `waterColor:"none"`
  reveals underlying artwork. Heat takes `heat:{points:[{longitude,latitude,weight?}],radius?,landOnly?}`.
  The radius is in slide pixels and the bands express relative density within
  this view. Elevation is presentation-scale relief from a smoothed 1° grid.
- `add_map` takes the map spec and optionally a slide box and mask. Use
  `lookup_map_location` with a city and optional country or administrative region
  to find representative coordinates and disambiguate names. Supplied decimal
  degrees remain unchanged across projection and region edits.

#### Reusable silhouette masks

Images, maps, and filled shape presets accept `mask: {kind:"ellipse"}`,
`{kind:"diamond"}`, or `{kind:"polygon",points:[{x,y},...]}`. Points are normalized
to the element box. The polygon closes implicitly and must be simple. The covered
region reveals the masked element, while the outside shows the layers below.
Use these as hard-edged masks on the individual elements of a composition.
PowerPoint exports clipped vectors and uses native picture geometry for masked
images. Arbitrary group masks and graduated opacity are outside this geometry model.

#### Map data

- Coastlines and national boundaries use [World Atlas 2.0.2](https://github.com/topojson/world-atlas),
  which packages Natural Earth 1:50m data. The boundaries reflect that dataset's
  depiction, and the geometry is generalized for slide-scale use.
- The local place index keeps the names, administrative areas, country codes, and
  representative coordinates from [Natural Earth populated places 5.1.2](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_10m_populated_places_simple.geojson).
  Its source SHA-256 is `fd3fa867a320cbd5c5b6bb5bc550afeec2939fb2cef688e508007282a55ac42f`.
- Relief uses the [GMT 1° Earth Relief grid](https://www.generic-mapping-tools.org/remote-datasets/earth-relief.html),
  derived from [SRTM15+](https://doi.org/10.1029/2019EA000658). The bundled values are
  little-endian signed 16-bit meters, in 181 rows from latitude −90° through 90°
  and 361 columns from longitude −180° through 180°. The input grid SHA-256 is
  `f7d59d629e66b28bc82db4f282d4414b58c728acf17b04ad2f419b1ea0a258d1`.

## 5. Rendering contract

The renderer is a **pure function of the IR**: same IR + loaded fonts ⇒ same pixels.

- Stage: `<div class="stage" style="width:1280px;height:720px;position:relative;overflow:hidden">`.
- Each top-level element renders as `div[data-id][data-type]` with absolute positioning. Diagram and composition children use pixel boxes computed by the shared geometry resolver. The background image sits in a stage-level layer.
- Text elements render paragraphs as block elements with CSS `list-style` for bullets; run styles map 1:1 (`font-weight`, `font-style`, `text-decoration`, `color`, `font-size: Npx`).
- Images: `<img>` with `object-fit: fill|contain|cover` — same crop math the writer does with `srcRect`.
- No responsive layout inside the stage; outer scaling uses CSS `transform: scale()` only (does not affect layout math).
- **The renderer is also the measurement oracle** (see checker). It must await `document.fonts.ready` before measuring, and expose: per-element `getBoundingClientRect`, text overflow (`scrollHeight/scrollWidth` vs box), and hit-testing (`elementFromPoint → data-id`) for click-to-prompt and inspect.

## 6. Checker contract

Three stages, each IR-agnostic in principle, JSON-native in practice:

1. **Schema** — JSON Schema validation. Hard reject. (Constrained decoding makes this ~free at generation time.)
2. **Static semantics** — pure functions over the tree.
3. **Measured semantics** — runs against the live renderer.

Output is a uniform diagnostic:

```jsonc
{ "level": "error",            // error | warning
  "code": "TEXT_OVERFLOW",
  "target": "s1.body",         // element id, or JSON Pointer when pre-id
  "message": "needs ~470px, box is 420px",
  "fixes": [ { "op": "replace", "path": "/elements/1/box/h", "value": 470 } ] }
```

`fixes` are **JSON Patch (RFC 6902) ops against the slide document** — the diagnostic and the repair share one format, so the eval loop is: *emit → check → apply fixes → re-check*, exit condition **zero errors** (warnings surfaced, never blocking).

### Codes (v1)

| Code | Stage | Level | Condition |
|---|---|---|---|
| `SCHEMA` | 1 | error | schema violation (target = pointer) |
| `ID_DUP` | 2 | error | element id not unique in deck |
| `LAYOUT_UNKNOWN` | 2 | error | `slide.layout` does not exist |
| `LAYOUT_DUP` | 2 | error | duplicate layout id |
| `LAYOUT_OFF_CANVAS` | 2 | error | layout slot box outside the canvas |
| `SLOT_UNKNOWN` | 2 | error | `element.slot` does not exist in the layout |
| `SLOT_DUP` | 2 | error | slot used by more than one element (or duplicate slot id) |
| `FURNITURE_OFF_CANVAS` | 2 | error | header/footer/date/page-number box outside the canvas |
| `FURNITURE_TEXT_LONG` | 2 | warning | furniture text is longer than its box can reasonably fit |
| `GEOM_OFF_CANVAS` | 2 | error | box not fully inside 0,0,1280,720 |
| `TEXT_EMPTY` | 2 | error | paragraph of only whitespace |
| `IMAGE_UNREADABLE` | 2 | error | src missing/undecodable |
| `CHART_EMPTY` | 2 | error | chart has no categories or series |
| `CHART_DATA_MISMATCH` | 2 | error | series values ≠ category count |
| `CHART_MULTI_SERIES` | 2 | warning | pie/doughnut ignores series after the first |
| `SHAPE_POINTS` | 2 | error | polyline/scribble has fewer than two points |
| `SEQUENCE_LAYOUT` | 2 | error | invalid participants or messages, or insufficient space |
| `FLOWCHART_LAYOUT` | 2 | error | invalid node geometry, edge endpoints, or routing and label space |
| `TIMELINE_LAYOUT` | 2 | error | invalid calendar date or insufficient label space |
| `COMPOSITION_LAYOUT` | 2 | error | content exceeds the assigned area |
| `COMPOSITION_SLOT` | 2 | error | a composition child references a slide placeholder slot |
| `TABLE_EMPTY` | 2 | error | table has no rows |
| `TABLE_SHAPE` | 2 | error | uneven rows, or column/row weights do not match |
| `TEXT_OVERFLOW` | 3 | error | measured text exceeds box |
| `TABLE_CELL_OVERFLOW` | 3 | warning | measured table cell text exceeds its cell |
| `GEOM_OVERLAP` | 2 | warning | element pairs intersect (advisory — overlap is often intentional) |
| `IMAGE_ASPECT` | 3 | warning | `fit:"fill"` distorts aspect ratio >5% |
| `CONTRAST_LOW` | 3 | warning | text color vs. background beneath < 4.5:1 |

## 7. pptx mapping (writer = pure function IR → OPC bundle)

| Dialect | OOXML target |
|---|---|
| `theme.colors` | `a:theme/a:themeElements/a:clrScheme` |
| `theme.fonts` | `a:fontScheme` major/minor Latin typefaces |
| theme color ref (`"accent1"`) | `a:schemeClr val="accent1"` |
| `layouts[]` | `ppt/slideLayouts/slideLayoutN.xml` + master `p:sldLayoutIdLst` |
| layout slot | layout `p:sp` with `p:ph type/idx` + `a:xfrm` + `a:lstStyle` |
| `slide.layout` | slide rel → `../slideLayouts/slideLayoutN.xml` |
| `element.slot` | `p:nvPr/p:ph` on the slide shape |
| effective default background | `p:bg` with `a:schemeClr val="bg1"` |
| `box` | `a:off` / `a:ext` (×9525) |
| slide `bg.color` | `p:bg/a:solidFill/srgbClr` |
| slide `bg.image` | `p:bg/a:blipFill` + media part + rel |
| text element | `p:sp` with `txBox="1"` |
| `paragraphs` | `a:p` elements |
| `level` | `a:pPr lvl="n"` |
| `bullet` | `buNone` / `buChar` / `buAutoNum` |
| `align` | `a:pPr algn="l|ctr|r|just"` |
| `runs` | `a:r/a:t` (XML-escaped), `a:rPr b/i/u/sz` |
| run `size` | `sz = px×75` (centipoints) |
| run `color` | `a:rPr/a:solidFill/srgbClr` |
| `vAlign` | `a:bodyPr anchor="t|ctr|b"` |
| image `fit:"fill"` | `a:blipFill/a:stretch` |
| image `contain/cover` | `a:blipFill/a:srcRect` crop percentages |
| chart element | `p:graphicFrame` → `c:chart` part + package rel |
| chart kind | `c:barChart` / `c:lineChart` / `c:areaChart` / `c:pieChart` / `c:doughnutChart` |
| chart categories/values | `c:strRef` / `c:numRef` caches + `Sheet1` formulas |
| chart series colors | `c:ser/c:spPr`; pie slice colors via `c:dPt` |
| chart data for editing | embedded `Microsoft_Excel_WorksheetN.xlsx` (real workbook, not an image) |
| chart text | `c:txPr` per element, color matched to the slide background |
| shape preset | `p:sp` + `a:prstGeom prst="rect|roundRect|ellipse|triangle|diamond|hexagon|star5"` |
| line/arrow/elbow/curve | `p:cxnSp` + `a:prstGeom prst="line|bentConnector3|curvedConnector3"` + `a:ln` arrowheads |
| polyline/scribble | `p:sp` + `a:custGeom/a:pathLst` + `a:noFill` |
| sequence diagram, flowchart, timeline | resolved text boxes, shapes, and connector segments |
| composition | resolved native children in layout order, preceded by a backdrop when styled |
| table | `p:graphicFrame` → `a:tbl` + `a:tblGrid` + `a:tr/a:tc` |
| table cell text | `a:txBody/a:p/a:r`; header/fill via `a:tcPr` |
| shape fill/stroke | `a:solidFill` / `a:noFill` / `a:ln` (`a:prstDash`) |
| `flipH`/`flipV` | `a:xfrm@flipH` / `@flipV` |
| slide transition | `p:transition` + `p:fade` / `p:push` / `p:wipe` / `p:zoom` (spd fast/med/slow) |
| deck furniture | text `p:sp` boxes appended to every visible slide |
| page number | resolved text (`1`, `1 / 12`, `Page 1`) at `start + index` |
| notes | notesSlide part |
| element order | `p:spTree` child order |
| deck title/author | `docProps/core.xml` |

The writer emits a **theme part from the deck manifest**, plus a slide master and one layout part per `layouts[]` entry. Runs/backgrounds with theme refs become `a:schemeClr`; explicit hex stays RGB. The renderer resolves the same chain, so theme switches affect everything that references slots and leave explicit overrides fixed.

## 8. Versioning & extension policy

- `"version": 1` frozen. Additive changes bump minor; any change that alters meaning of existing documents bumps major.
- Unknown properties are **rejected** (no silent pass-through — the anti-OOXML lesson).
- Escape hatch: an `ext` object on elements/slides/manifest, reserved for tool-private metadata, never rendered, never exported. Schema-defined features must go through real versioning.

## 9. Open questions for the PoC

1. **Font availability on the viewer's machine** — the default deck theme uses Arial so exports are portable; custom theme/run fonts are names only in the PPTX and viewers fall back if absent. The editor renders from the self-hosted catalog; PowerPoint may substitute. Future: warn on missing fonts or offer embedded-font licensing.
2. **Bullet metrics** — master `lstStyle` indents must match renderer CSS padding exactly; needs one calibration pass.
3. **Overlap warning noise** — decide threshold or drop after first dogfood.
4. **Markdown → runs** helper (inline `**bold**` in agent output) — parser lives where: agent-side convention or compiler frontend?
5. **Multi-slide transactions** — patch format spans one slide doc today; deck-level ops (reorder, delete) target the manifest. Confirm the two-doc patch model holds in practice.
6. **Baked vs inherited layout geometry** — v1 bakes layout boxes into slides (deterministic); true placeholder inheritance (layout edits reflow existing slides) is deferred.
7. **Presenter view + notes** — Present currently mirrors the slide fullscreen; a second-display presenter view with notes/timer is deferred.
8. **Shape editing UX** — v1 inserts/draws shapes and exposes fill/stroke via the dialect/agent; a direct fill/stroke inspector and connector routing handles are deferred.
