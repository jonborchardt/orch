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
  `needs-human` stage the job cannot leave by itself. The full list is the README's
  [What still needs a human](../README.md#what-still-needs-a-human).
- **Observed by:** `orch metrics`' unattended completion (`unattended.rate` in
  `src/ops/metrics.ts`, [metrics.md](metrics.md)): the share of finished controller-run jobs that
  went from creation to a verified merge with no human event on them (`job.resumed`, a dashboard
  action; [operations.md](operations.md#operational-evidence-and-metrics)).
- **Threshold:** to be set from the first baseline.
- **First reading (2026-11-28, not a threshold):** 142 controller-run jobs had merged without a
  person
  ([2026-11-28-fifth-fit-criterion-throughput](decisions/2026-11-28-fifth-fit-criterion-throughput.md)).
- **Baseline (2026-11-29):** `orch metrics --until 2026-11-29T22:30:00Z`, read on a read-only copy
  of the database and session logs, reports unattended completion **152 of 181** finished
  controller-run jobs (84.0%) over 251 finished jobs. Interventions by recorded source: 56 events,
  1 of 56 covered (with a `source`; the field is recorded from 2026-11-29).
- **Proposed threshold (proposed, not accepted):** at least 84% of finished controller-run jobs
  unattended, the baseline, over any later week.

### 2. Queue liveness

- **Intended outcome:** a problem with one ticket or one repository never stops other eligible
  work, and deferred work is taken again when its condition changes.
- **Observed by:** a metric, not yet computed: controller runs that ended, or sat idle, while an
  eligible ticket was ready. The behaviour that exists today is pinned by
  `tests/run-pass-over.test.ts`.
- **Threshold:** to be set from the first baseline.

### 3. Recovery

- **Intended outcome:** an interrupted controller, session, or machine loses nothing and duplicates
  nothing; continuing needs one command at most.
- **Observed by:** a documented guarantee (state lives in the database, artifacts, and Git, never in
  a conversation: [operations.md](operations.md)), and a metric, not yet computed: interruptions
  counted with what each one lost, duplicated, and needed to continue. Parts are pinned today by
  `tests/recovery.test.ts`.
- **Threshold:** 0 work lost, 0 work duplicated, and at most 1 command to continue after an
  interrupted controller, session, or machine. This is the user's stated outcome in ticket 0295.
- **Baseline (2026-11-29):** `orch metrics --until 2026-11-29T22:30:00Z`, read on a read-only copy
  of the database and session logs, reports **0** ends coded `interrupted` of 3 ends, over 5 runs
  (2 open, not covered) in 4 sessions; covered from the first session log entry,
  2026-11-29T17:51:18Z. What an interruption lost or duplicated is not computed.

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
- **Threshold:** to be set from the first baseline.

### 6. Useful throughput

- **Intended outcome:** verified tickets delivered per active factory hour, judged together with
  what it cost in integration, re-verification, discarded work, and interventions.
- **Observed by:** `orch metrics`' verified tickets per active factory hour (`perActiveHour` over
  `activeHours` in `src/ops/metrics.ts`), with those four costs counted beside it
  ([metrics.md](metrics.md#controller-sessions-delivered-tickets-and-costs)). Durations per job and
  stage are also reported by `orch job usage`
  ([operations.md](operations.md#operational-evidence-and-metrics)).
- **Threshold:** to be set from the first baseline.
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
- **Proposed threshold (proposed, not accepted):** at least 1.0 verified ticket per active hour,
  the baseline, with none of the costs above rising per delivered ticket.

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
