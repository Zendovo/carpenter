# Themes & layouts — internal notes

Status: v1 implementation (themes + baked layouts) is in place. This file records
what exists, why it exists, what we learned about PowerPoint, and what should be
revisited before calling themes "finished".

## 1. How PowerPoint actually does it (research summary)

PowerPoint is a theme → master → layout → slide inheritance chain:

```
theme part (ppt/theme/themeN.xml)
  color scheme: dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink
  font scheme: major + minor Latin/EA/CS typefaces
  format scheme: fill/line/effect/background style matrices
        ↓ referenced by
slide master (p:sldMaster)
  theme relationship, background, placeholder shapes, p:clrMap, p:txStyles
        ↓ referenced by
slide layout (p:sldLayoutN.xml)
  layout type/name, background, placeholders (p:ph type/idx) with boxes/styles
        ↓ referenced by
slide (p:sld)
  layout relationship, content, direct formatting/overrides, optional p:bg
```

Key facts that shaped our design:

- A **theme does not contain layouts**; the master does. A theme package usually
  ships a master + layouts, but the inheritance chain is separate.
- Inserting a new slide from a layout creates a slide that **references the
  layout**, instantiates empty placeholders, and inherits colors/fonts through
  master → theme. This is why a new slide is "already themed".
- Theme colors in content are `<a:schemeClr val="accent1">`, not RGB. Theme fonts
  are `+mj-lt` / `+mn-lt`. Explicit `<a:srgbClr>` and direct formatting do **not**
  change when the theme changes.
- Layout placeholders with `p:ph` may omit `a:xfrm` and inherit geometry. If a
  slide placeholder has an explicit `a:xfrm`, it has direct positioning.
- Background resolution is slide `p:bg` → layout → master → theme background
  style/`bg1` (with `p:clrMap` mapping `bg1`/`tx1` to scheme slots).
- Theme font names are not embedded by default. Missing fonts fall back in the
  viewer. Apple Quick Look in particular renders placeholder text with a serif
  fallback even for a reference python-pptx deck; that is a preview limitation,
  not a signal that the theme part is wrong.
- Native charts use theme accents via `schemeClr`; chart text is its own
  `c:txPr`/series-level formatting and can diverge from slide text.

## 2. Current dialect model

Deck manifest additions:

```jsonc
"theme": {
  "name": "Studio Light",
  "description": "...",
  "colors": { "dk1": "#0F172A", "lt1": "#FFFFFF", /* 12 slots */ },
  "fonts": { "major": "Arial", "minor": "Arial" }
},
"layouts": [
  {
    "id": "title-body",
    "name": "Title and body",
    "background": { "color": "lt2" },      // optional, color-only
    "slots": [
      { "id": "title", "placeholder": "title", "box": {...},
        "style": { "font": "major", "size": 40, "bold": true, "color": "dk1" } },
      { "id": "body", "placeholder": "body", "idx": 1, "box": {...},
        "style": { "font": "minor", "size": 20, "color": "dk1" } }
    ]
  }
]
```

Slides add `layout?: string`; elements add `slot?: string`. A run color and
background color are `ColorRef` = hex **or** a theme slot. Chart palettes and
layout slot styles use the same type.

Default layouts: `title`, `title-body`, `section`, `two-column`, `blank`.
`DEFAULT_LAYOUT_ID = "title-body"`.

Empty placeholders are text elements with `slot` and `paragraphs: []`. The
schema allows empty paragraph arrays; the checker exempts slotted text from
`TEXT_EMPTY`. The app renders a “Double-click to add text” hint; the writer emits
an empty `p:sp` with `p:ph`, so PowerPoint shows its native placeholder prompt.

## 3. Current decisions (and why)

