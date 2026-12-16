# N Claude children on one repository are reachable, opt-in, and the default stays 1

Ticket 0485, step 5 of [parallel-children.md](../parallel-children.md#10-tickets). It builds what
[2026-12-12-n-children-on-one-repository](2026-12-12-n-children-on-one-repository.md) decided;
that record's "Records this revises" apply from this ticket on.

## Decision

- **The mode is reachable.** A person sets `maxChildren` (1 to 4) for a repository in their own
  `<config>/factory.json`, beside `maxJobsInFlight` (now 1 to 4), and a repository-scoped
  `orch start` then runs up to that many tickets of the repository with a Claude child each.
  Merges stay one `mergeJob` call per step of the one controller, in admission order.
- **It is opt-in, and both defaults stay 1.** Absent, everything is as before: one ticket in
  flight and one child; `maxJobsInFlight` 2 alone is CI overlap with one child. No command,
  flag, route, or dashboard control sets either value, and neither is read from a repository's
  `factory.json`. A whole-queue `orch start` and `orch do` ignore both and say so.
- **`maxChildren` above the repository's `maxJobsInFlight` is an invalid file** (`bad-config`),
  like any value outside 1 to 4. Nothing is raised or lowered silently.
- **Admission is the design's six conditions**, in `admits` (`src/core/admission.ts`). The one
  change at `maxJobsInFlight` 2 with one child is the sixth: nothing is admitted while a job
  that orch's own merge reopened (`job.reopened`, kind `expected`) is in flight. `reopened`
  joins the persisted refusal names; none is renamed.
- **Whether the default changes is not decided here.** It is ticket 0486's evaluation, by the
  judging rule of
  [2026-12-10-same-repository-parallel-is-a-goal](2026-12-10-same-repository-parallel-is-a-goal.md).
  The first use on a repository is the watched run of the design's "Go or no-go", at 2 and 2.

**Note, 2026-12-13.** The evaluation is
[2026-12-13-n-children-evaluation](2026-12-13-n-children-evaluation.md), with its report
[parallel-children-report.md](../parallel-children-report.md): not judged at 2, 3, or 4 live
children (every `same-repo` and `other-repo` cell is below 20), so the default of `maxChildren`
stays 1 and every accepted value stays. Nothing here is changed by it.

## What this ticket settled that the design left open

- **Where an admission refusal is recorded.** The design keeps it on the `ci` visit of every
  entry that has one. A refusal that reads no entry (`setting`, `repoQueue`, `inFlight`) stays on
  the first entry's visit only, so an `admission` line at `maxJobsInFlight` 2 reads exactly as
  [2026-12-04-controller-records-waits-and-admission](2026-12-04-controller-records-waits-and-admission.md)
  says: `refusedBy: []` on the visit of an entry that was never first.
- **"The body holds exactly that repository path"** means the path stands alone: it is not the
  end of a longer path and is not followed by more of a file name. A substring match would
  count `data.ts` for a changed `a.ts`.
- **The status line** `in flight <n> of <L>, children <m> of <C> (opt-in)` appears only with L
  above 2 or C above 1, so the output at `maxJobsInFlight` 2 alone does not change.
- **`ControllerStatus.maxChildren` is optional** (absent is 1), as `maxJobsInFlight` is on the
  session log: readers written before it keep working.
- **`RunOptions.childLimit` stays** as a test's override of the setting; the tests of steps 2
  and 3 use it unchanged.

## What stays

Everything under "What stays" of
[2026-12-12-n-children-on-one-repository](2026-12-12-n-children-on-one-repository.md): no merge
queue, lock, or polling; no gate or verification rule changed; `MAX_EXPECTED_BASE_REOPENS` and
`MAX_BASE_REOPENS` unchanged; one controller per repository; the verification lock one run at a
time.
