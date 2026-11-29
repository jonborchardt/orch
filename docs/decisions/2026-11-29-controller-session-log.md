# Controller sessions go to an append-only file per slot; job events say who acted

**Decision.** Each controller slot keeps `sessions.jsonl` beside its `runner.json`
(`runnerPaths().log`): one JSON line per run of a controller session. A `start` (`orch start`,
`orch do`) or `resume` (`orch resume`) opens a run and exactly one `end` closes it, with `reason`,
`code` (`finished`, `stopped`, `orch-rebuilt`, `bad-config`, a limit's code, `discarded`,
`error`, `interrupted`), and the session's `attempted`, `done` and `passedOver` counts. Every
entry carries the session id (`RunnerSession.id`, created by `startSession`, kept by `resume`),
the PID, the installed build's commit, the mode, scope and ticket. `runner.session` and
`runner.stopped` gain `controllerSession` and `buildCommit`; `job.resumed`, `job.cancelled` and
`policy.authorized` gain `source` (`dashboard`, `cli`, `controller`, `recovery`), and, for a
dashboard answer to a needs-human choice, `choice: { kind, label }`.

**A file, not a table.** Controller state is the single-writer files of `src/ops/runner-state.ts`,
never a table (CLAUDE.md). A slot already has one writer, the lock holder, so appending needs no new
concurrency rule and no migration, and `runner.*` events already put the per-job half in SQLite.
`appendSessionLog` is the only writer; it appends only while its lock is owned, and nothing after
a lost lock.

**Evidence only.** Nothing in the controller reads the log or the new fields to decide anything.
`readSessionLog` exists for tests and reports; a test fails if any other `src/` module imports it.
A failed append is logged and changes no outcome.

**A killed run is closed by whoever comes next.** A killed controller cannot write its `end`.
Every command that takes the slot's lock and appends (start, resume, and the discard in
`orch stop`) first closes a run the log left open with `end` coded `interrupted`, at that
session's last heartbeat when known. A discard after a kill therefore writes `interrupted`, then
`discarded`; a start can only follow a kill after a discard, which has already closed it.

**Counts are snapshots.** Each `end` carries the session's totals so far, from `runner.json`, not
the run's own delta: a reader subtracts consecutive ends of one session for per-run figures.

**`cli` does not prove a person acted.** A `/factory` Claude session runs `orch factory resume`
too, and the CLI cannot tell it from a person, so `cli` means "through the CLI". Marking headless
children (an environment variable set by `launchClaude`) is left to the metrics ticket. The
recovery worker records `recovery` rather than borrowing `controller` or leaving the field unset.

The log grows without bound, one short line per run boundary; pruning it is out of scope.
