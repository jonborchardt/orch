# CI overlap: a second job while the first waits for CI

The design of the first concurrent mode within a repository (ticket 0286, decision
[2026-12-02-ci-overlap-first-concurrent-mode](decisions/2026-12-02-ci-overlap-first-concurrent-mode.md),
which holds the baseline and how a gain is judged).

**Status: built** (steps 1 to 6: 0288, 0350, 0352, 0287, 0351, 0289, which adds the setting
and admission, decision
[2026-12-03-ci-overlap-mode](decisions/2026-12-03-ci-overlap-mode.md), and 0290, which adds the
preference and the overlap record, decision
[2026-12-03-admit-independent-work-first](decisions/2026-12-03-admit-independent-work-first.md);
ticket 0353 then let a pre-review CI pass admit, decision
[2026-12-04-pre-review-pass-admits](decisions/2026-12-04-pre-review-pass-admits.md)).
The mode is opt-in per repository, off by default (single-job operation), and not recommended
by the measurement so far: step 7 (0291) evaluated it on 2026-12-05, the throughput gain was not
accepted, and no second Claude child is built ([report](ci-overlap-report.md), decision
[2026-12-05-ci-overlap-stays-opt-in](decisions/2026-12-05-ci-overlap-stays-opt-in.md)). The
question of a second child was reopened on 2026-12-10 (decision
[2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md);
the design is [parallel-children.md](parallel-children.md), built as the opt-in `maxChildren`
by ticket 0485, decision
[2026-12-12-n-children-reachable-opt-in](decisions/2026-12-12-n-children-reachable-opt-in.md));
see "What would justify a second Claude child later" below. This document stays the description
of `maxJobsInFlight` 2 with `maxChildren` absent: two tickets in flight with one child. What
ticket 0485 changed here is noted where it applies: `maxJobsInFlight` accepts 3 and 4, and
admission has a sixth condition. Why you
would or would not turn it on, and how, is in
[operations.md](operations.md#running-up-to-four-tickets-at-once-ci-overlap); the first use on a
repository is the watched run under "Go or no-go". Names of functions are
those in `src/ops/run.ts` and `src/ops/runner-state.ts` today; the admission rule is `admits` in
`src/core/admission.ts`.

## The mode

With `maxJobsInFlight: 2` for a repository in the user's `<config>/factory.json` (the file
`orch factory config` prints), never the repository's `factory.json` (absent or 1 is today's
behaviour; 3 and 4 are accepted since ticket 0485 and described in
[parallel-children.md](parallel-children.md#2-the-setting); no other value is accepted), and
`maxChildren` absent:

- While job A waits for its CI verdict with no Claude child, the controller may take the next
  ticket and run job B's child.
- It keeps reading A's CI on the existing cadence and budget (`reconcileCi`, `CI_MAX_POLLS`).
- When A's CI passes, it merges A through `mergeJob` at once, while B's child runs.
- When A needs a child again (a CI repair, a moved base), A waits for B's current session to end.
- There is one Claude child at a time, one controller per repository, and at most two jobs in
  flight.

The mode applies to a repository-scoped `orch start` (`orch start --repo <path>`, or `orch start
repo`). A whole-queue session and `orch do` ignore the setting and keep one job in flight. So the
setting is not silently ignored, such a session logs one line at start or resume when it may meet
a repository at 2 (any repository for the whole queue, the ticket's repository for `orch do`),
naming `orch start --repo <path>`, and `orch status` shows `in flight   <n> (whole queue:
maxJobsInFlight applies to orch start --repo)`, or `(one ticket: ...)` for `orch do`. A
repository-scoped controller at 2 shows `in flight   <n> of 2 (CI overlap, opt-in)`; with
`maxJobsInFlight` above 2 or `maxChildren` above 1 it shows
`in flight   <n> of <L>, children <m> of <C> (opt-in)`. The rule is `inFlightSetting` in
`src/core/admission.ts` (ticket 0356).

### Admission

A second ticket is admitted only when all of these hold. The rule is a pure function fed the job
row and the session's facts (ticket 0289).

1. The setting for the repository is 2, read once when the run started or resumed.
2. Exactly one job is in flight.
3. That job is in `ci`, running, with a PR, and its last CI read said to wait for a pending
   verdict. A `base-failing` read does not count.
4. No child is alive, and the controller is not waiting out a limit, an outage, or a checkout.
5. No stop request is present (`orch stop next` or `orch stop`), and the environment check passes
   (no rebuilt `orch`, a valid user `<config>/factory.json`).
6. Since ticket 0485: no job in flight has a `job.reopened` event of kind `expected` (`reopened`).
   While a job that orch's own merge reopened is in flight, nothing more is admitted that could
   merge under it.

With `maxJobsInFlight` above 2 or `maxChildren` above 1 the same rule reads conditions 1 to 4 as
[parallel-children.md, "Admission"](parallel-children.md#3-admission) lists them; at 2 and 1 they
answer as written here.

The ticket admitted comes from the queue's selection: a retake, else a stranded in-progress
ticket, else a ready one. A ticket that depends on the one in flight is not ready, so it is never
admitted.

Among the ready tickets, independent work goes first (ticket 0290, `preferIndependent` in
`src/core/admission.ts`): in queue order, the first whose area differs from every in-flight
ticket's area, that no `related` link joins to one, in either direction, and (since ticket 0485)
whose body names no file a job in flight has already changed. If none is
independent, the first ready ticket is taken anyway: the preference only reorders, and never
refuses or delays a ticket. A retake and a stranded ticket are not reordered. With nothing in
flight the choice is the first ready ticket, as at `maxJobsInFlight` 1. An out-of-order take is
logged and listed in the session summary under "Taken out of order", with the tickets it went
ahead of and why.

When a job delivers after another job merged under it, its merge writes a `job.overlap` event:
the files both changed, whether its base merge was clean, material, or a conflict, and whether a
stage was repeated. `orch metrics` reports the overlap rate and that rework by concurrency
setting ([metrics.md](metrics.md#overlap)).

A pre-review pass admits on the same terms as a final one (ticket 0353, decision
[2026-12-04-pre-review-pass-admits](decisions/2026-12-04-pre-review-pass-admits.md)). Under
`verification.authority: "ci"` a job visits `ci` before review and again at delivery, and nearly
all of its CI waiting is in the first visit: the final pass usually meets a verdict that is
already in. The mode as first built left the first visit serial, so it rarely admitted. The cost
of admitting there is that A's passing verdict sends it to `review`, where it needs a child and
waits for B's current session to end (the switching rule below, unchanged).

### Switching rule

The child slot is the one thing two jobs compete for. A job **needs a child** when its row is not
terminal, not in needs-human, not waiting on another ticket, and not in `ci` with a PR.

- The controller never starts a child while one is alive. A session boundary is the exit of the
  Claude process, where `runner.session` is recorded.
- When the child of one job exits and the other job needs a child, the other job gets the slot.
- Otherwise the slot goes to the first job in admission order that needs one.

What A waits for, by case:

| while B's child runs, A's CI...                                  | what happens to A                                                                                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| passes, and the verdict completes A                              | `mergeJob` on the next poll. A waits for nothing.                                                    |
| passes in a pre-review pass (A goes to `review`)                 | A needs a child. It waits for B's current session to end, then gets the slot before B is relaunched. |
| fails (rework to `build`, a CI repair)                           | The same: A waits for B's current session to end.                                                    |
| passes, but the base moved (`base-moved`: A is reopened to `pr`) | The same.                                                                                            |
| ends in needs-human, a person-only merge, or a spent budget      | A's ticket gets its result as today (`needs-human`, `blocked`) and leaves the list. Nothing waits.   |
| is still pending after `CI_MAX_POLLS` reads                      | A is passed over as `ci-pending`, as today, and the existing retake rule takes it again.             |

The pre-review row arises for A through admission (a pre-review pass admits, ticket 0353), for B
(B reaches its pre-review pass while A's session runs), and after a resume. The rule is the same
in each.

**Bound.** Each time a job needs a child it waits for at most one session of the other job: the
one running when the need arose. With two jobs in flight and the rule above, the slot cannot go
to the other job twice in a row while this one waits. How often a job can need a child is bounded
as today (review rounds, `maxCiRepairs`, the base reopen bounds, `MAX_IDLE_LAUNCHES`). The bound
is in sessions, not minutes: `orch` sets no time limit on a working Claude session today, and this
design adds none, so the wait for the slot ends at the same event that ends the controller's
existing wait for that child. A limit or outage wait (`LIMIT_WAITS`, at most 12 hours in a row)
holds the slot for both jobs and keeps its bound; jobs that need no child are still read and
merged during it. The wait is recorded per child (`childWaitMs` on `runner.session`), and time to
merge is one of the measures the evaluation reports.

### How the controller does it

The mode needs the work on a job done in steps. Ticket 0350 built that for one job: the loop
(`runLoop`) no longer waits inside one ticket; it calls `step` and owns the wait until the job is
due again.

- A **step** of a job with no child is one `reconcileCi` read or one `mergeJob` call, made as the
  job's owner and released afterwards, as `observeCi` does today for passed-over jobs. Then the
  job is due again after the same interval as today. (Built with one difference, decided in
  ticket 0352: only a session whose record holds two entries claims and releases per read, so a
  job with no child is unheld between steps; the read budget and failure counts of the visit stay
  with the entry. A session with one entry keeps the visit-long lease it always had, taken at the
  visit's first read and released in `endVisit`, so its claims and releases are unchanged. A visit
  under way when a session drops to one entry stays per read; the next visit is visit-long. A
  read that meets another session's lease ends the entry as `ownership`, never a takeover.)
- The loop steps every job that is due, gives the child slot by the switching rule (`nextChild`
  in `src/core/child-slot.ts`, asked only in `runLoop`, which awaits each child to its exit), and
  admits by the admission rule. While a child runs, and during any `waitOut`, each poll steps the other job.
- `run.ts` still performs no stage: it calls `dispatchJob`, `resumeFactoryJob`, `reconcileCi`, and
  `mergeJob`, and re-reads the job row at every step.

Two jobs that are both completed are merged in admission order, one `mergeJob` call per step.
`reconcileCi` and `mergeJob` are synchronous, so a step delays the next look at the stop request
and the child by the length of one GitHub call.

## When A merges under B

Nothing new happens to B. It does what any job does when its base moves:

- B integrates the base at delivery through `integrateBase`, in its `pr` stage, as today. If A
  merged after B's integration, `mergeDecision` answers `base-moved` when B would merge: the base
  is integrated, B is reopened to `pr`, and B merges only at a new `ciHead` that CI passed on
  (decision
  [2026-11-24-merge-requires-current-base](decisions/2026-11-24-merge-requires-current-base.md)).
- A merge with edits inside the merge commit is new code and goes to `rework`, never a push. A
  conflict takes the re-land path.

Evidence that stays valid, each by an existing rule and none by a new one:

| evidence                               | stays valid when                                                                                                                                                                                                                                                                                                                                                                                                          | rule                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Simplify and build evidence for review | the reviewed head follows it by clean base merges only                                                                                                                                                                                                                                                                                                                                                                    | [2026-11-24-clean-base-merge-keeps-simplify-evidence](decisions/2026-11-24-clean-base-merge-keeps-simplify-evidence.md)               |
| A CI pass, for review and approval     | the head is exactly one recorded clean integration from `ciHead`                                                                                                                                                                                                                                                                                                                                                          | [2026-11-26-clean-integration-carries-ci-to-approval](decisions/2026-11-26-clean-integration-carries-ci-to-approval.md)               |
| Review verdicts and approval           | the delivered head follows the approved head by clean base merges only                                                                                                                                                                                                                                                                                                                                                    | `requireApproved`, `reviewedHeadRefusal`                                                                                              |
| A CI pass, for delivery and merge      | never across a base move: CI must pass on the exact head that contains the base                                                                                                                                                                                                                                                                                                                                           | [2026-11-24-merge-requires-current-base](decisions/2026-11-24-merge-requires-current-base.md)                                         |
| A local verification run               | the run is for the current head; a moved head needs a run, which `orch verify` decides as today. Opt-in per repository (`orch factory config base-merge-ci`): after a clean base merge of orch's own verified merges that touched none of the job's files, under `ci` authority with required checks, delivery does not ask for a new run; the run for the head before the merge stands, never reused for the merged tree | `core/verification.ts`, [2026-12-10-ci-proves-clean-disjoint-base-merge](decisions/2026-12-10-ci-proves-clean-disjoint-base-merge.md) |
| The merge itself                       | the merged tree equals the verified tree                                                                                                                                                                                                                                                                                                                                                                                  | [2026-11-29-merged-tree-is-compared](decisions/2026-11-29-merged-tree-is-compared.md)                                                 |

### Base movement

With two jobs waiting for CI at once, the first to pass merges and the second is reopened by that
merge. That is expected, and `MAX_BASE_REOPENS` (2) was sized for a base that moves only when a
person pushes. Ticket 0287 counts reopens in two kinds before the mode lands:

- **expected**: every commit on the base's first-parent chain since the head CI passed on (from
  the base's tip back to the first commit that head already contains) is the `mergeCommit` of a
  recorded, verified `pr.merged` event of a job of the same repository. It counts against
  `MAX_EXPECTED_BASE_REOPENS` (6).
- **external**: anything else, including a commit that cannot be matched or read, and a commit
  list GitHub's compare truncated. It keeps `MAX_BASE_REOPENS` (2).

Only the first-parent chain is read because `gh pr merge --merge` brings the merged PR's own
commits into the base as second parents, which no `pr.merged` event names; reading every commit
would make every orch merge external. Those commits were checked in their own PR. A squash, a
rebase, or a person's push on the chain is external
([2026-12-02-expected-base-moves-have-their-own-budget](decisions/2026-12-02-expected-base-moves-have-their-own-budget.md)).

`job.reopened` records the kind in `kind` (`expected` or `external`; an older event without it
counts as external), and `base-moving` says which bound was reached. Counting changes; what a
reopened job must prove does not.

## One-job assumptions

Each place the controller assumes one job, and what becomes of it. The first eleven are the ones
ticket 0286 names; the rest were found in `src/ops/run.ts` and `src/ops/runner-state.ts`.

| assumption today                                                                                     | resolution                                                                                                                                                                                                         | ticket     |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| `runner.json` `ticketId`, `pick`, `jobId`: one ticket and job in flight                              | `inFlight`: the entries in admission order, each `{ ticketId, pick, jobId }`. An entry holds ids only; everything about the job is read from its row. A record written before the list is read as one entry.       | 0288       |
| `runner.json` `child`: the one Claude process                                                        | Stays one field of the session, because one child is an invariant. It gains the `jobId` it was started for.                                                                                                        | 0288       |
| `runner.json` `wait`: the one wait                                                                   | Stays one field of the session. The waits it records (limit, outage, checkout, empty queue) are run-wide, and the single-threaded controller is in at most one. Reading CI for a job in flight is not a `wait`.    | 0288       |
| The single `LeaseKeep` renews `session.jobId` while a child runs                                     | Still one, since there is one child: it renews `child.jobId`. A job with no child holds no lease between steps (claim, act, release per step), so nothing has to keep one.                                         | 0288       |
| Stop-now kills "the" child                                                                           | There is still exactly one child, and it is killed. Every entry stays in the record; both jobs are left as they are.                                                                                               | 0352       |
| `stopSession` releases one job when it discards an interrupted session                               | Releases the job of every entry, and its message names each ticket.                                                                                                                                                | 0288, 0352 |
| Resume retries one ticket (`session.ticketId`), not counted as a new attempt                         | Continues every entry from its job row, none counted, in admission order, one child at a time.                                                                                                                     | 0288, 0352 |
| The orphan check looks at one child                                                                  | Unchanged: at most one child was ever started. The refusal names `child.jobId` and covers the whole session.                                                                                                       | 0288       |
| `ControllerStatus.current`: one ticket in flight                                                     | `inFlight` lists every entry, each shaped like `current`. `current` stays, as the entry that holds the child or is next to get it, so the output for one job does not change.                                      | 0352       |
| `controllerTakesCi`: the session is on this job and has a child                                      | True when the slot's live session has a child whose `jobId` is this job. Only a running child asks, so it never needs to be true for the job without one.                                                          | 0288       |
| Mail watermarks: one per ticket attempt (`mailWatermark` before, `reportJobMail` after)              | Unchanged, one per entry. Two attempts' ranges may overlap; each job's mail cursor is claimed before a send (`claimMailCursor`), so a batch is still sent at most once.                                            | none       |
| Before 0350 `runQueue` awaited one ticket to its end; now `runLoop` calls `step` and owns the waits. | The step loop above. For one job the sequence of operations, events, and results is the same.                                                                                                                      | 0350       |
| Budgets were locals of those loops (CI reads, failures, `idle`, merge waits, `relands`)              | Kept per entry, in memory, as today (a resume starts them again, as today). The limit and outage wait is counted once per run: it describes the account.                                                           | 0350       |
| The queue's selection (`nextRetake`, `stranded`, ready) never meets the ticket in flight             | It leaves out every ticket in the list. A job waiting for CI is in progress and unheld between steps, so without this `stranded` would pick it.                                                                    | 0288       |
| `attempt` clears the scalars when a ticket ends, and keeps them for a stop or a resumable end        | An entry leaves the list when its ticket has a result. It stays when the ticket was stopped or the run ended resumably.                                                                                            | 0288       |
| A run-ending result ends the run on "the" ticket (`ends`, `RESUMABLE_CODES`)                         | A resumable run-ending result keeps every entry. Any other ends the session: the other entry is recorded `blocked` with the same code and a `runner.stopped` event, and its job is left for the next `orch start`. | 0352       |
| `ends` reads "the result just before" from the order of `results`                                    | Unchanged: results stay one per ticket, in the order they ended. Two `claude-failed` results in a row on different tickets still end the run.                                                                      | none       |
| `attempts` counts one attempt when a ticket is taken                                                 | Unchanged: counted at admission, per ticket.                                                                                                                                                                       | none       |
| `pickOf(session)` puts the session's `pick` on `runner.*` events                                     | The entry's `pick`.                                                                                                                                                                                                | 0288       |
| `interruptedRefusal`, `orphanRefusal`, and the stop messages name one ticket or job                  | They name every ticket in flight, and the job of the child.                                                                                                                                                        | 0288, 0352 |
| `runnerStatus` collects waiting and parked jobs from the one ticket in flight and the results        | From every entry and the results.                                                                                                                                                                                  | 0288       |
| A finished session clears the scalars                                                                | A finished session has an empty list.                                                                                                                                                                              | 0288       |
| A ticket has one exit (`out`) that records `runner.stopped` and releases the job                     | Kept per entry: each ticket still ends through one exit.                                                                                                                                                           | 0350       |
| The empty-queue wait (`QUEUE_WAITS`, `observeCi`) runs when nothing can be taken                     | Unchanged, and only with nothing in flight. A job in flight is stepped, not waited for.                                                                                                                            | none       |
| `handOff` resumes the slot's session after `orch-rebuilt`                                            | Unchanged: it is per slot, and the resumed session carries its entries.                                                                                                                                            | 0352       |
| The session log and `runner.*` events say nothing about how many jobs may be in flight               | Session log entries and `runner.session` and `runner.stopped` carry `maxJobsInFlight`; `runner.session` also carries `inFlight` and `childWaitMs`.                                                                 | 0352, 0289 |

Not affected: the lock and its generations, `scopesOverlap`, the stop request files, the heartbeat,
`childMayBeAlive` and `childIdentity`, `controllerContinues`, `suspendedRepos` (whole-queue
sessions do not overlap), `orch do --fast`, and `summarize`.

## Stop, resume, and status with two jobs in flight

- **`orch stop`** ends the one child, as today. Both entries stay in the session record, and both
  jobs are left as they are: the child's job is released by the controller, and the other holds no
  lease between steps. The session is unfinished. If a step is under way, it finishes first.
- **`orch stop next`** admits nothing more. Both tickets in flight run to their outcome, re-land
  included, one child at a time by the switching rule, and then the controller exits. Requested
  while one job waits for CI and nothing was admitted yet, it is today's behaviour.
- **`orch resume`** runs the orphan check on the one recorded child, then continues every entry
  from its job row, none counted as a new attempt. Jobs that need no child are stepped; the slot
  goes to the first entry in admission order that needs it. It continues both whatever the setting
  is now; a setting lowered to 1 only stops further admission.
- **`orch stop` on an interrupted session** runs the same orphan check, then releases the job of
  every entry and discards the session. Nothing is cancelled; `orch do <ticket>` or `orch start`
  continues each.
- **`orch status`** and `GET /api/runner` list every entry with its ticket, job, stage, status,
  and what it waits for (`agent`, `ci`, `merge`, `human`), and say which one has the child. The
  `next` sentence names both, for example: "Run ticket 0412 through the factory; read CI for
  ticket 0409 and merge it when it passes; then take the next ready ticket."
- **A run-wide stop** (`usage-limit`, `api-unreachable`, `orch-rebuilt`, `database-newer`, `bad-config`, `claude-signed-out`) leaves the
  session unfinished with both entries, and the rebuilt-controller hand-off resumes both.

### A crash with two jobs in flight

The controller is killed, or the machine goes down. The session record holds two entries and
perhaps a child. The job rows are the truth; the record only says which tickets to look at.

- `orch status` shows the session as interrupted, with both entries.
- `orch resume` refuses while the recorded child may still be running, as today, for the whole
  session. It never signals a PID read from a file.
- Killed while B's child runs: B's job keeps its lease until it expires or the resumed controller
  claims it under the same name. A's job is unheld. Resume continues both.
- Killed during a step of A (a claim held for a CI read or a merge): the lease expires or is
  taken by the resumed controller, as after a crash during a `ci` visit today.
- Killed between `mergeJob` reporting merged and the session write: resume finds the ticket done
  and records `done`. `mergeJob` is idempotent (`already_merged`), and nothing merges twice.
- Killed after an entry was saved and before its job was dispatched: resume dispatches it. Killed
  after dispatch and before the job id was saved: resume finds the ticket's unfinished job, as
  `begin` does today.
- An entry is never lost: it leaves the list only in the same write that adds its result.

## Go or no-go

Making the mode available means merging ticket 0289, after which a person may set 2 for a
repository. **Go** needs all of:

1. Tickets 0287, 0288, 0350, 0351, and 0352 are merged with their acceptance met. No part before
   0289 has a setting or admits a second ticket, so none makes the mode reachable.
2. In the verification of ticket 0289: the crash tests (`tests/crash-merge.test.ts`,
   `tests/crash-delivery.test.ts`) pass with the cases above for two entries, the scenario harness
   holds the invariants (never two children, never more than two entries, no ticket in flight
   selected again, no entry lost), and a test shows the launcher is never called while a child is
   alive.
3. Behaviour with the setting absent is unchanged, shown by the existing tests passing unchanged.

**The first use on a repository is a watched run**: `orch start` with the setting at 2, with a
person present, until at least one ticket was delivered while another was in flight, and
`orch stop`, `orch stop next`, and `orch resume` were each used once with two jobs in flight.
Afterwards the records must show: no two `runner.session` events of the session overlapping in
time, every merge `verified`, both jobs continued by `orch resume` after each stop.

**No-go**, at any time: two children alive at once, an unverified merge, a job or session that
needs a repair by hand, or an entry lost. The setting goes back to 1, a bug ticket is filed, and
the mode is not used again until it is fixed.

The default stays 1: decision
[2026-12-05-ci-overlap-stays-opt-in](decisions/2026-12-05-ci-overlap-stays-opt-in.md) (ticket
0291).

Why a second ticket was not admitted during a CI wait, and how long each wait lasted, are on the
slot's `sessions.jsonl` after the controller has exited: one `admission` line per CI visit
(`admitted`, `refusedBy`), `wait` start and end lines, and a `take` line per ticket (decision
[2026-12-04-controller-records-waits-and-admission](decisions/2026-12-04-controller-records-waits-and-admission.md)).

## What would justify a second Claude child later

Not designed here. Ticket 0291 answered it from recorded data on 2026-12-05: none of the five is
met yet, so no second child is built; the decision
[2026-12-05-ci-overlap-stays-opt-in](decisions/2026-12-05-ci-overlap-stays-opt-in.md) lists the
evidence that would reopen it. A second child would need all of:

- With CI overlap on, the child slot is the limit: ready tickets wait while the controller's time
  with no child is small (ticket 0351), and jobs wait for the slot (`childWaitMs`).
- Verification stays reliable under the load of two sessions. Today's failure-by-load figures and
  the verification-resource report (ticket 0283) decide whether an exclusive verification window
  would be needed first.
- Limit waits and model fallbacks per active hour leave room for a second session.
- The overlap record of ticket 0290 shows that work done at the same time rarely conflicts or
  repeats a stage.
- The scenario harness and crash tests cover two children before any code runs them.

**Reopened, 2026-12-10.** The person decided that N tickets of one repository in flight, each
with its own Claude child, is a goal to be built, judged against the same number of children over
separate repositories and not against serial work (decision
[2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md),
ticket 0453). The list above and the reopening conditions of the 2026-12-05 decision no longer
gate the design. The design is not on this page: it is
[parallel-children.md](parallel-children.md) (ticket 0458). Until its build lands,
there is one Claude child per controller, as this page describes.

## Tickets

Build order. Each part is safe to merge alone; only the last makes the mode reachable.

| step | ticket | purpose                                                                                                 | depends on                         | safe to merge alone because                                                                               |
| ---- | ------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1    | 0288   | The session record holds a list of jobs in flight; one entry; behaviour unchanged                       | 0286                               | A refactor: no setting, never a second entry, output identical for one job, old records still read.       |
| 2    | 0350   | The controller loop drives a job in steps; behaviour unchanged for one job                              | 0288                               | A refactor: the same operations, events, and bounds for one job; no setting.                              |
| 3    | 0352   | Two entries in one session: the child slot and switching rule; stop, resume, status, and crash recovery | 0350                               | Nothing admits a second ticket and no setting exists; two entries exist only in records that tests write. |
| 4    | 0287   | A base moved by orch's own merges does not use up the failure budget for base movement                  | 0286                               | A pure counting rule in `mergeDecision`; serial behaviour is unchanged when no other job merges.          |
| 4    | 0351   | `orch metrics`: controller time with no child, and the time a job waited for the child slot             | 0286                               | Read-only values from existing records; nothing is written.                                               |
| 5    | 0289   | The setting and the admission of a second ticket: the mode becomes reachable, opt-in                    | 0262, 0287, 0288, 0299, 0351, 0352 | Stop, resume, status, crash recovery, and the base budget are already in; the default is 1.               |
| 6    | 0290   | Admit independent work first, and record how much two jobs overlapped                                   | 0289                               | A preference among pickable tickets and a record; it refuses nothing.                                     |
| 7    | 0291   | Evaluate CI overlap on real work, and decide on a bounded two-builder mode and the default              | 0283, 0289, 0290                   | A report and a decision; no code.                                                                         |

Ticket 0289 was split at three seams: the step loop (0350), two entries in a session (0352), and
the metrics (0351). Tickets 0351 and 0352 were filed by an agent as features, so they are held as
questions until a person releases them (`orch ticket edit <id> --type feature`); 0289 waits on
both.

## What does not change

No gate is skipped or relaxed, and no flag is added that skips one. Evidence stays pinned to one
head. Merges stay serial through `mergeJob`, the only caller of `mergePr`. There is one controller
per repository, in the foreground, and one Claude child. Every wait and budget stays finite, and
the two this design adds are bounded: at most two jobs in flight, and at most one session of the
other job each time a job needs the child. Single-job operation stays supported and stays the
default.
