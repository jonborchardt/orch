# A pre-review CI pass admits a second ticket

Superseded in part: "one Claude child at a time" and "at most two jobs in flight" by `2026-12-12-n-children-reachable-opt-in.md` (built: `maxJobsInFlight` and `maxChildren` 1 to 4, opt-in, default 1).

Ticket 0353. It supersedes one bullet of
[2026-12-03-ci-overlap-mode](2026-12-03-ci-overlap-mode.md), "the job is not in its pre-review
pass", and nothing else in that record.

**Decision.** `admits` in `src/core/admission.ts` no longer asks which CI pass the job in flight
is in. A job waiting for a pending verdict in its pre-review pass (`verification.authority: "ci"`,
no approval for HEAD yet) admits a second ticket on the same terms as one in its final pass. The
`preReview` fact is gone from `AdmissionFacts`, and so is its reader in `src/ops/run.ts`
(`inPreReview`). Every other admission condition is as it was.

**Why.** The first run at `maxJobsInFlight: 2` (orch, 2026-12-04, 7 tickets, 7 merged) showed
that the mode as built almost never admitted. The pre-review passes took 14 to 25 minutes each,
about 2.5 hours in all with no Claude child running. The final pass took 0 minutes in 6 of the 7
jobs, because its verdict was already in. Of 18 `runner.session` events, one had `inFlight` 2.
Under `ci` authority the pre-review pass is where the waiting is, so that is where a second
ticket has to be admitted for the mode to gain anything.

**The cost.** When the pre-review verdict passes, the job goes to `review` and needs a child.
If the other job's child is running, it waits for that session to end and gets the slot before
the other job is relaunched. That is the existing switching rule (`nextChild` in
`src/core/child-slot.ts`,
[2026-12-03-two-in-flight-lease-and-switching](2026-12-03-two-in-flight-lease-and-switching.md)),
and its bound is unchanged: at most one session of the other job per need. The wait happens
more often than it did, since a pre-review pass passes more often than a final pass fails.
`childWaitMs` on `runner.session` records it. The second job may also deliver while the first is
in review, so the first job's final pass meets a moved base more often; the existing reopen
bounds apply.

**An unreadable worktree.** The old condition read the job's worktree and refused when it could
not ("a failure to tell counts as true"). No rule needs that read now, so an unreadable worktree
no longer blocks admission. The job's own steps (`reconcileCi`) meet that failure as they did
before.

**Unchanged.** There is one Claude child at a time and one controller per repository, with at
most two jobs in flight. Merges are serial and go through `mergeJob`. No gate, stage, wait, or
budget changed: `isPreReview`, `deliveryGate`, `reconcileCi`, and `mergeDecision` are as they
were, and a pre-review verdict still never merges. The setting stays opt-in with 1 as the
default; a whole-queue session and `orch do` still never admit.