| Decision | Rationale |
|---|---|
| Native 12 color slots, not a semantic palette | Direct mapping to OOXML; theme switching works in PowerPoint without a translation layer. |
| `ColorRef` = hex or slot | Keeps explicit overrides possible, while enabling theme-driven content. |
| Layout geometry **baked** into slides | The dialect's core invariant is absolute geometry + deterministic checker/renderer. Inherited boxes would require optional boxes and a resolution pass on every edit. |
| Writer still emits real layouts + `p:ph` + slide→layout rels | PowerPoint's New Slide gallery works and new slides are themed, while existing slides remain deterministic. |
| Layout slot `a:lstStyle` + baked runs | Empty placeholders inherit layout type styles; filled content carries explicit run formatting. |
| Default background emitted as `bg1` | Theme-reactive, and fixes the Keynote black-background issue (explicit `p:bg` rather than master-only). |
| Theme default fonts Arial | Portability. Inter/Plus Jakarta are editor-chrome fonts; exported decks should not silently fall back to serif. |
| “No theme” is an Office-default preset | OOXML always needs a theme part. “No theme” means no custom palette/fonts, not a missing part. |
| Charts default to accent slots | A theme switch recolors native charts. |
| Theme changes are undoable manifest commits | Same history pipeline as slides; no special case. |

## 4. Current implementation map

Dialect:
- `packages/dialect/src/types.ts` — `Theme`, `Layout`, `LayoutSlot`, `SlotStyle`, `ColorRef`, `slide.layout`, `element.slot`.
- `packages/dialect/src/theme.ts` — presets (`Studio Light`, `Studio Dark`, `Warm Paper`, `No theme`), default layouts, `effectiveBackground`, `slideLayout`, `findSlot`, `resolveColor`, `layoutPlaceholderElements`.
- `packages/dialect/src/check.ts` — schema stage + layout stage (`LAYOUT_UNKNOWN`, `LAYOUT_DUP`, `LAYOUT_OFF_CANVAS`, `SLOT_UNKNOWN`, `SLOT_DUP`), slotted `TEXT_EMPTY` exemption.
- `packages/dialect/schema/deck.schema.json` — theme/layout/colorRef/slot schema.

Renderer:
- `packages/renderer/src/render.ts` — resolves theme fonts/colors/backgrounds; slot style fallback; `data-empty` hints; per-deck CSS font variables.
- `packages/renderer/src/chart.ts` — resolves theme accents in SVG.
- `measure.ts` callers pass `effectiveBackground`.

Writer:
- `packages/writer/src/theme-build.ts` — `themeXml`, `slideMasterXml`, `slideLayoutXml`, rels, placeholder shapes.
- `packages/writer/src/write.ts` — dynamic theme/master/layout parts; slide→layout rel; `p:ph` on slotted shapes; `bg1` backgrounds; theme colors/fonts.
- `packages/writer/src/chart.ts` — scheme colors for series/pie points; theme fonts.

Server:
- `state/store.ts` — seed theme/layouts; `newSlide(p, title?, layoutId?)`; `trySetTheme`.
- `routes/projects.ts` — `POST /projects/:id/theme`.
- `routes/slides.ts` — `POST /projects/:id/slides {layout, title?}`.
- `agent/tools.ts` — `read_deck` includes theme/layouts; `add_slide {layout, title?}`; `add_chart`.
- `agent/prompt.ts` — theme/layout guidance.

Web:
- `TopBar.tsx` — palette menu (4 presets, descriptions, swatches, active check).
- `SlideRail.tsx` — layout menu; empty placeholder selection.
- `StageView.tsx` — empty placeholder hints, slot-aware text editor.
- `actions.ts` — `addSlide(layout)`, `applyTheme(theme)`.
- `styles.css` — menus, empty hints, theme descriptions.

## 5. Verified behavior

- `npm test` covers theme resolution, layout validation, empty placeholders, writer theme/master/layout parts, placeholder shapes, scheme colors, theme switching, agent layout slides.
- Exported PPTX read by **python-pptx**: 5 layouts with expected names; slides report `CENTER_TITLE` / `TITLE` / `BODY` placeholders.
- Apple Quick Look renders light and dark themed layouts; theme background/text switch; layout placeholders show.
- The app: layout menu adds a two-column slide with 3 empty placeholders; double-click title opens a 40px slot-styled editor; typing commits; theme switch dark→light updates background/text; checks stay clean.
- `bg1` default background fixes the previous black-background issue in Apple’s importer.

