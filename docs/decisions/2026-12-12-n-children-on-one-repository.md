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

Each item is short here; its rule, bound, and wording are the design's section of the same
number.

1. **Shape** ([1](../parallel-children.md#1-where-the-children-live)). The children live in the
   one controller of a repository, at most one per job. One controller, one slot, one session
   record.
2. **Setting** ([2](../parallel-children.md#2-the-setting)). A new user setting `maxChildren`
   (1 to 4, absent is 1) beside `maxJobsInFlight`, which keeps its meaning and accepts 1 to 4.
3. **Admission** ([3](../parallel-children.md#3-admission)) stays the one pure rule `admits`. A
   dependent ticket is never admitted.
4. **The child slot** ([4](../parallel-children.md#4-the-child-slot-rule)) goes to the job that
   has waited longest for one.
5. **Leases** ([5](../parallel-children.md#5-leases)). One lease keeper per child.
6. **A limit or an outage** ([6](../parallel-children.md#6-stop-resume-status-and-a-crash))
   stops launches for every job and kills no child.
7. **Base movement** ([7](../parallel-children.md#7-base-movement)).
   `MAX_EXPECTED_BASE_REOPENS` stays 6; completed jobs merge in admission order.
8. **Verification** ([8](../parallel-children.md#8-verification)). The lock stays one run at a
   time.
9. **Tests first** ([9](../parallel-children.md#9-invariants-and-tests-first)). The invariants
   and crash tests for N children are merged before any code starts a second child, and the
   first use on a repository is a watched run.

## What stays

- **Evidence pinned to one head.** A job whose base moved delivers only after its branch
  contains the base and the checks passed on that head.
- **Integration and merge serial per repository, through `mergeJob`**, the only caller of
  `mergePr`. No merge queue, lock, or polling.
- **No gate skipped or relaxed**, and no flag that skips one. No verification rule changes.
- **Every wait and budget bounded.** The design adds two bounds (4 tickets in flight and 4
  children; the slot wait of its section 4) and no wait of a new kind.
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

The reasons for the upper bound of 4, the admission conditions, the slot rule, and draining
instead of killing on a run-wide stop are in the design's sections 2, 3, 4, and 6.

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
