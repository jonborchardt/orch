# A corrective ticket closed without a recorded fix is not a fix

Ticket 0416, on top of
[2026-12-06-orch-files-corrective-tickets](2026-12-06-orch-files-corrective-tickets.md).

**Decision.** When a cause recurs after its `done` corrective ticket D was closed, the new
ticket's body says "this occurrence came after its fix" only when a correction is recorded for D
(`fixRecorded` in `src/ops/flaky-tickets.ts`, exported beside `filingFacts`):

1. **D merged itself.** A verified `pr.merged` event of the repository carries `ticketId` D
   (`verifiedMerges` in `src/storage/jobs.ts`, the merges `filingFacts` reads). A question never
   runs, so for a question this means it was retyped and run by a job.
2. **A ticket linked as correcting it merged.** Some ticket F has a `related` link F -> D and a
   verified merge of its own. The direction is as stated: F names D
   (`orch ticket related add <F> <D>`, the dashboard's related link).

Otherwise the body says D "covered this cause and was closed without a recorded fix", and the
Related tickets line reads `covered this cause, closed without a recorded fix`.

**The unreliable-test rule follows the same rule (ticket 0418).** A ticket filed by
`fileFlakyTickets` for a sighting after its `done` match D says "this sighting came after its
fix" only when `fixRecorded` holds for D, the one function both rules call; otherwise it says D
"covered this test and was closed without a recorded fix".

**Why.** A corrective question a person closes as done, with no retype, merge, or link behind it,
changed nothing. Calling the next occurrence "after its fix" reports a fix that failed when none
was made (ticket 0402, then 0413).

**Only the text changes.** Whether a ticket is filed is still `filingDecision`: an occurrence
after D's close files a new ticket, `related` to D, fix or no fix. The corrective outcome in
`orch metrics` needed no change: it splits at the linked ticket's own first merge, so a ticket
closed without one prints `fixed not merged` and reads `too early`.

**Done does not ask for a correcting ticket.** Decided (ticket 0418): closing a ticket stays as
it is, on every surface. A person records a fix by linking the fixing ticket to the closed one
(rule 2); the `related` link is the only record. That reads facts already stored, adds no
prompt, schema, or completion path, and leaves the three things that complete a ticket alone.
Rejected: a "corrected by" field or prompt on Done.

**Limits.**

- Rule 2 reads F -> D only. The ticket orch files for the recurrence is itself `related` to D,
  so once it merges D counts as fixed, which is true. Reading D -> F as well would let any
  note-style link count as a fix.
- `ticket_causes` cannot express rule 2: a cause names a job that merged, and a question has none.
- Only verified merges count. A merge a person made on GitHub that a refresh recorded is
  `verified: false` and does not count, the same reading `filingFacts` uses for "after the fix".
- Nothing rewrites the body of a ticket already filed.
