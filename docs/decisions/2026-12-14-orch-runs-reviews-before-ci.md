# orch runs its reviews before GitHub CI: local authority with affected tests

**Reverted 2026-12-16.** orch's own `factory.json` is back under `authority: ci` with the four fast
checks; the "ORCH opt-in" of
[2026-11-22-ci-authoritative-verification](2026-11-22-ci-authoritative-verification.md) stands
again. Measured on orch's jobs: local verify went from 3.4 to 4.3 min a day on average
(2026-12-12 to 12-14) to 19.8 min (12-15) and 37.1 min (12-16), longest 81 min; finished jobs
from 9 to 18 a day to 2 to 6. A change to a widely imported module selected about 290 of 338
test files, which took about 70 minutes on this machine (GitHub's sharded CI runs the whole
suite in about 13), and the machine-wide verification lock held every other job's verify
meanwhile. The text below is kept as the record of what was tried.

Supersedes the "ORCH opt-in" part of
[2026-11-22-ci-authoritative-verification](2026-11-22-ci-authoritative-verification.md) (orch's
own `factory.json` under `authority: ci`). The `ci` mode itself stays, for other repositories.

**Decision.** orch's own `factory.json` drops `verification.authority` (absent means `local`) and
adds a fifth required check after typecheck, lint, format, and build:
`npx vitest run --changed origin/main --passWithNoTests` (`affected-tests`) with a `timeoutMs` of
1800000; an orch job then runs build → local verify (fast checks plus the tests the change
affects) → simplify → reviewers → gate → approver → PR → GitHub CI (the full suite, Windows
shards) → merge. This is a policy change, not a new mode: the `local` order already exists in
`transition`, and no code changed (ticket 0511).

## Evidence

117 orch jobs since 2026-12-07 under `ci`: review took 3.4 min median, CI 15.3 min median (P90
21 min) per run; 264 CI runs, about 2.4 per job, because CI ran before review and again after
each of the 68 rework rounds; CI per job 18.9 min median, P90 59 min. Running reviews first
leaves one CI run per job in the common case.

## Costs accepted

- Reviewers judge a commit whose full suite has not run; a failure the full suite finds costs a
  rework, review, and approval round late.
- `--changed` follows imports only: tests that spawn the CLI (`node src/cli/main.ts`) or read a
  file from disk (such as `factory.json` or a decision) are not selected, so they can fail first
  in CI.
- A broad change (or a change to a Vitest force-rerun trigger such as `package.json` or the
  Vitest config) makes the affected set approach the full suite, which took 23.5 min locally.
- `--changed origin/main` diffs against the current tip of `origin/main`, not the merge base, so
  after a base fetch upstream files count too: more tests, never fewer.

Gain: a reviewer's finding (including a secret or a sensitive path) is seen before the branch is
pushed to GitHub, not after.

## Why `timeoutMs` is 1800000

A check's default timeout is 10 minutes (`DEFAULT_TIMEOUT_MS` in `src/core/verification.ts`); a
broad change's affected set approaches the full suite. 30 minutes is the value the `regression`
command already uses.

Update 2026-12-16: raised to 3600000, the cap (`MAX_TIMEOUT_MS`). Ticket 0495 changed
`src/ops/tickets.ts` and `src/server/http.ts`, selected 287 of 338 test files, and timed out at
30 minutes in seven verify runs, alone on the machine as well. A change broader than 60 minutes
of local tests is ticket 0521.

Update 2026-12-16, later: 0495 timed out at 60 minutes too (runs 1242 and 1243, nothing else
running), and its branch does not slow the tests (`tests/ci-rerun.test.ts` took 333 s on main and
352 s on the branch). `MAX_TIMEOUT_MS` is raised to three hours and `affected-tests` to 7200000.
The machine-wide verification lock is held for the whole run, so a broad change blocks every
other job's verify that long: ticket 0521 is the fix, this is the stopgap.

Update 2026-12-17: `MAX_TIMEOUT_MS` is back to one hour (3600000), ticket 0531. PR #422 reverted
the local `affected-tests` check, so no local check needs more: the longest takes about 2
minutes and `regression` is 1800000. A longer cap only lets a stuck check hold the machine-wide
verification lock that long.

## Why `regression` stays

The bug-fix regression gate (`regressionRefusal` in `src/ops/verify.ts`, decision
[2026-11-25-bug-regression-evidence](2026-11-25-bug-regression-evidence.md)) is independent of the
authority and runs only for bug jobs. It proves a test fails at the merge base and passes at HEAD,
which affected tests do not, so it is kept unchanged.

## Follow-up measurement

To be filled in after the merge and the policy's acceptance: the next 10 orch jobs, measured with
`orch metrics --since <merge date>`.
