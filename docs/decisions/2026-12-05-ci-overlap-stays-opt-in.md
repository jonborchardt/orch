# CI overlap stays opt-in; no second Claude child yet

Superseded in part: "no second Claude child yet" by `2026-12-12-n-children-reachable-opt-in.md` (built: `maxJobsInFlight` and `maxChildren` 1 to 4, opt-in, default 1).

Ticket 0291, step 7 of [ci-overlap.md](../ci-overlap.md). Evidence:
[ci-overlap-report.md](../ci-overlap-report.md).

**Two-builder mode: do not proceed.** No mode with two Claude children at once is built now, and
no ticket is filed for one. None of the five conditions of
[ci-overlap.md](../ci-overlap.md#what-would-justify-a-second-claude-child-later) is met; see the
report's [Part 2](../ci-overlap-report.md#part-2-a-second-claude-child).

**Default for `maxJobsInFlight`: 1.** Unchanged in code and documentation.

**CI overlap: stays opt-in, not removed.** The throughput gain is not accepted, because
assurance and quality measures worsened (report,
[Result of Part 1](../ci-overlap-report.md#result-of-part-1)), so by the rule of
[2026-12-02-ci-overlap-first-concurrent-mode](2026-12-02-ci-overlap-first-concurrent-mode.md#how-a-gain-is-judged)
the result is negative. It is provisional, on 25 to 27 jobs per view. Removal would discard a
mode that broke no invariant in its use; a person may keep a repository at 2 and the records keep
measuring it.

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

**Note, 2026-12-10.** "Two-builder mode: do not proceed" and one Claude child per controller hold until the design ticket's build lands (ticket 0458); N tickets of one repository in flight, each with its own Claude child, is now a goal, the conditions above no longer gate its design, and no behaviour changes yet: [2026-12-10-same-repository-parallel-is-a-goal](2026-12-10-same-repository-parallel-is-a-goal.md) (ticket 0453).
