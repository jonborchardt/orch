# `ci` authority needs GitHub-required checks on the base branch

Refines 2026-11-22-ci-authoritative-verification.

**Decision.** Under `verification.authority: "ci"`, `reconcileCi` takes GitHub's verdict only when
`requiredChecksFor` returns a non-empty list for the job's base branch. The rule is the pure
`requiredChecksGate(authority, configured)` in `src/core/ci.ts`: `confirmed`, `none-required`
(GitHub answered and requires nothing), or `unreadable` (the settings could not be read). For an
open, own, current PR head that is not confirmed, the job escalates to `needs-human` on that
observation, before any wait, re-run, rework, or completion, with outcome `unconfirmed` on
`ci.observed` and in the result. The stored rollup is `ciStatus: pending` with `ciHead` the head,
whatever the reported checks said. The reason names the base branch, says which of the two cases
it is, and gives both ways out: require the full-suite check(s) on the base branch (branch
protection or a ruleset) and `resume --to ci`, or set `verification.authority` to `local`.
`local` authority is unchanged, including its `none` escalation and the human close-out.

**Why.** Without a required list `evaluateChecks` treats whatever checks reported as the required
set (`configured: false`) and can answer `passing`. Under `local` that is a second opinion after
the full local run; under `ci` it is the only full test run, so a repository with one unrelated
green check, or a token that cannot read the settings, passed work nobody tested (ticket 0366).
The documentation only advised against it. `pending` is stored because an unconfirmed read is not
a verdict: `passing` would open review, approval and the merge; `none` would offer the close-out
without CI and Re-trigger CI; `failing` would show repair-budget copy for a non-defect.

**Not done.** orch does not check that the required checks run the full suite (not knowable), does
not refuse earlier (`orch init`, `verify`, policy acceptance), does not wait or retry when only
the settings endpoints fail (a full outage still throws and uses the controller's backoff), and
adds no strict or up-to-date requirement for auto-merge. `requiredChecksFor` is unchanged, so a
failed classic read beside an empty rulesets answer reads as "none required"; both cases stop the
job. A PR a human already merged is recorded as before.
