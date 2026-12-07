# orch files one corrective ticket per recurring intervention cause

Ticket 0384, on top of intervention causes (0382,
[2026-12-06-intervention-causes](2026-12-06-intervention-causes.md)), their readings in
`orch metrics` (0383), and the unreliable-test rule (0282,
[2026-12-03-orch-files-recurring-flaky-tests](2026-12-03-orch-files-recurring-flaky-tests.md)).

**What.** When the factory controller gives a job up (`out` in `src/ops/run.ts`, a `blocked` or
`needs-human` result), it records `runner.stopped` and, inside the same claim, calls
`fileCorrectiveTickets` (`src/ops/corrective-tickets.ts`). Each cause of the job's unresolved
interventions (`attributeInterventions`, the reading `orch metrics` uses) is evaluated once. A
cause that stopped 3 or more controller-run jobs of the repository in the last 7 days gets a
ticket of origin `orch`, titled `Recurring intervention: <cause>`, or a note on the ticket that
already tracks it. The decision is the pure `correctiveDecision` in
`src/core/corrective-tickets.ts`; `docs/tickets.md` (Origin) lists the classes, the body, the cap
and the events.

**Why the controller's exit.** It is the one existing one-shot point every controller stop passes,
so the rule adds no timer, daemon, or polling. A job a person runs by hand with `/factory` never
triggers it and is never counted, as in the metrics cohort. Rejected: calling it at every
escalation site (gates, `reconcileCi`, recovery, actions), which has no single point.

**Why 3 jobs in 7 days.** The unreliable-test rule's values, for its reason: the factory runs
several tickets a day, so three separate jobs in a week is a pattern, and one window gives one
reading for both rules. They are the rule's own constants, `CORRECTIVE_JOBS` and
`CORRECTIVE_DAYS`.

**Why one decision body.** Once a cause qualifies, the answer is `filingDecision` in
`src/core/flaky-tickets.ts`, which `flakyDecision` calls too: the live match gets the note, a
`done` match files only for an occurrence after its fix, only dropped or duplicate matches file
nothing, and the daily cap holds. The facts come from one function, `filingFacts` in
`src/ops/flaky-tickets.ts`. The cap of 5 per repository in 24 hours is shared: it always counted
every `orch` ticket with an `originJob`.

**Which causes.** `recoverable`, `unnecessary`, and `system-defect` causes qualify.
`inherently-human` never does: a person's decision is not a defect. An `external` cause qualifies
only when its template says orch could detect or route the condition: `ci-provider` and
`environment`, not `github`, `claude-service`, or `outside-change`. `unknown` qualifies, only as a
question.

**Templates.** `TEMPLATES` holds, per qualifying cause, the autonomous behaviour wanted (written
into the ticket verbatim, never generated), whether the fix is a build ticket or a question, and a
build ticket's boxes. A build ticket (`ci-not-reported`, `ci-provider`, `environment`) is a `bug`,
ready at once, with no approval step. Every other cause, `unknown` and `orch-defect` among them,
files a `question` with a brief: what was seen, and what would decide it. Like `CAUSE_CLASSES`,
the table is a judgement kept in one place for a person to revise.

**Events are filing evidence.** Every evaluated cause leaves one `corrective.decision` event on
the job (`kind`, `reason`, `cause`, `class`, `jobs`, `ticket`), `none` included; a cause with a
decision after its intervention's root event is not evaluated again. They are evidence of a
filing, like `flaky.not-filed`, not what the controller did to the job (`runner.session`,
`runner.stopped`), and nothing decides from them. An error is recorded as
`corrective.filing-failed` and never changes the ticket's result.

**Limits.** No schema change. Orch's tickets are exempt from the agent-filing rule, so there is no
new admission path; recursion is bounded by one live ticket per cause and the shared cap, and a
question never runs. The check and the insert are not one transaction across processes (the race
0285 accepted). "After the fix" reads the occurrence's root event time against the ticket's
completion and the job's `HEAD` against the recorded merge commit. The hours in `needs-human`
count only interventions a `job.blocked` opened. No workflow policy, retry budget, or gate changes
by itself.
