# Run-ending outcomes are narrowed to what hits every ticket

**Decision.** Of the nine stop codes that ended a controller's run, four still always do, in
`RUN_ENDING_CODES` (`src/core/workflow.ts`): `usage-limit`, `api-unreachable`, `orch-rebuilt`,
`bad-config`. The other five end it only when they are not one ticket's or one repository's
matter, and the pure `endsRun` beside the lists is the only place that decides, from facts the
caller reads from the session record (`ends` in `src/ops/run.ts`):

- `github-unreadable`, `checkout-timeout` (`REPO_ENDING_CODES`) concern one repository. A
  session over that one repository ends as before (`checkout-timeout` resumable, with its ticket
  in flight). A session over every repository (`session.repo === null`) suspends the repository:
  its other tickets are neither started, resumed, nor taken again, and the queue goes on with the
  other repositories. The suspension is derived from `session.results` (code and `repo`), so it
  holds across `orch resume` and needs no table; the summary lists it under "Suspended
  repositories".
- `github-refused` ends the run only when `transientGitHubError` calls its recorded reason
  transient, which `merge` returns once its bounded backoff is spent: GitHub is down for every
  ticket. Any other refusal (a rule, a permission) concerns that PR. The code is the same in both
  cases, so job evidence and the dashboard are unchanged.
- `merge-no-answer` never ends the run: that job's merge got no answer.
- `claude-failed` passes the ticket over the first time. When the result that ended just before
  it in the session was `claude-failed` on another ticket, claude cannot start at all, and the
  run ends. "Just before" is the order of `session.results`, so it needs no counter and holds
  across `orch resume`.

A passed-over `github-refused` or `merge-no-answer` ticket is taken again by `retake`
(`src/core/retake.ts`) when its PR changed on record or once after another ticket ended, two
attempts per session at most. `claude-failed`, `github-unreadable`, and `checkout-timeout` have
no retake condition. `orch do` is unchanged: it ends at its one ticket.

This supersedes 2026-11-23-queue-ends-only-on-run-wide-outcomes on which codes end the run, and
adds two rows to the retake table of 2026-11-29-passed-over-tickets-are-reconsidered.

**Why.** An unattended `orch start` over several repositories stopped whole on one PR a merge
rule refused, or on one repository whose checkout or GitHub access was broken, with ready tickets
elsewhere left untouched until a person started a new session. The earlier decision already noted
that `github-refused` "can be a per-PR refusal"; the transient test the backoff uses tells the
two apart without a new code. One `claude-failed` can be one worktree's problem; two in a row on
different tickets is the cheapest sign that it is not.

**Limits.** No wait and no loop is added: a refused merge gets one more attempt, not a retry
schedule. A suspended repository stays suspended for the session; only a new `orch start` tries
it again, and nothing lifts a suspension earlier. `prState` and `ciHead` change only when
something reads GitHub, so "once after another ticket ended" is the condition that usually fires
for a refused merge. A refusal message matching no pattern of `transientGitHubError` counts as
not transient (the rule is biased toward refusal), so an unknown GitHub outage message passes
tickets over one by one, each with two attempts, instead of ending the run at once.
