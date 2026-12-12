# N Claude children on one repository: child slots inside the one controller, merges serial

Ticket 0458. The design is [parallel-children.md](../parallel-children.md); the goal and the
judging rule are the person's decision
[2026-12-10-same-repository-parallel-is-a-goal](2026-12-10-same-repository-parallel-is-a-goal.md).

**This record decides a design. It changes no behaviour and permits nothing** until the last
build ticket lands (0485, step 5 of the design's
[Tickets](../parallel-children.md#10-tickets)): until then there is one Claude child per
controller, at most two tickets of a repository in flight at `maxJobsInFlight` 2, and the default
is 1, as `README.md` and `CLAUDE.md` say.

## Decision

1. **Shape.** The children live in the one controller of a repository: its session record holds
   a list of children, at most one per job, and its loop starts them without awaiting each.
   There is still one controller per repository, one slot, and one session record.
2. **Setting.** A new user setting `maxChildren` (repository identity to 1, 2, 3, or 4; absent
   is 1) in the user's `<config>/factory.json`, beside `maxJobsInFlight`, which keeps its meaning
   and accepts 1 to 4. `maxChildren` may not exceed `maxJobsInFlight`. Only `orch start --repo`
   honours them; a whole-queue `orch start` and `orch do` keep one job and one child and say so.
3. **Admission** stays the one pure rule `admits`: fewer tickets in flight than the limit, a
   free child slot, every ticket in flight without a child waiting for a CI verdict, no wait, no
   stop, and no ticket in flight that orch's own merges reopened. Independent work is still only
   preferred, now also by the files the jobs in flight changed. A dependent ticket is never
   admitted.
4. **The child slot** goes to the job that has waited longest for one. A job waits for at most
   as many session exits as there are more tickets in flight than slots.
5. **Leases.** One lease keeper per child. A job without a child holds no lease between steps.
6. **A limit or an outage** stops launches for every job and kills no child; it is counted once
   per run. A controller never exits leaving a child of its own alive.
7. **Base movement.** `MAX_EXPECTED_BASE_REOPENS` stays 6 and `MAX_BASE_REOPENS` stays 2.
   Completed jobs merge in admission order, one `mergeJob` call per step.
8. **Verification.** The lock stays one run at a time.
9. **Tests first.** The invariants and crash tests for N children are merged before any code
   starts a second child (0482 before 0483), and the first use on a repository is a watched run.

## What stays

- **Evidence pinned to one head.** A job whose base moved delivers only after its branch
  contains the base and the checks passed on that head.
- **Integration and merge serial per repository, through `mergeJob`**, the only caller of
  `mergePr`. No merge queue, lock, or polling.
- **No gate skipped or relaxed**, and no flag that skips one. No verification rule changes.
- **Every wait and budget bounded.** The design adds two bounds (4 tickets in flight and 4
  children; the slot wait above) and no wait of a new kind.
- **Single-job operation supported, and the default.** `maxJobsInFlight` defaults to 1, and so
  does `maxChildren`.
- One controller per repository, in the foreground; only it starts a Claude process, through
  `launchClaude`; it never signals a PID read from a file.
- The judging rule, the minimum sample of 20, and the "not shown" threshold of 3 of the
  2026-12-10 decision. That record lets this ticket revise the two figures; it does not.

## Why

- **One controller keeps merges serial for free.** It is one single-threaded process and
  `mergeJob` is synchronous, so two merges cannot overlap. N controllers on one repository would
  need a lock or a queue across processes, and every command that names "the controller of a
  repository" would need to say which.
- **A second setting, so a value already set keeps its meaning.** `maxJobsInFlight` 2 is CI
  overlap with one child today. Reading it as two children would change the behaviour of a
  repository a person opted in to something else.
- **4 as the upper bound.** A job then has at most 3 expected base reopens per time in flight,
  half the budget; the verification lock is one run at a time, and the design's estimate puts
  its wait near the reopening line at 3 and 4; and each accepted value is one more group of 20
  deliveries the evaluation must fill.
- **No admission while a reopened job is in flight** is what makes the reopen count a function
  of the limit instead of the queue's length, without holding any merge back.
- **Longest-waiting first** generalises today's switching rule (it gives the same answer for two
  tickets and one slot) and gives a bound that is 0 when every ticket has its own slot.
- **Drain on a resumable run-wide stop** instead of killing: a working session is not thrown
  away for a rebuild or a spent limit, and the wait ends at the event that ends today's wait for
  a child.

## Records this revises

From the last build ticket on, and not before:

- [2026-11-25-one-controller-per-repository](2026-11-25-one-controller-per-repository.md): "one
  headless `claude -p "/factory <job>"` child per controller" becomes up to `maxChildren`, one per
  job. One controller per repository stands.
- [2026-12-03-two-in-flight-lease-and-switching](2026-12-03-two-in-flight-lease-and-switching.md):
  "The child slot" (`nextChild`, the other job first after an exit) becomes the longest-waiting
  rule. "The `ci` lease" and "A run that ends" stand, the latter for every other entry.
- [2026-12-03-ci-overlap-mode](2026-12-03-ci-overlap-mode.md): the conditions of `admits`, as the
  design's [Admission](../parallel-children.md#3-admission) lists them. At `maxJobsInFlight` 2
  with `maxChildren` 1 the one change is that nothing is admitted while a job orch's own merges
  reopened is in flight.
- [2026-12-03-admit-independent-work-first](2026-12-03-admit-independent-work-first.md): the
  preference also reads the files the jobs in flight changed.
- [2026-12-05-ci-overlap-stays-opt-in](2026-12-05-ci-overlap-stays-opt-in.md) and
  [2026-11-28-parallel-tickets-within-a-repository-reopened](2026-11-28-parallel-tickets-within-a-repository-reopened.md):
  "no second Claude child", already revised in direction on 2026-12-10, now has its design.

Not revised:
[2026-12-03-verification-lock-stays-strict](2026-12-03-verification-lock-stays-strict.md) (the
design only restates how its reopening conditions read with N children),
[2026-12-02-expected-base-moves-have-their-own-budget](2026-12-02-expected-base-moves-have-their-own-budget.md),
and [2026-12-10-same-repository-parallel-is-a-goal](2026-12-10-same-repository-parallel-is-a-goal.md).

## Tickets

Build: 0481, 0482, 0483, 0484, 0485. Evaluation: 0486. Their order, dependencies, and which of
them wait for a person to release them are in the design's
[Tickets](../parallel-children.md#10-tickets).
