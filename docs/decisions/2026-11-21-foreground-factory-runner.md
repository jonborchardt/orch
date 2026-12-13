# A foreground controller may start its own Claude sessions

Superseded in part: "The queue stops at the first ticket it could not finish" by `2026-11-22-queue-passes-over-needs-human.md` and `2026-11-23-queue-ends-only-on-run-wide-outcomes.md`; "Tickets of a repository without the merge opt-in are reported and passed over" by `2026-12-02-merge-permission-does-not-gate-dispatch.md`.

Supersedes, for this one case only, the clause of decision 51 that rejected spawning `claude` from
`orch`, and the "what is not built" lists that named `orch start`, `orch do`, and `orch stop next`.
The recovery worker and the dashboard are unchanged: neither starts or messages a session.
"One controller, one ticket at a time" below now reads "one controller per repository, each one
ticket at a time"
([2026-11-25-one-controller-per-repository](2026-11-25-one-controller-per-repository.md)).

**Decision.** `orch start [repo]`, `orch do <ticket>`, and `orch resume` run one foreground
controller (`src/ops/run.ts`). While that command runs, and only then, it takes the best ready
ticket (`listTickets` view `ready`), creates its job through `dispatchJob` (the ticket claim is the
job insert), starts the existing `/factory` skill for the job as a headless child
(`claude -p "/factory <job>"`, `src/integrations/claude-session.ts`, the only place a Claude
process is started), reads the job row when the child exits, reads CI itself when no agent is
needed (`reconcileCi`, as the recovery worker does), merges through `mergeJob`, and goes on. It
implements no stage and skips no gate: everything a job does still goes through the skill and the
same `orch` commands.

What the exception does not allow: a detached or scheduled controller, a controller started by
the dashboard or by another command, messaging or re-attaching to a session, more than one ticket
at a time, or supervising any process other than the one child it started.

- **Outcome levels are kept apart.** The child's exit code is logged and otherwise ignored. A job
  is finished when its row says so; a ticket is done only when `mergeJob` reports a merge of the
  CI-verified head (`verified`) and the ticket lifecycle closed it. A merged but unverified PR, or
  a merged ticket with unchecked boxes, ends the ticket as blocked.
- **One function decides, from durable state.** `runTicket` (now `begin` and `step`, ticket 0350) looks at the ticket's jobs first: an
  unfinished job is continued, a completed one is merged, a cancelled one is never replaced, a
  ticket that is `open` (new, or reopened by a person) gets a job. So `orch do` twice, or
  `orch resume` after any crash, repeats nothing: no table of in-flight steps exists.
- **The queue stops at the first ticket it could not finish** (blocked, needs a person, a budget
  spent) and reports it. Tickets of a repository without the merge opt-in are reported and passed
  over without being started; a lost claim race is passed over too.
- **Budgets, all small and fixed:** a session that exits twice running without moving the job
  (stage, round, CI repairs, artifacts) stops the ticket; 60 CI observations by the controller;
  five attempts at an unreadable GitHub or an undecided mergeability. Rework and re-land stay
  bounded by `maxRounds`, `maxCiRepairs`, and `mergeJob`'s single re-land. Nothing judges a quiet
  session stalled: only the process ending ends the wait.
- **Ownership.** The controller and its child use one fixed session name, `orch-runner`. The
  controller claims the job and makes the worktree before starting the child there; the child's own
  `orch factory resume` is then a renewal, and after a crash the next controller renews the same
  lease without `--force`. Whenever the controller gives a job up unfinished it releases it, so a
  person's `/factory <job>` can take it at once.
- **State outside the database** lives in the data directory, one writer per file
  (`src/ops/runner-state.ts`): `runner-lock/<n>` (lock generations: the live controller holds
  the highest; a starter that finds generation n stale takes over by creating n + 1 exclusively,
  so of any number of starters exactly one succeeds and no starter ever removes a lock; a holder
  is stale when its PID is gone, predates the boot, stopped beating, or released),
  `runner.json` (the session's intent: mode, repository scope, explicit ticket, the ticket, job,
  and child PID in flight, results; replaced by rename), and `runner.stop-next` /
  `runner.stop-now` (written only by `orch stop`). A heartbeat therefore cannot erase a stop
  request, and the record never repeats a job's stage or a ticket's status.
- **Stopping.** `orch stop next` leaves a request the controller reads at the ticket boundary; it
  survives an interruption and `orch resume` honours it. `orch stop` (and Ctrl+C) ends the child
  the controller itself started (the process group on POSIX; on Windows the process, then its
  descendants by parent id), releases the job as it is, and leaves the session resumable. Nothing
  is cancelled. Git or verification work the child was in the middle of is covered by what already
  covers a dead session: the verify lock is swept by PID and a base integration is reconciled on
  the next call.
- **A dead controller's child.** The record holds the child's PID. If that PID is alive,
  `orch resume` refuses, and `orch stop` refuses to discard the session: `orch` never signals a
  PID it only read from a file, and never starts a second agent on a job. `orch resume --force` is
  a person saying the PID belongs to something else now.
- **Permissions.** The child gets `--permission-mode auto` and an allow-list for the shell
  commands the skill and its builder run (`orch`, `git`, `npm`, `npx`, `node`, `cd`), never a
  bypass. A repository that needs more sets `runnerClaudeArgs` in the user's `factory.json`.

**Why.** The pieces existed (a global queue with an atomic claim, a resumable job, a verified
merge), but joining them was a person typing `/dotodo` per ticket. A foreground process the user
starts and can see is the smallest thing that removes that step while keeping the reasons for
decision 51: there is still no invisible session, since the controller prints what it starts and
`orch status` names the child, and still no supervisor, since everything ends with the command.

**Compared with other projects.** Nothing here was taken from another project: the controller
was built from `orch`'s own operations, and agent-orchestrator and gastown were read for this
purpose only afterwards. Both keep a daemon running, run many sessions at once, start interactive
sessions, and talk to them while they work. This controller does none of that, for the
reasons above: a foreground command, one ticket, a headless session with a short allow-list, no
messages, and no judgement about a quiet session. What each of them does instead, and why `orch`
differs, is in [../overview.md](../overview.md#compared-with-agent-orchestrator-and-gas-town).

**Limits.** The suite replaces the child. One real run was made by hand (2026-11-20, `claude`
2.1.323, Windows, a disposable repository): `orch start` took a ticket through every stage, a
passing GitHub check, a verified merge, and the ticket's completion in ten minutes with the
default permission arguments and nobody intervening. In that run the session saw CI pass itself,
so the controller's own CI reads, the re-land, and stop and resume are covered by tests only.
Since 2026-11-24 they have also run with real Claude sessions against a `gh` stand-in, and the
POSIX group kill and real GitHub remain untested ([../runner-validation.md](../runner-validation.md)). A
Claude installed as a `.cmd` shim is refused, because the prompt
cannot be passed through `cmd.exe` safely. The child-alive check knows only a PID and the boot
time; a reused PID reads as alive until `--force`.

**Note, 2026-12-03.** Where this record says one ticket at a time, a repository whose user setting `maxJobsInFlight` is 2 now has up to two in flight in its `orch start --repo`, still with one Claude child: [2026-12-03-ci-overlap-mode](2026-12-03-ci-overlap-mode.md) (ticket 0289).
