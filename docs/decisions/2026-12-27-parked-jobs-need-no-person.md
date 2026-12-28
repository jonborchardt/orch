# A job parked on another ticket needs no person

Ticket 0754. Extends
[2026-12-01-controller-waits-for-self-clearing-work](2026-12-01-controller-waits-for-self-clearing-work.md)
with one more wait, and lifts the accepted limit of
[2026-12-08-ticket-open-and-base-failing-causes](2026-12-08-ticket-open-and-base-failing-causes.md)
that a `waiting-on-ticket` stop still counts.

**Decision.** A job parked with `orch job wait --on <ticket>` (stop code `waiting-on-ticket`)
continues at its stage once the tickets it waits on are done, through `retake` in a running
session and `stranded` in a new one (decision 2026-11-28-named-blocker-waits-on-a-ticket). Two
things change:

- `waiting-on-ticket` is in `NOT_COUNTED_STOP_CODES` in `src/core/intervention.ts`, beside
  `base-failing`: `attributeInterventions` reads such a stop as if it were absent. It opens no
  intervention, so it is never unresolved and never files a corrective ticket. The
  `dependency-wait` cause stays for a session's `--cause dependency-wait` escalation, a wait that
  `orch job wait` cannot name; that job is in `needs-human` and still counts.
- `waitsFor` in `src/core/retake.ts` names a wait for a passed-over `waiting-on-ticket` ticket
  while its job still waits and some ticket it waits on has an unfinished job held by a live
  lease (`dependencyLeased`, read by `passedOver` in `src/ops/run.ts` from job rows and ticket
  links only). The queue session then holds, within the 60-minute bound, and `retake` takes the
  parked ticket again once its blockers are done.

**Why not counted, not resolved.** Corrective filing runs at the stop and counts resolved and
unresolved incidents alike (`incidentsOf` in `src/ops/corrective-tickets.ts`); marking a park
resolved later would still file "Recurring intervention: dependency-wait".

**Why only a leased dependency.** Holding the terminal for every parked job would wait for
dependencies that wait on a person (acceptance items, a finish choice), which decision
2026-12-01 rules out. A live lease means a session or controller is working the dependency now.

**Accepted limits.** A job parked forever on a dropped or duplicate ticket is no longer counted
as an intervention; it is still shown waiting, with `blockReasons`' hint. A dependency in another
session's `ci` with no lease held does not hold the queue. The raw `runner-stopped:<code>`
reading of `orch metrics` is unchanged.