## 6. Known limitations / quirks

- **Baked layouts**: editing a layout does not reflow existing slides. A “reset to layout” action is not implemented. PowerPoint direct formatting behaves similarly, but this is a conscious simplification.
- **No custom theme editor**: four presets only. No arbitrary palette/font editing in the UI. The dialect supports custom themes; only the UI is missing.
- **PPTX theme import is basic**: imported decks get the source theme's colors/fonts and native slides, but original masters/layouts are not preserved; imported slides use the blank layout and new slides use the app's layouts.
- **Theme fonts**: names only; missing fonts fall back. Quick Look shows serif fallbacks even for reference decks; Keynote/PowerPoint should resolve Arial/Calibri correctly.
- **No theme**: implemented as an Office-default preset, not as an absent theme part. OOXML requires a theme part.
- **Chart text**: chart series use scheme accents, but chart title/labels use explicit resolved colors (needed for readable dark charts in Apple’s importer). A PowerPoint theme switch will not recolor chart text.
- **Chart area border**: Apple’s importer draws a light border around chart areas regardless of `c:spPr` noLine; PowerPoint respects the noFill/noLine.
- **Image/chart placeholder slots**: the model/writer support them, but new-slide insertion materializes only text slots. Default layouts are text-only.
- **Layout gallery** is a list, not visual thumbnails.
- **Theme colors in layout backgrounds** are supported; layout background images are not.

## 7. Redesign / revisit list

1. **Semantic theme layer vs native slots** — native slots are correct for OOXML but awkward for users (“primary”, “surface”, “muted”). Consider a semantic layer that maps deterministically to the 12 slots, with raw-slot escape hatches.
2. **Custom theme editor** — palette/font editing, live preview, theme duplication, per-deck theme packages.
3. **True placeholder inheritance** — optional `box` for slotted elements; compile/resolve pass; layout edits propagate; “Reset to layout”.
4. **Theme/layout import from PPTX** — parse theme, master, layouts and placeholders; preserve or map to our model; round-trip fidelity is hard.
5. **Font strategy** — font whitelist, availability warnings, metric-compatible fallbacks, optional embedding (licensing).
6. **“No theme” semantics** — decide whether it should remove theme refs/backgrounds from the manifest or keep the Office-default preset; current choice is documented above.
7. **Theme scoping** — per-section themes / multiple masters; currently one master + one theme per deck.
8. **Chart theming** — theme-driven chart text and chart-area styling; Apple importer behavior.
9. **Layout authoring** — visual layout editor, slot roles, image/chart slots, slide “reset”.
10. **Theme switching and explicit overrides** — surface a warning when a theme switch cannot affect explicit hex values; offer “convert to theme colors”.
11. **Theme + background compatibility** — continue testing `bg1`/`schemeClr` in Keynote vs PowerPoint; decide whether layout backgrounds should be baked or inherited.
12. **Accessibility** — contrast checks against theme colors and layout backgrounds; font-size/role warnings.

## 8. Useful experiments / commands

- Generate a themed deck with layouts: `npx tsx packages/cli/src/index.ts export <deckDir>`.
- Inspect PPTX structure: `unzip -l deck.pptx`, `unzip -p deck.pptx ppt/slides/slide1.xml`.
- Read with python-pptx: `Presentation(path).slide_layouts` and `slide.placeholders`.
- Quick Look thumbnails: `qlmanage -t -s 1400 -o out deck.pptx` (font/pie previews are not authoritative).
- Theme unit tests: `npm test -- packages/dialect/test/dialect.test.ts packages/writer/test/writer.test.ts`.

## 9. Open design questions

- Should a theme own layouts, or should layouts be deck-level (current)?
- Should theme switching rewrite explicit colors or leave them as overrides (current)?
- Should layout geometry be baked (current) or inherited?
- What does “No theme” mean for backgrounds and typography?
- Do we expose PowerPoint’s 12 slots directly, or semantic tokens that map to them?
- How much of a PPTX’s original theme/master/layout should import preserve?

These are the main things to settle before the next themes pass.
