# build.md carries the accessibility checks when the accessibility reviewer runs

Ticket 0480.

The accessibility reviewer's findings were the most common reason for a repeated review round,
and most of them are measurable: an axe or Playwright scan, a contrast ratio, an accessible name, a
focus position. The builder now makes those four checks itself before the first review, fixes what
they show inside the build visit, and records them in `build.md` under `Accessibility checks`
(`agents/factory-builder.md`). The reviewer still runs and decides; nothing it blocks on changes.

**Conditional on the job, enforced in the gate.** The heading is required only on a `full` job whose
plan runs the accessibility reviewer, so it cannot be a fixed entry of `ARTIFACT_RULES`. Like
`Sensitive changes`, it is checked in `register` in `src/ops/gates.ts`, at every registration of
`build.md`, rework rounds included. The pure rule is `needsAccessibilitySection` beside the artifact
rules in `src/core/artifact-rules.ts` (the heading is `ACCESSIBILITY_HEADING`), and the reviewers
come from `reviewersForFiles` in `src/core/roles.ts`, the one function `planJob` also uses, on the
committed diff (the tree is clean for `build.md`) and the user's `uiPatterns`. Only presence of the
heading is checked, as for every artifact rule.

**The `--ui|--no-ui` override is ignored.** `orch factory next --ui|--no-ui` is per call and not
stored on the job, so the gate cannot see it. A session that forces `--no-ui` on a UI diff is still
asked for the heading (the builder writes the checks as not applicable); one that forces `--ui` on
a non-UI diff is not. Persisting the override would need a schema change for no measured gain.
