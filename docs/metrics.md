# Metrics

`orch metrics` prints factory-level measurements computed from what orch already records: job
rows, job and ticket events, verification runs, base integrations, and the controller slots'
session logs. It writes nothing, adds no instrumentation, and estimates nothing. `--json` returns
the same numbers as the text.

```sh
orch metrics                                  # the whole history
orch metrics --since 2026-11-21 --until 2026-11-28
orch metrics --repo orch --type bug --mode full --json
orch metrics --build 8cdae79                  # controller runs of that build, and their jobs
orch metrics --max-in-flight 2                # runs with CI overlap on, and the jobs they ran
```

The read model is `metrics()` in `src/ops/metrics.ts`; `src/cli/metrics.ts` parses and prints.

## Rules that apply to every metric

- **Cohort.** Every metric except the unfinished count is computed over finished jobs (`completed`
  or `cancelled`) matching the filters. With `--since` or `--until`, a job is in the cohort when
  its finish time is in `[since, until)`. The finish time is the job's `completedAt`, else its
  newest `job.completed` or `job.cancelled` event. A job is counted with all its events, also
  those outside the range, so a rate and its denominator always describe the same jobs.
- **Filters.** `--repo` is resolved as `orch ticket list --repo` resolves it (a path, an identity,
  or a name). `--type` is the type of the job's ticket; a job without a ticket matches no type.
  `--mode` is `full` or `fast`. A date is an ISO date (UTC midnight) or datetime.
- **Coverage.** Every rate, median, and P90 is printed with `n of m`: `m` samples should have a
  value and `n` have one. A sample whose input was not recorded is left out of the value and
  stays in `m`. Nothing is filled in. With no sample the value is `n/a` (`null` in JSON), never 0.
