# The controller waits, bounded, when the only work left becomes workable by itself

Ticket 0265. Extends
[2026-11-27-controller-waits-for-slow-git](2026-11-27-controller-waits-for-slow-git.md) with a
fourth bounded wait, and
[2026-11-29-passed-over-tickets-are-reconsidered](2026-11-29-passed-over-tickets-are-reconsidered.md)
with the question it asks.

**Decision.** Before a queue session (`orch start`, or `orch resume` of one) ends because no ticket
is ready, `runQueue` (now `runLoop`, ticket 0350) in `src/ops/run.ts` asks the pure rule `waitsFor` in `src/core/retake.ts`
about every ticket it passed over and `retake` does not take now. The rule names what a ticket
waits for when that changes without a person:

- `ci-pending`: its job is in `ci` (not cancelled), and the newest CI observation is not
  `base-failing`.
- `base-failing`: its job is in `ci` and the newest CI observation is `pending`, which is what
  `reconcileCi` records while the base's checks, or a re-run on the head, are queued or running. A
  base that is red with nothing running is never waited for.
- `claimed`, `ownership`: a lease with a future expiry holds its job.

Nothing else: not a ticket whose attempts are spent, `needs-human`, a missing merge opt-in,
`pr-*`, `github-refused`, `merge-no-answer`, `no-progress`, `error`, `waiting-on-ticket`, an
unknown code, or a ticket of a suspended repository. A queue with only those ends at once, with
the reason it always had, no wait record, and no call to GitHub.

When the rule names one, the controller waits in its foreground command and evaluates again each
tick, for at most 60 minutes in a row (`QUEUE_WAITS.boundSeconds`); attempting any ticket starts
the count again. Past the bound the session ends finished, as an empty queue does, and the reason
names what it waited for and how long.

**It reads CI once per evaluation.** `retake` decides from rows only, so a check that turned green
on GitHub would never be seen. On each evaluation (the first before ending, then once per tick)
`observeCi` makes one CI observation of every passed-over `ci-pending` or `base-failing` job that
is in `ci`, unheld, and has attempts left: it claims the job as `orch-runner`, calls `reconcileCi`,
and releases it. The read spends no attempt, writes a `ci.observed` event, and may act exactly as
`reconcileCi` does (complete, rework, escalate, re-run). A job a live session or the recovery
worker holds is not read. A read that fails (`ToolError`, ownership) is logged and counts as still
waiting. A tick is the shortest `waitSeconds` those reads returned, else 60 seconds
(`QUEUE_WAITS.tickSeconds`), never past the budget.

`retake` has one new condition so the result is picked up: a `ci-pending` or `base-failing` ticket
whose job left `ci` and is unheld is taken again, and the ordinary attempt finishes it (a completed
job goes to `mergeJob`). It counts as an attempt like any retake.

The wait is `waitOut`, as for the other waits: the session file carries `wait: { reason, until }`
(`until` is the end of the budget), `orch status` prints it on a `wait` line for every wait and
says in `next` what follows, and `GET /api/runner` returns both. `orch stop`, `orch stop next`,
and Ctrl+C end it. After each tick the loop starts over, so the rebuilt-`orch` and bad-config
check runs before anything is read or taken, and a ticket that became ready meanwhile is taken.
`orch do <ticket>` is unchanged: it reports its one ticket and exits.

**Why.** A run started before leaving the desk ended minutes later with its last PR's checks still
running, or with the one remaining ticket held by a session about to finish, and nothing merged
until a person came back to run `orch start` again. Those conditions clear by themselves; a ticket
waiting for a person does not, so it never holds the terminal. Sixty minutes covers a slow CI run
and a 30-minute lease without keeping a terminal open over a lease a live session keeps renewing.
The bound is a constant with a test override, like the other three waits; no `factory.json` key.
Waiting without a CI read and relying on `CI_PENDING_RETAKE_SECONDS` was rejected: it cannot tell
a running base from a red one and merges up to 30 minutes late. Like the other waits it exists
only while the controller's command runs: no daemon, timer, detached process, table, new job event,
ticket outcome, or run-ending code, and it does not poll for newly filed tickets.
