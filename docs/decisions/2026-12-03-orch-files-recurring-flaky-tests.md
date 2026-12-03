# orch files one ticket per recurring unreliable test

Ticket 0282, on top of the failure history (0280), ticket origins (0281), the agent-filing rule
(0284), and deterministic duplicates (0285).

**What.** After every finished `orch verify` run, `runPolicy` calls `fileFlakyTickets`
(`src/ops/flaky-tickets.ts`). A test the run sighted that the 7-day history classes
`intermittent` and that failed in 3 or more jobs gets a `bug` ticket of origin `orch`, titled
`Unreliable test: <file> > <name>`, or a note on the ticket that already tracks it. The decision is
the pure `flakyDecision` in `src/core/flaky-tickets.ts`; `docs/tickets.md` (Origin) lists the
precedence, priority, cap and events.

**Why one matcher.** The ticket is found with `findDuplicates`, the same deterministic keys that
refuse an agent's duplicate. Repeated discovery converges on one ticket, and an agent's later
filing for the test is refused in favour of it with no new code. An open agent ticket that already
matches gets the note instead of a new orch ticket.

**Why these readings.** One 7-day window for both the class and the job count, a rolling 24 hours
for the cap of 5, and "caused a needs-human stop" read as a `job.blocked` event at or after the
job's failure of the test. A `done` ticket is reopened by nothing: a sighting after its close
(and on a head containing its recorded merge commit, when there is one) files a new ticket linked
`related`. Rejected: a 30-day class with a 7-day count, a calendar day, the job's current stage as
needs-human, and counting only post-fix failures. The escalation proxy can count an escalation
made for another reason.

**Limits.** No schema change: the run id is in the body and on `ticket.created`. The cap counts
`orch` tickets with an `originJob`, which a split's follow-up never has. The check and the insert
are not one transaction across processes (the race 0285 accepted). A filing never changes the run's
status, hint, validity, or a gate; an error is recorded as `flaky.filing-failed` on the job. A test
that never passes on a failing tree stays `unknown` and is never filed. `orch verify backfill`
files nothing.
