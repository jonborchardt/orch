# Admit independent work first, and record how much two jobs overlapped

Ticket 0290, step 6 of [ci-overlap.md](../ci-overlap.md). Two parts; both read recorded facts
only, and neither refuses, holds, or delays a ticket.

**The preference.** `preferIndependent` in `src/core/admission.ts` is a pure rule. `queueNext` in
`src/ops/run.ts` applies it to the ready list, in its existing order, when the session has a
ticket in flight: it takes the first ready ticket whose area differs from every in-flight
ticket's area and that no `related` link joins to one, in either direction. When no ready ticket
is independent, it takes the first, as before. With nothing in flight the choice is the first
ready ticket, so a session at `maxJobsInFlight` 1 picks exactly what it picked before.

A retake (`nextRetake`) and a stranded in-progress ticket still come first and are not reordered:
both are work already started, and leaving a started job waiting behind new work costs more than a
possible conflict. `orderTickets` and `admits` are unchanged.

Each out-of-order take is kept on the session record (`outOfOrder`; absent in older records),
logged to `run.log`, and printed in the summary under "Taken out of order", with the tickets it
went ahead of and why. A person can see that the queue order was not followed and for what
reason.

Area and `related` are what a ticket already states. No agent predicts a file list, and there are
no reservations or file ownership: whether those would pay is what the record below is for.

**The record.** When orch records a verified merge for a job (`recordMerge`), and another job of
the same repository had a verified merge recorded after this job was created, the same transaction
writes one `job.overlap` event on the job:

- `merges`: the other merges (job, ticket, merge commit), oldest first;
- `files`: the files both sides changed. This job's files are
  `git diff --name-only <merge-base(head, base)> <head>`, so files a base merge brought in do not
  count; each other merge's are `git diff --name-only <mergeCommit>^1 <mergeCommit>`. They are
  read in the job's worktree before it is removed. `null` when any read fails: the record says
  "unknown", never "none";
- `integration`: the worst outcome of this job's base integrations started after the first of
  those merges: `conflict`, `material` (the merge edited files beyond either parent), `clean`, or
  `none`;
- `repeated`: after that merge the job was reworked for a base integration or reopened for a moved
  base.

The decision part is the pure `overlapRecord` in `src/core/overlap.ts`; `overlapOf` in
`src/ops/overlap.ts` reads Git and the store for it, and `mergeJob` hands the result to
`recordMerge`. The Git reads are kept out of `src/ops/merge.ts`, where local Git has no say. Computing it never blocks or fails a merge: any failure leaves `files` null or
no record. It adds no merge condition, table, or migration, and nothing decides from the event.
Deliveries from before this change have no record and are not backfilled.

`orch metrics` reports these per concurrency setting (`overlap` in `--json`, the "Overlap" lines
in text; [metrics.md](../metrics.md#overlap)): a job is in group `2` when any of its
`runner.session` events says `maxJobsInFlight: 2`, in `1` when it has such events and none says 2,
and in `manual` when it has none. The shared-file rate is over deliveries that have a record, so a
delivery without one is never counted as "no overlap". Ticket 0291 reads these figures to decide
on the default and on a two-builder mode (note, 2026-12-05: it decided, in
[2026-12-05-ci-overlap-stays-opt-in](2026-12-05-ci-overlap-stays-opt-in.md)).

**Known limits.** A rebase merge a person makes on GitHub is read as its last commit only. A merge
a person made that orch records later may count merges recorded in between as "under" it. A
conflict that ends in a re-land is on the superseded job's integrations, not on the re-land job
that delivers.
