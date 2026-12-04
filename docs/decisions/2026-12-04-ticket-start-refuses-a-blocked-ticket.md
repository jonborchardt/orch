# `orch ticket start` refuses a blocked ticket; a block that arises later is a waiting state

Ticket 0315, found by the generated walks of ticket 0261 (seed 17, invariant
`I4-in-progress-ticket-is-reachable`: "is in progress without a job, and none can be created for
it").

**Decision, two halves.**

1. **`start` refuses, as the claim does.** `ticketLifecycle(..., 'start')` refuses an open ticket
   that has an unfinished dependency or is a question, by the rule `claimTicketForJob` applies
   (`blockReasons` over `blockFacts`, the repository not judged; one shared check,
   `refuseBlocked` in `src/storage/tickets.ts`). It throws a `WorkflowError` naming the ticket and
   each reason and writes nothing: exit 1 at `orch ticket start`, 409 at the dashboard's Start.
   An unfinished job does not refuse: an open ticket reopened under its job may be marked in
   progress again, and the invariant concerns only a ticket without a job.
2. **A block that arises after the start is a sound waiting state.** A ticket started by hand can
   be blocked later: `dep add` on it, a `done` dependency reopened or dropped, its type edited to
   `question`. It stays in progress and waits, as an open blocked ticket or a waiting job does:
   each such reason is one an operation removes (`dep remove`, `edit --type`) or the
   dependency's completion clears, after which `orch do <id>` creates its job; until then
   `orch do <id>` refuses and names the reason. I4 in `tests/scenario/invariants.ts` no longer
   reports it. I4 still reports an in-progress ticket whose last job was cancelled (tickets 0137,
   0316).

**Why not refuse the later block.** Reopening a dependency is a legitimate act on another ticket;
refusing it, or `dep add`, or a type edit, because some dependent is in progress by hand would
make one ticket's state veto another's. No cascade reopens the dependent either: the person who
started it by hand decides.

**Why not keep I4 strict and tell the two apart by event order** (the block arose after the newest
`ticket.started`). More invariant code for the same product behaviour.

**Why not the invariant alone**, telling the person through `blockedBy` on in-progress tickets. It
changes the CLI lists and the dashboard state of every in-progress ticket. Worth a ticket if a
later-blocked ticket proves hard to notice.

**Consequences.** A `question` cannot be marked in progress by hand: it goes from open to done.
With the repository not judged, only dependency and question reasons could reach I4's jobless
clause, and both are removable, so that clause is gone; the refusal is guarded by
`tests/tickets.test.ts`, `tests/ticket-cli.test.ts`, and the replay of the ticket's reduced
sequence in `tests/scenario/walk.test.ts`.
