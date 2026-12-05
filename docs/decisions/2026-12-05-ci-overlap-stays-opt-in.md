# CI overlap stays opt-in; no second Claude child yet

Ticket 0291, step 7 of [ci-overlap.md](../ci-overlap.md). Evidence:
[ci-overlap-report.md](../ci-overlap-report.md), `github.com/jonborchardt/orch` up to
2026-12-05T18:00Z: 26 finished jobs at setting 2 against 27 in the window just before it
(162 in the full setting-1 baseline).

**Two-builder mode: do not proceed.** No mode with two Claude children at once is built now, and
no ticket is filed for one. The report shows none of the five conditions of
[ci-overlap.md](../ci-overlap.md#what-would-justify-a-second-claude-child-later) met: the child
slot is not shown to be the limit (3 of 4 setting-2 runs ended because no ready ticket was left),
verification beside a second child of the same repository has never happened, limit waits are
barely recorded, 4 of 9 overlapped deliveries repeated a stage, and the scenario harness and crash
tests assert one child (invariant I13).

**Default for `maxJobsInFlight`: 1.** Unchanged in code and documentation.

**CI overlap: stays opt-in, not removed.** Delivered per active hour rose from 0.50 to 0.74, but
the corrective-ticket rate (0 of 27 to 3 of 25, inferred), unattended completion (25 of 27 to
22 of 26), the verification failure rate (2 of 73 to 3 of 68), and jobs with a blocking finding
(4 of 27 to 7 of 25) worsened, so by the rule of
[2026-12-02-ci-overlap-first-concurrent-mode](2026-12-02-ci-overlap-first-concurrent-mode.md#how-a-gain-is-judged)
the gain is not accepted and the result is negative. It is provisional: each difference is a few
events on 25 to 27 jobs, with builds, ticket mix, and model pool also changed, and neither
corrected setting-2 job carries an overlap record. Removal would discard a mode that broke no
invariant in its use; a person may keep a repository at 2 and the records keep measuring it.

## What would reopen the two-builder question

All checkable from `orch metrics` and the slot's `sessions.jsonl`, over at least 20 merged
setting-2 jobs finished after 2026-12-05T18:00Z (`--since 2026-12-05T18:00:00Z
--max-in-flight 2`):

1. **The CI-overlap gain is accepted:** against setting 1 over the same kind of window, none of
   corrective tickets confirmed or inferred per 100, unattended completion, verification `failed`
   and `flaky`, and jobs with a blocking finding is worse, while delivered per active hour is
   higher.
2. **The child slot is the limit:** `sessions.rows[].noChildMs` below 10% of `activeMs`, a
   `childWait` P90 above 15 minutes, and most closed runs ending for a reason other than
   "no ready ticket is left".
3. **Overlap rarely repeats work:** at least 20 `job.overlap` records at setting 2, with repeated
   stages in at most 1 in 5 and no conflict.
4. **Room under usage limits:** `wait` lines of kind `limit` or `rate` cover at least 40 active
   hours and total under 5% of them.
5. **Verification under a second child:** a design for two children states how verification
   reliability is measured beside one in this repository, given the 0283 figures (another
   repository failed 31 of 102 runs overlapped by a child).

Meeting them reopens the question; it does not decide it. Two children would also need the
scenario harness and crash tests to cover them before any code runs one, and changes to
`CLAUDE.md`, which says one Claude child per controller.

## What changes

Documents only: the report, this record, and dated notes where the question was pending
([ci-overlap.md](../ci-overlap.md),
[2026-11-28-parallel-tickets-within-a-repository-reopened](2026-11-28-parallel-tickets-within-a-repository-reopened.md),
[2026-12-03-ci-overlap-mode](2026-12-03-ci-overlap-mode.md),
[2026-12-03-admit-independent-work-first](2026-12-03-admit-independent-work-first.md)). No code,
gate, lock, or test changes.
