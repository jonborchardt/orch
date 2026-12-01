# Keep a history of failing tests across jobs, as labels

Ticket 0280. Decision
[2026-11-18-flag-likely-flaky-verification-failures](2026-11-18-flag-likely-flaky-verification-failures.md)
wrote a `verification.flaky` event only for the runs it flagged and ended with "no cross-job
aggregation"; `currentFlakes` compares only the newest flag of unfinished jobs. So orch could not
say whether a failing test was new with the job, already failing on the base, or intermittent
everywhere, and "the per-repository intermittent-failure rate" had no source.

**Decision.** Every failed `orch verify` run records the failing tests its saved check logs name
(`parseFailures`, unchanged: Vitest and Playwright), flagged or not, one row each in
`verification_failures`: run, check, file (worktree-relative when it can be), test name (empty for
a whole file), and `changed`. `changed` is true when the job's changed files include the test file
or a file with the same stem once `.test`/`.spec` is removed (`tests/flake.test.ts` and
`src/core/flake.ts`), false when they do not, and null when that is not known. Every check of the
run that did not pass and has a log is read, not only the first required one. `orch verify
backfill` writes the same rows for earlier runs from the logs still on disk, once, by hand.

One pure function, `classify` in `src/core/flake-history.ts`, gives a test a class over its
failures in a window of days (30 by default), first match wins:

| Class                  | Rule                                                                          |
| ---------------------- | ----------------------------------------------------------------------------- |
| `baseline`             | a failure in a run whose head was its merge base: the job had no commits      |
| `intermittent`         | a failure where the job did not change it, and a run passed on that same tree |
| `regression-candidate` | every failure is in a job that changed the test file or its subject           |
| `unknown`              | anything else                                                                 |

"Passed on the same tree" is any passed run of any job with the failing run's tree and policy
fingerprint. `orch verify history [--repo] [--test] [--days]` prints the tests with their failure
count, job count, last failure, and class; the job's Verification tab shows the class beside each
failing test of a run.

**This lifts the earlier limit, and only that.** The history aggregates across jobs and commits.
It stays a label for a human, like the flag: no run status, validity, gate, retry, or transition
reads a row or a class; `flagFlakes`, `currentFlakes`, `verification.flaky`, `plan.flake`, and the
integrate-first hint are unchanged; no event type is added. The rows are derived from saved logs
and are not job state, so writing them takes no owner token, and `backfill` may write them for
jobs it does not own.

**Limits.**

- Only `orch verify` logs are read. A repository whose tests run in CI (`authority: ci`, as orch
  itself) records almost nothing; reading CI logs would need a source column and is not done.
- orch runs nothing on the base branch, so `baseline` needs a job that verified before its first
  commit and will be rare.
- A test failing in many jobs that did not change it, never rerun on the same tree, is `unknown`,
  not `intermittent`; its failure and job counts still show it.
- The subject rule is a file-name heuristic. It can miss a subject or match an unrelated file; it
  only moves a label.
- Back-filled `changed` is null when Git no longer has the commits or the run's policy was an
  authorized one, so those rows support only `baseline` or `unknown`.
- A capped log may have lost failure lines, as before.
