# Merge permission does not gate dispatch

Ticket 0347. Replaces the up-front opt-in refusal of `orch start` and `orch do`.

**Decision.** "May `orch` merge here" and "may the controller work here" are separate. The merge
opt-in (`mergeRepos` in the user's own `factory.json`) decides only the first. Without it,
`orch start` and `orch do <ticket>` dispatch the ticket and run its job exactly as before (spec
through approve, PR, CI, PR marked ready). The merge is then refused by `mergeDecision` with
`not-authorized`, which `personMergeStep` turns into `needs-human` with a person's step: Merge on
the dashboard (with the job's `http://127.0.0.1:<port>/#/jobs/<job>` link), a merge made directly
on GitHub recorded with `orch do <ticket>`, or the opt-in. The controller releases the job, records
`runner.stopped`, and the queue passes the ticket over, as it does for `workflow-changed`. Exit 1
and the summary's "Needs you" say a person is needed; no new outcome, code, or exit code.

Nothing new merges: `mergeJob` stays the only caller of `mergePr`, the order of the
`mergeDecision` checks is unchanged, and the dashboard's Merge (`mode: 'dashboard'`) still passes
every gate and closes the ticket through `recordMerge`. `SKIPPED` and `session.skipped` remain so
older session files load; they are no longer written.

**Edge cases.**

- _Base moved while the PR waits._ `not-authorized` is decided before any base or mergeability
  check, so the controller never integrates the base for such a repository. A person's dashboard
  Merge on a stale base does `base-moved`: it merges the base into the branch and reopens the job.
  The running session takes it again (`retake`: a `not-authorized` ticket whose job left
  `completed` and is unheld), as does a later `orch start` (a stranded in-progress ticket) or
  `orch do <ticket>`; it runs to a ready PR again and stops for the person's second click. A
  conflicting PR likewise shows as a person-merge; the click starts a re-land job that the next
  session or `orch do` continues.
- _Merged directly on GitHub._ `mergeDecision` records an already-merged PR before the
  authorization check, so `orch do <ticket>`, `orch job merge`, or the dashboard's Merge records it
  and closes the ticket. Until one of them runs the ticket stays `in-progress` and its dependents
  stay blocked; orch does not poll GitHub for it.

**Why.** Against [2026-11-24-positioning-and-non-goals](2026-11-24-positioning-and-non-goals.md):
criterion 2, _Interrupts less_. A repository a person wants to merge by hand no longer needs that
person to drive every ticket to its PR; they are needed once, for the click. It rests on
criterion 1: no gate is skipped, every merge passes `mergeDecision`, and no merge path is added.

**Cost.** A repository that used "not opted in" to mean "do not touch" now gets jobs, branches,
and PRs. Holding back work is what ticket status is for (`blocked`, `dropped`). Not taken: a
separate per-repository "work" opt-out, a second setting for what ticket status already says.
