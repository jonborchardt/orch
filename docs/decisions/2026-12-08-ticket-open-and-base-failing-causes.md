# `ticket-open` is a person's finish; a `base-failing` stop is not an intervention

**Decision.** Two `runner.stopped` codes that fell to `unknown` (ticket 0417, from the six
`unknown` stops of ticket 0400) are settled in `src/core/intervention.ts`:

- `ticket-open` maps to a new cause, `ticket-finish`, class `inherently-human`. The job merged and
  was verified; what ends the stop is a person's finish choice on the ticket (close, split, or
  rework; decision [2026-11-27-finish-a-merged-ticket](2026-11-27-finish-a-merged-ticket.md)),
  often after a marked post-merge step. Being `inherently-human`, it never files a corrective
  ticket.
- `base-failing` is in `NOT_COUNTED_STOP_CODES`: `attributeInterventions` reads a `runner.stopped`
  with such a code as if it were absent. It opens no intervention, is no evidence of an open
  escalation, and changes no link. The check failed on the base too; the job waits in `ci` for a
  green base and its own next step says nothing is needed from a person.

**Every code is placed.** `STOP_CODES` in `src/ops/run.ts` is the tuple of every code a
`runner.stopped` can carry, and `StopCode` its type, a union of literals: `out`, `endBlocked`,
`refuse`, `Blocked.code`, and `TicketResult.code` take it, so a new literal code does not compile
until it is in the tuple. The tuple never spreads the `string[]` lists of `core/workflow.ts`
(`RUN_ENDING_CODES`, ...), which would widen the type to `string`.
`tests/intervention.test.ts` fails unless each code of the tuple is in exactly one of three
places: the stop-cause table, `UNKNOWN_STOP_CODES` (deliberately `unknown`), or
`NOT_COUNTED_STOP_CODES`.

**Why absent, not the handed-off rule.** A handed-off `orch-rebuilt` stop (decision
[2026-12-08-handed-off-rebuild-stops-are-not-interventions](2026-12-08-handed-off-rebuild-stops-are-not-interventions.md))
ends the current link at its place and stays evidence inside an escalation, because the
controller did leave the session there. A `base-failing` stop is a wait inside the same piece of
work: the session takes the job again by itself. A person's later action on an earlier stop is
still that stop's resolution, and an escalation's evidence lists only what was handed to a
person.

**Accepted limits.** The raw `runner-stopped:<code>` reading of `orch metrics` is unchanged: a
`base-failing` stop still makes the job attended there. `waiting-on-ticket` also needs no person
and still counts, as `dependency-wait`. The class of `ticket-finish` is a judgement: where a
builder left a box unticked it is closer to `scope-gap`; it is one line in `CAUSE_CLASSES`.
