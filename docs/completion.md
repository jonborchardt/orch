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

It applies the feature test of
[2026-11-24-positioning-and-non-goals](decisions/2026-11-24-positioning-and-non-goals.md) and its
fifth criterion
([2026-11-28-fifth-fit-criterion-throughput](decisions/2026-11-28-fifth-fit-criterion-throughput.md))
to the whole product.

## The eight dimensions

### 1. Unattended execution

- **Intended outcome:** ordinary tickets go from ready to merged with no person.
- **What "ordinary" excludes:** work that needs a person by design. That is accepting a
  verification policy a job proposed (or onboarding a repository that has none), merging a PR that
  changes `.github/workflows/`, and held questions: a decision only a person can make, which is a
  `needs-human` stage the job cannot leave by itself. The full list is the README's
  [What still needs a human](../README.md#what-still-needs-a-human).
- **Observed by:** a metric, not yet computed: the share of ordinary tickets whose job went from
  creation to a verified merge with no human event on it (`job.resumed`, a dashboard action). The
  events are already recorded
  ([operations.md](operations.md#operational-evidence-and-metrics)).
- **Threshold:** to be set from the first baseline.
- **First reading (2026-11-28, not a threshold):** 142 controller-run jobs had merged without a
  person
  ([2026-11-28-fifth-fit-criterion-throughput](decisions/2026-11-28-fifth-fit-criterion-throughput.md)).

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
  interrupted controller, session, or machine. This is the user's stated outcome in ticket 0295, not
  a measurement.

### 4. Merge assurance

- **Intended outcome:** every merge rests on evidence `orch` executed, pinned to the merged head,
  and its receipt states the assurance level that actually applied.
- **Observed by:** a documented guarantee (the merge rows of the
  [table below](#enforced-and-cooperative-guarantees)), `tests/job-merge.test.ts`, and
  `tests/receipt.test.ts`. The receipt does not yet name an assurance level, so that half of the
  outcome is not met.
- **Threshold:** 100% of merges rest on `orch`-executed evidence pinned to the merged head, with a
  receipt stating the assurance level that applied. This is the user's stated outcome in ticket
  0295, not a measurement.

### 5. Code quality

- **Intended outcome:** defects that escape are measured and attributed; bug fixes carry regression
  evidence where one can exist; test weakening is accounted for; quality does not fall as throughput
  rises.
- **Observed by:** a metric, not yet computed: escaped defects (a bug ticket traced to the merged
  job that introduced it) per merged ticket, read next to dimension 6. Regression evidence is a
  documented guarantee where a repository's policy sets `verification.regression`
  ([2026-11-25-bug-regression-evidence](decisions/2026-11-25-bug-regression-evidence.md),
  `tests/verify-regression-gate.test.ts`). Disabled and removed tests are labelled, not prevented
  (`scanDiff` in `src/core/sensitive.ts`, `tests/sensitive.test.ts`).
- **Threshold:** to be set from the first baseline.

### 6. Useful throughput

- **Intended outcome:** verified tickets delivered per active factory hour, judged together with
  what it cost in integration, re-verification, discarded work, and interventions.
- **Observed by:** a metric, not yet computed: verified tickets per active factory hour, with those
  four costs counted beside it. Durations per job and stage are recorded and reported by
  `orch job usage` ([operations.md](operations.md#operational-evidence-and-metrics)); active factory
  hours are not.
- **Threshold:** to be set from the first baseline.
- **First reading (2026-11-28, not a threshold):** over 142 controller-run jobs that merged without
  a person, the median time from job creation to merge was 59 minutes and the 90th percentile 131
  minutes
  ([2026-11-28-fifth-fit-criterion-throughput](decisions/2026-11-28-fifth-fit-criterion-throughput.md));
  a job spent a median of 9.5 minutes in the `ci` stage, and CI was 17% of all stage time
  ([2026-11-28-parallel-tickets-within-a-repository-reopened](decisions/2026-11-28-parallel-tickets-within-a-repository-reopened.md)).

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
[Decision 040](decisions/040-what-stays-cooperative.md) is the origin of the cooperative rows: the
CLI cannot stop a process from writing into any directory or the database file, it can only decline
to treat such writes as progress.

| guarantee                                                                                                                                          | enforced or cooperative | source                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Only a legal stage transition happens                                                                                                              | enforced                | `transition` in `src/core/workflow.ts`; `tests/workflow.test.ts`                                                                                                                                                   |
| A stage completes only with its validated, registered artifact                                                                                     | enforced                | `checkArtifact` in `src/core/artifact-rules.ts`; `addArtifact` and `transitionGuarded` in `src/ops/gates.ts`                                                                                                       |
| One owner per job; a stale or foreign token is refused                                                                                             | enforced                | `assertOwner` in `src/core/ownership.ts`; `authorize` in `src/storage/jobs.ts`                                                                                                                                     |
| One unfinished job per ticket                                                                                                                      | enforced                | `createJob` in `src/storage/jobs.ts`; the unique index `jobs_active_ticket_idx` in `src/storage/schema.ts`                                                                                                         |
| Checks are run by `orch`, from the policy at the merge base, and their validity is recomputed at every gate                                        | enforced                | `verifyJob`, `effectivePolicy`, and `verificationStatus` in `src/ops/verify.ts`; `runInvalidReason` in `src/core/verification.ts`                                                                                  |
| A policy a job proposed runs only after a person accepts it                                                                                        | enforced                | `authorizePolicy` in `src/storage/verification.ts`                                                                                                                                                                 |
| A bug fix has a test that fails on the base and passes at HEAD, where the policy sets `verification.regression`                                    | enforced                | `regressionReason` in `src/core/verification.ts`; `tests/verify-regression-gate.test.ts`                                                                                                                           |
| Every required reviewer reported, all against the same commit                                                                                      | enforced                | `REQUIRED_REVIEWERS` and `verifyReviewers` in `src/core/workflow.ts`                                                                                                                                               |
| A review round cannot complete with a reviewer's committed or outstanding change                                                                   | enforced                | `recordVerdict` and `transitionGuarded` in `src/ops/gates.ts`; `requireClean` in `src/ops/tree.ts`; `tests/audit.test.ts` ([decision](decisions/2026-11-16-reviewer-read-only-is-enforced-at-round-completion.md)) |
| The base is integrated as a recorded merge, reconciled on the next call                                                                            | enforced                | `integrateBase` in `src/ops/worktree.ts`                                                                                                                                                                           |
| A merge happens only at the head CI passed, containing the base's tip, where the user opted in                                                     | enforced                | `mergeDecision` in `src/core/workflow.ts`; `mergeJob` and `mergeAuthorized` in `src/ops/merge.ts`; `tests/job-merge.test.ts`                                                                                       |
| A merge counts, and closes the ticket, only once GitHub confirms it                                                                                | enforced                | `recordMerge` in `src/storage/jobs.ts`                                                                                                                                                                             |
| A PR that changes `.github/workflows/` is merged only by a person                                                                                  | enforced                | `touchesWorkflows` and `mergeDecision` in `src/core/workflow.ts`                                                                                                                                                   |
| One controller per repository                                                                                                                      | enforced                | `acquireRunnerLock` in `src/ops/runner-state.ts`; `scopesOverlap` in `src/ops/repo.ts`                                                                                                                             |
| A review consolidation or PR body is refused unless it names every sensitive change in the diff (tests, CI, dependencies, the policy, its scripts) | enforced                | `classifyChanges` and `scanDiff` in `src/core/sensitive.ts`; `sensitiveReport` in `src/ops/verify.ts`; `requireSensitiveSection` in `src/ops/gates.ts`; `tests/sensitive.test.ts`                                  |
| A sensitive change is not made                                                                                                                     | cooperative             | [042](decisions/042-sensitive-paths-are-labelled-not-blocked.md): the change is labelled for review, never blocked                                                                                                 |
| No process writes outside its job's worktree or into the database file                                                                             | cooperative             | [040](decisions/040-what-stays-cooperative.md): such a write is not counted as progress, but it is not prevented                                                                                                   |
| Subagents stay inside the worktree                                                                                                                 | cooperative             | [040](decisions/040-what-stays-cooperative.md); visible afterwards: the plan reports dirty files in the initiating checkout (`tests/audit.test.ts`)                                                                |
| Reviewers read the logs they are given and rerun tests rather than trusting `build.md`                                                             | cooperative             | [040](decisions/040-what-stays-cooperative.md)                                                                                                                                                                     |
| Builders do not weaken tests                                                                                                                       | cooperative             | [040](decisions/040-what-stays-cooperative.md); visible afterwards: the sensitive-path label ([042](decisions/042-sensitive-paths-are-labelled-not-blocked.md))                                                    |
| `orch doctor` is run, so stale managed agent copies are noticed                                                                                    | cooperative             | [040](decisions/040-what-stays-cooperative.md)                                                                                                                                                                     |
| The coordinator runs `check-readonly` and `fail` when it trips                                                                                     | cooperative             | [040](decisions/040-what-stays-cooperative.md); `checkReadonly` in `src/ops/factory.ts` is a diagnostic, and the final state is enforced by the round-completion row above                                         |
| A session records itself on its job                                                                                                                | cooperative             | [2026-11-20-session-tab-reads-transcripts](decisions/2026-11-20-session-tab-reads-transcripts.md): the `/factory` skill records it                                                                                 |
| A session edits only a checkout no other live session holds                                                                                        | cooperative             | [060](decisions/060-checkout-ownership-is-a-per-checkout-lease.md): the hook refuses Edit and Write; Bash writes and any process that does not ask are not stopped                                                 |

## Recorded changes

- 2026-11-28: first version, from ticket 0295. No criterion has been reworded and no threshold has
  been set from a baseline.
