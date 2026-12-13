# N Claude children on one repository

The design of tickets of one repository building at the same time, each with its own Claude
child, while merges stay serial (ticket 0458, decision
[2026-12-12-n-children-on-one-repository](decisions/2026-12-12-n-children-on-one-repository.md)).
The goal and how its result is judged are the person's decision of 2026-12-10
([2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md)).
It follows the form of [ci-overlap.md](ci-overlap.md), the design of the first concurrent mode,
which stays the description of two tickets in flight with one child.

**Status: built, opt-in** (steps 1 to 5; decision
[2026-12-12-n-children-reachable-opt-in](decisions/2026-12-12-n-children-reachable-opt-in.md)).
The session record holds a list of children (ticket 0481), the invariants and crash tests are in
(0482), the slot rule (`childSlots`) and a loop that runs several children at once are in
`src/ops/run.ts` (0483), `orch metrics` groups by the number of live children (0484), and the
`maxChildren` setting and admission with a child alive are in (0485): a person who sets
`maxChildren` above 1 for a repository gets that many children from `orch start --repo`. Both
settings default to 1, where there is one Claude child per controller and one ticket in flight;
the first use on a repository is the watched run of [Go or no-go](#go-or-no-go), and whether the
default changes is step 6 (0486). How to turn it on and off is in
[operations.md](operations.md#several-claude-sessions-on-one-repository-maxchildren). What step
5 settled beyond this text is under [As built](#as-built-step-5). Names of functions are those in `src/ops/run.ts`,
`src/ops/runner-state.ts`, `src/core/child-slot.ts`, and `src/core/admission.ts` when the design
was written; step 3 kept `Run.exited` as the slot rule's input (a job whose child just exited
goes after every other candidate), replaced `Run.busy` and `holding` by a flag on the entry, and
keeps the reset of decision
[2026-11-26-controller-waits-for-limits](decisions/2026-11-26-controller-waits-for-limits.md) (a
launch that moves the job) for a child launched after the wait began. The
sections are numbered as the ten points of ticket 0458.

**Figures.** Every figure below is quoted from recorded data with its command and date. Most are
`orch metrics` with no `--repo` (every repository), read on 2026-12-12; a later reading gives
later numbers. Where a number is an estimate, the text says so, and it is not a result: the
evaluation (step 6) reads the recorded values.

## 1. Where the children live

**Chosen: N child slots inside the one controller of a repository.** A repository-scoped
`orch start` keeps one controller process, one slot of `src/ops/runner-state.ts`, one session
record, and one list of tickets in flight (`inFlight`). What changes is that the record's one
`child` becomes a list, `children`, and `runLoop` no longer awaits a child to its exit: it starts
up to the limit of children, one per job, and polls.

Reasons:

- **Merges stay serial without a new mechanism.** The controller is one single-threaded Node
  process. `mergeJob` is synchronous and is called from one place, a step of an entry (`stepMerge`),
  one call per step, so two merges of a repository cannot overlap. No merge queue, lock, or
  polling is added. `mergeJob` stays the only caller of `mergePr`.
- **Everything that names "the controller of a repository" keeps one answer**: the runner lock
  and its generations, `runnerScope` and `scopesOverlap`, the stop request files, the heartbeat,
  `orch stop`, `orch resume`, `orch status`, and `handOff`. Decision
  [2026-11-25-one-controller-per-repository](decisions/2026-11-25-one-controller-per-repository.md)
  stands except for its "one child per controller".
- **One place admits and one place gives a slot.** The queue's selection, `admits`, and the slot
  rule each run in `runLoop` between steps, so no ticket is taken twice and no job gets two
  children, with no cross-process coordination.
- **The steps exist.** Tickets 0288, 0350, and 0352 already made the record a list of entries and
  the loop a sequence of steps. A child is the one thing the loop still awaits.

Rejected:

- **N controllers on one repository, one child each.** Each would select from the same queue and
  merge into the same base from its own process. Serial merges would then need a lock or a queue
  across processes, which `CLAUDE.md` rules out, and `orch stop`, `orch resume`, and the orphan
  check would have to say which controller they mean. The one-controller rule and the slot files
  exist to avoid that.
- **One Claude child working several jobs** (subagents of one session). A `/factory` session
  holds one job's lease, worktree, and transcript, and `runner.session` evidence is per job. One
  process for several jobs would make a usage limit or a crash of that process a stop of all of
  them, and nothing in the job's records could tell them apart.
- **A second repository-scoped controller as a pool worker** that only launches children. It is
  a second writer of the session record, against the single-writer files of
  `src/ops/runner-state.ts`.

What the two cases share is unchanged: machine load, the one Claude account, the machine-wide
verification lock, and a worktree per job. What only this case has is the base branch
([7](#7-base-movement)) and the Git common directory, which the jobs' worktrees share as two
tickets in flight and a job run by hand beside a controller already do.

## 2. The setting

A person sets two values per repository in their own `<config>/factory.json`, the file
`orch factory config` prints, keyed by repository identity. Neither is ever read from a
repository's `factory.json`, and no command sets them.

```json
{
  "maxJobsInFlight": { "github.com/acme/my-app": 3 },
  "maxChildren": { "github.com/acme/my-app": 3 }
}
```

- **`maxJobsInFlight`** keeps its meaning: how many tickets of the repository may be in flight.
  It accepts 1, 2, 3, or 4 (today 1 or 2). Absent is 1.
- **`maxChildren`** is new: how many of them may have a Claude child at once. It accepts 1, 2, 3,
  or 4. Absent is 1.
- `maxChildren` may not exceed the repository's `maxJobsInFlight`. That, and any other value, makes
  the file invalid, as a bad value does today (`bad-config`). Nothing is raised or lowered
  silently.

So `maxJobsInFlight` 2 with `maxChildren` absent is exactly today's CI overlap: the meaning of a
value a person already set does not change. `maxJobsInFlight` 3 with `maxChildren` 3 is three
tickets building at once. `maxChildren` below `maxJobsInFlight` (say 2 and 3) lets a third ticket
start while the others wait for CI, as CI overlap does for a second.

**The upper bound is 4**, for three reasons:

- The base reopens of a job stay at most 3 while it is in flight, half of
  `MAX_EXPECTED_BASE_REOPENS` ([7](#7-base-movement)).
- Verification is one run at a time for the whole machine, and the estimate of
  [8](#8-verification) already puts the wait for the lock near the reopening line at 3 and 4.
- The result is judged per number of live children with at least 20 merged deliveries in each
  group. Each accepted value is one more group to fill.

A higher bound is a later decision, from the evaluation.

**Where it applies.** Only a repository-scoped queue session (`orch start --repo <path>`, or
`orch start repo`) honours either value, read once when the run starts or resumes. A whole-queue
`orch start` and `orch do` ignore both and keep one job in flight and one child, as they ignore
`maxJobsInFlight` today: a whole-queue session has one slot across repositories, and `orch do` is
one ticket. So that the setting is not silently ignored they log the existing notice at start
and resume, naming `orch start --repo <path>`, and `orch status` shows it. A repository-scoped
controller shows `in flight <n> of <L>, children <m> of <C> (opt-in)`.

The rule is `inFlightSetting` in `src/core/admission.ts`, which returns both limits and stays the
only place that decides them; the types `1 | 2` in `InFlightSetting.limit`, `Run.maxJobsInFlight`,
`ControllerStatus.maxJobsInFlight`, and `FactoryConfig.maxJobsInFlight` (`src/core/roles.ts`)
widen. Lowering a value stops further admission and gives no new slot above the new limit; it ends
no ticket in flight and no running child. The default of both stays 1.

Below, **L** is the run's `maxJobsInFlight` and **C** its `maxChildren`.

## 3. Admission

Admission stays one pure rule, `admits` (`admissionRefusal`) in `src/core/admission.ts`, fed the
job rows and the session's facts by `admitting` in `runLoop`. Each condition of
[ci-overlap.md, "Admission"](ci-overlap.md#admission), as numbered there:

| condition today                                                                          | with N children                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. The setting for the repository is 2, read once when the run started or resumed        | **Changed.** L is 2, 3, or 4, read the same way (`setting`). The session is still a repository-scoped queue (`repoQueue`).                                                                                                                 |
| 2. Exactly one job is in flight                                                          | **Changed.** At least one and fewer than L are in flight (`inFlight`).                                                                                                                                                                     |
| 3. That job is in `ci`, running, with a PR, and its last CI read said to wait            | **Changed.** It holds for every entry that has no child (`job.stage`, `job.status`, `job.prUrl`, `lastCi`). An entry with a live child is exempt. So no ticket is admitted while a job in flight waits for a slot or for a step's outcome. |
| 4. No child is alive, and the controller is not waiting out a limit, outage, or checkout | **Changed** in its first half: fewer than C children are alive (`childAlive` keeps its name and now means "no slot is free"). **Kept** in its second: no limit, outage, or checkout wait (`waiting`).                                      |
| 5. No stop request is present, and the environment check passes                          | **Kept** (`stop.next`, `stop.now`, `environmentOk`).                                                                                                                                                                                       |
| (none)                                                                                   | **New, 6.** No entry in flight has a `job.reopened` event of kind `expected` (`reopened`). While a job that orch's own merges reopened is still in flight, nothing more is admitted that could merge under it ([7](#7-base-movement)).     |

At L 2 and C 1 conditions 1 to 5 answer as today for every input, and 6 is the one addition to
CI overlap. The names in parentheses are the persisted refusal names of `ADMISSION_REFUSALS`:
none is renamed, and `reopened` is added
([2026-12-04-controller-records-waits-and-admission](decisions/2026-12-04-controller-records-waits-and-admission.md)).
A pre-review CI pass admits like a final one, as now. Machine load is not read: no admission
rule may read it
([2026-12-10-company-of-other-children-is-evidence](decisions/2026-12-10-company-of-other-children-is-evidence.md)).

**A dependent ticket is never admitted.** The ticket admitted still comes from the queue's
selection (a retake, else a stranded in-progress ticket, else a ready one), which leaves out every
ticket in flight. A ticket that depends on one in flight is not ready, so it is never a
candidate, whatever L and C are.

**Independent work first.** `preferIndependent` still only reorders the ready tickets: the first
in queue order that is independent of every ticket in flight, and the first anyway when none is.
It never refuses or delays, and a retake and a stranded ticket are not reordered. A candidate is
not independent when:

- its area is the area of a ticket in flight (today);
- a `related` link joins it to one, in either direction (today);
- **new:** its body names a file that a job in flight has already changed. The changed files are
  the names in `merge-base(head, base)..head`, the read `job.overlap` already makes, taken by
  the caller for each job in flight; a name counts when the body holds exactly that repository
  path. A read that fails gives no reason and no error.

The files are used because area and `related` alone left about half of the overlapped deliveries
sharing a file: 9 of 17 at setting 1 and 6 of 13 at setting 2 (`orch metrics`, "Overlap", every
repository, 2026-12-12). They are used only this narrowly because a ticket not yet started has
no files: only the paths its text names can be compared. The out-of-order note (`OutOfOrder`)
gains the reason "names `<file>`, which `<key>` in flight has changed".

### As built (step 5)

- **`AdmissionFacts`.** `job` and `lastCi` describe the first entry in flight without a live
  child and `others` the further ones; `allHaveChild` says every entry has one, and the
  per-entry conditions then hold. An entry without a child whose job row does not exist yet
  (still being dispatched) refuses as `job`.
- **Where a refusal is kept.** On the `ci` visit of every entry that has one, except a refusal
  that reads no entry (`setting`, `repoQueue`, `inFlight`): that one stays on the first entry's
  visit, so the `admission` lines at `maxJobsInFlight` 2 read as decision
  [2026-12-04-controller-records-waits-and-admission](decisions/2026-12-04-controller-records-waits-and-admission.md)
  describes them.
- **A file the body names.** The path counts when it stands alone in the body: not as the end of
  a longer path, and not followed by more of a file name. The reason reads
  `names <file>, which <key> in flight has changed`. The files and the bodies are read only when
  two or more tickets are ready beside a ticket in flight.
- **Reading the queue beside live children.** After admission found no ticket to take while
  children run, the queue is read again 30 seconds later, not on every 2-second poll
  (`ADMIT_AGAIN_SECONDS` in `src/ops/run.ts`). It is a read interval inside the loop's polling,
  not a wait: nothing is held for it, and with no child alive admission reads as before.
- **The status line.** `in flight <n> of <L>, children <m> of <C> (opt-in)` is shown when L is
  above 2 or C above 1; at L 2 and C 1 the CI-overlap line stays as it was. `<m>` counts the
  entries whose child is alive.
- **`RunOptions.childLimit`** stays as a test's override of C; no command, flag, or route names
  it.

## 4. The child slot rule

A job **needs a child** as today: its row is not terminal, not in needs-human, not waiting on
another ticket, and not in `ci` with a PR (`needsChild` in `src/core/child-slot.ts`).

The rule that replaces "one at a time" (`nextChild`, which returns one entry and is never asked
while a child is alive) is a pure function of the entries, which of them has a child, when each
first needed one, and the number of free slots (C minus the live children):

- A job has at most one child.
- A free slot goes to the entry that needs a child, has none, and has **waited longest**: the
  earliest `needAt`, the time a step first found the need since the job's last session. A tie, and
  a time this process did not see (an entry `orch resume` continues), goes by admission order.
- It is asked in one place, `runLoop`, after every due entry was stepped, whenever a slot is free;
  never during a wait.
- No slot is given during a limit or outage wait ([6](#6-stop-resume-status-and-a-crash)).

**Bound.** With L tickets in flight and C slots, at most L minus C entries wait. A job that
starts to need a child is behind every entry already waiting and ahead of every later one, so it
gets a slot after at most **L minus C session exits**: at most 3 (L 4, C 1), 1 at today's L 2 and
C 1, and 0 when C equals L, where every ticket in flight has its own slot. The job whose child
just exited gets a new `needAt` at its next step, later than every waiter's, which is what
`run.exited` does today for two entries. How often a job can need a child is bounded as today
(review rounds, `maxCiRepairs`, the base reopen bounds, `MAX_IDLE_LAUNCHES`). The bound is in
sessions, not minutes: `orch` sets no time limit on a working Claude session, and this design
adds none. A limit or outage wait holds every free slot and keeps its own bound (`LIMIT_WAITS`,
at most 12 hours in a row). The wait is recorded per child as today (`childWaitMs` on
`runner.session`).

## 5. Leases

- **A job with a child** is claimed under the controller's name when the child starts
  (`resumeFactoryJob` in `runChild`) and its lease is kept live by the heartbeat. Today one
  `LeaseKeep` renews `session.child.jobId`. With N children the heartbeat calls `keepChildLease`
  once per entry of `children`, each with its own `LeaseKeep` (its last attempt `at` and its
  `refused`), so each job is renewed at most once per `LEASE_RENEW_EVERY_MS` and a refusal for
  one child does not end renewals for another. Renewal stays as the row's current owner at its
  revision, so a claim landing in between fails with exit 4 and is never overwritten.
- **A job without a child** holds no lease between steps, as with two entries today: each CI
  read and each merge call claims, acts, and releases
  ([2026-12-03-two-in-flight-lease-and-switching](decisions/2026-12-03-two-in-flight-lease-and-switching.md)).
  A session with one entry keeps its visit-long lease.
- Every child claims under the same owner name (`RUNNER_SESSION`). A lease is per job, so one
  name on several jobs is what two entries already have.
- A child that waits for the verification lock keeps its lease as today: `orch verify` renews
  the owner's lease while it waits.

## 6. Stop, resume, status, and a crash

- **`orch stop`** ends every child, through the process handles the controller itself holds,
  and waits for each to exit. Every entry stays in the session record; each child's job is
  released by the controller and gets a `runner.session` with outcome `stopped`; the others hold
  no lease between steps. The session is unfinished. A step under way finishes first.
- **`orch stop next`** admits nothing more (admission condition 5). Every ticket in flight runs
  to its outcome, re-land included, with children by the slot rule, and then the controller
  exits.
- **`orch resume`** runs the orphan check on every recorded child and refuses while any may
  still be running. Then it continues every entry from its job row, none counted as a new
  attempt; jobs that need no child are stepped, and slots go by the slot rule, which is admission
  order after a resume. It continues every entry whatever the settings are now: a lowered
  `maxJobsInFlight` stops further admission, and a lowered `maxChildren` gives no slot above it.
- **`orch stop` on an interrupted session** runs the same orphan check, then releases the job of
  every entry and discards the session. Nothing is cancelled.
- **`orch status`** and `GET /api/runner` list every entry with its ticket, job, stage, status,
  what it waits for (`agent`, `ci`, `merge`, `human`), and its child (`childPid`, `childAlive`,
  already per entry in `InFlightStatus`). `current` stays, as the first entry in admission order
  that has a child, else the next to get a slot, so the output for one job does not change.
- **The orphan check** (`childIdentity`, `orphanRefusal`) is made per recorded child. One child
  that may be alive refuses the whole session, and the refusal names each such child's job, PID,
  and recorded start. `orch` still never signals a PID it read from a file.
- **A run-wide stop that is resumable** (`usage-limit` past its bound, `api-unreachable`,
  `orch-rebuilt`, `bad-config`, `claude-signed-out`) launches nothing more, lets the children
  that are alive reach their exit, and then ends the run with every entry. A controller never
  exits leaving a child of its own alive, so `handOff` and the next `orch resume` meet no orphan.
  This adds no wait of a new kind: it ends at the event that ends today's wait for a child.
- **A lost lock, and a run-ending result that is not resumable,** end every child the way
  `orch stop` does. `settle` then records every other entry `blocked` with the same code, as it
  does for the other entry today.

### A limit or an outage met by one child

A usage limit, a rate limit, and an unreachable API describe the account or the network, not a
job. When one child exits with one while others run:

- The other children are not killed. They run to their own exit; a child that meets the same
  limit exits with it.
- No child is launched while the wait lasts: the slot rule gives no slot, for any job. The wait
  is the session record's one `wait` field, as today.
- Entries without a child are still stepped during it (`stepOthers`): CI is read and completed
  jobs are merged.
- The wait is counted once per run (`run.limit`), within `LIMIT_WAITS`: a second child that exits
  with a limit during a wait under way adds no second wait, and extends it only to a later known
  reset. The count starts again when a child launched after the wait ends without a limit.
- A limit of a model with its own allowance still falls back per job (`fallBack`, `run.limits`)
  where every affected role has another model; that is not a wait.
- Past the bound the run stops resumably with `usage-limit` or `api-unreachable`, by the
  resumable run-wide stop above.

A checkout wait at dispatch belongs to one entry and may overlap a limit wait in time now that
children run during a dispatch. The record's `wait` then shows the limit or outage wait, and
each wait still writes its own `wait` lines to the session log.

### A crash with N children alive

The controller is killed, or the machine goes down. The session record holds up to L entries
and up to C children. The job rows are the truth; the record only says which tickets and
processes to look at. Each case of
[ci-overlap.md, "A crash with two jobs in flight"](ci-overlap.md#a-crash-with-two-jobs-in-flight),
in its order:

1. **Status.** `orch status` shows the session as interrupted, with every entry and, on each
   entry that had one, its recorded child and whether it may be alive.
2. **Resume refuses for the whole session** while any recorded child may still be running, and
   names each. A child that outlived the controller beside one that did not still refuses. It
   never signals a PID read from a file; `orch resume --force` is, as today, only for a PID that
   is another program.
3. **Killed while several children run:** each child's job keeps its lease until it expires or
   the resumed controller claims it under the same name. Every job without a child is unheld.
   Resume continues all of them.
4. **Killed during a step of an entry without a child** (a claim held for a CI read or a merge):
   the lease expires or is taken by the resumed controller, as today. At most one step is under
   way at a time, so at most one such claim exists.
5. **Killed between `mergeJob` reporting merged and the session write:** resume finds the ticket
   done and records `done`. `mergeJob` is idempotent (`already_merged`), nothing merges twice,
   and no second merge was under way.
6. **Killed after an entry was saved and before its job was dispatched:** resume dispatches it.
   Killed after dispatch and before the job id was saved: resume finds the ticket's unfinished
   job, as `begin` does today. Killed after a child was started and before `children` was saved:
   the process is not on the record, as with one child today; its job's lease is live under the
   controller's name and the resumed controller claims it under that name, and the two sessions
   on one job is today's exposure, not a new one. The write follows the launch in the same turn
   of the loop, with no step in between.
7. **An entry is never lost:** it leaves the list only in the same write that adds its result.
   A child leaves `children` only in the write made at its exit.

## 7. Base movement

With N jobs in flight, each merge moves the base under up to N minus 1 others. Nothing new
happens to a job when it does: it integrates the base through `integrateBase` at delivery, a
merge that would land on a moved base answers `base-moved` in `mergeDecision`, the job is
reopened to `pr`, and it merges only at a new `ciHead` that CI passed on. A merge with edits
inside the merge commit is `rework`; a conflict takes the re-land path. The evidence table of
[ci-overlap.md, "When A merges under B"](ci-overlap.md#when-a-merges-under-b) holds unchanged.

**The merge order.** Completed jobs are merged in admission order, one `mergeJob` call per step,
by the one controller. A job is merged as soon as a step finds it completed; none waits for
another job, so no merge queue and no new wait.

**Does `MAX_EXPECTED_BASE_REOPENS` (6) still bound it?** Yes, unchanged, and with admission
condition 6 a job does not come near it while it is in flight:

- Before a job J has an expected reopen, nothing is counted.
- Its first expected reopen is caused by the merge of another job, which then leaves the list.
  At most L minus 2 other jobs are still in flight.
- From then until J leaves the list, condition 6 admits nothing. Each of those L minus 2 jobs
  merges at most once, and each merge reopens J at most once.
- So J has at most 1 + (L minus 2) = **L minus 1** expected reopens per time in flight: 3 at the
  maximum L of 4, 1 at L 2.

The budget of 6 is a count over the job's life, so it leaves room for one retake at L 4 (3 and
3), for the known race of
[2026-12-02-expected-base-moves-have-their-own-budget](decisions/2026-12-02-expected-base-moves-have-their-own-budget.md),
and for a verified merge that a person makes from the dashboard on a job no controller runs,
which admission does not see. Past 6 the job answers `base-moving` and reaches a person, as
today. External moves keep `MAX_BASE_REOPENS` (2). Neither constant changes, and what a
reopened job must prove does not change.

**The expected re-verification cost per delivery.** Recorded (`orch metrics`, every repository,
2026-12-12, "Shared-base cost per delivered job", 128 of 383 deliveries merged since
2026-12-04T03:25Z covered):

| group                     | jobs | expected reopens per job | re-verifications per job | their time per job |
| ------------------------- | ---- | ------------------------ | ------------------------ | ------------------ |
| another job merged under  | 32   | 0.16                     | 1.59                     | 6.6 min            |
| no other job merged under | 96   | 0.00                     | 0.78                     | 3.4 min            |

So a delivery another job merged under cost 0.81 more verification runs and 3.2 more minutes of
them than one nothing merged under. How often that happens, by setting (same command, "Overlap"):
17 of 328 merged deliveries at setting 1 (5.2%) and 13 of 30 at setting 2 (43.3%). Ticket 0458
quotes the reading of 2026-12-10: 10 of 302 and 13 of 30.

From those figures the cost per delivery is the share merged under times 3.2 minutes: 0.2 minutes
at setting 1 and 1.4 minutes at setting 2. For N children no share is recorded. **An estimate,
not a result:** if every delivery has another job merge under it, the cost is 0.81 more runs and
3.2 more minutes per delivery at the recorded mean. The mean was recorded with at most one other
job in flight; with more, one integration at delivery still covers every merge before it, and
only a merge after it reopens the job. The ceiling is the bound above: at most L minus 1 expected
reopens, each one verification run (median 3.4 minutes, P90 14.5 minutes; `orch metrics --json`,
`verification.duration`, 1,126 runs, 2026-12-12) and one CI pass. Where the repository opted in
(`orch factory config base-merge-ci`), a clean base merge of orch's own merges that touched none
of the job's files asks for no local run
([2026-12-10-ci-proves-clean-disjoint-base-merge](decisions/2026-12-10-ci-proves-clean-disjoint-base-merge.md));
none was skipped in the recorded period.

## 8. Verification

**The lock stays one run at a time** for the installation
([2026-12-03-verification-lock-stays-strict](decisions/2026-12-03-verification-lock-stays-strict.md)).
N children of one repository queue for it exactly as N children of N repositories do. This
design changes nothing about the lock, the rerun under load
([2026-12-10-verify-reruns-once-under-load](decisions/2026-12-10-verify-reruns-once-under-load.md)),
a policy, or a validity rule. `src/ops/verify.ts` and `src/core/verification.ts` are not touched.

**Recorded today** (`orch metrics`, every repository, 2026-12-12): verification wait median 0.0 s
and P90 48.4 s (563 of 1,126 runs); build split over 304 of 622 build visits: agent 177.8 h,
verification 28.2 h, waiting for verification 5.0 h, so waiting is 2.4% and a run under way 13.4%
of that time. A run takes a median 3.4 minutes and a P90 of 14.5 minutes. No run was rerun under
load yet.

**The expected queue wait, an estimate and not a result.** If each child spends 13.4% of its
build time inside a run, and the children are independent, a run that is requested finds the
lock held with probability 1 minus 0.866 to the power N minus 1: about 13% beside one other
child, 25% beside two, 35% beside three. A run that waits, waits for the rest of the run ahead
of it: of the order of the median run, up to the P90, and twice that when the run ahead is rerun
under load. So at 3 and 4 children more than one run in four waits, the P90 wait is expected to
be minutes, where it is 48 seconds today, and it can pass the 5-minute line of the first
reopening condition. The same holds for the same number of children over separate
repositories, which is the reference; the base adds the re-verifications of [7](#7-base-movement)
on top.

**What the reopening conditions would then read.** The three conditions of the decision's
"What would reopen this" stay as written, over a window of at least 100 runs with wait and load
recorded. With N children they read:

1. **The lock's cost** (unchanged in its numbers): over all repositories,
   `verificationWait.p90Ms` above 300000, or `buildSplit.waitMs` above 5% of
   `executionMs + waitMs + agentMs`. Today: 48363 and 2.4%. This is the one the estimate above
   expects N children to approach. Met, it weighs option 3 for a person; it changes nothing by
   itself.
2. **Failure by load** (unchanged): "Failure by load" with at least 30 runs at `>=0.8` in each of
   two repositories, and in both a failure rate at least twice the `<0.5` rate. Today, every
   repository together: 11 of 30 at `>=0.8` against 48 of 498 at `<0.5`.
3. **Runs that fail beside another child.** As written it asks for runs whose `claudeChildren`
   rose from at most 1 to at least 2 during the run. With N children a run rarely starts beside
   at most one child, so that population shrinks to almost nothing. It would read, from the
   evidence ticket 0454 added: `failureByCompany` with at least 30 covered runs in `same-repo`
   and in `alone`, the `same-repo` runs failing at least twice as often, and fewer than half of
   the reruns under load passing (`verification.rerunUnderLoad`). That is also how verification
   reliability beside a second child is measured in this repository, which condition 5 of
   [2026-12-05-ci-overlap-stays-opt-in](decisions/2026-12-05-ci-overlap-stays-opt-in.md) asked a
   design to state.

The decision is not edited beyond a dated note: the reading of condition 3 above is what the
evaluation reports beside the condition as written, and a person decides from both.

## 9. Invariants and tests first

**What replaces `I13-one-claude-child-at-a-time`** (`tests/scenario/invariants.ts`):

- **`I13-children-within-the-limit-one-per-job`**: a launch is a violation when it makes more
  live children than the session's child limit, when the job already has a live child, or when
  the job is not a ticket in flight of the session. At a limit of 1 it reports exactly what I13
  reports today.
- **`I10-session-holds-at-most-its-limit-in-flight`** replaces "at most two": more entries than
  the session's `maxJobsInFlight`, or more than 4.
- **`I14-one-merge-at-a-time`** (new): no two merge calls overlap in time, and none is made by
  anything but the controller's step.
- **`I15-no-launch-during-a-limit-wait`** (new): no child is launched while the record's `wait`
  names a limit or an outage.
- I11 (a ticket in flight is not selected again) and I12 (an entry leaves only with its result)
  are unchanged.

**What must be merged before any code starts a second child** (step 2, ticket 0482; step 3 may
not start before it):

- The four invariants above in the scenario harness (`watchSessions`, the `launch` wrapper),
  with an injected-violation test for each, as `tests/scenario/two.test.ts` has for I10 to I13,
  and the operations in `COVERAGE` of `tests/scenario/walk.ts`.
- Crash and stop tests on records a test writes with three entries and two children, one per
  case of [the crash list](#a-crash-with-n-children-alive) that needs no second live child from
  production code: the interrupted status, the orphan refusal naming each child, resume
  continuing every entry once, stop on the interrupted session releasing every job, no second
  merge after a crash following a merge, one dispatch of an entry saved before its dispatch.

Step 3 adds, with the loop itself and before any setting exists: the pure slot rule's tests in
`tests/child-slot.test.ts` (the bound of L minus C exits, and today's answers at one slot and
two entries), a test that the launcher is never called beyond the limit or twice for a job, the
crash cases that need two live children, the limit and outage cases of
[6](#6-stop-resume-status-and-a-crash), and scenario passes at child limits 2 and 3 holding I10
to I15. Step 5 adds the admission tests, with the existing ones passing unchanged at L 2 and C 1.

### Go or no-go

Making the mode available meant merging step 5 (ticket 0485): a person may now set
`maxChildren` for a repository. **Go** needs all of:

1. Tickets 0481, 0482, 0483, and 0484 are merged with their acceptance met. None of them has a
   setting or admits a ticket while a child is alive, so none makes the mode reachable.
2. In the verification of ticket 0485: the crash tests pass with the cases above, the scenario
   harness holds I10 to I15 at child limits 1, 2, and 3, and a test shows the launcher is never
   called beyond the limit.
3. Behaviour with both settings absent, and with `maxJobsInFlight` 2 alone, is unchanged, shown
   by the existing tests passing unchanged.

**The first use on a repository is a watched run**: `orch start --repo` with `maxJobsInFlight`
and `maxChildren` at 2, a person present, until at least one ticket was delivered while another
ticket's child ran, one job was reopened by the other's merge or integrated it at delivery, and
`orch stop`, `orch stop next`, and `orch resume` were each used once with two children alive.
Afterwards the records must show: never more `runner.session` events of the session overlapping
in time than the limit, and never two for one job; every merge `verified`, and no two merges
overlapping; every job continued by `orch resume` after each stop; no child left alive by a stop.
A repository goes to 3 or 4 only after a watched run at 2.

**No-go**, at any time: more children alive than the limit, or two on one job; an unverified
merge, or two merges at once; a child left alive after its controller exited on a stop or a
run-wide stop; a job or session that needs a repair by hand; an entry lost; a child's session
failing on a lock of the shared Git common directory. `maxChildren` goes back to 1, a bug ticket
is filed, and the mode is not used again until it is fixed.

The default stays 1. Whether it changes is the evaluation's recommendation (step 6) for a person,
by the judging rule, the minimum sample, and the "not shown" threshold of
[2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md),
which this design does not revise.

## One-job and one-child assumptions

Each place the controller assumes one job or one child, in `src/ops/run.ts`,
`src/ops/runner-state.ts`, and `src/core/child-slot.ts`, and what becomes of it. The assumptions
ticket 0286 resolved for two entries with one child are in
[ci-overlap.md](ci-overlap.md#one-job-assumptions); a row here says where that resolution
changes again.

| assumption today                                                                                                                                      | resolution                                                                                                                                                                                                                  | ticket     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `runner.json` `child`: one field, the one Claude process (`RunnerSession.child`)                                                                      | `children`: a list of `{ pid, startedAt, jobId }`, at most one per job. `normalize` reads a record with `child`, and the older scalar record, as a list of zero or one.                                                     | 0481       |
| `runner.json` `wait`: one field, the one wait                                                                                                         | Stays one field. The limit and outage wait is run-wide and counted once. A checkout wait of one entry can now overlap it; the field then shows the limit or outage wait, and both write their `wait` lines.                 | 0483       |
| The single `LeaseKeep` renews `session.child.jobId` (`keepChildLease`, one `keep` in `drive`)                                                         | One `LeaseKeep` per child; the heartbeat calls `keepChildLease` for each entry of `children`. A refusal ends renewals for that child only.                                                                                  | 0481       |
| Stop-now kills "the" child (`runChild`'s poll)                                                                                                        | Every child is killed through the controller's own handles and awaited. Every entry stays in the record.                                                                                                                    | 0483       |
| A lost lock kills the child and rethrows once it has exited                                                                                           | Kills every child, and rethrows once all have exited.                                                                                                                                                                       | 0483       |
| The orphan check looks at one child (`childMayBeAlive`, `childIdentity`, `orphanRefusal`, in `orch resume` and `stopSession`)                         | Per recorded child. Any child that may be alive refuses the whole session, and the refusal names each one's job, PID, and recorded start.                                                                                   | 0481       |
| `ControllerStatus.current`: the entry that holds the child, else the next to get it                                                                   | Stays: the first entry in admission order with a child, else the next the slot rule serves. `inFlight` already carries `childPid` and `childAlive` per entry; `has` in `runnerStatus` reads the entry's own child.          | 0481, 0483 |
| The `next` sentence of `runnerStatus` names one child and joins the tickets with "and"                                                                | Names every entry with what it waits for, those with a child first, and every child that may still be running after a crash.                                                                                                | 0483       |
| `controllerTakesCi`: the slot's session has a child whose `jobId` is this job (`s.child?.jobId`)                                                      | True when any entry of `children` has this job.                                                                                                                                                                             | 0481       |
| `nextChild` returns one entry                                                                                                                         | The slot rule returns the entries that get the free slots, longest-waiting first ([4](#4-the-child-slot-rule)). At one slot and two entries it answers as `nextChild` does.                                                 | 0483       |
| `nextChild`'s contract "the caller never asks while a child is alive"                                                                                 | Asked whenever a slot is free. `SlotEntry` gains whether the entry has a child and its `needAt`; an entry with a child never gets a second.                                                                                 | 0483       |
| The `exited` one-session bound (`Run.exited`, the second argument of `nextChild`)                                                                     | Removed. Longest-waiting first gives the bound of L minus C session exits, which is one session at L 2 and C 1.                                                                                                             | 0483       |
| `Entry.needAt` and `Entry.blind` are evidence only (`childWaitMs`)                                                                                    | `needAt` also orders the slot rule; it stays in memory. A `blind` entry (continued by `orch resume`) has no time and goes by admission order.                                                                               | 0483       |
| `runChild` throws "a Claude child is already running" when `session.child` is set                                                                     | Throws when the live children are at the limit or the job already has one.                                                                                                                                                  | 0483       |
| `runLoop` awaits the one child to its exit (`holding`, `launchJob`); `Run.busy` is the one entry a wait holds the loop for                            | The loop starts a child and goes on polling. Entries with a child are a set; `stepOthers` steps every entry without one, each poll.                                                                                         | 0483       |
| `maxJobsInFlight: 1 \| 2` in the run (`Run.maxJobsInFlight`, `InFlightSetting.limit`, `ControllerStatus.maxJobsInFlight`, the `=== 2` checks)         | 1 to 4, with `maxChildren` 1 to 4 beside it. `inFlightSetting` returns both and stays the only place that decides them.                                                                                                     | 0485       |
| `maxJobsInFlight: Record<string, 1 \| 2>` in `core/roles.ts`, and its validation message                                                              | Accepts 1 to 4, and `maxChildren` the same, not above the repository's `maxJobsInFlight`; anything else is an invalid file.                                                                                                 | 0485       |
| The two-entry cap (I10; `take`'s "only below maxJobsInFlight")                                                                                        | The cap is the run's L, at most 4. `take`'s check already compares with the run's limit.                                                                                                                                    | 0482, 0485 |
| `admitting` reads "the one job in flight" (`[e, ...rest]`) and keeps the refusal on that entry's `ci` visit                                           | Reads every entry: those with a child are exempt, the rest must each be waiting for CI. The refusal is kept on the `ci` visit of every entry that has one.                                                                  | 0485       |
| `AdmissionFacts`: `inFlight` must be 1, `job` is the one job, `childAlive` refuses                                                                    | [3](#3-admission): fewer than L, every entry without a child, fewer than C children, and `reopened`.                                                                                                                        | 0485       |
| `preferIndependent` reads area and `related`                                                                                                          | Also the files the jobs in flight changed, against paths the candidate's body names.                                                                                                                                        | 0485       |
| The run-wide limit and outage wait (`run.limit`, `waitOut` awaited inside `launchOnce`, reset by "a launch that moves the job or ends any other way") | Still once per run. It holds every free slot and kills no child; other children run to their exit. Reset by a child launched after the wait that ends without a limit ([6](#a-limit-or-an-outage-met-by-one-child)).        | 0483       |
| The environment check before each launch ends the ticket with a run-wide code; no child is alive at that moment                                       | Other children may be alive: a resumable run-wide stop launches nothing more and ends the run when they have exited.                                                                                                        | 0483       |
| `handOff` runs after an `orch-rebuilt` halt released the slot, when no child exists                                                                   | Unchanged, per slot. It starts only after every child of this controller has exited, so the new build's orphan check passes.                                                                                                | 0483       |
| A run-ending result that is not resumable records the other entry `blocked` (`settle`)                                                                | The same for every other entry, after their children were ended as by `orch stop`.                                                                                                                                          | 0483       |
| `runner.session` payloads: `inFlight`, `childWaitMs`, `maxJobsInFlight` only when 2, `otherChildRepos`                                                | Add `children` (live children of the session at the start, itself included) and `maxChildren` when above 1; `maxJobsInFlight` whenever above 1. `otherChildRepos` now names children of the same repository. Evidence only. | 0483, 0485 |
| The session log entry and `runner.stopped` carry `maxJobsInFlight`                                                                                    | Also `maxChildren`.                                                                                                                                                                                                         | 0485       |
| Budgets per entry (`idle`, CI reads, `merge`, `relands`, `checkout`)                                                                                  | Unchanged: they are per entry already.                                                                                                                                                                                      | none       |
| `ends` reads "the result just before" from the order of `results`                                                                                     | Unchanged: results stay one per ticket in the order they ended. Two `claude-failed` results in a row on different tickets still end the run.                                                                                | none       |
| Mail watermarks, one per ticket attempt                                                                                                               | Unchanged, one per entry; each job's mail cursor is claimed before a send.                                                                                                                                                  | none       |
| A ticket has one exit (`out`) that records `runner.stopped` and releases the job                                                                      | Unchanged, per entry.                                                                                                                                                                                                       | none       |
| The empty-queue wait (`QUEUE_WAITS`, `observeCi`) runs only with nothing in flight                                                                    | Unchanged.                                                                                                                                                                                                                  | none       |
| `claudeChildren` and `otherChildRepos` in `src/ops/load.ts` read one child per slot                                                                   | Count every live child of every slot. Outside the three files, listed because it reads the record's `child`.                                                                                                                | 0481       |
| `orch metrics`: by-company groups have no number of children; `--max-in-flight 1\|2`                                                                  | Values per number of live children; the filter accepts 1 to 4.                                                                                                                                                              | 0484       |

Not affected: the runner lock and its generations, `runnerScope` and `scopesOverlap`, the stop
request files, the heartbeat's own write, `classifyStart` and the start-time slack,
`controllerContinues`, `suspendedRepos`, `attemptsOf`, `inFlightOf`, `interruptedRefusal` (it
names tickets, not children), the queue's selection (`nextRetake`, `stranded`, ready), the per-read
`ci` claim with more than one entry, `MAX_IDLE_LAUNCHES`, `CI_MAX_POLLS`, the GitHub backoff,
`CHECKOUT_WAITS` and `QUEUE_WAITS`, `noteHandoffs`, `fileCorrectiveTickets`, `orch do --fast`,
`summarize`, `launchClaude`, and everything in `src/ops/verify.ts`, `src/ops/gates.ts`,
`src/ops/merge.ts`, and `src/ops/worktree.ts`.

## 10. Tickets

Build order. Each part is safe to merge alone; only step 5 makes the mode reachable.

| step | ticket | purpose                                                                                                                                                  | depends on | safe to merge alone because                                                                           |
| ---- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| 1    | 0481   | The session record holds a list of Claude children, each with its own lease keeper; one child, behaviour unchanged                                       | 0458       | A refactor: never a second child, output identical for one, older records still read.                 |
| 2    | 0482   | Scenario invariants and crash tests for N tickets in flight and N Claude children, on records tests write                                                | 0481       | Tests and harness only; the invariants report what they do today at today's limits.                   |
| 3    | 0483   | The child slot rule for N children and a controller loop that runs several at once, with stop, resume, status, limits, and crash recovery; not reachable | 0481, 0482 | No setting exists and every command passes a child limit of 1; only a test passes more.               |
| 4    | 0484   | `orch metrics` groups the by-company values by the number of live Claude children and accepts `--max-in-flight` above 2                                  | 0458       | Read-only values from existing records; nothing is written.                                           |
| 5    | 0485   | The `maxChildren` setting and admission with a child alive; N children on one repository become reachable, opt-in (built)                                | 0483, 0484 | Stop, resume, status, crash recovery, the tests, and the metrics are already in; both defaults are 1. |
| 6    | 0486   | Evaluate N children on one repository against the same number of children over separate repositories, and decide the default                             | 0485       | A report and a decision; no code.                                                                     |

Step 6 applies the judging rule and the minimum sample of
[2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md)
to the `orch metrics` values of ticket 0454 (`failureByCompany`, `deliveredByCompany`,
`sharedBaseCost`), split by number of live children by step 4.

Tickets 0481 and 0482 are open chores filed by this job, blocked by 0458 until this design
merges. Tickets 0483, 0484, and 0485 were filed by an agent as features, and 0486 is the sixth
ticket this job filed, so all four are held as questions until a person releases each:

```sh
orch ticket edit 0483 --type feature
orch ticket edit 0484 --type feature
orch ticket edit 0485 --type feature
orch ticket edit 0486 --type chore
```

Their dependencies are already recorded, so releasing them in any order keeps the build order.

## What does not change

What stays is the "What stays" lists of
[2026-12-12-n-children-on-one-repository](decisions/2026-12-12-n-children-on-one-repository.md#what-stays)
and
[2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md),
and verification at one run at a time for the installation ([8](#8-verification)).
