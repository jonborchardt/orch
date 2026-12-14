# When orch is finished

This is the agreed statement of when `orch` is finished enough to be the normal delivery system for
every repository. It was written before any instrumentation existed (ticket 0295), so that the
roadmap is aimed at outcomes and not at a list of tickets.

## How this document is used

- **The final review judges observed behaviour against these outcomes.** Each dimension below says
  what is observed. A merged roadmap ticket is not itself evidence of completion: a dimension is met
  when the observation meets its threshold on real work, not when the tickets written for it have
  landed.
- **A threshold is never invented.** Each one is exactly one of: an absolute that ticket 0295's own
  outcome states (the user's stated outcome, not a measurement); a first reading from recorded data,
  labelled as such with its source; or the literal "to be set from the first baseline". A first
  reading describes where `orch` was on its date. It is not a target.
- **A criterion's wording changes only with the user's decision, recorded in this document** under
  [Recorded changes](#recorded-changes). Setting a threshold from the first baseline is such a
  change.

## The eight dimensions

### 1. Unattended execution

- **Intended outcome:** ordinary tickets go from ready to merged with no person.
- **What "ordinary" excludes:** work that needs a person by design. That is accepting a
  verification policy a job proposed (or onboarding a repository that has none), merging a PR that
  changes `.github/workflows/`, and held questions: a decision only a person can make, which is a
  `needs-human` stage the job cannot leave by itself. The full list is
  [What still needs a human](operations.md#what-still-needs-a-human) in operations.md.
- **Observed by:** `orch metrics`' unattended completion (`unattended.rate` in
  `src/ops/metrics.ts`, [metrics.md](metrics.md)): the share of finished controller-run jobs that
  went from creation to a verified merge with no human event on them (`job.resumed`, a dashboard
  action; [operations.md](operations.md#operational-evidence-and-metrics)).
- **Added reading:** adjusted unattended completion (`unattended.adjusted`,
  [metrics.md](metrics.md#attribution-readings)): the same numerator over finished controller-run
  jobs less those whose incidents are all `inherently-human`. It is read beside the raw rate, never
  instead of it, and the threshold below stays on the raw rate.
- **Added reading:** the corrective outcome (`attribution.outcomes`,
  [metrics.md](metrics.md#corrective-outcome)): for each cause linked to a corrective ticket, its
  incidents in the jobs before and after the ticket's first merge, with a verdict (`stopped`,
  `reduced`, `persists`, or `too early` under ten after-fix jobs) and, for `stopped`, the causes
  that rose alongside it. Beside it, `attribution.unattendedTrend` gives the raw and adjusted
  incidents per class and the raw and adjusted unattended counts per finish week. Neither moves
  the threshold.
- **Threshold:** at least 84% of finished controller-run jobs unattended, on the raw rate, over any
  later week. Decided by the user on 2026-12-06 (ticket 0388), accepting the threshold proposed on
  2026-11-29 from the baseline below.
- **Aspirational target (not a threshold):** 90% of finished controller-run jobs unattended, stated
  by the user on 2026-12-06. No verdict is judged against it.
- **First reading (2026-11-28, not a threshold):** 142 controller-run jobs had merged without a
  person
  ([2026-11-28-fifth-fit-criterion-throughput](decisions/2026-11-28-fifth-fit-criterion-throughput.md)).
- **Baseline (2026-11-29):** `orch metrics --until 2026-11-29T22:30:00Z`, read on a read-only copy
  of the database and session logs, reports unattended completion **152 of 181** finished
  controller-run jobs (84.0%) over 251 finished jobs. Interventions by recorded source: 56 events,
  1 of 56 covered (with a `source`; the field is recorded from 2026-11-29).

### 2. Queue liveness

- **Intended outcome:** a problem with one ticket or one repository never stops other eligible
  work, and deferred work is taken again when its condition changes.
- **Observed by:** `orch metrics`' queue liveness (`liveness` in `src/ops/metrics.ts`,
  [metrics.md](metrics.md#queue-liveness)): controller runs that ended, or sat idle in an
  empty-queue wait, while an eligible ticket was ready, and the ready spans over 24 hours that
  nobody took. The behaviour that exists today is pinned by `tests/run-pass-over.test.ts`.
- **Threshold:** to be set from the first baseline.
- **First reading (2026-12-07, not a threshold):** `orch metrics --until 2026-12-07T21:59:00Z`,
  read on a read-only copy of the database and session logs; cut-off 2026-12-07T21:59:00Z;
  covered from 2026-12-05T16:14:14.725Z, the first `take` line (one slot, orch's; the other two
  slots have none).
  - Idle time and idle time with an eligible ticket: **unknown**, 0 of 0 queue waits. No `wait`
    line is recorded yet.
  - Runs that ended with an eligible ticket: **3**, of 6 covered of 23 run ends. All three are
    coded `orch-rebuilt` (2026-12-07T00:44:48Z with 2 eligible tickets, 05:27:11Z with 5,
    16:03:35Z with 6), and the recovery reading below shows each continued by a `resume` 2.8 to
    3.1 seconds later. The 17 ends not covered are before the first `take` line, or in a session
    whose first run ended before it.
  - Ready spans over 24 hours: **85**, median 77.1 hours, P90 220.1 hours. 32 are still ready at
    the cut-off, all in the second repository, where no controller has run since 2026-12-01T09:34:07Z
    (the longest, ticket 203, since 2026-11-27T08:59:21Z: 253.0 hours); 52 ended taken (47 orch,
    5 in the second repository); 1 ended blocked by a dependency.
  - The replay does not apply retake rules, rank order, a pending `orch stop next`, or
    repository problems ([metrics.md](metrics.md#limits-of-the-replay)).
- **Proposed threshold (proposed, not accepted):** over any window of at least 7 days in which at
  least one queue wait and one run end are covered: (a) no covered queue wait has more than 2
  minutes with an eligible ticket (`liveness.idle.waits[].eligibleMs` at most 120000; the wait
  re-reads the queue every 60 seconds); and (b) `liveness.ends.rows` is empty, not counting an
  end coded `stopped` (a person asked for it) or an end coded `orch-rebuilt` whose `recovery`
  row shows `continuedBy` set within 60 seconds. An end coded `finished` counts whatever its
  reason: `orch stop next` is recorded as `finished`, like an empty queue, and no code reads the
  reason, so the person who asked for that stop excuses its row by the reason recorded on it.
  Untaken spans carry no threshold: a ticket ready in a repository nobody started a controller
  for is a person's choice, and the list is there to be read. The first reading has no sample for
  (a) and three rows for (b), all `orch-rebuilt` and continued within 60 seconds.

### 3. Recovery

- **Intended outcome:** an interrupted controller, session, or machine loses nothing and duplicates
  nothing; continuing needs one command at most.
- **Observed by:** a documented guarantee (state lives in the database, artifacts, and Git, never in
  a conversation: [operations.md](operations.md)), and `orch metrics`' recovery (`recovery` in
  `src/ops/metrics.ts`, [metrics.md](metrics.md#recovery)): interruptions counted with what each
  one lost, duplicated, and needed to continue. Parts are pinned today by
  `tests/recovery.test.ts`.
- **Threshold:** 0 work lost, 0 work duplicated, and at most 1 command to continue after an
  interrupted controller, session, or machine. This is the user's stated outcome in ticket 0295.
- **Baseline (2026-11-29):** `orch metrics --until 2026-11-29T22:30:00Z`, read on a read-only copy
  of the database and session logs, reports **0** ends coded `interrupted` of 3 ends, over 5 runs
  (2 open, not covered) in 4 sessions; covered from the first session log entry,
  2026-11-29T17:51:18Z. What an interruption lost or duplicated is not computed.
- **First reading (2026-12-07, not a threshold):** `orch metrics --until 2026-12-07T21:59:00Z`,
  read on a read-only copy of the database and session logs; cut-off 2026-12-07T21:59:00Z;
  interruptions are covered from the first session log entry, 2026-11-29T17:51:18Z, and their
  affected jobs from the first `take` line, 2026-12-05T16:14:14.725Z.
  - Interruptions: **8** (`rebuild` 7, `stop` 1); no `kill`, `limit`, or `limit-wait`.
  - Lost work: **0** ms, known for 3 of 8. Duplicated jobs: **0**, known for 2 of 8. The other
    five have unknown affected jobs (their runs are before the first `take` line, or in a
    session whose first run ended before it); the third covered one, 2026-12-07T16:03:35Z, has
    unknown duplicates because its two jobs were unfinished at the cut-off.
  - Commands to continue: at most **1**. All 8 were continued by a `resume`: the 7 rebuilds
    after 1.9 to 3.1 seconds (the controller's own hand-off, counted as 1), the stop after 40.7
    seconds.
  - Lost work is an upper bound, and nothing recorded tells a machine interruption from a kill
    ([metrics.md](metrics.md#limits-of-the-recovery-reading)).

### 4. Merge assurance

- **Intended outcome:** every merge rests on evidence `orch` executed, pinned to the merged head,
  and its receipt states the assurance level that actually applied.
- **Observed by:** a documented guarantee (the merge rows of the
  [table below](#enforced-and-cooperative-guarantees)), `tests/job-merge.test.ts`, and
  `tests/receipt.test.ts`. The receipt names the assurance level that applied in one sentence
  (`ASSURANCE` in `src/ops/receipt.ts`: prevented, detected, or not recorded).
- **Threshold:** 100% of merges rest on `orch`-executed evidence pinned to the merged head, with a
  receipt stating the assurance level that applied. This is the user's stated outcome in ticket 0295.

### 5. Code quality

- **Intended outcome:** defects that escape are measured and attributed; bug fixes carry regression
  evidence where one can exist; test weakening is accounted for; quality does not fall as throughput
  rises.
- **Observed by:** `orch metrics`' corrective tickets per 100 merged jobs (confirmed, and
  confirmed or inferred, from recorded causes; by category, ticket type, and merge week;
  [metrics.md](metrics.md#corrective-tickets)) and the Agents section's reviewer escapes, read next
  to dimension 6. Regression evidence is a
  documented guarantee where a repository's policy sets `verification.regression`
  ([2026-11-25-bug-regression-evidence](decisions/2026-11-25-bug-regression-evidence.md),
  `tests/verify-regression-gate.test.ts`). Disabled and removed tests are labelled, not prevented
  (`scanDiff` in `src/core/sensitive.ts`, `tests/sensitive.test.ts`).
- **Threshold:** at most 3.0 corrective tickets per 100 merged jobs, counting confirmed or inferred
  causes. Decided by the user on 2026-12-06 (ticket 0388), from the first reading in the
  [review below](#5-code-quality-review): confirmed or inferred 7 of 236 (3.0),
  `orch metrics --until 2026-11-29T22:30:00Z`.

### 6. Useful throughput

- **Intended outcome:** verified tickets delivered per active factory hour, judged together with
  what it cost in integration, re-verification, discarded work, and interventions.
- **Observed by:** `orch metrics`' verified tickets per active factory hour (`perActiveHour` over
  `activeHours` in `src/ops/metrics.ts`), with those four costs counted beside it
  ([metrics.md](metrics.md#controller-sessions-delivered-tickets-and-costs)). Durations per job and
  stage are also reported by `orch job usage`
  ([operations.md](operations.md#operational-evidence-and-metrics)).
- **Threshold:** at least 0.5 verified tickets per active hour, the rate alone. Decided by the user
  on 2026-12-06 (ticket 0388); it is the user's decision, not a reading, and replaces the proposed
  1.0 below. The user records with it that this is a poor measure of useful throughput.
- **First reading (2026-11-28, not a threshold):** over 142 controller-run jobs that merged without
  a person, the median time from job creation to merge was 59 minutes and the 90th percentile 131
  minutes
  ([2026-11-28-fifth-fit-criterion-throughput](decisions/2026-11-28-fifth-fit-criterion-throughput.md)).
- **Baseline (2026-11-29):** `orch metrics --until 2026-11-29T22:30:00Z`, read on a read-only copy
  of the database and session logs, reports **1.02 verified tickets per active hour**: 6 of 195
  delivered tickets covered (merged since the first session log entry, 2026-11-29T17:51:18Z) over
  5.86 active hours of 3 closed runs (2 open runs not covered). Its costs over the 251 finished
  jobs: 197 base integrations (2.9 minutes, 197 of 197 timed); 185 re-verifications after a base
  move (17.1 hours, 185 of 186 merged integrations); 370 repeat visits (57.0 hours); 14 discarded
  jobs (11.4 hours, 38 of 38 visits timed); 85 of 583 verification runs failed and 40 flagged
  flaky; 56 intervention events (1 of 56 with a source). The rate covers about six hours of one
  day.
- **Proposed threshold (never accepted; replaced on 2026-12-06 by the threshold above):** at least
  1.0 verified ticket per active hour, the baseline, with none of the costs above rising per
  delivered ticket.

### 7. Autonomous management of discovered work

- **Intended outcome:** blockers and defects found during a job become tracked, correctly
  prioritised work without a person, and never an unbounded stream.
- **Observed by:** a metric, not yet computed: of the blockers and defects found during jobs, how
  many became tickets without a person, at what priority, and how many tickets one job created. A
  blocker that another ticket already tracks is a documented guarantee today
  ([2026-11-28-named-blocker-waits-on-a-ticket](decisions/2026-11-28-named-blocker-waits-on-a-ticket.md),
  `tests/job-wait.test.ts`); creating the ticket is not.
- **Threshold:** to be set from the first baseline.

### 8. Daily usability across repositories

- **Intended outcome:** an existing repository is onboarded with the documented steps, and a person
  can see what the factory did and why without reading logs.
- **Observed by:** a documented guarantee: the steps in
  [getting-started.md](getting-started.md) and the README's
  [Configure a repository](../README.md#configure-a-repository), followed as written on a
  repository that is not `orch`; and for what the factory did, the merge receipt, `orch status`, and
  the end-of-session report (`tests/receipt.test.ts`, `tests/run-report.test.ts`).
- **Threshold:** to be set from the first baseline.

## Enforced and cooperative guarantees

This is the one list of what code enforces and what rests on agent behaviour. **Enforced** means a
command refuses, or the database rejects, the wrong thing. **Cooperative** means it is stated in
prose for an agent to follow and at most made visible afterwards; nothing prevents it.
[Decision 040](decisions/040-what-stays-cooperative.md) is the origin of the cooperative rows.

| guarantee                                                                                                                       | enforced or cooperative | source                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Only a legal stage transition happens                                                                                           | enforced                | `transition` in `src/core/workflow.ts`; `tests/workflow.test.ts`                                                                                                                                                   |
| A stage completes only with its validated, registered artifact                                                                  | enforced                | `checkArtifact` in `src/core/artifact-rules.ts`; `addArtifact` and `transitionGuarded` in `src/ops/gates.ts`                                                                                                       |
| One owner per job; a stale or foreign token is refused                                                                          | enforced                | `assertOwner` in `src/core/ownership.ts`; `authorize` in `src/storage/jobs.ts`                                                                                                                                     |
| One unfinished job per ticket                                                                                                   | enforced                | `createJob` in `src/storage/jobs.ts`; the unique index `jobs_active_ticket_idx` in `src/storage/schema.ts`                                                                                                         |
| Checks are run by `orch`, from the policy at the merge base, and their validity is recomputed at every gate                     | enforced                | `verifyJob`, `effectivePolicy`, and `verificationStatus` in `src/ops/verify.ts`; `runInvalidReason` in `src/core/verification.ts`                                                                                  |
| A policy a job proposed runs only after a person accepts it                                                                     | enforced                | `authorizePolicy` in `src/storage/verification.ts`                                                                                                                                                                 |
| A bug fix has a test that fails on the base and passes at HEAD, where the policy sets `verification.regression`                 | enforced                | `regressionReason` in `src/core/verification.ts`; `tests/verify-regression-gate.test.ts`                                                                                                                           |
| Every required reviewer reported, all against the same commit                                                                   | enforced                | `REQUIRED_REVIEWERS` and `verifyReviewers` in `src/core/workflow.ts`                                                                                                                                               |
| A review round cannot complete with a reviewer's committed or outstanding change                                                | enforced                | `recordVerdict` and `transitionGuarded` in `src/ops/gates.ts`; `requireClean` in `src/ops/tree.ts`; `tests/audit.test.ts` ([decision](decisions/2026-11-16-reviewer-read-only-is-enforced-at-round-completion.md)) |
| The base is integrated as a recorded merge, reconciled on the next call                                                         | enforced                | `integrateBase` in `src/ops/worktree.ts`                                                                                                                                                                           |
| A merge happens only at the head CI passed, containing the base's tip, where the user opted in                                  | enforced                | `mergeDecision` in `src/core/workflow.ts`; `mergeJob` and `mergeAuthorized` in `src/ops/merge.ts`; `tests/job-merge.test.ts`                                                                                       |
| A merge counts, and closes the ticket, only once GitHub confirms it (one orch made, or one a person made that Refresh PR found) | enforced                | `recordMerge` in `src/storage/jobs.ts`; `refreshDecision` in `src/core/workflow.ts`; `tests/refresh-merged.test.ts`                                                                                                |
| A PR that changes `.github/workflows/` is merged only by a person                                                               | enforced                | `touchesWorkflows` and `mergeDecision` in `src/core/workflow.ts`                                                                                                                                                   |
| One controller per repository                                                                                                   | enforced                | `acquireRunnerLock` in `src/ops/runner-state.ts`; `scopesOverlap` in `src/ops/repo.ts`                                                                                                                             |
| A review consolidation or PR body must name every sensitive change in the diff                                                  | enforced                | `requireSensitiveSection` in `src/ops/gates.ts`; `tests/sensitive.test.ts`                                                                                                                                         |
| A sensitive change is not made                                                                                                  | cooperative             | [042](decisions/042-sensitive-paths-are-labelled-not-blocked.md): the change is labelled for review, never blocked                                                                                                 |
| No process writes outside its job's worktree or into the database file                                                          | cooperative             | [040](decisions/040-what-stays-cooperative.md): such a write is not counted as progress, but it is not prevented                                                                                                   |
| Subagents stay inside the worktree                                                                                              | cooperative             | [040](decisions/040-what-stays-cooperative.md); visible afterwards: the plan reports dirty files in the initiating checkout (`tests/audit.test.ts`)                                                                |
| Reviewers read the logs they are given and rerun tests rather than trusting `build.md`                                          | cooperative             | [040](decisions/040-what-stays-cooperative.md)                                                                                                                                                                     |
| Builders do not weaken tests                                                                                                    | cooperative             | [040](decisions/040-what-stays-cooperative.md); visible afterwards: the sensitive-path label ([042](decisions/042-sensitive-paths-are-labelled-not-blocked.md))                                                    |
| `orch doctor` is run, so stale managed agent copies are noticed                                                                 | cooperative             | [040](decisions/040-what-stays-cooperative.md)                                                                                                                                                                     |
| The coordinator runs `check-readonly` and `fail` when it trips                                                                  | cooperative             | [040](decisions/040-what-stays-cooperative.md); `checkReadonly` in `src/ops/factory.ts` (diagnostic)                                                                                                               |
| A session records itself on its job                                                                                             | cooperative             | [2026-11-20-session-tab-reads-transcripts](decisions/2026-11-20-session-tab-reads-transcripts.md): the `/factory` skill records it                                                                                 |
| A session edits only a checkout no other live session holds                                                                     | cooperative             | [060](decisions/060-checkout-ownership-is-a-per-checkout-lease.md): the hook refuses Edit and Write; Bash writes and any process that does not ask are not stopped                                                 |

## Completion review (2026-12-06)

Ticket 0296. This section judges observed behaviour against the eight dimensions above.

- **Period:** from `2026-11-29T22:30:00Z` (the `--until` of every baseline above, so no job is
  counted twice) to **T = `2026-12-06T15:58:00Z`**, about seven days, short.
- **Verdict rule:** `met` only when every absolute part of the intended outcome holds and every
  threshold-dependent part has an accepted threshold that holds; `not met` when an absolute or an
  accepted threshold fails; otherwise `not yet observable`. A proposed threshold is printed next to
  the value, never used as the verdict. A merged ticket is never evidence.
- **Commands** (read-only, no `--repo`, matching the baselines; `P` is
  `--since 2026-11-29T22:30:00Z --until 2026-12-06T15:58:00Z`):
  - `orch metrics P --json` and `orch metrics P` (dimensions 1, 2, 3, 5, 6).
  - `orch metrics --until 2026-11-29T22:30:00Z --json` → `correctives` (dimension 5's first
    reading).
  - Per-run end reasons, which `sessions.rows` does not carry:
    `orch metrics --since <a> --until <b>` over a window holding exactly one run's end (the windows are
    listed under dimension 2).
  - Delivered set **D**: `orch ticket list --status done --json --limit 2000`, kept where
    `updatedAt >= 2026-11-29T22:30:00Z` (93), each confirmed by a `pr.merged` event with `ok` inside
    the period in `orch job events <job> --json --limit 5000` for each of `orch ticket jobs <id>`.
    D has **89** tickets (70 orch, 19 in the second repository; 46 feature, 22 chore, 21 bug); the 4
    removed are three questions completed without a job (0254, 0294, 0373) and 0371, whose only job
    was cancelled. D equals `delivered.tickets` (89).
  - For each ticket in D: `orch ticket show <id> --json` → `receipt.markdown`, and
    `orch job show <job> --json` → `receiptFailed` (dimension 4); the `verification.regression`
    events in its job's events (dimension 5; `orch verify show` answers "job has no worktree" for a
    finished job).
  - `orch ticket list --origin agent --json --limit 2000` and `--origin orch`, kept where
    `createdAt` is in the period, with `orch ticket jobs <id>` and `orch ticket history <id> --json`
    (dimension 7).
  - `orch ticket list --json --limit 5000`, first `createdAt` per `repo` (dimension 8).
  - `orch ticket ready --json --limit 2000` and `orch ticket blocked --json --limit 2000`
    (dimension 2).
- **Result:** after the [re-judgement of 2026-12-06](#re-judgement-2026-12-06), 3 `met` (dimensions
  1, 4, 6), 1 `not met` (dimension 5), 4 `not yet observable` (dimensions 2, 3, 7, 8). The first
  judgement, before any threshold was accepted, was 1 `met` (dimension 4), 0 `not met`, 7
  `not yet observable`, with no ticket filed at that time; the verdicts below are that first
  judgement and stay as written.

### 1. Unattended execution (review)

Verdict: not yet observable

- Unattended completion (`unattended`): **77 of 90** finished controller-run jobs (85.6%). Baseline
  152 of 181 (84.0%); proposed threshold at least 84% (proposed, not accepted). Jobs: 90 finished
  (89 completed, 1 cancelled), all controller-run.
- Causes on the 13 attended jobs (`unattended.interventions`, jobs per cause, a job can carry
  several): `needs-human` 6, `runner-stopped:needs-human` 6, `resume` 5,
  `runner-stopped:ticket-open` 3, `runner-stopped:waiting-on-ticket` 3,
  `runner-stopped:orch-rebuilt` 2, `cancel` 1, `not-merged-by-controller` 1, `policy-acceptance` 1.
- Interventions by source (`interventions`): 7 events, 7 of 7 with a source; dashboard 6, cli 1;
  6 of the 7 carry a choice: resume 4, accept-policy 2.
- No absolute part fails. What would have to happen: a threshold for this dimension is decided.

### 2. Queue liveness (review)

Verdict: not yet observable

- Controller sessions (`sessions`): 13 sessions, 17 runs (1 open: the controller running at T,
  started 2026-12-06T15:52:25Z), 16 ends. By code: finished 12, orch-rebuilt 3, stopped 1.
- Every end and its reason (window `--since`/`--until` that isolates it):
  - Empty queue, all in sessions scoped to orch, 6: 2026-11-30T23:49:45Z "no ready ticket is left
    that can be started (14 passed over)" (`2026-11-30T23:30:00Z`–`23:55:00Z`);
    2026-12-04T12:51:04Z "no ready ticket is left" (`12:40:00Z`–`13:00:00Z`); 2026-12-05T03:11:09Z
    "... (1 passed over)" (`03:00:00Z`–`03:20:00Z`); 2026-12-05T03:42:16Z, 2026-12-06T12:09:19Z,
    and 2026-12-06T15:49:29Z "no ready ticket is left" (`03:41:00Z`–`03:45:00Z`,
    `12:00:00Z`–`12:15:00Z`, `15:45:00Z`–`15:50:00Z`).
  - A person's request, 7: "stopped after the current ticket (orch stop next)" at
    2026-12-01T01:27:26Z and 2026-12-01T09:34:07Z (second repository), 2026-12-01T15:27:59Z,
    2026-12-04T01:46:29Z, and 2026-12-06T03:40:58Z (orch), 2026-12-04T03:25:15Z (every repository);
    "stopped on request" at 2026-12-04T02:35:29Z (every repository; window `2026-12-04T02:30:00Z`–
    `03:30:00Z` holds both of that session's ends).
  - A rebuild of orch, 3: 2026-12-01T00:33:40Z, 2026-12-05T16:14:12Z, 2026-12-06T01:54:55Z; each
    session continued in a new run 2 to 3 seconds later.
- No end was caused by one ticket or one repository. Tickets given up (`runner.stopped` events on
  the 90 finished jobs, 15 events on 13 jobs), each passed over while the session went on:
  - needs-human 6: job-94fc6817 (0270, policy acceptance), job-31b23366 (0334, approver),
    job-ec57e77b (0349) and job-805a5415 (0375, max review rounds), job-7dbd59f9 (0292, no CI
    checks reported), job-ce1c2f83 (0371, a watched manual exercise; cancelled by a person).
  - waiting-on-ticket 4 events on 3 jobs of the second repository: job-9bd40207 (0319, on 0313),
    job-1cb4a55b (0331, on 0333, then 0334 and 0335), job-74bd7cf1 (0335, on 0334 and 0336).
  - ticket-open 3 (merged, a box left unchecked): job-d1c8cd5f (0253), job-74550136 (0358),
    job-6d52099d (0364).
  - orch-rebuilt 2: the rebuild ends above, not caused by a ticket.
- At 2026-12-06T16:11:00Z, shortly after T (the queue when read, not at T): 0 orch tickets ready;
  32 tickets of the second repository ready and 5 blocked (3 on open dependencies, 2 questions). No
  controller of the second repository has run since its session ended on a person's `orch stop next` at
  2026-12-01T09:34:07Z.
- Not observable: whether a controller sat idle while an eligible ticket was ready (no command
  computes it; the session log's `wait` and `take` lines are read by none), and the history of
  tickets that sat untaken. The threshold is "to be set from the first baseline". What would have
  to happen: a command reports controller runs that ended or sat idle while an eligible ticket was
  ready, and the user sets a threshold from its first reading.

### 3. Recovery (review)

Verdict: not yet observable

- Ends coded `interrupted`: **0** of 16 (baseline 0 of 3). No `job.interrupted` event on any of
  the 90 finished jobs.
- Interruptions and what continued them (17 runs minus 13 sessions = 4 continuations):
  - `stopped` at 2026-12-04T02:35:29Z (SIGTERM to job-7dbd59f9's child in review); the same
    session continued 40 seconds later (one `orch resume`), took the job again, and it merged at
    2026-12-04T03:25:02Z as the ticket's only job.
  - `orch-rebuilt` ×3 (above): each continued by the controller's own hand-off with no command;
    the jobs in flight (job-33281dce, job-805a5415) each merged as their ticket's only job.
- Duplicated work: **0**. Every ticket in D has exactly one job (89 of 89).
- No resume needed more than one command.
- Not observable: work lost (no command measures it), waits for a usage limit (session-log `wait`
  lines only), and any machine interruption (none recorded). What would have to happen: a command
  counts each interruption with what it lost; with the absolute threshold already stated (0 lost,
  0 duplicated, at most 1 command), the dimension can then be judged.

### 4. Merge assurance (review)

Verdict: met

- Merges in D: **89 of 89** receipts read `verified: yes` (the merged head is the head `orch`
  verified), and 89 of 89 state an assurance sentence. `receiptFailed`: 0 of 89.
- Assurance level: prevented 27 (21 orch, 6 in the second repository), detected 40 (orch), not recorded 22
  (9 orch, 13 in the second repository).
- Every `prevented` and `detected` receipt reads `Trees match: yes` (67 of 67). The 22 not
  recorded read `Trees match: unknown` and "Assurance not recorded: this merge was recorded before
  orch compared trees"; all 22 merged between 2026-11-29T22:46:59Z and 2026-12-01T00:33:36Z, and
  every merge from 2026-12-01T01:27:21Z on compared trees. None reads `Trees match: no` or
  `verified: no`, so none needed reconciling.
- Judgement on the 22: the criterion names three levels a receipt states, "prevented, detected, or
  not recorded" (`ASSURANCE` in `src/ops/receipt.ts`). Before 2026-12-01T01:27Z `orch` compared no
  trees, so "not recorded" is the level that actually applied to those merges, and each receipt
  states it. The pinning part is shown by `verified: yes` (the merged head is the head `orch`
  verified), which all 89 read; `Trees match` is a separate, later check of the merged tree, not
  the pin. So the absolute threshold (100% of merges pinned to the merged head, with a receipt
  stating the level that applied) holds.

### 5. Code quality (review)

Verdict: not yet observable

- Corrective tickets per 100 merged jobs (`correctives`), period: confirmed **0 of 89** (0.0),
  confirmed or inferred **5 of 89** (5.6). First reading, not a threshold
  (`--until 2026-11-29T22:30:00Z`): confirmed 0 of 236 (0.0), confirmed or inferred 7 of 236 (3.0).
- Regression evidence for the 21 bug fixes in D (12 orch: 0306 before 0270, at
  2026-11-30T21:43:21Z, and 11 after it; 9 in the second repository): orch's policy sets
  `verification.regression` from 0270's merge (2026-11-30T22:08:17Z). Every orch bug fix merged
  after it has a `passed` regression run: **11 of 11** (0305, 0315, 0316, 0355, 0361, 0364, 0365,
  0366, 0370, 0377, 0381).
- The 9 bug fixes of the second repository (0307, 0311, 0313, 0320, 0331, 0333, 0334, 0335, 0336) have no
  regression event, and no job of the second repository in D has one. No command shows whether
  the second repository's policy sets `verification.regression`; that it does not is only inferred from
  the absence of events. These 9 are left unjudged for the regression gate.
- Test coverage changes named by the receipts (others read "None."): 0264 (test definitions
  removed, folded into `it.each` over both session kinds), 0278 (`it.skip` strings in test
  fixtures, no test skipped), 0316 (a case removed for a retired invariant), 0270 ("Unknown", its
  merge base was not available).
- What would have to happen: the user sets a threshold for the corrective rate from a first
  baseline (none is set), so the period's rate can be judged against the first reading.

**Note (2026-12-06, ticket 0387): recommended statuses for the inferred causes.** The 5 of 89 (5.6)
counts five corrective tickets (0361, 0365, 0366, 0370, 0377) with **7 pairs** (correcting ticket,
corrected job) on jobs merged in the period: 0377 has three, and a ticket counts once
([metrics.md](metrics.md#corrective-tickets)). Pairs on jobs merged before the period are outside the
count and are not judged here.

The statuses and categories below are recommendations: this ticket changed no cause, every pair is
still `inferred`, and `orch ticket cause set` records a status, never a category. Each `file:line`
refers to the tree at the fix's first parent, which blame read. For a `rejected` row the category
describes the defect the correcting ticket fixed.

| Correcting ticket (fix) | Corrected job (ticket, PR) | Recommended status | Category             | Evidence                                                                                                                                                                                                                                                    |
| ----------------------- | -------------------------- | ------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0361 (`a6a8a60`, #293)  | job-53f8c76f (0269, #274)  | `confirmed`        | `presentation`       | 0269 wrote the "Interventions by cause" row as one comma-joined string (`web/src/Runs.tsx:232-239`), the rendering 0361 reports as the bug and replaces.                                                                                                    |
| 0365 (`9d0ec92`, #292)  | job-16793858 (0355, #281)  | `rejected`         | `controller-outcome` | The blamed lines are the prose list of escalation choice kinds (`docs/workflow.md:239-240`, `skills/factory/SKILL.md:196`), which 0355 had last extended; the defect (a cancelled job reopens its ticket) was reproduced on 2026-11-29, before 0355 merged. |
| 0366 (`33bf2b2`, #294)  | job-16793858 (0355, #281)  | `rejected`         | `other`              | The blamed lines list reconciliation outcomes (`src/ops/github.ts:318`, `src/ops/github.ts:351`, `src/server/types.ts:94`), where 0355 had appended `dropped`; the defect (`ci` authority with no required checks) predates 0355, per 0366's ticket.        |
| 0370 (`6df4b25`, #296)  | job-450a89ce (0277, #269)  | `rejected`         | `presentation`       | 0277 only reworded the merge-queue sentence of the readiness paragraph (`README.md:212-214`, `src/cli/init.ts:38`), which 0370 kept; the defect (the name heuristic for "policy runs tests") came with ticket 0157 (`dbe2643`, before the period).          |
| 0377 (`712286f`, #303)  | job-3ef76367 (0276, #241)  | `confirmed`        | `other`              | 0276 added the receipt write after a recorded merge with its result ignored, the empty note on a repeat call (`src/ops/merge.ts:471`), and the prose "best effort; a failure changes nothing" (`docs/workflow.md:1114`): the silent failure 0377 fixes.     |
| 0377 (`712286f`, #303)  | job-6f325699 (0357, #282)  | `rejected`         | `other`              | The blamed lines (`src/ops/merge.ts:515`, `src/ops/merge.ts:518`) are 0276's, moved unchanged by 0357 into `recordConfirmed`; thinner than the other rejections, since 0357 also routed Refresh PR through the same ignored write.                          |
| 0377 (`712286f`, #303)  | job-6d52099d (0364, #291)  | `confirmed`        | `incomplete-fix`     | 0364 made `writeReceipt` refuse a drifted `pr.md` (`src/ops/github.ts:966-973`) and documented that skip as silent (`docs/workflow.md:446`, the blamed line); 0377's ticket names job-6d52099d as leaving the gap.                                          |

What each outcome gives (a ticket leaves the count only when every in-period pair is rejected):

- **No recommendation accepted:** 5 of 89 (5.6), more than the accepted 3.0. The re-judgement's
  `not met` would read the same.
- **Every recommendation accepted:** 0365, 0366, and 0370 leave the count (their one in-period pair
  is rejected); 0361 and 0377 stay (0377 keeps two confirmed pairs). 2 of 89 (2.2), at most the
  accepted 3.0, and a count of confirmed causes alone would also read 2 of 89 (2.2). The corrective
  rate would then hold its threshold.

A person records them, one command per pair (the job ran none of these):

```sh
orch ticket cause set 0361 job-53f8c76f --status confirmed
orch ticket cause set 0365 job-16793858 --status rejected
orch ticket cause set 0366 job-16793858 --status rejected
orch ticket cause set 0370 job-450a89ce --status rejected
orch ticket cause set 0377 job-3ef76367 --status confirmed
orch ticket cause set 0377 job-6f325699 --status rejected
orch ticket cause set 0377 job-6d52099d --status confirmed
```

### 6. Useful throughput (review)

Verdict: not yet observable

- Verified tickets per active hour (`delivered`): **0.59**, 89 of 89 delivered tickets covered,
  over 151.73 active hours of 16 closed runs. Baseline 1.02 (6 tickets over 5.86 hours); proposed
  threshold at least 1.0 (proposed, not accepted).
- Costs (`costs`), period, and per delivered ticket next to the baseline's per delivered ticket
  (baseline counts over its 195 delivered tickets):
  - base integrations 88, 1.2 minutes: 0.99 per ticket (baseline 197, 1.01);
  - re-verifications after a base move 85, 6.3 hours: 0.96 (baseline 185, 0.95);
  - repeat visits 171, 51.9 hours: 1.92 (baseline 370, 1.90);
  - discarded jobs 1, 6.2 seconds: 0.01 (baseline 14, 0.07).
- What would have to happen: a throughput threshold is decided; the measured rate is below the
  proposed 1.0.

### 7. Autonomous management of discovered work (review)

Verdict: not yet observable

- Filed by an agent in the period (`--origin agent`): **5**, from 3 jobs: job-03e220e8 (builder)
  0350, 0351, 0352; job-9da407a6 (approver) 0359; job-ad75adcf (ux) 0381. At most 3 from one job.
  Priority P2 ×3, P3 ×2.
- Ran: 5 of 5 (each has one job, each is done). Held as a question: 2 (0351, 0352); both were
  later retyped by a non-controller actor at 2026-12-03T07:17Z (to feature and chore) and run.
  Duplicate or dropped: 0.
- Filed by orch (`--origin orch`): 1, 0373, a question split from 0371 by a person's disposition,
  completed without a job.
- Not recorded: refused duplicate filings (they write nothing), and blockers or defects found
  during a job that never became a ticket. What would have to happen: a command reports how many
  found blockers and defects became tickets without a person, and the user sets a threshold from
  its first reading.

### 8. Daily usability across repositories (review)

Verdict: not yet observable

- Repositories by first ticket: orch 2026-11-15, the second repository 2026-11-27T06:54:21Z. No
  repository was first worked in the period, and no account of following getting-started.md was
  recorded.
- What would have to happen: a person onboards a repository that is not orch using only
  getting-started.md and records what went wrong; the user sets a threshold from that.

### Re-judgement (2026-12-06)

Ticket 0388. On 2026-12-06, after the verdicts above were written, the user set thresholds for
dimensions 1, 5, and 6 (see [Recorded changes](#recorded-changes)). This re-judges those verdicts
under the same verdict rule, over the same period (`2026-11-29T22:30:00Z` to
`2026-12-06T15:58:00Z`) and with the same values: nothing was measured again. The verdicts above
are the first judgement and stay as written.

- **1. Unattended execution:** `met`. 77 of 90 (85.6%) is at least the accepted 84%. The 90%
  aspirational target is not a threshold and is not judged.
- **5. Code quality:** `not met`. Confirmed or inferred 5 of 89 (5.6) is more than the accepted 3.0
  per 100 merged jobs. Ticket 0387 tracks it. The other parts of the dimension (regression
  evidence, the 9 unjudged bug fixes of the second repository) are not re-judged here and do not change the
  verdict.
- **6. Useful throughput:** `met`. 0.59 verified tickets per active hour is at least the accepted
  0.5.
- **2, 3, 4, 7, 8:** unchanged. 2 (queue liveness) and 3 (recovery) are `not yet observable` and
  wait for ticket 0386: 2 for its measure and threshold, 3 for the measure of what an interruption
  lost (its absolute threshold stands). 4 (merge assurance) is `met`. 7 (autonomous management of
  discovered work) is `not yet observable`. 8 (daily usability across repositories) is
  `not yet observable`; the user will onboard a repository personally.

## Recorded changes

- 2026-11-28: first version, from ticket 0295. No criterion has been reworded and no threshold has
  been set from a baseline.
- 2026-11-29: ticket 0298 added baseline lines from `orch metrics` to dimensions 1, 3, and 6, and
  proposed thresholds for dimensions 1 and 6. The thresholds are proposed, not accepted: no
  criterion has been reworded, and each dimension's threshold line still stands until the user
  decides.
- 2026-12-05: ticket 0367 corrected the "Observed by" lines of dimensions 1, 4, and 6 to match the
  code: `orch metrics` computes the unattended rate and verified tickets per active hour, and the
  receipt names its assurance level. No criterion was reworded and no threshold changed.
- 2026-12-06: ticket 0296 added the Completion review section above: one verdict per dimension
  for 2026-11-29T22:30:00Z to 2026-12-06T15:58:00Z. No criterion was reworded and no threshold was
  set or accepted.
- 2026-12-06: ticket 0388 recorded the user's six decisions of that day. (1) Unattended execution:
  the proposed threshold is accepted, at least 84% of finished controller-run jobs; 90% is the
  user's aspirational target, stated separately and not a threshold. (2) Code quality: at most 3.0
  corrective tickets per 100 merged jobs, counting confirmed or inferred causes. (3) Useful
  throughput: at least 0.5 verified tickets per active hour, replacing the proposed 1.0; the user
  records that this is a poor measure of useful throughput. (4) Queue liveness and recovery
  (dimensions 2 and 3) wait for the measures in ticket 0386. (5) Daily usability (dimension 8): the
  user will onboard a repository personally. (6) Merge assurance (dimension 4): unchanged. The
  thresholds of dimensions 1, 5, and 6 changed; no other threshold changed. No criterion was
  reworded.
- 2026-12-06: ticket 0387 added a note to dimension 5's review recommending a status for each of the
  7 inferred causes; no cause status, verdict, criterion, or threshold changed.
- 2026-12-07: ticket 0386 made `orch metrics` compute queue liveness and recovery cost, corrected
  the "Observed by" lines of dimensions 2 and 3 to name them, added a first reading (cut-off
  2026-12-07T21:59:00Z) to each, and proposed a threshold for dimension 2. The threshold is
  proposed, not accepted: dimension 2's threshold line still reads "to be set from the first
  baseline" until the user decides, dimension 3's absolute threshold is unchanged, and no
  criterion was reworded and no verdict re-judged.
