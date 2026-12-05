# A blocker another ticket tracks is a dependency, not needs-human

**Decision.** When a job cannot pass until another ticket lands (ticket 0238: a local verify that
keeps failing on a flaky test 0210 tracks, a Windows CI stall 0227 tracks), the session runs
`orch job wait <job> --on <ticket> ... --reason <r> --token <t>` instead of escalating. One
immediate transaction (`waitJob` in `src/storage/jobs.ts`, `addWaitDependencies` in
`src/storage/tickets.ts`) adds "the job's ticket depends on `<ticket>`" for each, appends
`job.waiting` `{stage, on, reason}`, and parks the job: `pending` in its stage, released. The
targets must exist (exit 3) and be open or in progress, not the job's own ticket, and close no cycle
(exit 1); the job must be linked to a ticket, unfinished, and not in `needs-human` (exit 1).

**One derived rule, no new state.** A job waits when it is linked to a ticket, is not finished, is
not in `needs-human`, and its ticket has a dependency that is not `done` (`waitsOn` in
`src/core/tickets.ts`, read by `waitingOn`). There is no status, stage, table, column, or
migration: ticket dependencies are the only state, as decision
2026-11-28-base-failures-wait-not-escalate reused a released job and an observation. Every
consumer reads the same rule: `runJob` (now `place`, ticket 0350) returns `waiting-on-ticket` before any CI read or child
launch, `stranded` skips the job, the queue takes the ticket again once it no longer waits, the
recovery worker gives it no episode, the plan's step is `waiting` with no stage command, and the
summary, `orch status`, the dashboard blocker, and the ticket chip say "waiting on NNNN".

**Integration after the wait is a plan step.** A wait that is over but not yet in the branch (the
newest `job.waiting` named only tickets now `done`, and no `integrations` row started after it) puts
`orch worktree integrate <job>` before the verify or push of the next stage that integrates, when
the worktree is behind its base. `integrateBase` is unchanged and the controller never calls it.

**Consequences.** A dependency a person adds to an in-progress ticket parks its job too; removing
it lifts the wait. A dropped or duplicate blocker keeps the job waiting, with the existing
`blockReasons` hint. No controller runs in the background: a session that ends with only waiting
work continues at the next `orch start` or `orch do`. A job that waited in `ci` resumes by polling
CI on its old head; a failure then reworks to build, where the step integrates (one extra CI round).

**Rejected.** An `escalate --on <ticket>` field: escalate means needs-human, and the point is a job
that is not in needs-human. Finding ticket numbers in free-text escalation reasons: guessed, not
named. A dashboard "wait on ticket" choice: `orch ticket dep add` and Resume already reach the
same rule. The controller integrating in `ci`: it would give `run.ts` a new operation.