- **Median** is the middle value, or the mean of the two middle values.
- **P90** is nearest-rank: the `ceil(0.9 n)`-th smallest sample. It is always a recorded value.
- **P70** is nearest-rank too: the `ceil(0.7 n)`-th smallest sample. Only
  [Effort against actual](#effort-against-actual) uses it.
- **Exact** means the value is a count of recorded rows or events. **Derived from wall-clock
  gaps** means it is the difference between two recorded timestamps, so it includes any time the
  machine was off, a session was waiting for a limit, or nobody was working.
- **Controller-run job:** a job with at least one `runner.session` event. **Controller actor:**
  an event whose `actor` is `orch-runner`.

## Metrics

| metric                     | definition                                                                                                                                                                                                | source                                          | denominator                                        | kind                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------- | ----------------------------- |
| Unattended completion rate | Controller-run jobs with a verified `pr.merged` event (`ok: true`, a `mergeCommit`) by the controller actor and no intervention (next row)                                                                | job events                                      | finished controller-run jobs                       | exact                         |
| Interventions by cause     | Jobs per cause; a job may have several. See [Intervention causes](#intervention-causes)                                                                                                                   | job events                                      | finished controller-run jobs                       | exact                         |
| Creation to merge          | Job `createdAt` to its first verified `pr.merged` event. No fallback to `completedAt`                                                                                                                     | job row, `pr.merged`                            | `completed` jobs of the cohort (not cancelled)     | derived from wall-clock gaps  |
| Stage visits               | `stage.started` events per stage                                                                                                                                                                          | `stage.started`                                 | none (a count)                                     | exact                         |
| Repeat visits              | Visits that are neither the stage's first in the job nor a delivery pass. See [Repeat visits](#repeat-visits)                                                                                             | `stage.started` and the event ending each visit | none (a count)                                     | exact                         |
| Stage time per visit       | `stage.started` to the next `stage.completed`, `stage.failed`, `job.blocked`, `job.reworked`, `job.cancelled`, or `job.interrupted`                                                                       | those events                                    | visits of the stage; an open visit is not measured | derived from wall-clock gaps  |
| Stage time in total        | The sum of the stage's closed visit durations (`stages[].totalMs` in `--json`, null when none; not in the text output). The Tour's "where the time goes" chart is each stage's share of these sums        | those events                                    | closed visits of the stage (`perVisit.n`)          | derived from wall-clock gaps  |
| Stage time per job         | The sum of a job's closed visits of the stage                                                                                                                                                             | those events                                    | jobs that visited the stage                        | derived from wall-clock gaps  |
| CI wait                    | The duration of closed `ci` visits (the `ci` row of stage time per visit)                                                                                                                                 | those events                                    | `ci` visits                                        | derived from wall-clock gaps  |
| Base-integration time      | `startedAt` to `completedAt` of each base integration                                                                                                                                                     | `integrations` rows                             | integrations of the cohort's jobs                  | derived from wall-clock gaps  |
| Integrations by outcome    | Rows per `status` (`merged`, `conflict`, `up-to-date`, `interrupted`, `started`)                                                                                                                          | `integrations` rows                             | none (a count)                                     | exact                         |
| Verification runs, failed  | Runs of the cohort's jobs; those with status `failed`                                                                                                                                                     | `verification_runs` rows                        | none (a count)                                     | exact                         |
| Verification duration      | `startedAt` to `completedAt` of each run                                                                                                                                                                  | `verification_runs` rows                        | runs of the cohort's jobs                          | derived from wall-clock gaps  |
| Flaky by rule              | `verification.flaky` events per `rule`. Printed with the number of runs recorded since flags began: runs whose id is at or after the earliest flagged run in the store. Earlier runs could not be flagged | `verification.flaky`, `verification_runs`       | none (a count), with its covered runs              | exact                         |
| Reused runs                | **Not recorded.** A verification that reuses a valid run writes no row and no event, so the value is `null` with 0 covered. It is not inferred                                                            | none                                            | none                                               | not recorded                  |
| Rerun under load           | Failed runs `orch verify` reran once on a busy machine (`rerunOf` on the rerun's `verification.started`), and the reruns that `passed`; decision 2026-12-10-verify-reruns-once-under-load                 | `verification.started`, `verification_runs`     | none (a count)                                     | exact                         |
| Dependency wait (ticket)   | See [Dependency wait](#dependency-wait)                                                                                                                                                                   | ticket events                                   | tickets of the cohort's jobs that had a dependency | derived from wall-clock gaps  |
| Dependency wait (job)      | From a `job.waiting` event to the latest `ticket.completed` of the tickets in its `on`                                                                                                                    | `job.waiting`, `ticket.completed`               | `job.waiting` events of the cohort's jobs          | derived from wall-clock gaps  |
| Unfinished jobs by stage   | See [Unfinished jobs](#unfinished-jobs)                                                                                                                                                                   | job rows; job events with `--until`             | none (a count)                                     | exact; derived with `--until` |

### Intervention causes

A finished controller-run job is unattended when none of these applies:

| cause                      | recorded as                                                       |
| -------------------------- | ----------------------------------------------------------------- |
| `needs-human`              | a `job.blocked` event, by any actor                               |
| `runner-stopped:<code>`    | a `runner.stopped` event, not handed off; one cause per `code`    |
| `resume`                   | a `job.resumed` event by an actor other than the controller       |
| `cancel`                   | a `job.cancelled` event by an actor other than the controller     |
| `merge`                    | a `pr.merged` event by an actor other than the controller         |
| `policy-acceptance`        | a `policy.authorized` event by an actor other than the controller |
| `reopen`                   | a `job.reopened` event by an actor other than the controller      |
| `not-merged-by-controller` | no verified `pr.merged` event by the controller actor             |

A `runner.stopped` with a code such as `orch-rebuilt` or `ticket-open` counts although no person
acted: the controller gave the ticket up. The exception is a handed-off stop: a `runner.stopped`
with code `orch-rebuilt` whose id a later `runner.handoff` event of the same job, by the
controller actor, names in `stopped`. The new build's `orch resume` records that event when the
rebuilt controller's hand-off reached it and it went on to drive; such a stop is not counted,
inside an escalation or not. A stop whose hand-off did not run, was refused, or halted again
before driving has no such event and counts (decision
[2026-12-08-handed-off-rebuild-stops-are-not-interventions](decisions/2026-12-08-handed-off-rebuild-stops-are-not-interventions.md)). Who or what intervened is not recorded beyond the
actor; "an actor other than the controller" includes another Claude session.

#### Attribution: cause codes and classes

Separately from the table above, `attributeInterventions` in `src/core/intervention.ts` gives each
intervention one cause code from a closed set and that code's class (decision
[2026-12-06-intervention-causes](decisions/2026-12-06-intervention-causes.md)). `orch metrics`
reads it for the [attribution readings](#attribution-readings) and still prints the table above.
Nothing is read from free text: whatever the recorded evidence does not name is `unknown`.

Classes: `inherently-human` (only a person can do it), `recoverable` (a budget or wait the
factory could in principle clear), `unnecessary` (no code yet: no rule identifies one),
`system-defect` (orch itself), `external` (a service or someone outside the job), `unknown`.

| code                           | class              | assigned when                                                                                                                                                                                                                        |
| ------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `acceptance-item`              | `inherently-human` | an acceptance item could not be produced or waits for a person; stop code `awaiting-acceptance`                                                                                                                                      |
| `policy-authorization`         | `inherently-human` | a person accepted a verification policy (`policy.authorized`)                                                                                                                                                                        |
| `product-decision`             | `inherently-human` | a session escalated with `--cause product-decision`: a choice only a person makes                                                                                                                                                    |
| `outward-action`               | `inherently-human` | `--cause outward-action`: a person must act outside the repository                                                                                                                                                                   |
| `manual-exercise`              | `inherently-human` | `--cause manual-exercise`: a person must run or try something by hand                                                                                                                                                                |
| `merge-authorization`          | `inherently-human` | stop codes `not-authorized`, `workflow-changed`; a `pr.merged` by a person                                                                                                                                                           |
| `ticket-finish`                | `inherently-human` | stop code `ticket-open`: merged and verified, the ticket waits for a person's finish choice                                                                                                                                          |
| `review-budget`                | `recoverable`      | reason `max review rounds reached`                                                                                                                                                                                                   |
| `ci-repair-budget`             | `recoverable`      | reason `max CI repair cycles reached`                                                                                                                                                                                                |
| `scope-gap`                    | `recoverable`      | reason `scope gap found again after the automatic scope rework`                                                                                                                                                                      |
| `recovery-budget`              | `recoverable`      | reason `recovery retries exhausted` (also before `: `); the recovery worker's escalation                                                                                                                                             |
| `spec-challenge-budget`        | `recoverable`      | the spec challenger's third `CHANGES` (the plan's escalate command)                                                                                                                                                                  |
| `ci-not-reported`              | `recoverable`      | a `reconcileCi` escalation with outcome `dropped`, `infrastructure`, or `none`                                                                                                                                                       |
| `merge-conflict`               | `recoverable`      | stop codes `conflict`, `second-conflict`, `base-moving`, `reland-refused`, `reopen-refused`                                                                                                                                          |
| `dependency-wait`              | `recoverable`      | `--cause dependency-wait`: a session escalated to wait on something `orch job wait` cannot name                                                                                                                                      |
| `orch-rebuilt`                 | `recoverable`      | stop code `orch-rebuilt`, unless the stop was handed off (a later `runner.handoff` names it)                                                                                                                                         |
| `regression-not-deterministic` | `recoverable`      | `--cause regression-not-deterministic`: a `bug` ticket's regression gate cannot be met because the failure is not deterministic (flaky, load-dependent); a person retypes the ticket                                                 |
| `already-delivered`            | `recoverable`      | `--cause already-delivered`: another ticket already merged the ticket's work                                                                                                                                                         |
| `artifact-write-denied`        | `recoverable`      | `--cause artifact-write-denied`: a reviewer or the approver finished twice without writing its result file                                                                                                                           |
| `orch-defect`                  | `system-defect`    | stop codes `no-pr`, `not-completed`, `wrong-completion`, `no-ci-evidence`, `superseded`, `wrong-repository`, `wrong-base`, `wrong-head-branch`, `error`                                                                              |
| `github`                       | `external`         | a `reconcileCi` escalation with outcome `unconfirmed`; stop codes `github-unreadable`, `github-refused`, `merge-no-answer`                                                                                                           |
| `ci-provider`                  | `external`         | stop code `ci-pending`                                                                                                                                                                                                               |
| `claude-service`               | `external`         | stop codes `claude-failed`, `usage-limit`, `api-unreachable`                                                                                                                                                                         |
| `claude-login`                 | `external`         | stop code `claude-signed-out`                                                                                                                                                                                                        |
| `environment`                  | `external`         | stop codes `checkout-timeout`, `database-newer`, `bad-config`                                                                                                                                                                        |
| `outside-change`               | `external`         | a `reconcileCi` escalation with outcome `closed`, `outdated`, or a merge the delivery gate refused; stop codes `head-changed`, `pr-closed`, `pr-draft`, `unverified-merge`                                                           |
| `unknown`                      | `unknown`          | anything else: an escalation without `--cause` and with free-text reason, stop codes `needs-human`, `no-progress`, `ownership`, `merge-blocked`, bare outcomes, any code not listed; a person's resume, cancel, or reopen on its own |

A `job.blocked` event's cause is its payload `cause` when that is a code of the set
(`orch job transition <job> escalate --cause <code>`, or orch's own escalations), else the cause
of a constant reason (exact match), else `unknown`.

**Linking.** Events are read in order.

- A `job.blocked` opens an intervention at its `from` stage. Every `runner.stopped` and every
  `job.resumed`, `job.cancelled`, `pr.merged`, `policy.authorized`, or `job.reopened` event until
  the next `job.resumed` or `job.cancelled` joins its evidence and is not an intervention of its
  own. That `job.resumed` or `job.cancelled` closes it and is its resolution, whoever the actor.
- A `runner.stopped` outside an open escalation is an intervention with its code's cause, at its
  `stage`. Later actions by an actor other than the controller, up to the next `job.blocked` or
  `runner.stopped`, join its evidence; the first is its resolution.
- A handed-off `orch-rebuilt` stop outside an open escalation opens no intervention and ends the
  current link at its place: an earlier stop's intervention receives nothing recorded after it,
  and a later action by an actor other than the controller is an intervention of its own. Inside
  an open escalation it joins the evidence like any `runner.stopped`. The `runner.handoff` event
  itself is never evidence or a resolution and changes no link.
- A `runner.stopped` with code `base-failing` or `waiting-on-ticket` is read as if it were absent,
  inside an escalation or not: it opens no intervention, joins no evidence, and changes no link.
  The job waits for a green base, or for another ticket, and continues without a person (decisions
  [2026-12-08-ticket-open-and-base-failing-causes](decisions/2026-12-08-ticket-open-and-base-failing-causes.md),
  [2026-12-27-parked-jobs-need-no-person](decisions/2026-12-27-parked-jobs-need-no-person.md)).
  The table above still counts it as `runner-stopped:<code>`.
- An action by an actor other than the controller that joins nothing is an intervention with its
  action's cause and no resolution. The controller's own actions are never interventions.

**Resolution.** The resolving event's id; `choice` (the payload's choice kind and label, else
null); `actor`; `source` (the payload's, else null); `resumedTo` (the payload's `to` or `stage`,
null for a cancel); and `headChanged`: the last recorded `head` at or before the intervention's
first event against the last one at or before the first `stage.completed` after the resolution,
`true` or `false`, or null when either is not recorded or no stage completed. An unanswered
intervention has no resolution. `headChanged` is reported only; it never changes a cause or class.

Each intervention carries its job id, ticket id, repository, cause, class, stage, evidence event
ids (its first event first), and resolution.

#### Attribution readings

`metrics()` builds these from the attribution above, in `unattended.adjusted` and `attribution`
(text: after the raw unattended lines; dashboard: the Runs headline). They narrow with every
filter through the cohort, and change none of the readings above.

- **Incident.** One intervention `attributeInterventions` returns (its first event and its linked
  evidence), over the cohort's finished controller-run jobs (the jobs the unattended rate counts),
  with the controller as the actor `orch-runner`. Each job's full event list is read, so
  `headChanged` sees every recorded `head`, `ci.observed` included. A `job.blocked`, the
  `runner.stopped` after it, and the `job.resumed` that answers it are one incident.
- **By class** (`attribution.byClass`). One entry per class, each `incidents` and `perJob`:
  incidents divided by finished controller-run jobs, null when there is none.
- **By cause** (`attribution.byCause`). One entry per cause code with an incident, by incidents
  descending, then by code. Each has its `class`; `repos` and `stages` (sorted, distinct, an
  incident without a stage left out); `resolution`: `choices` (resolutions per choice label),
  `unchanged` (resolutions that are a `job.resumed` with `headChanged` false: the factory resumed
  without the code moving), and `unresolved` (incidents without a resolution);
  `correctiveTickets`: the sorted ids of the distinct tickets with a `ticket_causes` row whose
  status is not `rejected` on a cohort job with the cause, plus the tickets whose `originJob` is
  such a job; and `jobs`: at most five ids of jobs with the cause, most recent finish first, the
  evidence links (`#/jobs/<id>` on the dashboard).
- **Adjusted unattended completion** (`unattended.adjusted`, `{ n, of, rate, excluded }`).
  Numerator: the unattended jobs, the raw `unattended.n`. Denominator: finished controller-run jobs
  less `excluded`, the attended jobs with at least one incident whose incidents are all
  `inherently-human` (a required decision). A job attended only for `not-merged-by-controller`,
  with no incident, is not excluded. It reads what unattended completion would be without required
  decisions; it is shown beside the raw rate and never replaces it.
- **Trend** (`attribution.trend`). Incidents per class, keyed by the UTC week (its Monday,
  `YYYY-MM-DD`) in which the job finished, weeks ascending; every week lies in the filtered
  period. A job with no recorded finish time is in no week.
- **Unattended trend** (`attribution.unattendedTrend`). Per UTC finish week (its Monday,
  ascending, a job with no finish time in none): `byClass`, each class's `raw` incidents and
  `adjusted` incidents, which leave out the incidents of the jobs `unattended.adjusted` excludes
  (so only `inherently-human` ever drops); `unattended` `{ n, of }`, the raw counts; and
  `adjusted` `{ n, of, excluded }`, the adjusted counts. Summed over the weeks they equal
  `byClass[k].incidents`, `unattended.n` and `.of`, and `unattended.adjusted`. `trend` is
  unchanged, and the raw numbers never depend on attribution.

#### Corrective outcome

`attribution.outcomes` reads whether a recurring cause stopped after the ticket meant to fix it
merged (decision [2026-12-07-corrective-outcome](decisions/2026-12-07-corrective-outcome.md)). It
is a reading only: nothing files, reopens, or gates from it.

- **Link.** Ticket T is linked to cause C when a `corrective.decision` event with `cause` C names
  T in `ticket` (any kind), or T has a `ticket_causes` row whose status is not `rejected` on a
  controller-run job with an incident of C. Links are looked for over every job `--repo` matches,
  whatever its finish time; the other filters do not apply to them.
- **Fix time** (`fixedAt`). The earliest merge time among T's jobs; null when none merged.
- **Split.** A cohort controller-run job is _after_ when its `createdAt` is at or after the fix
  time, else _before_; with no fix time every job is before. A fix merged before `--since` puts
  every cohort job after it, one merged at or after `--until` every job before it.
- **Sides** (`before`, `after`). `{ jobs, incidents, rate }`: the side's jobs, C's incidents in
  them, and incidents per job (null when the side has no job). `after.jobs` is the sample size.
- **Verdict**, in this order, with N = `OUTCOME_JOBS` = 10 (`src/core/corrective-tickets.ts`):
  `too early` with fewer than N after-jobs; `stopped` with no incident of C after; `reduced`
  when the before-rate is not null and the after-rate is lower; else `persists`.
- **Alongside** (`stopped` only; else empty). The sorted causes D other than C with an after-fix
  incident that shares a repository or a stage with one of C's before-fix incidents, and whose
  after-rate is above its before-rate (a null or 0 before-rate counts as lower): a failure that
  may have moved rather than stopped. The text prints `stopped, alongside D, E`.

One entry per (cause, linked ticket), by cause and then ticket.

### Repeat visits

A visit is a repeat when it is not the stage's first visit in the job and not a delivery pass.
Only a CI-authoritative job has delivery passes: a job with a `ci` visit before its first
`review` visit. Its delivery pass is the first `pr` visit and the first `ci` visit after each
`approve` visit that ended in `stage.completed`. So `pr, ci, review, approve, pr, ci` has no
repeat, and a rework before approval adds one repeat to each stage it visits again.

#### Repeat visits by cause

`costs.repeatsByCause` gives each repeat visit exactly one cause, from the job's recorded events
and `integrations` rows only (`repeatCauses` in `src/ops/repeat-causes.ts`). The causes partition
`costs.repeats`: their `count`, `n`, and `of` sum to its own, and their `ms` (null as 0) to its
`ms`. Only causes with a repeat appear, except `unknown`, which is always present and never folded
into another cause. The text prints one line per cause under `repeat visits:`, by count and then
name, with `unknown` last. The dashboard reads the same values from `GET /api/metrics`.

There are two kinds of starter. A **send-back** opens a chain: every later repeat of the job
(build, simplify, review, pr, ci after it) is its cause, so the hours of a cause are the whole
chain's, until the next send-back. A **restart** is the same stage started again after its visit
failed or was interrupted; it claims only the visit it restarts, and the chain goes on under its
send-back.

| cause                                                                                        | starter and rule                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review:<role>`, `review:several`, `review:consolidated`, `review:unrecorded`                | Send-back: a `review` `stage.completed` without `proceededAtLimit` and with a non-empty `changesRequestedBy` (one role, or several), or with `blocking > 0` and no role (`consolidated`). `unrecorded`: neither field is recorded and the next `stage.started` is `build`                                             |
| `approve:scope-gap`                                                                          | Send-back: `job.reworked` with `from: approve` and no `integration`                                                                                                                                                                                                                                                   |
| `ci-repair`                                                                                  | Send-back: `job.reworked` with `from: ci` and no `integration`                                                                                                                                                                                                                                                        |
| `base:expected`, `base:external`, `base:move`                                                | Send-back: `job.reopened` with that `kind`; `move` when it has none                                                                                                                                                                                                                                                   |
| `base:conflict`, `base:material`, `base:merge`                                               | Send-back: `job.reworked` with `integration: true`. The latest `integrations` row in its window decides: `conflict`; `merged` with a non-empty `material`; anything else, or no row, is `merge`. `merge` also covers `reconcileCi`'s rework when the base stopped failing a shared check, which has no row of its own |
| `person`                                                                                     | Send-back: `job.resumed` with `to` (a resume out of needs-human) by an actor other than `orch-runner`; `job.reopened` with `kind: rejected`                                                                                                                                                                           |
| `verification:failed`, `verification:flaky`                                                  | Restart: the visit before ended in `stage.failed` and the last `verification.completed` inside it has status `failed`; `flaky` when a `verification.flaky` event of the job names that `runId`                                                                                                                        |
| `interruption:orch-rebuilt`, `interruption:limit`, `interruption:stop`, `interruption:other` | Restart: the visit before ended in `job.interrupted` or has no end, or a `runner.stopped` falls inside it. The latest `runner.stopped` inside it decides: `orch-rebuilt`; `usage-limit` or `api-unreachable` is `limit`; any other code is `stop`; none is `other`                                                    |
| `unknown`                                                                                    | Anything else: a repeat with no starter before it, a restart no rule above explains (a `stage.failed` or `job.blocked` with no failed run and no stop inside), a `job.reworked` from `pr` without `integration`, a `job.resumed` with `to` by `orch-runner`, a reopen `kind` not listed                               |

**Restart.** The repeat visit is the same stage as the job's visit just before it, and that visit
ended in something other than `stage.completed` or `job.reworked`. A visit whose end event comes
after the repeat's `stage.started` (`visits()` pairs a start with the next end) has no end. A visit
after a completed or reworked visit is never a restart, even with a `runner.stopped` inside it.
When a visit is both a verification and an interruption restart, the interruption wins.

**Precedence.** Among the send-backs between two visits, the later one wins. When a restart and a
send-back both come before a visit, the restart wins and replaces the send-back as the opener of
the chain that follows: a person's `job.resumed` `to` the stage that a failed run blocked only
resumed what the failure stopped, so that visit and the chain after it are `verification:failed`.
A resume to another stage, or after a block no rule explains, is `person`. Every send-back opens a
chain, even one whose cause is `unknown`, so a repeat never inherits an opener from before the
latest send-back.

**Windows.** Restart evidence (`verification.completed`, `runner.stopped`) counts only inside the
visit before, by event order: after its `stage.started` and before its end event (before the
repeat's `stage.started` when it has none). A `runner.stopped` the controller writes as a ticket
exits (`needs-human`, `blocked`, ...) comes after the event that ended the visit and is not read.
A base rework reads only an `integrations` row that started at or after the job's last
`stage.started` before the `job.reworked`, and at or before it (timestamps, inclusive); an older
row is never read. A `verification.flaky` event is matched by `runId`, so it may come after the
visit.

**Not told by today's events.** Each would need a new event:

- Simplify findings the builder applied: no event sends a job back from simplify; the builder
  applies them inside the visit. Simplify repeats follow the other send-backs into build. Needed: a
  simplify outcome that sends the job back.
- Why a stage failed without a failed run: `stage.failed` carries no reason, so such a restart is
  `unknown`. Needed: a reason on `stage.failed`.
- A rework from `pr` without `integration`: it records no cause. Needed: a cause on that
  `job.reworked`.
- Who resumed a job: a resume by any actor other than the controller is `person`, a `/factory`
  session's included. Needed: the person, as distinct from a session, on `job.resumed`.

### Dependency wait

**Ticket.** One sample per distinct ticket of the cohort's jobs that had a dependency before its
first `ticket.started`. A dependency applies from `ticket.created` (a non-empty `dependsOn`) or
from `ticket.dependency-added`. The wait starts at the earliest of those. Each dependency ends at
its own first `ticket.completed` after it applied, or at this ticket's
`ticket.dependency-removed` for it if that is earlier. A dependency that was already completed
when it applied ends at the start. The wait is the start to the latest end, and never runs past
the ticket's first `ticket.started`. It is one span: gaps between dependencies are not
subtracted, and it includes time the ticket was not ready for another reason (rank, priority).
Not covered: a ticket with a dependency that has no end, or with no `ticket.started`. A
dependency added after `ticket.started` belongs to a waiting job and is measured by the job
value. Ticket events exist from 2026-11-21; an earlier ticket has no sample.

**Job.** One sample per `job.waiting` event: from the event to the latest first
`ticket.completed` (after the event) of the tickets in its `on`. A ticket completed before the
event adds no wait. Not covered until every ticket in `on` is completed.

### Unfinished jobs

A count at one instant, so `--since` does not apply; the output says so. Without `--until` it is
the current `stage` of the jobs that are not `completed` or `cancelled`: exact. With `--until` it
is derived from events: the jobs created before that instant and not finished by it, each at the
stage of its last `stage.started` before the instant; `needs-human` when a later `job.blocked`
before the instant has no `job.resumed` after it; `not-started` with no `stage.started`.

## Baseline

The baselines of the session values are in [completion.md](completion.md) (dimensions 1, 3,
and 6).

Checked read-only on a copy of the database on 2026-11-28:

```sh
orch metrics --until 2026-11-29T02:15:00Z
```

reports the unattended completion rate as **130 of 155** (83.9%). The cut-off matters: the same
copy without `--until` reads 133 of 161, because six more controller-run jobs finished after it.
The cohort is every finished controller-run job in that one machine's database, from two
repositories. Read again on 2026-12-05 with `--repo github.com/jonborchardt/orch`:

```sh
orch metrics --until 2026-11-29T02:15:00Z --repo github.com/jonborchardt/orch
```

reports **96 of 118**; the other repository's 34 of 37 is the remainder.

## Controller sessions, delivered tickets, and costs

These come from the measures tickets 0266 and 0267 made recordable: each controller slot's
append-only session log (`sessions.jsonl`, decision 2026-11-29-controller-session-log), the
`source` and `choice` on `job.resumed`, `job.cancelled`, and `policy.authorized`, and the
`waitedMs` and `load` on verification events (decision 2026-11-29-verification-wait-and-load).
Nothing earlier is back-filled or estimated: a value whose field was not recorded is not covered.

The session log also holds `wait`, `take`, and `admission` lines (decision
[2026-12-04-controller-records-waits-and-admission](decisions/2026-12-04-controller-records-waits-and-admission.md)).
`orch metrics` reads the `wait` and `take` lines for [Queue liveness](#queue-liveness) and
[Recovery](#recovery), through `readSessionEvidence` in `src/ops/runner-state.ts`; it does not
read the `admission` lines.

### Units

- **Run:** within one slot's session log, a `start` or `resume` entry together with the next
  `end` entry (closed), or with none yet (open). Its `build`, `mode`, and `scope` are those of its
  opening entry; its end code and reason are those of its closing `end`. The active time of a
  closed run is `end.at - open.at`, clipped to `[since, until)`. An open run has no active time.
- **End:** every `end` entry. Most close a run; an `end` with no run open (the `discarded` written
  after an `interrupted`) closes none, but is still an end.
- **Session:** the runs of one slot that share a non-null `session` id. Each run whose opening
  entry has `session: null` is a session of its own. A resumed session has several runs and
  several ends.
- **Window:** a run is in the window when its span overlaps `[since, until)` (an open run when its
  opening entry is before `until`); an end when its `at` is inside; a session when any of its runs
  is.
- **Child:** a headless Claude session the controller ran, from its `runner.session` event (written
  when the child ends). Its interval is `[createdAt - seconds * 1000, createdAt]`. A run's child
  time is the sum, over the events whose `controllerSession` is the run's non-null `session`
  (whatever their job's repository), of the overlap of that interval with the run's measured span
  `[max(start, since), min(end, until)]`, the span its active time uses. A session's runs do not
  overlap, so a child of a resumed session is split between its runs and counted once. A run's
  no-child time is its active time minus its child time, floored at 0 (`seconds` is rounded).
- **Child event set:** the `runner.session` events with `createdAt` in `[since, until)` on jobs
  matching `--repo`, narrowed by `--build` (`buildCommit`) and `--max-in-flight`
  (`maxJobsInFlight`, absent is 1). Events coverage and child wait are over it. Under `--repo` it
  can differ from the events a whole-queue run's sum matches, which are not narrowed by repository.
- **Verification run** always means a `verification_runs` row; **run** alone means a controller
  run.

### Filters on these values

- `--repo`, `--since`/`--until`, `--build`, and `--max-in-flight` apply to everything. `--repo` is resolved to job
  identities as above; each identity maps to a controller slot as the dashboard's Repos row does
  (`repoSlots` in `src/ops/repo.ts`). A run counts for the repository when its slot is that slot or
  the unscoped (whole-queue) one, so whole-queue hours count for every repository and a
  per-repository rate understates throughput. When an identity has no resolvable slot, every
  session value is `null` and `sessions.unresolved` names it.
- `--build <prefix>` keeps runs whose `build` starts with the prefix (sessions and ends follow their
  runs; an end that closes no run follows the session's last run), and jobs with a
  `runner.session` event whose `buildCommit` starts with it.
- `--max-in-flight 1|2|3|4` keeps runs whose opening session log entry has that `maxJobsInFlight`
  (ticket 0289; ends follow their runs as for `--build`), and jobs with a `runner.session` event
  that has it. An entry or payload without the field counts as 1: records from before the
  setting, and every `runner.*` payload of a run at 1. Any other value exits 2. The
  configuration accepts only 1 and 2 today, so 3 and 4 select nothing and print `n/a` and
  zero-of-zero values (ticket 0484).
- `--type` and `--mode` narrow only the cohort values (delivered tickets, costs, interventions,
  build split, verification wait, failure by load); child time, no-child time, and child wait
  ignore them too. A run has no ticket type or job mode, so the session values ignore them, and
  `sessions.filtersIgnored` and the text say so. Under either, the delivered rate puts a narrowed
  numerator over unfiltered active hours.

### Table

Each value carries `n of m` or `covered` beside its count. Coverage starts at the first session
log entry in scope (`sessions.coverageFrom`) for the session values and the rate: a delivered
ticket merged before it is not covered and is not in the rate, and an open run is not measured.
For the other values it starts at the first record that carries the field; a sample without it
is not covered.

| metric                       | definition                                                                                                                                                                                                                                                                                                                    | source                                                                                    | denominator                                                                                                                             | kind                         | coverage starts                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------- |
| Controller sessions          | Sessions with a run in the window (`sessions.count`)                                                                                                                                                                                                                                                                          | session logs                                                                              | none (a count)                                                                                                                          | exact                        | the first log entry in scope                                              |
| Controller runs              | Runs in the window, and how many are open (`sessions.runs`); one row per run with its session id, scope, mode, build, start, end, active time, and end code                                                                                                                                                                   | session logs                                                                              | none (a count)                                                                                                                          | exact                        | the first log entry in scope                                              |
| Active hours                 | The sum of the active time of closed runs in the window (`sessions.activeMs`), `null` with no log entry in scope. An `interrupted` end is timed at the last heartbeat when known, so it can overstate                                                                                                                         | session logs                                                                              | closed runs; an open run is not measured                                                                                                | derived from wall-clock gaps | the first log entry in scope                                              |
| Child time                   | Per closed run with a session id, the child time ([Units](#units)) (`sessions.rows[].childMs`); in total over those runs (`sessions.child.ms`, with the active time they cover in `sessions.child.activeMs`). A child that died with a killed controller, or whose job another owner held, has no event, so it can understate | session logs, `runner.session`                                                            | `sessions.child.runs`: closed runs, `n` with a session id; `sessions.child.events`: the child event set, `n` with a `controllerSession` | derived from wall-clock gaps | the first log entry in scope and the first event with `controllerSession` |
| No-child time                | Per covered run, active time minus child time, floored at 0 (`sessions.rows[].noChildMs`); in total over the covered runs (`sessions.child.noChildMs`). It does not say what the controller did meanwhile                                                                                                                     | session logs, `runner.session`                                                            | as child time                                                                                                                           | derived from wall-clock gaps | the first log entry in scope and the first event with `controllerSession` |
| Child wait                   | Median and P90 of `childWaitMs` on `runner.session` (`childWait`): how long a job needing a Claude session waited for the child slot                                                                                                                                                                                          | `runner.session`                                                                          | the child event set ([Units](#units))                                                                                                   | measured by orch             | the first event with `childWaitMs`                                        |
| Ends by code and reason      | `end` entries in the window per `code` and per `reason` (`sessions.ends`); `interrupted` is a killed or crashed run                                                                                                                                                                                                           | session logs                                                                              | none (a count)                                                                                                                          | exact                        | the first log entry in scope                                              |
| Delivered tickets            | Distinct tickets of completed cohort jobs with a verified ticket merge: `pr.merged` with `ok: true`, a `mergeCommit`, `verified: true`, and a `ticketId`                                                                                                                                                                      | `pr.merged`                                                                               | `covered`: merged at or after the first log entry in scope                                                                              | exact                        | the first log entry in scope                                              |
| Delivered per active hour    | Covered delivered tickets divided by active hours (`delivered.perActiveHour`); `null` with no active hours                                                                                                                                                                                                                    | `pr.merged`, session logs                                                                 | active hours                                                                                                                            | derived from wall-clock gaps | the first log entry in scope                                              |
| Cost: base integration       | Integrations of the cohort's jobs, and the sum of their times                                                                                                                                                                                                                                                                 | `integrations` rows                                                                       | integrations; one not finished is not timed                                                                                             | derived from wall-clock gaps | every integration row                                                     |
| Cost: re-verification        | The first verification run of a job that started after each of its `merged` integrations, counted and timed                                                                                                                                                                                                                   | `integrations`, `verification_runs` rows                                                  | `merged` integrations of the cohort                                                                                                     | derived from wall-clock gaps | every row                                                                 |
| Skipped local runs           | Heads pushed without a new local verification run after a clean base merge that touched none of the job's files (`skippedRuns`), printed on the re-verification line; only in a repository opted in with `orch factory config base-merge-ci` (decision 2026-12-10-ci-proves-clean-disjoint-base-merge)                        | `verification.skipped` events                                                             | none: a count                                                                                                                           | not timed                    | jobs that pushed since the opt-in existed                                 |
| Cost: repeat visits          | Repeat visits ([Repeat visits](#repeat-visits)), counted and timed                                                                                                                                                                                                                                                            | stage events                                                                              | repeat visits; an open one is not timed                                                                                                 | derived from wall-clock gaps | every stage event                                                         |
| Cost: repeat visits by cause | Repeat visits split by what sent the job back (`costs.repeatsByCause`, [Repeat visits by cause](#repeat-visits-by-cause)), counted and timed; they sum to repeat visits                                                                                                                                                       | stage, review, rework, reopen, resume, verification, and stop events; `integrations` rows | repeat visits of the cause; an open one is not timed                                                                                    | derived from wall-clock gaps | every stage event                                                         |
| Cost: discarded work         | Cohort jobs that are `cancelled` or have a `supersededBy`, and the sum of their closed visits                                                                                                                                                                                                                                 | job rows, stage events                                                                    | their visits; an open one is not timed                                                                                                  | derived from wall-clock gaps | every stage event                                                         |
| Cost: failed and flaky       | Failed verification runs (rows with status `failed`) and `verification.flaky` events                                                                                                                                                                                                                                          | `verification_runs`, `verification.flaky`                                                 | verification runs of the cohort                                                                                                         | exact                        | every row; flags as in Flaky by rule                                      |
| Cost: intervention events    | `job.resumed`, `job.cancelled`, and `policy.authorized` events of the cohort, by any actor and source                                                                                                                                                                                                                         | job events                                                                                | `covered`: the events that carry a `source`                                                                                             | exact                        | the first event with a `source`                                           |
| Interventions by source      | Those events per `source` (`dashboard`, `cli`, `controller`, `recovery`; `unrecorded` when absent), each also per finished job, and per `choice.kind`                                                                                                                                                                         | job events                                                                                | finished jobs of the cohort                                                                                                             | exact                        | the first event with a `source`; `choice` on dashboard answers            |
| Build split                  | Over closed `build` visits: execution (the durations of the verification runs whose `verification.started` lies in the visit), wait (their `waitedMs`), and agent (the visit minus both)                                                                                                                                      | stage events, `verification.started`, `verification_runs`                                 | closed `build` visits; one with a run not timed or without `waitedMs` is not covered                                                    | derived from wall-clock gaps | the first `verification.started` with `waitedMs`                          |
| Verification wait            | Median and P90 of `waitedMs` on `verification.started`, leaving out a rerun under load (`rerunOf`): it held the lock already, and its time is in the `waitedMs` of the jobs queued behind it                                                                                                                                  | `verification.started`                                                                    | `verification.started` events of the cohort without `rerunOf`                                                                           | measured by orch             | the first event with `waitedMs`                                           |
| Failure by load              | Verification runs, failed ones, and the failure rate per bucket of `load.start.busy`: `<0.5`, `0.5-0.8`, `>=0.8`                                                                                                                                                                                                              | `verification_runs`, `verification.completed`                                             | verification runs of the cohort; one without `load` is not covered                                                                      | exact                        | the first `verification.completed` with `load`                            |

`source: cli` means "through the CLI", which a `/factory` session uses too, so it never proves a
person acted (decision 2026-11-29-controller-session-log). Telling headless `/factory` children
apart needs new instrumentation, which is not here.

### Shared with the dashboard

`src/ops/metrics.ts` exports four per-sample definitions that `metrics()` uses itself and the
dashboard's `health()` calls: `finishedAt` (a finished job's finish time), `deliveredTicketMerge`
(the verified ticket merge above), `ciWaitSamples` (closed `ci` visits with their end time and
duration), and `failedRun` (a failed `verification_runs` row, timed at `completedAt`). `health()`
keeps its own population, every job bucketed by event time with unfinished jobs included, and
counts failed verification runs from rows, not events. `/api/runs` takes `total`, `completed`,
`cancelled`, `active`, and `completionRate` from `metrics(store, { repo })`. `GET /api/metrics`
(optional `since` and `until`, the same `[since, until)` cohort) returns `metrics()` unchanged;
the Tour's `already-operating` slide reads it without a window.

### Headline metrics (dashboard)

The dashboard's Runs view leads with twelve values of `metrics()` for a chosen repository and period
(`headline` on `GET /api/runs`, [dashboard.md](dashboard.md)). Each label's tooltip is the sentence
below, sent in the response from `HEADLINE_DEFINITIONS` in `src/server/api.ts`;
`tests/analytics.test.ts` fails when the two differ. The two rates that `metrics()` has only as
counts are divided on the server and are null when the denominator is 0.

| headline                  | definition                                                                                                                                                                                    | value in `metrics()`                              |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Unattended rate           | Controller-run jobs the controller merged with no intervention, out of finished controller-run jobs.                                                                                          | `unattended.n`, `.of`, `.rate`                    |
| Adjusted unattended rate  | Unattended controller-run jobs, out of finished controller-run jobs less the attended ones whose incidents are all inherently human; shown beside the unattended rate, never instead of it.   | `unattended.adjusted`                             |
| Incidents by class        | Incidents of finished controller-run jobs per intervention class, and per finished controller-run job.                                                                                        | `attribution.byClass`                             |
| Incidents by cause        | Incidents of finished controller-run jobs per cause code, most first, with their repositories, stages, resolutions, corrective tickets, and up to five most recent jobs.                      | `attribution.byCause`                             |
| Incident trend            | Incidents of finished controller-run jobs per intervention class, by the UTC week (its Monday) in which the job finished.                                                                     | `attribution.trend`                               |
| Corrective outcome        | Per cause and linked corrective ticket, the cause's incidents in controller-run jobs created before and after the ticket's first merge, with a verdict once ten jobs follow the fix.          | `attribution.outcomes`                            |
| Unattended trend          | Per UTC finish week, incidents per class raw and adjusted, and the unattended and adjusted unattended counts; adjusted leaves out the attended jobs whose incidents are all inherently human. | `attribution.unattendedTrend`                     |
| Interventions by cause    | Finished controller-run jobs per intervention cause; a job may have several.                                                                                                                  | `unattended.interventions`                        |
| Time to merge             | Median and P90 of the time from a job being created to its first verified merge, over completed jobs.                                                                                         | `timeToMerge`                                     |
| Repeat build rate         | Build visits that are neither the first build of their job nor a delivery pass, out of all build visits.                                                                                      | `repeats / visits` of the `build` row of `stages` |
| Verification wait         | Median and P90 of the time a verification run waited before it started, over the runs that recorded a wait.                                                                                   | `verificationWait`                                |
| Verification failure rate | Verification runs that failed, out of all verification runs.                                                                                                                                  | `verification.failed / verification.runs`         |

## Queue liveness

`liveness` answers three questions about a queue that should never stop while work is eligible:
how long a controller sat in an empty-queue wait while a ticket was eligible, which runs ended
with one, and which tickets sat ready for more than 24 hours. The rules are pure, in
`src/core/liveness.ts`; `metrics()` passes them the ticket events, the job rows, and each slot's
session log. Nothing is estimated or back-filled: a value with no evidence is `null` in JSON and
`unknown` in the text, never 0.

It reads the same runs as [Controller sessions](#controller-sessions-delivered-tickets-and-costs),
so `--since`/`--until`, `--repo`, `--build`, and `--max-in-flight` apply as they do there, `--type`
and `--mode` do not (`liveness.filtersIgnored` and the text say so), and the block is `null` when
`sessions.unresolved` names a repository. Under `--repo` only that repository's tickets are
considered.

### Definitions

- **Ready at an instant** is replayed from recorded events: the ticket's status is `open`
  (`ticket.created`, `ticket.started`, `ticket.completed`, `ticket.dropped`, `ticket.reopened`,
  `ticket.duplicate-marked`), its type is not `question` (the `type` change on
  `ticket.reclassified` and `ticket.reopened`, back from its type now), every dependency applied
  at that instant (`dependsOn` of `ticket.created`, `ticket.dependency-added`,
  `ticket.dependency-removed`) is `done` at that instant, and no job of the ticket is unfinished
  (created at or before it and not yet at its finish time). Changes recorded at one instant are
  applied together. A ticket with no `ticket.created` event (an imported one) is not covered; as
  a dependency its status is replayed from `ticket.imported` and its later events.
- **Eligible for a run at an instant:** ready at it, in the run's scope (the unscoped slot takes
  every ticket; a repository slot takes the tickets whose repository `repoSlots` in
  `src/ops/repo.ts` maps to it), and with no `take` line for it earlier in the same slot and
  session: the session already tried it and passed it over.
- **Covered run:** the slot has a `take` line, and the run's session did not end its first run in
  the slot before the slot's first one. For any other run the exclusion above cannot be applied,
  so the run counts in `of` and not in `n`. `liveness.coverageFrom` is the earliest first `take`
  line of the slots in scope.
- **Idle** is the span of a `queue` wait: its `start` line to its `end` line, else to the run's
  `end`; an open wait of an open run is not measured. It is clipped to `[since, until)`. Limit,
  rate, outage, and probe waits hold one ticket up and belong to [Recovery](#recovery), not here.
  A checkout wait (the ticket's checkout did not answer Git at dispatch) is reported by neither
  block: the queue is not empty, so it is not idle, and no job exists yet, so it interrupts no
  work. Its line stays in the session log.
- **Untaken span:** a maximal interval in which a ticket was ready, overlapping the window, longer
  than `UNTAKEN_MS` (24 hours). A span still open is measured to `--until`, else to the time of
  the read. `readyBecause` is the recorded change that made it ready (`created`,
  `dependency-done`, `dependency-removed`, `reopened`, `reclassified`, `job-finished`) and
  `endedBy` what ended it: `taken` (a job was created, or the ticket was started), `closed`
  (done, dropped, or duplicate), `blocked:dependency`, `blocked:question`, or `null` while it is
  still ready.

### Values

| metric                        | definition                                                                                                                                                                                              | source                               | denominator                                                        | kind                         | coverage starts              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------ | ---------------------------- | ---------------------------- |
| Idle time                     | The sum of the queue waits' spans in the window (`liveness.idle.ms`); `null` with no wait                                                                                                               | `wait` lines                         | `idle.of`: queue waits in the window                               | derived from wall-clock gaps | the first `wait` line        |
| Idle while eligible           | Over the covered waits, the time at least one ticket was eligible (`liveness.idle.eligibleMs`), two tickets at once counted once; per wait its slot, session, span, and eligible tickets (`idle.waits`) | `wait` and `take` lines, ready spans | `idle.n` of `idle.of`: waits of covered runs                       | derived from wall-clock gaps | the slot's first `take` line |
| Runs ended with eligible work | Covered runs whose `end` is in the window and that had an eligible ticket at it (`liveness.ends.byCode`), one row each with slot, session, end time, code, reason, and tickets (`ends.rows`)            | session logs, ready spans            | `ends.n` of `ends.of`: run ends in the window, `n` of covered runs | exact                        | the slot's first `take` line |
| Untaken spans                 | Ready spans over 24 hours: their count, median, and P90 (`liveness.untaken`), one row each with ticket, repository, from, to, ms, `readyBecause`, and `endedBy`; the text prints the ten longest        | ticket events, job rows              | none (a count); tickets with a `ticket.created` event              | derived from wall-clock gaps | the first `ticket.created`   |

### Limits of the replay

The replay is what the events say, not what the controller saw. It does not apply the retake
rules (`core/retake.ts`), the rank order, a pending `orch stop next`, or a repository problem (the
`repository` block reason is not recorded over time), so a ticket can read eligible that the
controller rightly left. A ticket's repository is the one it has now. An end coded `finished`
covers both an empty queue and `orch stop next`; the rows show the reason as recorded and no code
classifies it. An `orch-rebuilt` end is listed too: whether it was continued is in the
[Recovery](#recovery) row of the same instant. Untaken spans are reported whether or not a
controller was running for the repository.

## Recovery

`recovery` lists every interruption of a controller run with what it cost: the jobs it affected,
the stage time redone, the jobs that duplicated a cancelled one, and what continued the run after
how many commands. The rules are pure, in `src/core/interruption.ts`. Filters, `filtersIgnored`,
`coverageFrom`, and the `null` block are as for [Queue liveness](#queue-liveness). A value with
no evidence is `null` (`unknown` in the text), never 0.

### Definitions

- **Interruption**, one row each, when its instant is in `[since, until)`:
  - an `end` entry that closes a run and whose code is neither `finished` nor `discarded`. Its
    kind comes from a closed table: `stopped` is `stop`, `interrupted` is `kill`, `orch-rebuilt`
    is `rebuild`, `usage-limit` and `api-unreachable` are `limit`, any other code is `other`. A
    machine that went down is recorded exactly as a killed controller, so `kill` includes it. The
    instant is the entry's `at` (the last heartbeat for `interrupted`);
  - a `wait` of kind `limit`, `rate`, `outage`, or `probe` whose `end` line says `elapsed`: kind
    `limit-wait`, code the wait's kind, instant the wait's start. One that was stopped or left
    open is the run's own `end` row.
- **Affected jobs** (`jobs`): for a `limit-wait`, the line's `job` (none when it names none). For
  an `end`, the jobs, unfinished at the instant, of the tickets with a `take` line in that run;
  `null` when the run is not covered ([Queue liveness](#queue-liveness)).
- **Lost work** (`lostMs`), per affected job: its stage visit open at the instant
  ([Stage time per visit](#metrics)). No open visit, or one that closes with any event other than
  `job.interrupted`: 0, the stage went on to a workflow outcome. Closed by `job.interrupted`: the
  instant minus the visit's `stage.started`, the stage time redone. Still open at the read:
  `null`. The row's value is the sum; `null` when any part or the affected set is unknown; 0 when
  the set is known and empty.
- **Duplicated work** (`duplicated`), per affected job: 0 when it has a verified merge or
  finished without being cancelled; when it was cancelled, the number of jobs of the same ticket
  created after the instant; `null` while it is unfinished. Summed like lost work.
- **What continued it:** a `limit-wait` is `controller`, 0 commands, and `gapMs` is the wait. For
  an `end`, `continuedBy` is the slot's next `start` or `resume` entry, `gapMs` the time to it,
  and `commands` the number of session log entries after the interruption up to and including
  that opening, not counting an `interrupted` end (so `orch stop` then `orch start` is 2). With no
  later opening all three are `null`.

### Values

| metric               | definition                                                                                                                  | source                               | denominator                                       | kind                         | coverage starts                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------- | ---------------------------- | ----------------------------------------------------------- |
| Interruptions        | Rows in the window, and per kind (`recovery.count`, `.byKind`, `.rows`)                                                     | session logs, `wait` lines           | none (a count)                                    | exact                        | the first log entry in scope; `wait` lines for `limit-wait` |
| Lost work            | The sum of the known `lostMs` (`recovery.lost.ms`); `null` when none is known                                               | `take` lines, job rows, stage events | `lost.n` of `lost.of`: interruptions, `n` known   | derived from wall-clock gaps | the slot's first `take` line                                |
| Duplicated jobs      | The sum of the known `duplicated` (`recovery.duplicated.jobs`); `null` when none is known                                   | `take` lines, job rows, `pr.merged`  | `duplicated.n` of `.of`: interruptions, `n` known | exact                        | the slot's first `take` line                                |
| Commands to continue | The largest `commands` of the interruptions something continued (`recovery.maxCommands`); `null` when nothing continued any | session logs                         | none (a maximum)                                  | exact                        | the first log entry in scope                                |

### Limits of the recovery reading

Lost work is an upper bound: it is the stage's wall-clock time up to the interruption, and the
commits and artifacts the stage had produced survive it. A rebuild's hand-off runs `orch resume`
itself and the log does not tell it from a person's, so it counts 1 command: an upper bound too.
Nothing recorded tells a machine interruption from a kill, so no `machine` kind exists. A job
with no ticket is affected only through a `limit-wait` line that names it. A checkout wait is not
an interruption (see [Queue liveness](#queue-liveness)): it holds up a ticket that has no job yet,
so there is no stage time to redo, and the time it took is not counted here.

## Corrective tickets

`correctives` counts corrective tickets per 100 merged jobs from recorded causes
(`ticket_causes`, written by `orch ticket cause` and by blame inference when a bug fix merges;
[tickets.md](tickets.md#causes)). Decision
[2026-11-30-escapes-from-cause-statuses](decisions/2026-11-30-escapes-from-cause-statuses.md).

| metric                        | definition                                                                                        | source                    | denominator                              | kind  |
| ----------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------- | ----- |
| Merged jobs                   | Cohort jobs whose PR merged, with a merge time (first successful `pr.merged`, else `completedAt`) | job rows, `pr.merged`     | none (a count)                           | exact |
| Confirmed per 100             | Distinct corrective tickets with a `confirmed` cause on a merged cohort job; 100 x n / m          | `ticket_causes`           | merged cohort jobs                       | exact |
| Confirmed or inferred per 100 | Distinct corrective tickets with a `confirmed` or `inferred` cause on a merged cohort job         | `ticket_causes`           | merged cohort jobs                       | exact |
| Suspected                     | Distinct corrective tickets with a `suspected` cause on a merged cohort job; in no rate           | `ticket_causes`           | none (a count)                           | exact |
| By category                   | Both rates per cause `category` (`uncategorized` when none), over causes counted in a rate        | `ticket_causes`           | every merged cohort job                  | exact |
| By ticket type                | Both rates per type of the corrected job's ticket (`none` for a job without one)                  | `ticket_causes`, tickets  | merged cohort jobs of that type          | exact |
| By merge week                 | Both rates per UTC week of the corrected job's merge time, labelled by its Monday (`YYYY-MM-DD`)  | `ticket_causes`, job rows | merged cohort jobs that merged that week | exact |

A ticket with causes on several jobs counts once in a figure. `inferred` means "blame candidate":
the last commit to touch lines a bug fix changed, not proof that the job introduced the defect.
`suspected` is shown and not counted; `rejected` is ignored everywhere. Each figure prints as
`n of m (rate)`, and the rate is `n/a` (`null`) when `m` is 0. The filters apply through the
corrected job. Grouping by orch build is `--build`. The rates read 0 until causes are recorded.

## Effort against actual

`effort` compares each ticket's estimate with what its merged job took, so the estimation rubric
(the `log-todo` skill's Effort table) is refreshed from data: `orch metrics --since <date>`
(decision [2026-12-04-effort-calibration](decisions/2026-12-04-effort-calibration.md),
[tickets.md](tickets.md#effort)). A **merged ticket job** is a completed cohort job with a
verified ticket merge (as in Delivered tickets). There is one row per effort value that has at
least one, ascending; an effort value with none has no row.

| metric              | definition                                                                   | source               | denominator                            | kind                         |
| ------------------- | ---------------------------------------------------------------------------- | -------------------- | -------------------------------------- | ---------------------------- |
| Estimate            | The ticket's current `effort` in hours: `effort × 24` (`estimateHours`)      | ticket row           | none                                   | exact                        |
| Actual median       | Median of the job's `startedAt` to `completedAt` (`medianMs`)                | job rows             | `m`: merged ticket jobs at that effort | derived from wall-clock gaps |
| Actual P70          | Nearest-rank P70 of the same samples (`p70Ms`)                               | job rows             | `m`: merged ticket jobs at that effort | derived from wall-clock gaps |
| Within the estimate | Samples that took no longer than the estimate (`within`); 7 of 10 is the aim | job rows, ticket row | `n`: the measured samples              | derived from wall-clock gaps |

A job missing `startedAt` or `completedAt` is left out of the values and stays in `m`; the text
prints `n of m`, and `n/a` when `n` is 0. Each merged job is its own sample: a ticket's earlier
jobs are not summed in, so a ticket whose first job was cancelled reads shorter than it took. The
effort is the ticket's current one, not the one it had when the job started, so a ticket
re-estimated after its work distorts its row. All filters apply through the job.

## Overlap

`overlap` reports what merging under other jobs cost, from the `job.overlap` event `recordMerge`
writes on a delivered job when another job of the same repository merged after it was created
(ticket 0290, decision
[2026-12-03-admit-independent-work-first](decisions/2026-12-03-admit-independent-work-first.md)).
Each value is given per concurrency setting, groups `1`, `2`, `3`, `4`, and `manual`, always all
listed: a job with `runner.session` events is in the group of the largest `maxJobsInFlight` among
them (an event without the field, or with a value that is not an integer from 2 to 4, counts as
1; ticket 0484), and a job with none is in `manual`. The groups are formed inside the cohort,
after every filter; `--max-in-flight 1` keeps a job that had sessions at 1 and 2, and that job is
still in group `2`. `sharedBaseCost.byMaxInFlight` uses the same grouping
([Shared-base cost](#shared-base-cost)).

| metric          | definition                                                                             | source        | denominator       | kind  |
| --------------- | -------------------------------------------------------------------------------------- | ------------- | ----------------- | ----- |
| Merged          | Completed cohort jobs with a verified merge                                            | `pr.merged`   | none (a count)    | exact |
| Recorded        | Of those, jobs with a `job.overlap` event: another job merged under them               | `job.overlap` | merged deliveries | exact |
| Shared files    | Records whose `files` names at least one file (the overlap rate); `n of m (per 100)`   | `job.overlap` | records           | exact |
| Unreadable      | Records whose `files` is `null` (a Git read failed); in the denominator, never shared  | `job.overlap` | none (a count)    | exact |
| Conflicts       | Records whose `integration` is `conflict`                                              | `job.overlap` | none (a count)    | exact |
| Material merges | Records whose `integration` is `material`                                              | `job.overlap` | none (a count)    | exact |
| Repeated stages | Records with `repeated`: a rework for a base integration, or a reopen for a moved base | `job.overlap` | none (a count)    | exact |

Deliveries from before the event existed have no record; they are in `merged` and not in
`recorded`, so they never read as "no overlap". This job's files are
`merge-base(head, base)..head`; another merge's are `mergeCommit^1..mergeCommit`, so a rebase
merge a person made on GitHub contributes only its last commit.

## Company

Three blocks compare work by what ran beside it (ticket 0454; decisions
[2026-12-10-company-of-other-children-is-evidence](decisions/2026-12-10-company-of-other-children-is-evidence.md)
and
[2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md)).
The groups are formed inside the cohort, after every filter, as in [Overlap](#overlap).

### The recorded evidence

`otherChildRepos` is a list with one entry per **other live child**: a controller-launched Claude
child alive in any runner slot (the children `claudeChildren` counts) whose job is not the run's
or the session's own job. The entry is that job's `repo`, or `null` when its job row could not be
read. It is recorded at two points:

- on `verification.completed`, as `load.start.otherChildRepos` and `load.end.otherChildRepos`;
- on `runner.session`, as `otherChildRepos.start` (when the child is launched) and
  `otherChildRepos.end` (when it exits).

**Group of one point.** An empty list is `alone`. A list that names the job's own `repo` is
`same-repo`. Any other list is `other-repo`. A point without the list, or with a `null` entry, is
not covered.

**Span rule for a run or a child.** Both points must be covered. When they are in different
groups, the run or child counts in the one with the most company (`same-repo`, then `other-repo`,
then `alone`), and a run is also counted in `changed`.

**Span rule for a job.** Each `runner.session` of the job is grouped by the rule above, and the
job counts in the group with the most company among them. A job with one child that is not
covered is not covered.

**Number of live children at one point** (ticket 0484). Inside `other-repo` and `same-repo`,
each value is also given per number of live Claude children (`byChildren`): the point's
`otherChildRepos` entries plus 1 for the point's own child. A `runner.session` point always has
its own child (the session is one). A verification point has one when its `claudeChildren` is
greater than the length of its `otherChildRepos` (a run inside a controller's child); a run from
a hand-run `/factory` has none. A point not covered for its group is not covered for its number.
`alone` is not split.

**Span rule for numbers.** A run or child counts at the larger number of its two points; a job
counts at the largest number among all its children. For a run, a number's `changed` counts the
runs whose two points are at different numbers (the group's `changed` stays a change of group).
The keys are `1` to `max(4, largest seen)`, each always listed; a number with no covered member
has every value `null` (`n/a` in the text). The numbers of a group sum to the group: their `runs`
or `jobs` add up to the group's. The two reads of `point()` (`claudeChildren` and
`otherChildRepos`) are separate snapshots, so a child that dies between them can shift a run by
one.

**Coverage starts** with the first build that writes `otherChildRepos`. A run, child, or job
recorded before it is in `of` and in no group: "not recorded", never zero. Nothing is back-filled.

**Limits.** The two points are snapshots. A child that lived only between them is missed, so
`alone` can be overstated. A controller runs one child at a time, so no `runner.session` of
today's builds can be `same-repo`; a verification run can be, when a person runs `/factory` by
hand on one job while a controller's child works another job of the same repository. The groups
are counted from the data, never from that rule, so a build that runs two children on one
repository fills `same-repo` without a change here. A group with no covered member is `null` in
JSON and `n/a` in the text.

**Text.** The per-number values print after the shared-base cost lines, one line per group and
number (`other-repo 3: ...`), each out of its group's `runs` or `jobs`; then the shared-base cost
per `maxJobsInFlight` group, both sides per group. A group's flaky count prints with its denominator, `flaky n of <covered> covered runs`
(`n/a of 0` when none of its runs was recorded since flags began). When the store has no
`job.overlap` event, the shared-base cost line says so instead of giving a start date.

### Values

| metric                             | definition                                                                                                                                                                                                                  | source                                        | denominator                                                                                                                       | kind                         | coverage starts                                           |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------- |
| Verification failure by company    | Per group (`failureByCompany.groups`): `runs`, `failed` (rows with status `failed`), and `changed` (runs whose two points are in different groups)                                                                          | `verification_runs`, `verification.completed` | `n of of`: cohort verification runs, `n` covered at both points; each group's `runs` is its part of `n`                           | exact                        | the first `verification.completed` with `otherChildRepos` |
| Flaky by company                   | Per group, `flaky.n`: its runs a `verification.flaky` event names, among its `flaky.covered` runs; `n` is `null` when `covered` is 0, so a run from before flags began is never a 0-flaky run                               | `verification.flaky`                          | `flaky.covered`: the group's runs recorded since the earliest flagged run in the store (the rule of Flaky by rule)                | exact                        | both of the above                                         |
| Delivered per child hour           | Per group (`deliveredByCompany.groups`): `jobs`, `delivered` (distinct tickets of its completed jobs with a verified ticket merge), `childHours`, and `perChildHour` = `delivered / childHours`, `null` with no child hours | `runner.session`, `pr.merged`                 | `n of of`: controller-run cohort jobs, `n` with every child covered; child hours are the summed `seconds` of the group's children | derived from wall-clock gaps | the first `runner.session` with `otherChildRepos`         |
| Verification failure by number     | Per number inside `other-repo` and `same-repo` (`failureByCompany.groups[g].byChildren`): `runs`, `failed`, `changed` (runs whose points are at different numbers), and `flaky`, by the rules above                         | `verification_runs`, `verification.completed` | the group's `runs`; `flaky.covered` as for the group                                                                              | exact                        | the first `verification.completed` with `otherChildRepos` |
| Delivered by number                | Per number inside `other-repo` and `same-repo` (`deliveredByCompany.groups[g].byChildren`): `jobs`, `delivered`, `childHours`, `perChildHour`, a job at its children's largest number                                       | `runner.session`, `pr.merged`                 | the group's `jobs`                                                                                                                | derived from wall-clock gaps | the first `runner.session` with `otherChildRepos`         |
| Shared-base cost per delivered job | Per group (`sharedBaseCost.mergedUnder`, `.notMergedUnder`): `jobs`, and each value below totalled over the group's jobs and divided by `jobs`                                                                              | see below                                     | `n of of`, then the group's `jobs`: see [Shared-base cost](#shared-base-cost)                                                     | exact, except the time       | the earliest `job.overlap` event in the store             |

A manual job (no `runner.session`) has no child hours and is outside `deliveredByCompany`: it is
in neither `n` nor `of`.

### Shared-base cost

The set is the merged deliveries of [Overlap](#overlap): completed cohort jobs with a verified
merge. `job.overlap` only selects the group: a delivery with the event is in `mergedUnder`
(another job of the repository merged after it was created), one without is in `notMergedUnder`.
No value is read from the event's payload, whose `integration` and `repeated` fields exist only
for `mergedUnder` jobs and would make the other group zero by construction.

A delivery from before the event existed cannot be told from one nothing merged under. So
coverage starts at the `createdAt` of the earliest `job.overlap` event in the whole store
(`sharedBaseCost.coverageFrom`), whatever the filters: a delivery whose verified merge is older
is in `of` and in neither group, and a store with no such event covers nothing. This is a proxy
for the build that first wrote the event; a store whose first overlap came late leaves some
earlier deliveries uncovered, never miscounted. Every source below was recorded before the event
existed, so it is the only coverage start.

`sharedBaseCost.byMaxInFlight` gives `mergedUnder` and `notMergedUnder` again for each concurrency
group `1`, `2`, `3`, `4`, `manual`, by the grouping of [Overlap](#overlap) (ticket 0484), over the
same covered deliveries: the groups' `jobs` add up to the totals', and a group with none is all
`null`. `n`, `of`, and `coverageFrom` are the totals' only.

Each value is a mean per job of the group (the total divided by the group's `jobs`):

| value              | what is counted per job                                                                                                          | source                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `expectedReopens`  | `job.reopened` events with `kind: 'expected'`: orch's own merges moved the base                                                  | `job.reopened`                           |
| `reverifications`  | The first verification run that started after each of its `merged` integrations (the rule of Cost: re-verification)              | `integrations`, `verification_runs` rows |
| `reverificationMs` | The time of those runs; `reverificationTimed` gives `n` timed of the group's `of` merged integrations; `null` when none is timed | `verification_runs` rows                 |
| `conflicts`        | Integrations with status `conflict`                                                                                              | `integrations` rows                      |
| `materialMerges`   | Integrations with status `merged` and a non-empty `material`                                                                     | `integrations` rows                      |
| `repeatedStages`   | Repeat visits ([Repeat visits](#repeat-visits)), as a count                                                                      | stage events                             |
| `correctives`      | Distinct corrective tickets with a confirmed or inferred cause on the job                                                        | `ticket_causes` rows                     |

## Intermittent-failure rate per repository

Not a line of `orch metrics`. Its source is `orch verify history --repo <repo> [--days <N>]`
(default 30 days): the tests it lists with the class `intermittent`, out of all the tests it
lists, each with its failure count and the number of jobs it failed in. The rows come from the
table `verification_failures`, one per failing test of a failed `orch verify` run, parsed from
the saved check logs; runs from before the table exist only after `orch verify backfill`. CI logs
are not read, so a repository whose tests run only in CI has few rows. Classes are labels
([workflow.md](workflow.md), decision
[2026-12-01-verification-failure-history](decisions/2026-12-01-verification-failure-history.md)).

## Not measured here

Reviewer escapes are in the dashboard's Agents section ([dashboard.md](dashboard.md)).
Tokens are in the dashboard's Usage section ([dashboard.md](dashboard.md)); cost is not recorded.
Per-job durations are in `orch job usage`. Agent transcripts are not read.
