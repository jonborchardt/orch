# A corrective ticket's outcome is read from the jobs around its merge

Ticket 0385. Follows decision
[2026-12-06-orch-files-corrective-tickets](2026-12-06-orch-files-corrective-tickets.md).

**Decision.** `metrics()` reports `attribution.outcomes`: for each cause and each ticket linked to
it (named by a `corrective.decision` event, or holding a non-rejected `ticket_causes` row on a
controller-run job with the cause), the cause's incidents in the cohort's controller-run jobs
before and after the ticket's first merge. A job is after when its `createdAt` is at or after
that merge. The verdict (`outcomeVerdict` in `src/core/corrective-tickets.ts`) is `too early`
until `OUTCOME_JOBS` = 10 jobs follow the fix, then `stopped`, `reduced`, or `persists`; a
`stopped` entry lists the causes that rose where the stopped one used to occur (`alongside`).
Definitions are in [metrics.md](../metrics.md#corrective-outcome).

**Why.** A merged fix proves nothing by itself; only the jobs that ran after it say whether the
intervention stopped. Creation time, not finish time, decides the side because a job that started
before the merge ran without the fix. Ten jobs is about two days of the factory's work: enough that
zero incidents means something, short enough to read within the week the cause was filed in.

**Limits.** The split is approximate: for orch itself the controller runs the installed build, so
a fix also needs a rebuild. A blame-`inferred` or `suspected` cause row can link a fix to an
unrelated cause of the same job; the rule matches `byCause.correctiveTickets` instead of
inventing a stricter one. The outcome is a reading: nothing files, reopens, or gates from it.
