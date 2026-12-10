# A scoped ticket read checks only its own checkouts; the queue waits for one that did not answer

Ticket 0434. Extends
[2026-12-01-controller-waits-for-self-clearing-work](2026-12-01-controller-waits-for-self-clearing-work.md).

**Decision.** `listTickets` in `src/ops/tickets.ts` applies its field filters (`repo`, `status`,
`priority`, `type`, `area`, `origin`) before the repository check: only the open tickets it can
return get a Git lookup under `REPO_CHECK_BUDGET_MS`. The other tickets are still built as views
for `orderTickets` (rank and priority), without a lookup, and are never returned. A read of one
ticket (`showTicket`) checks only that ticket's checkout. An unfiltered read still checks every
open ticket under one shared budget.

A `repository` block reason now carries `checkout` (the path) when the lookup timed out or the read
ran out of time before it; a missing checkout carries none. The pure rule `checkoutWait` in
`src/core/tickets.ts` names "checkout <path> to answer Git" when every blocker of a ticket is such
a reason, else null. Before a queue session ends for an empty queue, `queueWait` in
`src/ops/run.ts` also asks it about the session's open, blocked tickets in scope that the queue
could take (not passed over, not in flight, not of a suspended repository), after the passed-over
tickets `waitsFor` names. The session then waits as the empty-queue wait always does (60 s ticks,
the same as `REPO_TIMEOUT_TTL_MS`, so the timeout memo has expired by the next read; at most
60 minutes in a row), takes the ticket once its checkout answers, and past the bound ends with
"; waited N min for checkout <path> to answer Git for ticket <key>".

**Why.** Several repository controllers started at once each read the whole ticket table; one hung
checkout of another repository spent the shared 2 s budget, every later ticket was "not checked",
and a scoped controller with ready work ended "no ready ticket is left". Checking only what a read
returns removes the cross-repository coupling; the wait covers the same repository's checkout
being slow for a moment. A missing checkout, a dependency, a question, or an active job needs a
person or will not clear by itself, so none is waited for. No new wait kind, run-ending code,
ticket outcome, or block kind; decisions read `checkout`, never `detail` text. Ending at once with
the checkout named was rejected: the session would still end with work undone under a passing
load spike.
