# Passed-over tickets are reconsidered when their condition changes, with an attempt budget

**Decision.** One pure rule, `retake` in `src/core/retake.ts`, answers for each ticket the queue
passed over (or skipped for the merge opt-in) whether to take it again now, from facts `runQueue` (now `runLoop`, ticket 0350)
reads from SQLite and configuration: the job row and its lease, whether it waits on a ticket,
`mergeAuthorized`, the results that ended after it, and a snapshot (`endedAt`, `prState`,
`ciHead`) recorded on the result. `runQueue` asks it on every pass and compares no outcome code
itself. The conditions per code are listed in `docs/operations.md`; the three earlier ones (a
decided escalation, `waiting-on-ticket`, `base-failing`) moved into the rule unchanged. A retaken
ticket is attempted directly before any stranded or ready ticket, so a completed job reaches
`mergeJob`. Every ticket gets at most three attempts per session (`no-progress` and `error` two),
counted in `runner.json` and kept across `orch resume`; the summary names the tickets that reached
the bound.

**Why.** "Passed over for the whole session" left a ticket idle after the thing that stopped it
was gone (a lease released, the opt-in enabled), and the fix was to start a new session. The
budget keeps a ticket that fails the same way from spinning: every retake is bounded, and since
the facts are rows and config, no retake reads GitHub or Git to decide.

**Limits.** `prState` and `ciHead` change only when something reads GitHub, so a PR fixed on
GitHub alone is retaken only after such a read. `ownership` gets the `claimed` condition (it is
the same fact: another session holds the job). Retakes are taken in the order the tickets ended,
an escalation included, rather than escalations first. Waiting while nothing is retakeable or
ready is a separate ticket: the queue still ends.
