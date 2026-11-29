# Metrics

`orch metrics` prints factory-level measurements computed from what orch already records: job
rows, job and ticket events, verification runs, and base integrations. It writes nothing, adds no
instrumentation, and estimates nothing. `--json` returns the same numbers as the text.

```sh
orch metrics                                  # the whole history
orch metrics --since 2026-11-21 --until 2026-11-28
orch metrics --repo orch --type bug --mode full --json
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
| Stage time per job         | The sum of a job's closed visits of the stage                                                                                                                                                             | those events                                    | jobs that visited the stage                        | derived from wall-clock gaps  |
| CI wait                    | The duration of closed `ci` visits (the `ci` row of stage time per visit)                                                                                                                                 | those events                                    | `ci` visits                                        | derived from wall-clock gaps  |
| Base-integration time      | `startedAt` to `completedAt` of each base integration                                                                                                                                                     | `integrations` rows                             | integrations of the cohort's jobs                  | derived from wall-clock gaps  |
| Integrations by outcome    | Rows per `status` (`merged`, `conflict`, `up-to-date`, `interrupted`, `started`)                                                                                                                          | `integrations` rows                             | none (a count)                                     | exact                         |
| Verification runs, failed  | Runs of the cohort's jobs; those with status `failed`                                                                                                                                                     | `verification_runs` rows                        | none (a count)                                     | exact                         |
| Verification duration      | `startedAt` to `completedAt` of each run                                                                                                                                                                  | `verification_runs` rows                        | runs of the cohort's jobs                          | derived from wall-clock gaps  |
| Flaky by rule              | `verification.flaky` events per `rule`. Printed with the number of runs recorded since flags began: runs whose id is at or after the earliest flagged run in the store. Earlier runs could not be flagged | `verification.flaky`, `verification_runs`       | none (a count), with its covered runs              | exact                         |
| Reused runs                | **Not recorded.** A verification that reuses a valid run writes no row and no event, so the value is `null` with 0 covered. It is not inferred                                                            | none                                            | none                                               | not recorded                  |
| Dependency wait (ticket)   | See [Dependency wait](#dependency-wait)                                                                                                                                                                   | ticket events                                   | tickets of the cohort's jobs that had a dependency | derived from wall-clock gaps  |
| Dependency wait (job)      | From a `job.waiting` event to the latest `ticket.completed` of the tickets in its `on`                                                                                                                    | `job.waiting`, `ticket.completed`               | `job.waiting` events of the cohort's jobs          | derived from wall-clock gaps  |
| Unfinished jobs by stage   | See [Unfinished jobs](#unfinished-jobs)                                                                                                                                                                   | job rows; job events with `--until`             | none (a count)                                     | exact; derived with `--until` |

### Intervention causes

A finished controller-run job is unattended when none of these applies:

| cause                      | recorded as                                                       |
| -------------------------- | ----------------------------------------------------------------- |
| `needs-human`              | a `job.blocked` event, by any actor                               |
| `runner-stopped:<code>`    | a `runner.stopped` event; one cause per `code`                    |
| `resume`                   | a `job.resumed` event by an actor other than the controller       |
| `cancel`                   | a `job.cancelled` event by an actor other than the controller     |
| `merge`                    | a `pr.merged` event by an actor other than the controller         |
| `policy-acceptance`        | a `policy.authorized` event by an actor other than the controller |
| `reopen`                   | a `job.reopened` event by an actor other than the controller      |
| `not-merged-by-controller` | no verified `pr.merged` event by the controller actor             |

A `runner.stopped` with a code such as `orch-rebuilt` or `ticket-open` counts although no person
acted: the controller gave the ticket up. Who or what intervened is not recorded beyond the
actor; "an actor other than the controller" includes another Claude session.

### Repeat visits

A visit is a repeat when it is not the stage's first visit in the job and not a delivery pass.
Only a CI-authoritative job has delivery passes: a job with a `ci` visit before its first
`review` visit. Its delivery pass is the first `pr` visit and the first `ci` visit after each
`approve` visit that ended in `stage.completed`. So `pr, ci, review, approve, pr, ci` has no
repeat, and a rework before approval adds one repeat to each stage it visits again.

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

Checked read-only on a copy of the database on 2026-11-28:

```sh
orch metrics --until 2026-11-29T02:15:00Z
```

reports the unattended completion rate as **130 of 155** (83.9%). The cut-off matters: the same
copy without `--until` reads 133 of 161, because six more controller-run jobs finished after it.

## Not measured here

Controller sessions and active hours, tickets per active hour, the split of build time into
agent work, verification, and waiting for verification, and interventions by recorded source
need new instrumentation. Tokens are in the dashboard's Usage section
([dashboard.md](dashboard.md)); cost is not recorded. Per-job durations are in `orch job usage`.
