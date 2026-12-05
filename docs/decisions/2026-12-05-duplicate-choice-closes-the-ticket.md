# A `duplicate` needs-human choice closes the ticket instead of reopening it

Refines 2026-11-24-cancel-returns-ticket-to-open and extends 2026-11-23-needs-human-choices.

**Decision.** `duplicate` is a needs-human choice kind that names the ticket which already did the
work: `--choice "duplicate:<ticket>=<label>"`. It maps to the dashboard's existing Cancel action
(`CHOICE_ACTIONS` in `src/ops/actions.ts`), with the same availability and lease rules. Answering
it passes the named ticket through `cancelJob` to `transitionJob(..., 'cancel')`
(`duplicateOf` in `TransitionOptions`), which calls `closeTicketAsDuplicateForCancel` in
`src/storage/tickets.ts` where every other cancel calls `releaseTicketForCancel`, inside the same
immediate transaction. An `in-progress` ticket becomes `duplicate` with `duplicateOf` set and one
`ticket.duplicate-marked` event (`from`, `to`, `of`, `job`, and a note naming the job and the
reason); no `ticket.reopened` is written. Any other ticket is left as it is. The named ticket gets
the checks `orch ticket duplicate` applies (not the ticket itself, exists, not itself a
duplicate), when the answer is applied, not at escalate time: a failed check is a
`ValidationError`, the cancel rolls back, and the job stays in needs-human with its other choices.
`duplicate` does not continue a job, so `withDefaultChoice` still puts a continuing default in
front of a list that offers only it. This is the one cancel that does not reopen the ticket; there
is no `--duplicate-of` flag on `orch factory cancel` or `orch job transition cancel`.

**Why.** A person could only close a stuck job "as a duplicate" through a `cancel` choice whose
label said so (ticket 0365, seen on 0210: answered "Close 0210: fixed by 0208"). The cancel
reopened the ticket, and the controller gave it a new job that built the declined work. Doing
`orch factory cancel` then `orch ticket duplicate` by hand races the controller. Inferring
"duplicate" from a label would be a heuristic; an explicit kind records what the person decided
in the transaction that ends the job. The cost is that a session must offer the kind: an older
`cancel` choice labelled "duplicate" still reopens the ticket.
