# Interventions get a cause from a closed set, and uncertain ones stay unknown

Ticket 0382.

Counting interventions by event type (`docs/metrics.md`, Intervention causes) says that a person
acted, not why. To tell work only a person can do from budgets the factory could clear, outages,
and orch's own defects, every intervention now gets one cause code and that code's class.

The rule:

- `src/core/intervention.ts` holds the closed set of codes and the one class of each
  (`inherently-human`, `recoverable`, `unnecessary`, `system-defect`, `external`, `unknown`),
  and every table that maps a recorded fact to a code: the four constant escalation reasons, the
  `reconcileCi` outcomes that escalate, every `runner.stopped` code, and the actions counted as
  interventions (`ACTIONS`, moved there from `ops/metrics.ts` with its labels unchanged).
- A cause comes only from what orch records: the `cause` on `job.blocked` (written by
  `orch job transition <job> escalate --cause <code>` or by orch's own escalations), a constant
  reason matched exactly, a stop code, or an event type. Nothing is inferred from free text, by
  regex or by a model. The one non-exact match is `recovery retries exhausted: ...`, a prefix
  orch itself writes.
- Whatever the evidence does not name is `unknown`. A session leaves `--cause` out when no code
  plainly fits: a wrong code is worse than an honest `unknown`, because the next ticket counts
  them.
- `unnecessary` has no code: no deterministic rule identifies an intervention nobody needed. A
  later ticket may add one from resolution evidence (for example a resume with no change of head).
- `attributeInterventions` is pure over a job's events; it links the stops and actions that
  follow an escalation to it and records the event that resolved it. Nothing changes when or how
  orch escalates, and no surface reads it yet.

The class of each code is a judgement (for example `review-budget` as `recoverable`, and
`no-progress` and `ticket-open` as `unknown`); it lives in that one table so a person can revise
it. `server/health.ts` keeps its own reason series ids until the dashboard ticket folds them in.
A person's escalation from the dashboard writes no cause and stays `unknown`. An acceptance
rejection writes no `job.blocked` at all (`rejectAcceptance` returns the job to build), so it is
not an escalation here.
