# Record test counts per check and flag a drop against the base

Ticket 0279. Extends the test coverage items of `042-sensitive-paths-are-labelled-not-blocked.md`
(ticket 0278); nothing there changes.

**Decision.** `orch verify` stores tests passed, failed, and skipped on each `verification_checks`
row when the check's captured stdout ends with a Vitest or Playwright list/line summary
(`parseTestSummary` in `src/core/flake.ts`), and nulls otherwise. `testCountItems` in
`src/ops/verify.ts` compares a job's passing run with its base run, the newest passed run of the
same repository and policy fingerprint whose head is the merge base or an ancestor of it, and
yields an item per check that ran fewer tests or skipped more. The items join the coverage list,
so review and approve require a justified `Test coverage changes` entry for each, and the receipt
lists them. The gate, the `/factory` plan, and the receipt all call the one function.

**Why "ends with".** A log that does not end in its runner's summary is not evidence of how many
tests ran: a later step or a second runner could hide which summary belongs to which suite. A
composite script, or a failed run with an `npm error` trailer on stdout, records nulls and flags
nothing. The saved log wraps stdout and stderr in orch's own headers, so the rule is applied to
the stdout section as saved.

**Why ancestry.** "The base" is the history the job branched from. A passed run whose head is an
ancestor of the merge base ran that history. Merged-jobs-only (`prState = 'merged'`) was the
alternative; ancestry is the direct reading. A repository that squash-merges has no job head on
the base branch, finds no base run, and is not covered (fail-open). Candidates are capped at the
newest 20, one `git merge-base --is-ancestor` each.

**Limits.** Under authority `ci` without a local test check (this repository) nothing is recorded,
so nothing is flagged; CI's counts are not read. Labels carry the counts, so a newer base run
changes an item and needs a fresh entry, as every coverage item is recomputed for HEAD. Existing
rows are not backfilled.
