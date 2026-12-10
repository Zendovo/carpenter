# Agent evaluation reviews

Keep a dated directory for each evaluation cycle, for example
`2026-11-22-agent-loop/`. Use a suffix for another cycle on the same day.

Each cycle should contain a `report.md` describing the objective, source revision
and dirty-worktree status, assigned runner/reviewer models, generation model,
commands and budgets, artifact locations, findings, independent verification,
fixes, validation, and unresolved work. Preserve the individual reviewers'
findings alongside the report. Distinguish live model output, scripted smoke
output, and findings obtained from code inspection.

Version concise, sanitized Markdown reports and reusable regression tests with
the implementation they explain. Keep raw conversations, checkpoint databases,
generated decks, screenshots, credentials and local user/project data out of Git;
the default `tmp/agent-evals/` artifact location is ignored. Inspect reports for
secrets and private account details before committing them.

Do not treat an offline smoke pass as a model-quality result. A blocked live run
must remain recorded as blocked. Prefer fresh output directories and the same
case versions when comparing a baseline with a fix. This folder defines a repeatable
manual process; no recurring automation is scheduled.
