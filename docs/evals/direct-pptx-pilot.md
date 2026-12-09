# Direct PPTX evaluation pilot

This pilot compares Carpenter's JSON deck plus export with an editor that writes native PPTX package parts. The arms use the same API agent loop, tool names, prompt, limits, and artifact grader. The JSON arm uses Carpenter's existing mutation handlers and writer. The direct arm starts from the exact same exported fixture and commits native part changes. Only the fixture is produced by the writer in the direct arm. Object-level XML and workbook serializers are shared for matching chart and table defaults.

## Run

```sh
npm ci
npm run eval:pptx -- --demo --no-render
npm run eval:pptx -- --case revision --repeat 3
```

The rendered run requires LibreOffice (`soffice`) and Poppler (`pdftoppm`). Pass `--soffice` or `--pdftoppm` for nonstandard locations. A live run uses Carpenter's configured API provider. `--no-render` is for structural diagnostics and produces no live pass result. The scripted provider creates intentionally sparse narrative and quantitative decks and tests tool and artifact plumbing.

Results are local under `tmp/pptx-eval/` or a fresh `--out` directory. Each pair contains both input and final PPTX files, traces, assessments, and optional slide renders, obtained through the same renderer. The summary records the case, prompt, tool contract, limits, code revision, renderer, arm order, and token coverage. The token delta is direct minus JSON and is absent when either arm lacks complete reported total-token usage. Review visual quality and perform edit-and-save checks on copies of the delivered files before drawing an overall conclusion.

## Pilot scope

The initial three cases are narrative creation, quantitative creation, and a scoped revision. Revision version 2 requires preservation in the shared PPTX deliverable. Both editors offer slide reads and spatial lookup, text and notes edits, slide mutation, native chart and table insertion, solid backgrounds, inspection, and the shared PDF retrieval tools. The fixture set currently contains no PDF case. The experiment excludes image backgrounds, general shape and image creation, semantic diagrams and composition, transitions, managed furniture, and edits to existing charts and tables. Supported part-level operations use stable aliases during a run. Preserving aliases and semantic metadata after arbitrary external edits remains future work.

The common grade reads native package parts, checks quantitative chart data in both the XML cache and related workbook, checks table cells, and compares unedited revision slides and dependencies with the seed. Fresh screenshot evidence comes from the revision shown to the editor. Human visual grading and edit-and-save scores remain unscored fields in pilot runs.
