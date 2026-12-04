# An in-progress ticket whose last job was cancelled gets a new job

Ticket 0316, found by the generated walks of ticket 0261 (seed 7, invariant
`I4-in-progress-ticket-is-reachable`). Supersedes the "branch stays" clause of
2026-11-24-cancel-returns-ticket-to-open and the "I4 still reports an in-progress ticket whose
last job was cancelled" sentence of 2026-12-04-ticket-start-refuses-a-blocked-ticket.

**Decision.** `begin` in `src/ops/run.ts` treats an `in-progress` ticket whose last job
(`jobs.at(-1)`) is `cancelled` as one that never had a job: `orch do` dispatches a new job under
the usual claim and block reasons. No earlier job is considered, so an earlier completed job is
never merged or continued in its place. `orch ticket start` is unchanged. I4 had no clause left
and is retired; its number is not reused.

**Why.** Cancelling a job reopens its ticket, and `orch ticket start` could then put it back in
progress without a job, after which `orch do` answered `blocked` forever until a person ran
`orch ticket reopen`. The 2026-11-24 decision already says a cancel must not park a ticket; the
branch survived only for tickets stranded before it. Refusing `start` instead would add a second
guard in `ticketLifecycle` and forbid a legitimate sequence: cancel the job, then mark the ticket
in progress while working on it by hand.

**Consequences.** The queue (`orch start`) still resumes only in-progress tickets with an
unfinished job (2026-11-24-queue-resumes-stranded-tickets), so nothing new is picked up unless a
person runs `orch do`. Tickets stranded before 2026-11-24 now get a new job from `orch do`.
Guarded by the 0316 cases in `tests/run.test.ts` and the replay of the ticket's reduced sequence in
`tests/scenario/walk.test.ts`.
