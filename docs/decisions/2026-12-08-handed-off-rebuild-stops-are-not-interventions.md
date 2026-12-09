# A rebuild stop handed to the new build is not a stop handed to a person

**Decision.** A `runner.stopped` with code `orch-rebuilt` is _handed off_ exactly when a later
`runner.handoff` event of the same job, by the controller actor, names its id in `stopped`
(`handedOffStops` in `src/core/intervention.ts`). A handed-off stop is not an intervention: not in
`attributeInterventions`, not in the `runner-stopped:<code>` reading of `orch metrics`, and so not
in what `fileCorrectiveTickets` counts. Every other `orch-rebuilt` stop counts as before.

**The recorded field.** `runner.stopped` is written at the ticket's exit, before the slot is
released; `handOff` runs afterwards, in a parent that writes nothing more (decision
[2026-11-26-rebuilt-controller-hands-off](2026-11-26-rebuilt-controller-hands-off.md)). So the
hand-off is recorded by the one process that knows it succeeded, the child:

- `handOff` marks the `orch resume` it launches with `ORCH_HANDOFF=1` in that child's environment
  (`HANDOFF_ENV` in `src/ops/run.ts`). `src/cli/run.ts` reads it once and removes it from its own
  environment, so no Claude session inherits it. A person's `orch resume` never carries it. It is
  an environment variable and not an argument so that an older installed build (a rollback)
  ignores it instead of refusing the hand-off as a usage error.
- A marked resume that takes the slot and passes the environment check at its start records one
  `runner.handoff` on the job of each ticket in flight whose newest `runner.stopped` has code
  `orch-rebuilt` and is still the job's last news (`noteHandoffs`; only the events `AFTER_STOP`
  allows follow it). Payload: `stopped` (that event's id), `controllerSession`, `buildCommit`. It
  is recorded as the controller, the way `leave` records, only on a job it holds or nobody holds.
- No child, a refused child, a child that halts again before driving, and a person's
  `orch resume` leave no such event, so the stop counts.

Unlike `runner.session` and `runner.stopped`, this event is not written at the one exit of a
ticket but at a resume. Nothing reads it except the intervention attribution: no gate, no
transition, no controller decision. `sameStop` is unchanged, and `runner.handoff` is not an
`AFTER_STOP` event, so a second rebuild stop on the same job is still recorded.

**What a handed-off stop does to the link** in `attributeInterventions`:

1. Outside an escalation it opens no intervention and clears the current link at its own place in
   the event order. An earlier stop's intervention receives nothing recorded after it (neither
   evidence nor a resolution), and a later non-controller action with no newer block or stop
   before it opens an intervention of its own.
2. Inside an open escalation (a `job.blocked` not yet resolved) nothing changes: it is evidence of
   that escalation like any `runner.stopped`, and the escalation stays the current link.
3. The `runner.handoff` event itself is never evidence, never a resolution, and changes no link.

**The pending stop.** At the moment of the stop the hand-off has not run. The intervention rooted
at the job's newest `runner.stopped`, with cause `orch-rebuilt`, is pending (`pendingHandoff`).
`evaluate` in `src/ops/corrective-tickets.ts` removes it from the job's interventions before it
chooses the latest unresolved intervention of each cause, never after. So a pending stop cannot
hide an earlier `orch-rebuilt` stop of the same job that was not handed off: that one is
evaluated now. With no earlier one, nothing of the cause is evaluated and no
`corrective.decision` is left, so the stop can still be evaluated at the job's next stop.

**Why.** The hand-off works: tickets 0402 and 0413 were filed for 5 then 6 jobs "stopped" by
`orch-rebuilt` in 7 days, each with 0.0 hours in needs-human and no resolution, because no person
was involved. Skipping the stop as if it had never been recorded was not taken: a person's later
action would then be absorbed by an earlier stop's intervention and give it a resolution it does
not get today.

**Accepted limits.** Stops recorded before this have no `runner.handoff` and count until they
leave the 7-day window; the first hand-off after an upgrade comes from a parent running the old
code, unmarked, and counts once. A failed hand-off whose job finishes without another stop is in
the metrics but is never evaluated for a corrective ticket (evaluation happens only at a stop). A
`corrective.decision` names a cause, not a stop, so the decision made for a first stop also covers
a second, pending one of the same job.
