# A database newer than the controller's build ends the run, resumably

**Decision.** The controller's environment check (`environmentBlock` in `src/ops/run.ts`, before
each ticket and each Claude launch) gains one condition between `orch-rebuilt` and `bad-config`:
the database the controller holds open records a migration its build does not ship
(`Store.unknownMigrations`, the same comparison as `requireKnownMigrations` through
`unknownMigrations` in `src/core/backup.ts`). It then launches no session and ends the run with
the stop code `database-newer`, in `RUN_ENDING_CODES` and resumable like `bad-config` (decision
[2026-11-25-environment-stops-are-resumable](2026-11-25-environment-stops-are-resumable.md)). The
reason names the unknown migrations and says to upgrade the installed orch and run `orch resume`.
The code's cause is `environment` (`STOP_CAUSES` in `src/core/intervention.ts`).

`orch-rebuilt` is checked first: a rebuilt build knows the migration, and the run is handed to it
(decision 2026-11-26-rebuilt-controller-hands-off). `database-newer` is never handed off: the
installed build is the one that does not know the migration.

**Why.** On job-402cac7c (ticket 0489) another process migrated the live database past the
installed build while a controller of that build was running. `openStore` refused every `orch`
command the child sessions ran ("created by a newer orch"), so no session could record a review,
complete a round, escalate, or release the job. The controller kept working because its store was
opened before the migration, launched a session that could not work twice per run, and stopped
`no-progress`, which is attributed `unknown`: four sessions and two stops that named no cause.

It is a run-wide stop, not a per-job `needs-human`: the condition is the machine's, it holds for
every job, and blocking each job would write job state with a build older than the schema and cost
one resume per job after the upgrade. `no-progress` itself is unchanged and stays `unknown` for
stops whose evidence names no cause.

**Limits.** A migration that lands while a session is running still costs that one session; the
check before the next launch catches it. Nothing here finds or prevents whatever ran a newer build
against the data directory, and the recorded stops of job-402cac7c are not re-attributed
(attribution is by code, never free text).
