# A person's answer reopens a spent attempt budget, once per answer

**Decision.** Refines
[2026-11-29-passed-over-tickets-are-reconsidered](2026-11-29-passed-over-tickets-are-reconsidered.md).
A passed-over ticket whose attempts in the session reached its budget gets one more attempt when a
person answered its job after the ticket's newest result in the session: a `job.resumed` event
carrying `to` (only the needs-human branch of `resume` writes one, accept-delivery included) or an
`acceptance.decided` accept, created after that result's `endedAt`. `passedOver` in
`src/ops/run.ts` reads it as `answeredAfter`, and one pure rule, `budgetSpent` in
`src/core/retake.ts`, decides the budget for `retake`, `waitsFor`, the CI read of the empty-queue
wait, and the summary's "Attempt bound reached". `orch status` lists the unfinished, unowned job
of an in-progress ticket an open session will not take for its spent budget (`notTaken`), so a
ticket parked that way is visible.

**Why it stays bounded.** The answer is compared with the ticket's newest result only, never with
an older entry or the session's start, and a result without `endedAt` gets nothing. The retake
records a new result whose `endedAt` is after the answer, so the same answer never counts twice:
each extra attempt needs a new answer. The controller's own resumes carry no `to` and accepts are
a person's, so the controller cannot reopen a budget by itself.

**Why.** An environment fault (a base branch missing on origin) spent the whole budget of
ticket 0538 in one session; a person fixed it and resumed the job, and the controller left the job
unowned for 11 hours while it took the others answered in the same minute. The person did what
was asked; only a new session or a hand-run stage moved it.
