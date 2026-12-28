# Workflow internals

The rules `orch` enforces for a job, in detail. `README.md` gives the overview and
[overview.md](overview.md) the architecture; this file is the reference for stages, artifacts,
evidence, worktrees, GitHub, and ownership. [operations.md](operations.md) is how to run it.

## The ticket lifecycle end to end

How a ticket becomes merged software, in order. Each step links to its detailed rules.

1. **Creation.** `orch ticket add` (or the dashboard's New ticket) files a ticket in one
   repository with a global id, a type (`bug`, `feature`, `chore`, `question`), an area, a priority
   (`P0`–`P5`), an effort, and a Markdown body ([tickets.md](tickets.md#fields)).
2. **Rank, priority, and dependencies.** `orch ticket move`, `orch ticket edit --priority`, and
   `orch ticket dep add` shape the proposed order: dependencies first, then ranked tickets by rank,
   then priority, effort, area, id
   ([tickets.md](tickets.md#order-and-readiness)).
3. **Readiness.** A ticket is ready when it is `open`, not a `question`, every dependency is
   `done`, no unfinished job is linked to it, and its repository checkout exists. Anything else is
   blocked, with a reason per blocker. The merge opt-in plays no part: the controller runs a ready
   ticket of a repository without it to a ready PR and stops at `not-authorized` for a person's
   Merge (decision 2026-12-02-merge-permission-does-not-gate-dispatch).
4. **Claim.** Creating the job (`orch factory start --ticket`, `orch factory dispatch --ticket`, or
   the controller's dispatch) checks the ticket, marks it `in-progress`, and links it, in the
   transaction that inserts the job; a partial unique index allows one unfinished job per ticket
   ([tickets.md](tickets.md#tickets-and-jobs)).
5. **Job create or recover.** The controller (`begin` in `src/ops/run.ts`) continues the ticket's unfinished job if
   there is one, merges its last job if that one completed, and creates a job only for an `open`
   ticket. Cancelling a job reopens its ticket, so the next run gives it a new job
   ([Factory controller](#factory-controller)).
   The job gets an isolated worktree on `factory/<id>-<slug>` ([Worktrees](#worktrees)).
6. **Specification.** `factory-spec-writer` writes `spec.md` (Goal, Scope, Acceptance criteria).
7. **Specification challenge.** `factory-spec-challenger` judges it against the request and the
   repository's conventions; up to two revisions on `CHANGES`, and a third `CHANGES` escalates
   ([Spec challenge](#workflow)).
8. **Build.** `factory-builder` implements in the worktree and commits.
9. **Verification.** `orch verify` runs the repository's committed `factory.json` checks in the
   clean worktree and records the run for that exact commit
   ([Verification evidence](#verification-evidence)). `build.md` is registered against that HEAD.
10. **Simplify.** `factory-simplifier` lists over-engineering in the diff; the builder applies what
    makes sense, verifies again, and records each declined finding.
11. **Review.** `security`, `correctness`, and `code-quality` always review. `ui-design`, `ux`, and
    `accessibility` join when the diff matches `uiPatterns` (by default
    `DEFAULT_UI_PATTERNS` in `src/core/roles.ts`: `.tsx`, `.jsx`, `.vue`, `.svelte`, `.astro`,
    `.html`, `.htm`, and style-sheet files, and images under `public/`, `static/`, or `assets/`).
    Test files (paths `src/core/sensitive.ts` labels `tests` or `test-config`) never count. A
    consolidation records `BLOCKING: <n>` ([Review rounds](#workflow)).
12. **Rework.** Blocking findings or a `CHANGES` verdict send the job back to build, until round
    `maxRounds`: there a blocking finding escalates, and `CHANGES` with `BLOCKING: 0` goes on to
    approval. A scope gap at approval reworks once on its own.
13. **Approval.** `factory-approver` writes `decision.md`: `APPROVE`, `ESCALATE`, `REWORK-BUILD`,
    or `REWORK-SPEC`.
14. **PR.** The coordinator integrates the base, pushes the approved commit, and creates or reuses
    a draft PR ([GitHub integration](#github-integration)).
15. **CI.** `orch gh ci` reads GitHub's verdict for the exact PR head: completes the job on
    passing required checks and marks the PR ready (with `verification.preReviewChecks` the
    approved `pr` pass of step 14 already did, and the pass before review waits for those checks
    only), re-runs a failure once per head, waits while the base fails the same checks, then
    repairs through build within `maxCiRepairs`, or escalates ([CI reconciliation](#ci-reconciliation)).
16. **Merge.** `mergeJob` merges the PR at the CI-verified head as a merge commit and confirms it
    with a second read; a conflict becomes one re-land job ([Merging](#merging)). A verified
    merge removes the job's clean worktree and keeps its branch.
17. **Settlement.** In the transaction that records the merge, the ticket becomes `done` only if
    the merged head is the verified one and nothing is left on the ticket
    ([Verified integration and reconciliation](#verified-integration-and-reconciliation)).
18. **Next ticket.** The controller first takes again an escalation a person has since decided,
    then continues a stranded in-progress ticket (its job released, pending, running,
    failed, or interrupted, not waiting for a person) or one whose completed job has every
    acceptance item accepted and its PR unmerged (straight to the merge), else takes the next
    ready ticket,
    passing over one it could not finish, or ends the run on an outcome that would hit every ticket
    ([Factory controller](#factory-controller)).

Any stage can escalate to `needs-human`, which waits for a person's decision
([operations.md](operations.md#resolving-needs-human)). A blocker that another ticket tracks is
not one: `orch job wait <job> --on <ticket>` makes the job's ticket depend on it and parks the job
in its stage, released; the controller continues it from there once that ticket is `done`,
integrating base before the next verify or push
([tickets.md](tickets.md#a-job-waiting-on-another-ticket)).

```mermaid
flowchart TD
    A["Ticket claimed: job created or continued"] --> W["Isolated worktree, branch factory/id-slug"]
    W --> S["spec: spec-writer writes spec.md"]
    S --> SC{"spec-challenger verdict"}
    SC -->|"CHANGES, first time"| S
    SC -->|"CHANGES again"| H["needs-human: a person decides"]
    SC -->|"PASS"| B["build: builder commits; orch verify runs factory.json"]
    B -->|"verification fails: one fix, then escalate"| H
    B --> SI["simplify: simplifier reviews the diff; builder applies, verifies"]
    SI --> RV["review: security, correctness, code-quality; three UI reviewers when UI changed"]
    RV --> RB{"All PASS and BLOCKING: 0?"}
    RB -->|"No, rounds left"| B
    RB -->|"No, round maxRounds, BLOCKING above 0"| H
    RB -->|"No, round maxRounds, BLOCKING: 0"| AP
    RB -->|"Yes"| AP{"approve: decision.md"}
    AP -->|"REWORK-BUILD, first scope gap"| B
    AP -->|"REWORK-SPEC, first scope gap"| S
    AP -->|"ESCALATE, or a second scope gap"| H
    AP -->|"APPROVE"| PR["pr: integrate base, push, draft PR"]
    PR --> CI{"ci: GitHub verdict for the exact PR head"}
    CI -->|"failed, first time for this head"| RR["Re-run the failed jobs once"]
    RR --> CI
    CI -->|"failed again, repairs left"| B
    CI -->|"repairs spent, no checks, PR closed, head moved"| H
    CI -->|"passing"| C["completed: PR marked ready"]
    C --> M{"mergeJob at the verified head"}
    M -->|"conflict, first time"| RL["One re-land job, same ticket, all stages again"]
    M -->|"second conflict, head changed, unverified"| BL["blocked: a person decides"]
    M -->|"merged, verified, nothing left on the ticket"| D["Ticket done"]
```

Every failure path ends in a bounded loop or with a person. Stages, who works in each, and what
`orch` requires before the next one:

| Stage      | Who                                                   | Produces                                                   | `orch` requires before the next stage                                                                                                                                                    |
| ---------- | ----------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec`     | `factory-spec-writer`, then `factory-spec-challenger` | `spec.md`, `spec-review-N.md`                              | Goal, Scope, Acceptance criteria; the latest challenge says `VERDICT: PASS` for the current `spec.md`                                                                                    |
| `build`    | `factory-builder`                                     | commits, an `orch verify` run, `build.md`                  | clean worktree; a passing verification run for HEAD; `build.md` registered against that HEAD, with `Accessibility checks` when the accessibility reviewer runs                           |
| `simplify` | `factory-simplifier`, then `factory-builder`          | `round-N/simplify-review.md`, fixes, `round-N/simplify.md` | both files registered; `simplify.md` against a clean, verified HEAD                                                                                                                      |
| `review`   | 3 reviewers (6 for UI changes)                        | `round-N/review-*.md`, `consolidated.md`                   | all three always-on verdicts recorded against the HEAD `simplify.md` (or, without one, `build.md`) describes, or one that follows it by clean base merges only; `BLOCKING: 0` to advance |
| `approve`  | `factory-approver`                                    | `decision.md`                                              | `DECISION: APPROVE` for the current HEAD; no blocking findings; verification still valid. A scope gap (`REWORK-BUILD`, `REWORK-SPEC`) goes back to `build` or `spec` once on its own     |
| `pr`       | the coordinator                                       | base integrated, pushed branch, draft PR                   | only clean base-integration merges since the approval; verified HEAD; policy unchanged                                                                                                   |
| `ci`       | the coordinator + `orch gh ci`                        | GitHub's verdict for the PR head                           | the job's own PR; checks passed for that commit, still the approved one (plus clean base merges)                                                                                         |

Default models per role: spec writer, builder, security reviewer, and approver Opus; spec
challenger, simplifier, and the other reviewers Sonnet. They are configurable in
`<config>/factory.json` (`models`): each role takes one model (`opus`, `sonnet`, `haiku`,
`fable`, `inherit`) or a pool, a non-empty array of distinct models.

The draw is orch's, never an agent's. `createJob` draws one model per role for every role in
`ROLES`, whatever the job's mode: uniform over the pool, from a sha256 of the job id and role, so
it is the same for the whole job (rework rounds, resumed or new sessions). Roles are drawn
independently; nothing makes a reviewer differ from the builder. The draw is the job's
`models.drawn` event, written in the job's insert transaction; the plan (`orch factory next`),
review rows, receipt, usage report, and dashboard read that event, so editing a pool never changes
a running job. A string is a one-element pool, so a string-only config behaves as before.

The receipt's `### Models` lists only the drawn roles that ran on the job, in the draw's order
(`ranRoles` in `src/ops/receipt.ts`, from existing rows): the spec writer once `spec.md` is
registered, the spec challenger with a `spec-review-<n>.md`, the builder with `build.md` on a job
that is not fast, the fast builder on a fast job (and only there), the simplifier with a
`round-<n>/simplify-review.md`, a reviewer with a review row, the approver with `decision.md`. A
draw with no role that ran yet reads `None.`.

The event also says, per judging role, whether its model equals its author's (`sameAsAuthor`):
the spec challenger against the spec writer; the simplifier, every reviewer, and the approver
against the builder. The spec writer, builder, and fast builder have no author and no flag. It is
plain string equality, so `inherit` against `inherit` counts as the same. Each review row also
stores the reviewer's `model` and `sameAsAuthor`.

A job created before pools has no `models.drawn` event: its plan draws from the current config, as
before, its review rows store `model` and `sameAsAuthor` as null, and the receipt and dashboard
say "not recorded". Nothing is backfilled. The model orch records is the one it asked for; which
model actually ran is not observable.

A model with an allowance of its own (`OWN_ALLOWANCE_MODELS` in `src/core/roles.ts`: `fable`) can
run out while the account still works. The controller then records `models.fallback` (role, from,
to, the limit text, `until`) for every role of the job on that model and launches again; the plan
applies those events after the draw, so the role runs the next model in its configured pool. It
learns of the limit from the child's stderr or error result, or from a `models.limit` event the
session recorded with `orch job limit <id> --model <m> --text "<message>" --token <t>` when a
subagent hit it. The rule is all or nothing: when one affected role has no other model in its
pool, nothing is recorded and the controller waits as for any other limit, then relaunches the
same job (decision 2026-11-26-controller-waits-for-limits); past that wait's bound the run ends
with `usage-limit`. A limit
whose text carried a parsed reset (epoch or worded) is honoured by every controller until then, for new jobs too;
one without is remembered only by the controller process that saw it. `models.drawn` is never
rewritten: review rows, the Agents tab, and `orch job usage` credit the model the role had when
the work was recorded and flag the job as fell back (decision
[2026-11-26-per-model-limit-falls-back](decisions/2026-11-26-per-model-limit-falls-back.md)).

## Workflow

```
spec → build → simplify → review → approve → pr → ci → completed
                            │  changes            │     │
                            └──────→ build        │     └─ (requires passing required checks for HEAD)
                            ▲                     └─ (requires a recorded PR)
                            ├── rework (base integration needs the builder) ── approve, pr, ci
                            ├── rework (CI failed, repairs < max) ── ci
         ▲                  └── rework (scope gap: DECISION: REWORK-BUILD, once per job) ── approve
         └── rework (scope gap: DECISION: REWORK-SPEC, once per job) ── approve
         any stage ── escalate ──→ needs-human ── resume --to <stage> ──→ back
```

That is the order for `verification.authority` `local` (the default). Under `ci`
([Verification authority](#verification-authority)) the same stages run in another order, with a
pr/ci pass before review:

```
spec → build → simplify → pr → ci → review → approve → pr → ci → completed
                          └ pre-review ┘                └ delivery ┘
```

### Fast jobs

A job's `mode` is `full` (the default, everything above) or `fast`, fixed when it is created.
Only `orch do <ticket> --fast` creates a fast job (decision 2026-11-23-fast-mode); `orch start`,
`orch factory start|dispatch`, the dashboard, and re-land jobs always create full ones. A fast job
is the same row, worktree, branch, lease, events, artifacts, PR, CI reconciliation, and `mergeJob`;
only its route differs, decided in the same `transition`:

```
build → pr → ci → completed          (under either verification authority)
  ▲      │    │
  └──────┴────┴── rework (CI failed, repairs < max; base integration needs the builder)
any stage ── escalate ──→ needs-human ── resume --to build | pr | ci | completed
```

- **One agent.** The build plan names only `factory-fast-builder`; no plan of a fast job names
  the spec writer, challenger, simplifier, a reviewer, or the approver.
- **The approved head is `build.md`'s.** `approvalEvidence(mode, artifacts)` in
  `src/core/workflow.ts` says which artifact is the approval: decision.md with
  `DECISION: APPROVE` for a full job, build.md for a fast one. Every reader of the approved head
  asks it: pr completion in `transition`, `requireApproved` in `src/ops/gates.ts` (and so push,
  `pr create`, pr and ci completion), `verifyOnDisk` in `src/storage/jobs.ts`, and the
  `integrations.decisionHead` column `integrateBase` writes (for a fast job it holds build.md's
  HEAD; the column keeps its name and is evidence only). The delivery rules are unchanged:
  HEAD contains the approved head, only clean base merges follow it, clean, verified, authorized
  policy. A fast job has no pre-review pass under `ci` authority: its CI verdict completes it.
- **The build gate refuses risk.** Completing a fast build is refused (exit 1, "Escalate") when
  `sensitiveReport` for HEAD shows a change of kind `policy` (factory.json or a file its commands
  run), `ci`, `test-config`, or `deps`, a deleted test file, a disabled or removed test, or policy
  drift. Renames count as a delete plus an add, so a file renamed out of its kind is still seen.
  Every delivery (push, `pr create`, pr and ci complete) repeats the check, so resuming past a
  refused build does not skip it. The same diff in a full job goes to the reviewers instead.
- **Resume limits.** `resume --to spec|simplify|review|approve` on a fast job is refused; to run
  the full workflow, cancel the job, which reopens the ticket for a new full job and branch (the
  fast branch is kept).
- **Measured.** `orch job usage` reports `mode`, each stage visit's duration, and `wallMs`.

**Stage** is where the job is; **status** is what is happening there:
`pending`, `running`, `blocked`, `interrupted`, `completed`, `failed`, `cancelled`.

Claude requests an action; `orch job transition <id> <action>` validates and applies it:

| Action     | Allowed when                                                                                | Effect                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`    | status `pending`, `failed`, or `interrupted`                                                | status `running`                                                                                                                                                             |
| `complete` | status `running` and required artifact registered                                           | next stage, status `pending` (see below)                                                                                                                                     |
| `fail`     | status `running`                                                                            | status `failed`                                                                                                                                                              |
| `escalate` | any live stage                                                                              | stage `needs-human`, status `blocked`, remembers origin; `--cause <code>` is kept on `job.blocked` ([intervention causes](metrics.md#intervention-causes))                   |
| `resume`   | `needs-human`, or status `interrupted`/`failed`/`blocked`                                   | back to the origin or `--to` stage, status `pending`                                                                                                                         |
| `rework`   | stage `approve`, `pr`, or `ci` (base integration needs the builder) or `ci` (checks failed) | stage `build`, status `pending`; re-review follows; a CI failure from `ci` counts a repair, or `needs-human` when `maxCiRepairs` is spent; base integration never counts one |
| `rework`   | stage `approve` with `decision.md` saying `REWORK-BUILD` or `REWORK-SPEC` (scope gap)       | stage `build` or `spec`, status `pending`; `scopeReworks` + 1; the second scope gap goes to `needs-human` instead                                                            |
| `cancel`   | any job not already finished                                                                | status `cancelled`                                                                                                                                                           |

`escalate` takes up to five `--choice "<kind>[:<stage>|:<ticket>]=<label>"` values: answers a human can pick
in the dashboard's Choices block (decision 2026-11-23-needs-human-choices). `<kind>` is
`resume:<stage>` (spec through ci), `rework`, `review`, `accept-delivery`, `accept-policy`,
`retrigger-ci`, `cancel`, or `duplicate:<ticket>`, the dashboard actions Resume at, Request
rework, Request review round, Accept delivery, Accept policy, Re-trigger CI, and Cancel (for both
`cancel` and `duplicate`). A `cancel` answer returns the job's ticket to `open`, so it gets a new
job; a `duplicate:<ticket>` answer cancels the job and, in the same transaction, marks its
in-progress ticket `duplicate` of the named one (`ticket.duplicate-marked`), so it is never
dispatched again (decision 2026-12-05-duplicate-choice-closes-the-ticket). The named ticket is
checked when the answer is applied: the job's own ticket, a missing one, or one that is itself a
duplicate refuses the answer and writes nothing.
Labels are trimmed, non-blank, unique, at most 120 characters, and free of control characters; a
bad choice, or `--choice` on any other action, is a usage error (exit 2). The choices are kept on
the `job.blocked` event (`choices: [{ kind, to?, of?, label }]`); only the newest `job.blocked` counts,
and only while the job is in `needs-human`, so escalating again replaces them. A fast job's
escalate is refused (exit 1, nothing written) when a `resume` choice names a stage outside build,
pr, ci, and completed: its mode never changes, so such a choice could never be answered.

Every `job.blocked` the transition writes records choices, with or without `--choice` (decision
2026-11-24-default-needs-human-choices): session and gate escalations, the review round limit, a
repeated scope gap, and the CI repair limit. `defaultChoices` in `src/core/workflow.ts` builds them
from the job and the reason: a stage the reason names (`resume --to <stage>`, `resume to <stage>`,
`resumes --to <stage>`, any case; `completed` is Accept delivery) first, then the return stage
("Send back to spec|build|simplify", "Retry review|approve|pr|ci"); Send back to build and Retry
review for the round limit; Accept policy for a reason naming the verification policy; Cancel
last. A fast job never gets a stage outside its resume targets. Recorded `--choice` values are kept
as given when one of them continues the job (`resume`, `rework`, `review`, `accept-policy`,
`retrigger-ci`);
otherwise the default primary goes in front of them. `currentChoices` applies the same rule to an
older `job.blocked` that recorded none, so every job waiting in `needs-human` offers at least one
answer that continues it.

**The brief and the ticket decisions** (decision
[2026-12-05-escalation-brief-and-ticket-dispositions](decisions/2026-12-05-escalation-brief-and-ticket-dispositions.md)).
`escalate` also takes optional `--box "<n>:<met|not-met|cannot>=<evidence>"` values: what the
session found of unticked box `n` of the job's ticket (numbered in body order, as
`orch ticket split` numbers them; `cannot` means the factory cannot do it). An unknown status,
blank evidence, a non-integer or repeated `n`, or `--box` on another action is a usage error
(exit 2); an `n` that is not an unticked box, or any `--box` on a job with no ticket, exits 1.
The notes are kept by item text on `job.blocked` (`boxes: [{ item, status, evidence }]`).
`needsHuman` (`src/ops/actions.ts`) builds the brief from them: the ticket's key and title (the
job's title with no ticket), every box in body order (a ticked one is `met`, an assessed one
carries its status and evidence, the rest are `not-assessed`), the recorded reason, and the first
choice as the recommended one. `briefLines` prints it the same way on every text surface (the
status mail, `orch job show`, `orch status`, the controller's stop line and summary): `Asked:`,
`Boxes:`, `Why:`, then `Choices:` with one line per choice, its `?choose=` link, and for a ticket
decision `orch job answer <job> <n>`.

Five more choice kinds decide the job's ticket and take no suffix: `close`, `split`, `split:hold`,
`drop`, and `question`. They map to Cancel, and the ticket changes in the cancel's transaction:

| Kind         | The ticket becomes                                                                              |
| ------------ | ----------------------------------------------------------------------------------------------- |
| `close`      | `done`; only the unticked boxes recorded `met` are ticked                                       |
| `split`      | `done`; met boxes ticked, every other unticked box `(moved to NNNN)` on a follow-up of its type |
| `split:hold` | the same, the follow-up a `question` no controller takes                                        |
| `drop`       | `dropped`                                                                                       |
| `question`   | `open` with type `question`, so it is not ready until a person retypes it                       |

Boxes are matched by item text against the ticket's body when the answer is applied. An answer is
refused (exit 1, the job still waiting with its choices, no ticket created) when the ticket is not
`in-progress` (plain Cancel still ends the job), when `split` or `split:hold` has no unticked box
that is not met, and when `close` has unticked boxes and none met. Recording one with `--choice`
on a job with no ticket exits 1. They need not be recorded: `currentChoices` appends, after the
recorded or default choices and without moving an index, each kind none of them has while the
ticket is `in-progress`, in the order `close` (only when an unticked box is recorded met or none
is unticked), `split` and `split:hold` (only when an unticked box exists), `drop`, `question`, so
the round limit, a scope gap, the CI repair limit, and recovery offer them too. `--choice` is for
giving one a label and putting it first; when a recorded list holds one and no choice that
continues the job, the default primary is added after it, not in front. `needed` names the
recorded or default labels, then "or decide ticket NNNN". `orch job answer <job> <n> [--note
<text>] [--session <name>] [--force]` answers ticket decision `n` (numbered from 0, as printed)
from a terminal, as `orch factory cancel` claims: source `cli`, reason `cli: answer "<label>"`,
exit 4 when another session holds the job with a live lease unless `--force`. Any other choice
keeps its own command or the dashboard, and `orch job answer` refuses it (exit 1).

Required artifacts, relative to the job's artifact directory and registered with
`orch job artifact add`: `spec.md`, `build.md`, `round-N/simplify.md` (with
`round-N/simplify-review.md`), `round-N/consolidated.md`, `decision.md`, `pr.md`.
Registration checks the file is inside the artifact directory (no absolute paths or `..`), is
`.md`, exists, is non-empty, and has the structure its path requires (`src/core/artifact-rules.ts`):

| Artifact                      | Required headings                                                              | Marker line (exactly once)                                        |
| ----------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `spec.md`                     | Goal, Scope, Acceptance criteria                                               |                                                                   |
| `spec-review-1.md` to `-3.md` | Findings                                                                       | `VERDICT: PASS` or `CHANGES`                                      |
| `build.md`                    | Summary, Validation; Accessibility checks when the accessibility reviewer runs |                                                                   |
| `round-N/simplify-review.md`  | Findings                                                                       |                                                                   |
| `round-N/simplify.md`         | Applied, Declined, Validation                                                  |                                                                   |
| `round-N/review-<name>.md`    | Findings                                                                       | `VERDICT: PASS` or `CHANGES`                                      |
| `round-N/consolidated.md`     | Findings                                                                       | `BLOCKING: <count>`                                               |
| `decision.md`                 | Rationale                                                                      | `DECISION: APPROVE`, `ESCALATE`, `REWORK-BUILD`, or `REWORK-SPEC` |
| `pr.md`                       | Validation, Known limitations                                                  |                                                                   |

On a full job whose committed diff makes the plan run the accessibility reviewer (the same
`uiPatterns` test `planJob` uses), `build.md` also needs `Accessibility checks`: the builder's
axe or Playwright scan, contrast ratios, accessible names, and keyboard focus for what the diff
adds (decision
[2026-12-12-build-carries-accessibility-checks](decisions/2026-12-12-build-carries-accessibility-checks.md)).

Headings match case-insensitively at any level. The marker is stored on the artifact row and the
workflow reads it: `review record --verdict pass` is refused if the file says `CHANGES`, and
`approve` cannot complete unless `decision.md` says `APPROVE` (use `escalate`, or `rework` for a
`REWORK-*` decision, instead). Files with
other names (evidence, notes) are accepted without structure checks. Blocking findings are
attributed (`src/core/findings.ts`, decision 2026-11-25-attributed-findings): each `[BLOCKING]`
line of `round-N/consolidated.md` ends with `(reviewers: <names>)` naming reviewers with a review
row that round, and their count equals `BLOCKING`; the build.md that follows a round with blocking
findings answers each id `N.k` once as `- N.k: fixed` or `- N.k: declined — <reason>` under
`Findings addressed`. Both are checked at registration only, so an untagged consolidation
registered earlier needs no answers. A file on disk is not evidence
of completion until it is registered.

**Replacement is explicit.** Registering the same path with identical content is a no-op.
Registering changed content fails unless `--replace` is given, and is then logged as
`artifact.replaced` with the previous hash, so the history of what was accepted survives. Combine
with `--revision <n>` to also reject the replacement if the job moved on meanwhile. Review files are
per round (`round-N/`) and are never overwritten by later rounds.

**A registered artifact is final once its stage completes.** A file edited afterwards no longer
matches its row, and `orch backup create` refuses it. On a finished job (completed or
cancelled), `orch job artifact resync <id> <relative-path> [--session <name>] [--force]` records
the file as it is now: only a path already registered, only a file that still validates and
keeps the registered marker, and only the row's size, hash, and time change. It logs
`artifact.resynced` with the previous hash, takes a short lease like `orch job merge`, and does
nothing for an unchanged file. An unfinished job is refused: it registers the file again in its
stage with `artifact add --replace`.

**Spec challenge.** In `spec`, after `spec.md` is registered, `factory-spec-challenger` (an
independent subagent, Sonnet by default, role `spec-challenger` in `factory.json` `models`)
reviews it against the request and the repository's conventions and writes `spec-review-1.md`.
Registering a challenge is refused before `spec.md` is registered, `spec-review-2.md` is refused
unless `spec-review-1.md` says `CHANGES`, and `spec-review-3.md` unless `spec-review-2.md` says
`CHANGES`; no other `spec-review-N.md` is accepted. The
challenge row records the sha256 of the `spec.md` registered at that moment. `complete` from
`spec`, and `resume` from a `needs-human` that was escalated from `spec` to any other stage, are
refused unless the highest-numbered challenge says `PASS` and was bound to the `spec.md` registered
now; both also re-read `spec.md` and the challenge files, so an edited file is refused as changed
on disk.
On a `CHANGES` in `spec-review-1.md` or `spec-review-2.md` the plan has the writer revise
`spec.md` (`--replace`) and the next challenger run writes the next slot; a `CHANGES` in
`spec-review-3.md` makes the plan `escalate` ("spec challenger requested changes three times"),
keeping the objections in the registered file. Two automatic revisions are the only bound; nothing
judges the findings. A challenge whose spec was replaced is challenged again (`--replace` on the
same file). The loop bound is the plan's, not a code cap; see
[the decision](decisions/2026-11-17-spec-challenger-gates-the-spec.md) and
[the third slot](decisions/2026-11-26-third-spec-challenge-slot.md).

**Simplify.** Completing `build` increments the round and enters `simplify`, every time: the first
build, a review rework, a CI repair, and a base-integration rework. `factory-simplifier` (read-only,
Sonnet by default, role `simplifier`) reviews the job's diff for over-engineering and writes
`round-N/simplify-review.md`; then `factory-builder` applies the findings that make sense, commits
if anything changed, runs `orch verify`, and writes `round-N/simplify.md` with what it applied and
each declined finding with its reason. `simplify.md` is code evidence: it is registered only from a
clean worktree and records HEAD. `complete` is refused without both files, when HEAD moved past the
one `simplify.md` records, or without a valid verification run for that HEAD. A simplify that
changes nothing is valid; `simplify.md` then records the HEAD the build verified. Completing
`simplify` enters `review` in the same round; see
[the decision](decisions/2026-11-17-simplify-stage-before-review.md).

**Review rounds.** `resume` from `needs-human` into `simplify` or `review` opens a new round (a
requested re-review keeps earlier verdicts as history), while resuming an interrupted `simplify` or
`review` keeps its round. While `review` is
`running`, each reviewer is recorded with `orch job review record` (without a verdict while it
runs, then with `--verdict pass|changes`); the verdict is read from that reviewer's own
`round-N/review-<name>.md`. `complete` is refused while any reviewer is pending, until all three
always-on reviewers (`security`, `correctness`, `code-quality`) have a verdict (UI reviewers join for
UI changes), and when the verdicts describe a commit other than the one this round's `simplify.md`
was registered for (or, in a round with no `simplify.md`, such as a `request-review` or `resume --to
review`, the one the latest registered `build.md` or earlier round's `simplify.md` was registered
for: `reviewSourceArtifact` in `src/core/workflow.ts`), unless the reviewed commit follows that one by
clean base merges only: it contains it, and every commit since then that is not on the base is a
merge whose result matches one of its parents (the rule delivery applies to the approval). Under
`ci` authority that is how a clean base merge in `pr`, between simplify and review, reaches
review without a rebuild. A commit of the job's own after `simplify.md`, or a merge with edits
inside it, is new code and is refused (decision
[2026-11-24-clean-base-merge-keeps-simplify-evidence](decisions/2026-11-24-clean-base-merge-keeps-simplify-evidence.md)).

**Carried verdicts.** A round sent back by exactly one reviewer runs only that reviewer again when
the fix stays within the files its review named: the plan lists the others under `carried`
(`{ reviewer, fromRound, fromHead }`) instead of `agents`, and
`orch job review record <id> --reviewer <name> --carry` records each one's PASS of the previous
round as a row of the new round, bound to HEAD, with `carriedFromRound` set (the
`review.recorded` event adds `carriedFromRound` and `carriedFromHead`). `orch` recomputes the rule
at every `--carry` (`carryDecision` in `src/core/review-carry.ts`, its facts from `carryFor` in
`src/ops/gates.ts`) and refuses, naming the condition, unless all hold: the previous round
completed with one reviewer at CHANGES and did not proceed at the round limit; its registered
`consolidated.md` is fully attributed and tags every `[BLOCKING]` line with that reviewer alone;
the carried reviewer passed at that round's head and that round carried nothing itself; that head
is an ancestor of HEAD and every path of `git diff --name-only <head> HEAD` is named under
`## Findings` of the registered `review-<reviewer>.md` (as `path`, `` `path` ``, `path:42` or
`path:12-14`; a longer path or a bare file name does not count); no changed path is sensitive; and
`spec.md` was not registered since those verdicts. The reviewer that asked for the changes, and a
reviewer with no such PASS, always run. A run verdict recorded later replaces a carried row;
`--carry` never replaces a run verdict. A `[BLOCKING]` line of the new round may not name a carried
reviewer. Every other round runs every reviewer, and build, verification, simplify, approval, and CI
are never shortened. The receipt, `orch factory status`, and the job page show a carried review as
`carried from round N at <head>`; the Agents counts and `orch job usage` leave carried rows out
(decision [2026-12-24-carried-review-verdicts](decisions/2026-12-24-carried-review-verdicts.md)).

If every verdict is `pass` and `BLOCKING: 0`, the job moves to `approve`; otherwise the round is
a rejection and the job returns to `build`, unless the round is the last allowed one (`round >=
maxRounds`, from `--max-rounds`, default 3). There only a blocking finding stops the job: with
`BLOCKING` above zero it escalates to `needs-human` with `max review rounds reached`, and with
`BLOCKING: 0` (a `changes` verdict only) it moves to `approve` with `proceededAtLimit` on the
`stage.completed` event; the approve plan names `round-N/consolidated.md` and the reviewers that
asked for changes, and the approver lists each remaining finding under `Outstanding findings`
(decision
[2026-12-07-round-limit-proceeds-without-blocking-findings](decisions/2026-12-07-round-limit-proceeds-without-blocking-findings.md)).
Rounds that are not review-driven raise `maxRounds` by one instead of
spending it, recorded as `maxRounds` on the event: a base-integration rework (`job.reworked` with
`integration: true`, from `approve`, `pr`, or `ci`), a CI repair (`job.reworked` from `ci`; `maxCiRepairs` bounds those separately, and an
exhausted repair escalates without raising), and a human resume from `needs-human` to `build`,
`simplify`, or `review` (`job.resumed`; the dashboard's Request rework and Request review round are
such resumes). Every other resume raises nothing. So the board's `round / maxRounds` never shows a
round past its maximum.

**Scope gaps.** When the approver finds the build covers less than was asked, `decision.md` says
`REWORK-BUILD` (the code is less than the spec) or `REWORK-SPEC` (the spec is less than the
request), and `rework` from `approve` sends the job back on its own: to `build`, or to `spec` and
then `build`. Plain `rework` from `approve` is refused without one of those decisions (base
integration passes its own flag). The rework raises `maxRounds` like the others and counts on the
job's `scopeReworks`; with one already taken, the next `REWORK-*` moves the job to `needs-human`
(`returnStage` the requested stage, reason `scope gap found again after the automatic scope
rework`). Code cannot tell whether a second gap is the same one, so the bound is a count. A
registered `decision.md` records the hash of the `spec.md` registered at that moment; after a
`REWORK-SPEC`, `complete` from `spec` is refused while `spec.md` still has that hash, and the
challenge gate then requires a PASS for the revised spec. A human `resume` out of a spec
escalation to a later stage is refused the same way while `spec.md` still has that hash. Reviewers count a scope gap as BLOCKING,
which already sends the round back to build, and the spec challenger refuses a spec that drops part
of the request unless the request or a human excluded it; see
[the decision](decisions/2026-11-20-scope-gap-reworks-automatically.md).

**PRs.** `orch gh pr create` records the job's draft PR (created or reused); the `pr` stage cannot
complete without one, and completing it enters `ci`, which only `orch gh ci` completes, in the call
that read `ciStatus: passing` for `ciHead` from GitHub, after the gate confirms `ciHead` is still
the worktree HEAD. Pushing, PR creation, and completing `pr` or `ci` share one gate: HEAD is the
approved commit or adds only clean base-integration merges to it, is verified, and runs under an
authorized policy. A PR whose head branch or base branch is not the job's is escalated by `orch gh
ci`, never completed. When `orch gh ci` completes the job on a passing verdict it then runs `gh pr
ready` for an open draft (event `pr.ready` with the head, `ok`, and gh's error; `prState` becomes
`ready` on success). That step comes strictly after the completion commits, changes no stage,
status, or CI field, and is never retried: a failure is reported and a human runs `gh pr ready`.
A repository with `verification.preReviewChecks` is the exception: there the approved `pr` pass
marks the PR ready before ci ([Verification authority](#verification-authority)).
Then, the same way, it rewrites the PR body once, in this order: a header line of recorded
evidence, `## What needs you`, the registered `pr.md` verbatim, and a `## Merge receipt` built
read-only from recorded evidence (`src/ops/receipt.ts`; result `receipt: updated | failed`). The
header line (`prHeaderLine` in `src/core/pr-body.ts`) is the ticket key, the job id, the short
verified commit, and the diff size against the base from `git diff --numstat`, such as
"**Ticket 0452** · job `job-e5c8d444` · verified at `602e1ef` · 3 files, +212/−18"; a part Git or
the job cannot answer is left out. `whatNeedsYou` in `src/core/pr-body.ts` gives the one
sentence under `## What needs you`: merged, then a review required by the repository's
`humanReview` command (with the acceptance sentence appended when items are unaccepted), then
unaccepted items, then a merge left to a person (no `mergeRepos` opt-in), else nothing needed. In the body the receipt sits in one `<details>` block, so
GitHub shows it collapsed under its `<summary>`: the receipt's one-line summary (`receiptSummary`, from the same facts), such as
"Merge receipt: verified `602e1ef`, 4 checks passed, 3 review rounds, merged as `75ef908`", its
SHAs written as `<code>`. The line counts the passed checks (`3 of 4 checks passed` when not all
did) and the rounds that have a review row, and names the merge only once it is recorded.
`pr.md` itself is never edited.
A `pr.md` that is not registered, or whose file no longer matches its registered hash, is never
published: the result is `receipt: failed` with an error naming the drift, and the PR body stays
as it was. The receipt write after a merge skips it the same way. Every failed write, this
completion write included (drift, or GitHub refusing the edit), is recorded as a
`receipt.failed` event (`reason`, `source`: `complete`, `merge`, `refresh-pr`, or `retry`): the
completion or merge stays recorded, `orch job show` prints `receiptFailed`, the dashboard's Git
tab shows an alert, the PR tab shows the draft instead of the unpublished body, and the
status mail lists it. A later write that succeeds (the merge's own, for a completion failure)
records `receipt.written` and clears it. Once the cause is fixed (for drift, `orch job artifact resync <id> pr.md`),
`orch job receipt <id>` writes the PR body again and records `receipt.written`, or records another
`receipt.failed` and exits 1; it is refused until the merge is recorded.
The PR state can be updated later (ready → merged, `orch gh pr status`) without changing the
job's stage, status, or CI verdict. `closed` means GitHub reported the PR closed
without merging; it is recorded from `orch gh pr status` or `orch gh ci`, never inferred from the
job, and a job whose PR is `closed` can neither complete nor be accepted with `resume --to
completed`.

**Superseded jobs.** When a job is abandoned and started again, `orch job supersede <old> --by
<new> --session <name>` records the replacement on the old job (`supersededBy`, event
`job.superseded`). Both jobs keep their rows, events, and artifacts; nothing is merged or deleted,
and nothing is inferred from matching titles. The two must belong to the same repository and may
not form a loop. The command is a short ownership episode like a dashboard action: it claims the
old job for a minute, records, and releases, refusing (without `--force`) while another session
holds a live lease on it. `orch job show` lists the jobs a job replaced (`supersedes`), and the
dashboard links both directions.

Every accepted change appends events (`job.created`, `job.claimed`, `job.released`,
`stage.started`, `stage.completed`, `stage.failed`, `artifact.registered`, `artifact.replaced`, `artifact.resynced`,
`review.recorded`, `job.blocked`, `job.resumed`, `job.interrupted`, `job.cancelled`,
`job.completed`, `job.superseded`, `worktree.created`, `worktree.adopted`, `worktree.removed`, `worktree.kept`, `seed.kept`,
`receipt.failed`, `receipt.written`,
`integration.started`, `integration.completed`, `verification.started`,
`verification.completed`, `verification.flaky`, `verification.regression`, `policy.authorized`, `job.reworked`, `branch.pushed`, `pr.recorded`,
`ci.observed`, `pr.ready`) in the same transaction. A `ci.observed` event from `orch gh ci` carries the head,
outcome, required-check list, every check's status and conclusion, and saved log paths.
After a verified merge of a bug ticket's job, `mergeJob` appends `cause.inferred` (the blame
candidates and whether each was recorded as an `inferred` cause) or `cause.inference-failed`
(the error); both are evidence only (`docs/tickets.md`, Causes).
`orch job events <id>` lists them.

**Usage.** `orch job usage <id>` reports what the records measure about where a job's time went:
wall-clock per stage visit (from `stage.started` to the event that ended it, with the review round
in effect), per reviewer run (from the pending record to the verdict), verification runs and their
check durations (`verification.totalMs`), the time those runs waited for the machine-wide lock
(`verification.waitMs`, the sum of `waitedMs` on `verification.started`; 0 for older events), CI
repairs, re-runs, and observations, and the model the configuration assigns to
each role. It does not report tokens or money: Claude Code does not expose a subagent's token usage
or cost to the coordinating session or to `orch` through a supported interface, so the report says
`tokens.measured: false` with the reason rather than estimating (see decision 61).

## CI reconciliation

A draft PR whose checks fail is not a deliverable, so the `ci` stage exists to find out. The
coordinator runs `orch gh ci <id> --token <t>`, which reads from GitHub, for the PR's exact head
commit, the check runs and commit statuses plus the base branch's required-check configuration
(classic protection and rulesets), evaluates them with the pure rules in `src/core/ci.ts`, records
the observation on the job (`ciStatus`, `ciHead`, a `ci.observed` event listing every check), and
acts:

| GitHub reports (for required checks)                                                                                                                                                                   | `orch gh ci` does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| all succeeded (at least one check ran; skipped/neutral alone never count)                                                                                                                              | completes the job in the same call, once the gate confirms a clean, verified HEAD; `orch job transition complete` is refused in `ci`, so no stored verdict is ever reused                                                                                                                                                                                                                                                                                                                                                                                                                      |
| any queued or running, or none reported yet (first 5 observations)                                                                                                                                     | nothing: the result says how long to wait (`waitSeconds`: 60 s for the first five observations of a head, then longer, at most 300 s); the coordinator sleeps and runs it again, or releases the job after 20 pending observations in one session (`plan.ci.release`; a session the factory controller launched releases at the first, since the controller polls CI) and resumes later; the CLI never polls by itself                                                                                                                                                                         |
| `failure`, `timed_out`, `cancelled`, `startup_failure`, or `stale` on an Actions check, first time for this head                                                                                       | once every other required check has finished: `gh run rerun <run> --failed` (recorded as `ci.rerun`, bound to the head), then `wait`; no source changes, no repair spent. Until GitHub reports the new attempt the old runs are ignored for 5 observations                                                                                                                                                                                                                                                                                                                                     |
| any required check still not passing after that, and every such check also completed without passing on the base tip (the commit GitHub reports for the base branch now; its checks read for that sha) | `wait` with outcome `base-failing`: not this branch's defect; the evidence (base sha, shared checks and conclusions) is on `ci.observed`, nothing is spent, no person is needed. The session or controller releases the job; it continues from `ci` when the base is green                                                                                                                                                                                                                                                                                                                     |
| one of those checks queued or running on the base tip                                                                                                                                                  | `wait` (outcome `pending`) until the base reports it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| after a `base-failing` observation of this head, the base tip no longer fails them                                                                                                                     | head does not contain the base tip (GitHub's compare): `rework` to `build` as a base integration, no repair spent; head contains it: a second and last `gh run rerun` for the head when every culprit can be re-run, else as below; no answer from the compare: still `base-failing`                                                                                                                                                                                                                                                                                                           |
| `failure` or `timed_out` again for the same head (or the re-run could not be requested), base clear                                                                                                    | saves each failing Actions job log under `<artifactDir>/ci/<sha7>/`, then `rework`: back to `build` with the reason; `ciRepairs` + 1                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cancelled`, `startup_failure`, or `stale` again, base clear                                                                                                                                           | a second and last `gh run rerun` for the head, then `wait`; at most two re-runs per head ever                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| a third verdict without a result, `action_required`, or a required check that never reported once the grace polls are spent and no check reported for the commit is pending                            | `escalate`: not a code defect; a human fixes CI and resumes `--to ci`. No escalation asks a person to re-run a workflow                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| no checks at all after the grace window, though the base tip (else the head of the newest PR merged into the base) has checks: GitHub dropped the head's event (`missingRuns` in `src/core/ci.ts`)     | first time for this head: closes and reopens the PR (head unchanged, nothing pushed), records `ci.retriggered`, then `wait` with a fresh grace window. A second miss, or a failed re-trigger: `escalate` with outcome `dropped` (`ciStatus` stays `none`), "GitHub created no run for this commit", choices Re-trigger CI (`retrigger-ci`) and Cancel; a reopen that failed leaves the PR closed, so that escalation records `prState` `closed`, says to reopen it on GitHub, and offers no `retrigger-ci`. One automatic re-trigger per head (decision 2026-12-04-retrigger-dropped-ci-event) |
| no checks at all after the grace window, or only skipped ones                                                                                                                                          | `escalate`: the factory does not invent success; a human adds CI (resume `--to ci`) or closes out with resume `--to completed`, which only this case and a merged PR allow                                                                                                                                                                                                                                                                                                                                                                                                                     |
| PR merged (the job's own PR, head equal to the worktree HEAD), whatever the checks say                                                                                                                 | decided first, with no re-run, rework, or logs: when the delivery gate holds for that head, completes the job (with pending or failing checks the `job.completed` event records `mergedByHuman` and "merged by a human before CI finished"; passing checks complete as above); when it refuses, `escalate` with "PR merged by a human at <sha7>, but <refusal>". `orch gh pr status --token` on a running ci job that sees the merge does the same                                                                                                                                             |
| PR head differs from the worktree HEAD or `origin/<branch>`                                                                                                                                            | `escalate`: the branch changed outside the job; no verdict is borrowed from another commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| PR closed without merging                                                                                                                                                                              | `escalate`; `prState` becomes `closed` (a cancelled job never implies a closed PR)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `gh` or the API failed                                                                                                                                                                                 | exit 1, nothing recorded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Without a configured required-check list every reported check counts as required; with one,
optional checks may fail. Either way the PR passes only when at least one check actually ran and
succeeded: skipped-only checks escalate even when a human made them required.
Check runs and statuses are read across every page (`gh api --paginate --slurp`, so `gh` 2.41 or
newer); a page that fails to load fails the whole observation rather than passing a partial list.
Runs with one name in one check suite are attempts of the same check (a re-run creates a new one in
the same suite) and only the newest counts; runs with one name in different suites, or whose suite
GitHub did not report, are independent checks and the worst one counts.
Private repositories on GitHub's free plan answer both configuration endpoints with HTTP 403, so
for them the list is always "unknown" and every reported check must pass.
A CI repair goes through the normal cycle: the builder gets the saved logs in its plan, commits,
`orch verify`, a new review round, a new approval, `orch gh push` to the same branch, and `orch gh
pr create` reuses the open PR. Repairs are bounded by `maxCiRepairs` (default 2, from the
orchestrator's `factory.json`; stored per job); when spent, the next failure escalates with reason
`max CI repair cycles reached`, keeping the PR and worktree. A job completes only when GitHub's
verdict for the current head is passing; `completed` therefore means "PR with passing required
checks, which orch marked ready for review" (or reported why it could not), never "PR created".
A human close-out (`resume --to completed`, the dashboard's Accept delivery) does not mark it ready.

Under `verification.authority: "ci"` a passing verdict before an approval holds for HEAD is the
pre-review pass: `orch gh ci` moves the job to `review` (event `stage.completed` with the head),
leaves the PR a draft, calls no `gh pr ready`, and the session keeps its lease. Failing,
infrastructure, `none`, outdated, and merged-by-a-human results act exactly as in the table, so
nothing short of a passing verdict for HEAD reaches review; a human merge before review escalates,
because the delivery gate still needs the approval. Only the pass after approval completes the job
and marks the PR ready (with `verification.preReviewChecks`, the approved `pr` pass marks it ready
instead, and the pre-review pass waits for those checks only; see
[Verification authority](#verification-authority)).

## Recovery worker

Opt-in, never required (decision 2026-11-16-opt-in-recovery-worker). `orch recover run` repeats
passes in the foreground; `orch recover start` launches it detached and records its PID in
`<data>/recovery.pid`; `stop` ends it; `status` reports whether it runs and the last pass
(`<data>/recovery-status.json`). Each pass appends one line to `<logs>/recovery.log`.

A pass first probes GitHub (`gh api rate_limit`). While the probe fails it changes nothing and the
next pass backs off from 30 s, doubling, to 10 min. Otherwise every unfinished job is classified
(`src/core/recovery.ts`):

| Class           | When                                                                                              | The pass                                  |
| --------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `human`         | `needs-human`, blocked, failed, cancelled, completed, archived, superseded                        | nothing                                   |
| `active`        | another session holds a live lease                                                                | nothing (never `--force`)                 |
| `exhausted`     | 5 consecutive `recovery.failed` for the current CI head                                           | nothing; reported with the resume command |
| `recoverable`   | `ci` stage, PR recorded, no live lease (none, released, lapsed), pending, interrupted, or running | one episode as `orch-recovery`            |
| `needs-session` | any other stage (`spec` to `pr`, or `ci` without a PR) with no live owner                         | nothing; reported with the resume command |

The episode: `orch factory resume` (claim, rotate the token, interrupted work back to pending,
worktree kept), `start` unless the job is still running, one `orch gh ci`, then release unless
that call finished the job. A `recoverable` job that waits on another ticket
([tickets.md](tickets.md#a-job-waiting-on-another-ticket)) gets no episode; its reason says what it
waits on. It logs `recovery.attempted`; an error logs `recovery.failed` with the
reason and releases, so the next pass or a human can pick the job up. The fifth consecutive failure
for the same head escalates to `needs-human` with `recovery retries exhausted: <last error>`. A
claim by any other session resets the count. After a successful probe the next pass waits the
smallest CI `waitSeconds`, at least 60 s. The worker never launches, resumes, or messages a Claude
session and never removes a worktree. Before every pass and every episode the worker checks that
`recovery.pid` still names it; once another worker has taken the file it stops and writes nothing
more (decision 2026-11-24-recovery-worker-checks-its-pid-file).

## Factory controller

Opt-in, foreground, and gone when its command exits (decision
2026-11-21-foreground-factory-runner). `orch start` works the ready queue, `orch start repo` only
the repository of the current directory, `orch start --repo <path>` only the repository at that
path, `orch do <ticket>` one ticket, `orch resume` an interrupted session. One controller per
repository; a second start for the same repository is refused (see
[Two repositories at once](#two-repositories-at-once)).

For each ticket, `begin` and `step` (`src/ops/run.ts`) read the ticket's jobs and take the first row
that applies:

| The ticket has                                       | The controller                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| status `done`                                        | reports it done                                                     |
| an unfinished job                                    | continues that job                                                  |
| status `open`, no unfinished job                     | creates a job (`dispatchJob --ticket`, fast under `orch do --fast`) |
| status `in-progress`, last job completed             | merges it (`mergeJob`), which also records a merge already made     |
| status `in-progress`, last job cancelled             | creates a new job, as for an open ticket                            |
| a blocked dependency, a question, a missing checkout | refuses with the ticket's own block reasons                         |

`orch do <ticket> --fast` is kept in the session record, so `orch resume` keeps it; it applies
only when the controller creates the job for that ticket. An unfinished job continues in its own
recorded mode, and the controller logs one line saying `--fast` did not apply.

A job runs as session `orch-runner`. In an agent stage the controller claims it, makes sure the
worktree exists, attaches a fresh `claude-code` session id to the job, and starts
`claude -p "/factory <job>" --output-format stream-json --verbose --session-id <id>` there with
`ORCH_SESSION=orch-runner`. Each step the child reports (text, tool call, result) is one short
`claude:` line on the controller's stderr, the child's stderr passes through as it comes, and the
Session tab reads the transcript of that id (decision 2026-11-23-live-claude-output). When the
process exits it reads the job row, whatever the exit code. In `ci` with a PR it reads
GitHub itself with `orch gh ci`'s operation, sleeping the returned `waitSeconds` between reads, and
starts a session again only if the verdict sent the job back to build. A job in `needs-human` or
cancelled ends the ticket. A completed job goes to `mergeJob`:

| `mergeJob` says                                    | The controller                                    |
| -------------------------------------------------- | ------------------------------------------------- |
| `merged` / `already_merged`, verified, ticket done | the ticket is done; next ticket                   |
| the same, not verified, or the ticket stays open   | blocked (unchecked boxes are named)               |
| `reland`                                           | runs the re-land job the same way, then merges it |
| `waiting`, `error`                                 | five attempts in total, 30 s apart                |
| `blocked` (second conflict, head changed, refused) | blocked, with the code and reason                 |

Budgets: two sessions in a row that exit without changing the job's stage, round, CI repairs, or
artifacts; 60 CI reads; five unreadable answers from GitHub. A ticket that ends blocked, refused,
or waiting for a person ends only `orch do`: in queue mode the controller releases its job,
passes the ticket over for the rest of the session (`orch resume` included), takes the next ready
ticket, and lists it with the reason and its next step in the end-of-session summary. A
passed-over ticket is taken again in the same session (`orch resume` included) once its condition
changed (`retake` in `src/core/retake.ts`, the table in
[operations.md](operations.md#taking-a-passed-over-ticket-again)), for example an escalation
(code `needs-human`) whose job a person has since moved on, out of `needs-human`, not cancelled,
and with no live lease. It is checked before each stranded or ready ticket and once more before the
session ends; Accept delivery leaves the job completed, so the retake merges it. A completed job
whose merge only a person can make is taken again only when its own condition changed (the
repository opted in to merging, or a fresh read of its PR); Merge on the dashboard completes the
ticket by itself (decision 2026-11-24-default-needs-human-choices). A ticket passed over as
`base-failing` (its job waits in `ci` because the base fails the same checks) is taken again once
another ticket of the session ended `done` after it, since that merge may have fixed the base; not
before a further `done` (decision 2026-11-28-base-failures-wait-not-escalate). Before a queue
session ends for an empty queue it waits, at most 60 minutes in a row and reading CI once per
tick, for a passed-over ticket whose CI is still running or whose job a live lease holds, or whose
parked job waits on a ticket another session's live lease is working, and takes it again once its
job left `ci`, the lease ended, or the job no longer waits (decisions
2026-12-01-controller-waits-for-self-clearing-work, 2026-12-27-parked-jobs-need-no-person,
[operations.md](operations.md#waiting-before-the-queue-ends)). A ticket passed
over as `waiting-on-ticket` (its job's ticket depends on an unfinished ticket: `orch job wait`, or
a dependency a person added) is checked before every pick and taken again once its job no longer
waits; until then it is never launched, its CI is not read, and `stranded` skips it, in this
session and later ones (decision 2026-11-28-named-blocker-waits-on-a-ticket,
[tickets.md](tickets.md#a-job-waiting-on-another-ticket)). Only an
outcome that would hit every ticket ends the whole session there: `usage-limit`
or `api-unreachable` (after the controller's bounded wait, decision
2026-11-26-controller-waits-for-limits; left unfinished, so `orch resume` continues the same ticket),
or, also left unfinished,
`orch-rebuilt`, `database-newer` (the database was migrated by a newer orch than the
controller's build), `bad-config`, and `claude-signed-out` (Claude signed out, at once; decision
2026-12-07-signed-out-claude-ends-the-run) (`RUN_ENDING_CODES` in `src/core/workflow.ts`; decision
2026-11-25-environment-stops-are-resumable). Five more codes end it only under a condition
(`REPO_ENDING_CODES`, `TICKET_ENDING_CODES`, and the one rule `endsRun` beside them; decision
2026-11-30-narrowed-run-ending-outcomes): `github-unreadable` and `checkout-timeout` (the ticket's
checkout did not answer Git at dispatch past the controller's bounded wait, decision
2026-11-27-controller-waits-for-slow-git; left unfinished) only in a session over one repository,
while a session over every repository suspends that repository's tickets and goes on;
`github-refused` only for a transient failure; `claude-failed` only twice in a row on different
tickets; `merge-no-answer` never. Any other code continues. Before a GitHub failure ends the run there,
the controller retries one that `transientGitHubError` calls transient (5xx, GraphQL "Something
went wrong", timeouts, network errors) after 1, 2, 4, 8, and 16 minutes, then ends with the same
code and the attempt count (decision 2026-11-25-bounded-github-retry). For `ticket-open` (merged and verified, a box
left unchecked) the next step is to tick or move the remaining boxes, then
`orch ticket done <id>`. Exit status is 1 in every such case.
The budgets are counted in the running controller only: `orch do` or `orch resume` starts them
again, which takes a person each time. Nothing waits between two sessions, and nothing ends a
session for running long. Every budget, durable or controller-local, is in one table in
[operations.md](operations.md#recovery-budgets).

What the controller did is also written to the job's own events, as `orch-runner`, so it outlasts
`runner.json` (which the next session replaces) and shows in `orch job events`, the dashboard's
Events tab, and, for a stop, the status mail (decision 2026-11-21-runner-evidence-on-the-job):

| Event            | Written                                                                                                                                      | Payload                                                                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runner.session` | each time a Claude process the controller started has ended                                                                                  | `outcome` (`exited` on its own, `stopped` by `orch stop`, `failed` to start), `exitCode`, `signal`, `error`, `pid`, `seconds`, `moved`, `stage`, `status`, `sessionId`, `stderrTail`, `result` |
| `runner.stopped` | when a ticket ends `blocked` or `needs-human` and its job is not cancelled                                                                   | `outcome`, `code`, `reason`, `stage`, `status`, `next` (the command that continues it)                                                                                                         |
| `runner.handoff` | when the `orch resume` a rebuilt controller started goes on to drive, on each job in flight whose `orch-rebuilt` stop is still its last news | `stopped` (the id of that `runner.stopped`)                                                                                                                                                    |

`exited` with `exitCode` 0 says only that the process ended; `moved` says whether the job's
stage, round, CI repairs, or artifacts changed during it. `runner.stopped` describes the
controller, not the job: the job keeps the stage and status it had, and `code` says what stopped
the ticket: `no-progress`, `claude-failed`, `usage-limit`, `api-unreachable`, `claude-signed-out`, `ci-pending`, `base-failing` (the base fails the same checks; the job waits in `ci`), `waiting-on-ticket` (the job waits on another ticket in its stage), `github-unreadable`, `needs-human`,
`unverified-merge`, `ticket-open`, `reland-refused`, `merge-no-answer`, `ownership` (another
session held the job), `error` (any other `orch` refusal), any `mergeJob` block code
(`MERGE_BLOCKS` in `src/core/workflow.ts`, listed under [Merging](#merging)), or `merge-blocked`
when `mergeJob` blocked without a code. A stop on request (`orch stop`, `orch stop next`, Ctrl+C)
writes no `runner.stopped`, and neither does a cancelled job. Asking again when nothing happened
since (the same code and reason are the job's last news) adds no second one. What each code
means and how to act on it: [operations.md](operations.md#runner-events-on-the-job).

`runner.handoff` says the stop it names was continued by the new build with no person involved;
a person's own `orch resume` never writes it. Only the intervention attribution reads it
(decision 2026-12-08-handed-off-rebuild-stops-are-not-interventions).

A gate refusing a session's job command is written to the job too, by the session that was
refused, under the lease it holds (decision
[2026-12-08-gate-refusals-on-the-job](decisions/2026-12-08-gate-refusals-on-the-job.md)). It is
evidence only, like `runner.session`: nothing decides from it.

| Event          | Written                                                                                                       | Payload                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `gate.refused` | when `orch job artifact add`, `orch job review record`, or `orch job transition complete` is refused (exit 1) | `command` (`artifact add`, `review record`, `transition complete`), `stage`, `message` (the printed error, verbatim) |

Whenever the controller leaves a job it releases it, a job waiting in `needs-human` included, even
when the session that escalated exited without releasing. It records and releases only a job it
holds or nobody holds: a job another session holds is left exactly as it is, with nothing written
to it. A person then decides a `needs-human` job on the dashboard (Approve to a stage, Request
rework, Request review, Accept policy, which also returns the job to the stage it was escalated
from unless that is spec, Accept delivery, Cancel) and runs `orch do <ticket>`, which
continues the same job; `orch start` afterwards goes on with the queue. Deciding with
`orch factory resume <job> --to <stage>` instead works the same way: it gives the job up again at
once (`token: null`, `--release` is redundant but accepted), so `orch do` can continue it. To continue a spec the challenger rejected three times, edit
`<artifactDir>/spec.md`, choose Resume at spec (or `orch factory resume <job> --to spec --release`),
and run `orch do <ticket>`: after a human resume to spec, a spec.md that differs from its
registered content is registered by the next plan and challenged again.

While its Claude child runs, the controller keeps that job's `orch-runner` lease live from its
session heartbeat, and renews nothing for a job another session holds or after the child exits.

`orch stop next` is read at the ticket boundary. `orch stop` (or Ctrl+C) terminates the Claude
process the controller started, releases the job in the state it was in, and leaves the session
for `orch resume`; with no controller alive it discards an interrupted session instead. Neither
cancels anything.

State lives in a slot per scope: `runner-lock/` (one small file per session; the highest number
is the current lock), `runner.json`, `runner.stop-next`, and `runner.stop-now`. The whole-queue
controller's slot is those files in `<data>/`; a repository's is the same files plus `scope.json`
in `<data>/runners/<key>/`.
`sessions.jsonl` in the same slot is an append-only record of every run's start, resume, and end
(with its code and counts), closing a killed run as `interrupted` at the next start, resume, or
discard; it is evidence only (decision 2026-11-29-controller-session-log). Between a run's
boundaries it also holds `wait` (start and end of each limit, outage, checkout, and queue wait),
`take`, and `admission` lines (decision
[2026-12-04-controller-records-waits-and-admission](decisions/2026-12-04-controller-records-waits-and-admission.md)).
`runner.json` holds what the session was asked to do, the tickets in flight (`inFlight`, in
admission order, each `{ ticketId, pick, jobId }`; at most two, under CI overlap), and the Claude
children that have not exited (`children`, each `{ pid, startedAt, jobId }` with the job it was
started for; zero or one, since nothing starts a second); a record an older `orch` wrote with one
`child` field reads as a list of zero or one, and one with scalar `ticketId`, `pick`, and `jobId`
reads as one entry. Everything else `orch status` prints is read from the job
row. After a crash, `orch resume` takes each ticket in flight again (`runLoop`), uncounted, which
continues the same job or
finishes the same merge, and then goes on as the session was configured. It refuses while a
recorded child PID is alive and is still the child, checked for each recorded child: `childIdentity` (`src/ops/runner-state.ts`)
reads the OS start time of the process at that PID (`processStartMs` in `src/core/exec.ts`:
`Win32_Process.CreationDate` on Windows, `ps -o lstart=` elsewhere) and compares it with the
recorded `startedAt`. Inside the window (10 s before to 60 s after) it is the original child and
resume and `orch stop` refuse; outside it the PID was reused and they go ahead. When the start time
cannot be read (unsupported, error, timeout) the answer is unknown and they refuse. The refusal
names the PID, the recorded start, and an inspect command: end the process yourself if it is
Claude and rerun, or use `--force` only if it is another program. `orch` never signals or adopts
it. `orch status` and the dashboard keep the cheap PID-and-boot check, so they may still say "may
still be running" for a reused PID. `orch start` and `orch do` refuse while an interrupted session
exists.

A live controller can look dead: after the machine sleeps past the stale threshold its heartbeat
is old until the next beat, and a starter in that window takes the next generation. So the holder
checks its own lock before every write and every job step (runner state, claim, release, event,
transition, CI read, merge, dispatch, launch). A controller that finds a higher generation than
its own stops at once: it kills the Claude process it started, waits for it to exit, writes
nothing more, and exits 1 with "Another factory controller took the lock". The job keeps its
`orch-runner` lease for the controller that has the lock, and `orch resume` continues the session
(decision 2026-11-21-controller-checks-its-lock).

A ticket of a repository without the merge opt-in runs to a ready PR and is passed over at
`not-authorized`, waiting for a person's Merge. The session takes it again once the repository is
in `mergeRepos`, or once a dashboard Merge on a moved base reopened its job. Session files written
before this change may still list tickets skipped for the opt-in; `orch resume` keeps them passed
over until the opt-in is enabled or a new session starts.

### Two repositories at once

One controller per repository may run at a time (decision
2026-11-25-one-controller-per-repository): `orch start --repo A` in one terminal and
`orch start --repo B` in another, each one ticket at a time, or two when the user's
`maxJobsInFlight` for that repository is 2 (CI overlap, decision 2026-12-03-ci-overlap-mode,
[ci-overlap.md](ci-overlap.md)), or up to four, each with its own Claude child, where the user
also set `maxChildren` ([parallel-children.md](parallel-children.md)). `orch do <ticket>` takes the slot of
its ticket's repository, so it is refused while a controller covers that repository and allowed
while only another repository's runs.

A scope is the repository's remote identity, or its Git common directory when it has no `origin`
(`runnerScope` in `src/ops/repo.ts`), so another clone of the same remote and a linked worktree
are the same scope. Two slots overlap when either is the whole-queue one or both recorded the same
common directory (`scopesOverlap`); the latter keeps one checkout one scope when its `origin`
changes under an open session. A starter claims its own slot's next generation, records its
scope, then looks at every overlapping slot and gives the generation back when one has a live
controller or an unfinished session. Two overlapping starters racing may both be refused; both
are never admitted. A root `runner.json` left by an older `orch` is the whole-queue slot's
session, whatever its `repo`.

`orch stop`, `orch stop next`, and `orch resume` take `--repo <path>`. Without it, stop acts on
the one live controller, else on the one interrupted session, and resume on the one interrupted
session; with several they exit 2 and list them. Naming a repository with no open session exits 1
and lists the open ones. `orch status` prints one block per controller.

What two controllers cost:

- They share one Claude account's usage limit, so a long run reaches it sooner; each controller
  then waits for the reset on its own, at most 12 hours, before it ends its run resumably.
- Ticket priority is per repository: a lower-priority ticket in one repository can run while a
  higher one waits in the other.
- Every controller's gates run the installed build. Rebuilding `dist/` (from `main` only) while
  any controller runs changes the gates under it and halts every one of them (`orch-rebuilt`);
  each then hands its session to the new build's `orch resume` in its own terminal (decision
  2026-11-26-rebuilt-controller-hands-off). This matters most when one controller works on the
  `orch` repository itself.
- Machine load grows: builder and reviewer runs of the two repositories overlap, while
  verifications still run one at a time, machine-wide.
- `orch backup restore` refuses while any controller lives.

### Claude Code configuration

The controller starts the `claude` it finds on PATH, with the prompt and the permission rules as
separate arguments. That needs a real executable: on Windows a `claude.cmd` or `.bat` shim (what
an npm global install provides) is started by `cmd.exe`, which parses its command line as text,
and a multi-line prompt and rules such as `Bash(orch *)` cannot be passed through it safely. Such
a shim is refused before anything starts. Install the native build (`claude.exe`) and put it
first on PATH (`orch doctor` checks that a `claude` is found). It must be signed in (run `claude`
once), and the `factory` skill and agents must be installed (`orch install`).

The session's permissions come from the user's `<config>/factory.json` only, never from a
repository. The base list is `runnerClaudeArgs`; its default is what a Node repository's factory
run needs:

```json
{
  "runnerClaudeArgs": [
    "--permission-mode",
    "auto",
    "--allowedTools",
    "Bash(orch *)",
    "Bash(git *)",
    "Bash(npm *)",
    "Bash(npx *)",
    "Bash(node *)",
    "Bash(cd *)"
  ]
}
```

A repository whose builder runs other tools should have them added. A command outside the list
is left to auto mode's judgement, and in a headless session nobody is there to approve one it
declines, so the job can stop moving. Add rules without restating the defaults:

```json
{
  "extraAllowedTools": ["Bash(make *)"],
  "repoAllowedTools": {
    "github.com/acme/web": ["Bash(pnpm *)"],
    "github.com/acme/engine": ["Bash(cargo *)"]
  }
}
```

`extraAllowedTools` applies to every repository; `repoAllowedTools` applies only to the
repository with that identity (the `github.com/owner/name` form `mergeRepos` uses). A session's
arguments are derived in this order (`runnerArgsFor` in `src/core/roles.ts`): the base
(`runnerClaudeArgs` if set, else the defaults), then `extraAllowedTools`, then the repository's
`repoAllowedTools`, each rule skipped when already allowed, inserted after the last value of the
base's `--allowedTools` group (a base without one gets `--allowedTools` and the additions
appended). `runnerClaudeArgs` replaces only the default list: the additions still apply on top of
it. A rule is a non-empty string that never starts with `-`, so it cannot become a flag. After
these arguments the controller always adds `--add-dir <the job's artifact directory>`, so the
agents' Writes of their result files there are not left to auto mode's judgement (decision
2026-12-26-artifact-dir-is-a-working-dir); it is not an `--allowedTools` rule and
`orch init --check` does not list it.

`orch init --check` prints the effective list for the repository (`allowed`) and, when the policy
is ready, every check executable that list does not cover (`uncovered`): covered means a `Bash`,
`Bash(*)`, `Bash(<exe> *)` or `Bash(<exe>:*)` rule, or a permission bypass in the arguments. An
uncovered executable caps the readiness grade at B and adds an advice line naming the exact
`repoAllowedTools` setting and file that close it. `orch verify` runs a repository's own checks
whatever is listed here: the allow-list is only about what the agents may run while they work.

## Session notices

A running session is never messaged; it learns of outside events on its next `orch factory
next|status` (decision 2026-11-19-session-notices-are-pulled-on-next). `plan.notices` lists them,
and the text output prints them as a `Notices:` block above `Next:`:

| Kind           | Shown while                                                            |
| -------------- | ---------------------------------------------------------------------- |
| `base-moved`   | the worktree is behind its base ref (unfinished, not `needs-human`)    |
| `pr-merged`    | `prState` is `merged`                                                  |
| `cancelled`    | the job has a `job.cancelled` event (who and why, from that event)     |
| `fetch-failed` | `next`/`status` tried to fetch `origin/<base>` and failed (15 s limit) |
| `message`      | a `notice.posted` event newer than the largest acknowledged `through`  |

`next` and `status` call `planJobFresh`, which fetches the base branch into the job's repository
first when the job is unfinished, has a worktree, and has an `origin`; the dashboard, mail, and the
recovery worker call `planJob`, which never fetches, so their `base-moved` uses the last fetched
ref. In `review`, `base-moved` says to integrate after the round completes.

`orch job notice post <id> --message <m> [--by <name>]` posts a message without a token (actor
`human` by default, at most 100 characters; text at most 2000 characters; control characters and
line breaks become spaces; refused on a completed or cancelled job). It changes
no revision or lease. `ops/actions.ts` `postNotice` is the one write path, for the dashboard's
prompt box later. The owner acknowledges with `plan.noticeAck`
(`orch job notice ack <id> --through <event-id> --token <t>`), which records `notice.acked`;
`through` must be one of the job's `notice.posted` events. Event ids are global and increasing, so
acknowledging an older id after a newer one never brings a message back. `plan.commands` never
carries the ack; `plan.noticeAck` is null when nothing is unacknowledged or the job is finished.

## Status mail

Optional (decision 2026-11-17-mail-reports-built-in-smtp-client; settings in
[operations.md](operations.md#email-reports)). `src/integrations/mail.ts` is the generic sender: config from `<config>/mail.env` and
`MAIL_*`, and a `node:tls` SMTP client (implicit TLS, AUTH PLAIN or LOGIN, one base64 UTF-8 text
part, no retry). `orch mail report` exposes it without opening the database.

Job reporting lives in `src/ops/mail.ts`. The CLI (`job`, `factory`, `worktree`, `gh`, `verify`),
the dashboard action route, and each recovery-worker pass take a watermark (the highest event id)
before the operation and call `reportJobMail` after it, also when it threw. For every job with
`REPORTED_EVENTS` (`src/core/mail-report.ts`) after `max(job.mailCursor, watermark)`. Those are
only the events where a person must act or the outcome is final: `job.blocked`, `job.cancelled`,
`job.interrupted`, `recovery.failed`, `verification.flaky`, `runner.stopped`, and `pr.merged`; a
refused merge (`pr.merged` with `ok: false`) is dropped from the batch, so only the confirmed merge
is mailed. Job creation, stage starts, completions, and failures, resume, rework, and job
completion are not mailed (a failed stage that matters ends in `job.blocked` or `runner.stopped`).
A job with acceptance items not yet accepted (and not merged, superseded, or cancelled) adds one `Acceptance:` line to what
it needs, with the count and `http://127.0.0.1:<port>/#/jobs/<id>?panel=acceptance`, which opens
the job page at its panel ([Acceptance items](#acceptance-items)). Under it, `acceptanceMailLines`
in `src/ops/acceptance.ts` lists each unaccepted item, indented, in the wording of `acceptanceLines`
(id, state, kind, target, instruction), then, for an item produced for the head (not `missing`),
its text evidence under each file name, indented further. A `document` copy is text whatever its
extension when its bytes decode as UTF-8 without error and hold no NUL byte (`documentText` in
`src/core/mail-report.ts`), so a `.ts`, `.yml`, `.html`, or `.svg` copy is shown in the mail though
the panel offers the last two as downloads; otherwise one line says it is not text. For the other
kinds only the files the panel shows as text (`.md`, `.txt`, `.log`, `.json`, `.csv`: a question's
`answer.md`, a video's `transcript.md`) are shown; images, videos, and other artifacts are not
mentioned. Each file is excerpted (`excerpt`) to its first `EXCERPT_LINES` (40) lines and at most
`EXCERPT_CHARS` (2,000) characters, with control characters other than tab replaced, and one
`[cut: ...]` line when it was shortened. Bytes are read only through `acceptanceBytes`; a file
missing or changed on disk is one `could not be read` line and never stops the mail.
A batch with the confirmed merge adds the receipt under the PR line: `Merged: <merge commit>` and
the cost line `costLine` in `src/ops/run-report.ts` prints for the end-of-session summary.

1. claim: one immediate transaction moves `jobs.mailCursor` to the batch's last event id only if
   it still holds the value read, so concurrent processes send a batch at most once;
2. compose: subject `<prefix> <id>: <title>` (kept in `mailSubject` from the first send) and a body
   with an outcome emoji, status, and stage on its first line (the inbox preview), every `STAGES`
   entry marked done, current (with the outcome emoji), or pending, with the spec challenge as one
   indented line under `spec` (`    spec challenge: PENDING | CHANGES | PASS`, plus
   ` (spec revised)`; `specChallengeState` in `src/core/workflow.ts` from the artifact rows, absent
   for a fast job, before `spec.md`, and for a job past spec with no challenge), the PR, each event prefixed by
   its kind's emoji with its `reason`, and the status command. The emoji table is in
   `src/core/mail-report.ts`; the subject carries none, because a changing subject splits the thread;
3. send, as a reply to `mailLastId` with `References: <mailThreadId> <mailLastId>` once a thread
   exists;
4. record `mail.sent` (`messageId`, `inReplyTo`) and the thread ids, or `mail.failed` (`error`,
   never credentials).

Mail columns and events are metadata: no owner check, and `revision`, `updatedAt`, and the lease
are untouched, so an owner's `--revision` guard never sees them. A failure is never retried (the
claim already moved the cursor) and never changes the command's output or exit code; text mode
adds one stderr line `orch: mail report for <id> failed: <message>`. Without configuration the hook
only reads the watermark. Events written outside these hooks are not caught up later: the next
report starts after its own watermark. A job's thread starts at its first mailed event, which for
a job that never needed a person is its merged receipt.

## Worktrees

Each job gets one isolated Git worktree and branch, created from the job's base branch:

```sh
orch worktree create <id>            # <data>/worktrees/<repo slug>/<id>, branch factory/<id>-<title slug>
orch worktree show <id>              # branch, HEAD, dirty files, commits and changed files vs base
orch worktree adopt <id> --path <d>  # record an existing worktree of the same repository instead
orch worktree integrate <id>         # merge origin/<base> (or local base) into the job branch
orch worktree remove <id> [--repo <clone>]  # delete the directory; refused while dirty; branch kept
```

- Worktrees live under the runtime data directory, never inside a project checkout, and many
  repositories and jobs coexist (`worktrees/github.com-acme-alpha/job-1a2b3c4d`).
- `create` is idempotent: an existing worktree on the right branch is confirmed, a directory that
  vanished is recreated on the surviving branch, and a foreign directory at the path is an error.
  The checkout used is the job's recorded `repoPath` (or `--repo <other clone>`). The job's own
  repository is recognised by its Git common directory (so the checkout and every linked worktree
  qualify, whatever happened to `origin` since); another clone qualifies only when its `origin` is
  the job's recorded identity.
- `adopt` validates that the directory is the top level of a worktree of the same repository, on a
  branch, and not the primary checkout. Two jobs can never share a worktree or a branch; the
  database refuses it.
- `remove` and `integrate` refuse to run over uncommitted changes; `integrate` aborts cleanly on a
  conflict and reports the files, leaving the worktree exactly as it was. The branch and its
  commits are always preserved; `orch` never deletes uncommitted or unpushed work.

**Base integration** records an `integrations` row before Git runs (job HEAD, base ref and SHA,
merge base, the approval commit, the valid verification run) and completes it afterwards (result
HEAD, conflicts, files changed by taking the base, and `material`: files whose merge result matches
neither parent, from `git diff-tree --cc`). Outcomes: `up-to-date` (no commit), `merged`, `conflict`
(merge aborted), `interrupted`. In the `approve`, `pr`, or `ci` stage a conflict, or a merge with
material edits, moves the job back to `build` (`rework`): the builder merges and resolves, and the
result is verified, reviewed, and approved again. A clean merge only needs a fresh `orch verify` on
the new commit, except in `ci`, where it reworks too: only the `pr` stage pushes, so the new head
comes back through verification, approval, and `pr` to the same PR. Under `ci` authority a clean
merge in the pre-review `pr` pass keeps `simplify.md` valid: review judges the merged head, which
follows the simplified one by that clean merge only. A base-integration rework never
spends a CI repair (a base conflict is not a CI failure), so a job whose repairs are exhausted still
goes to `build`. A completed job cannot rework; the dashboard's Fix merge conflicts re-lands it as a
new job instead (`docs/dashboard.md`).
On resume, a row left `started` is reconciled from Git: a half-done merge (`MERGE_HEAD`) is
aborted, a merge that completed but was never recorded is recorded, anything else is marked
interrupted; the merge is never blindly retried. Delivery (`gh push`, `gh pr create`) then requires
that every commit since the approval is a merge with no material edits, that the policy has not
drifted without authorization, and that the latest verification run is valid for the pushed HEAD.

- `create`, `adopt`, `remove`, and `integrate` require the job's owner token; `show` is read-only.
- A job created from a linked worktree (`orch factory dispatch`, `orch factory start`, or
  `orch job create`, with `--repo` or the current directory inside it) records the primary
  checkout as `repoPath`, so that worktree stays adoptable (`jobRepository` in
  `src/ops/repo.ts`).
- Without `--base` a new job's base is the default branch of `origin`, whatever branch the
  checkout is on: the branch origin's `HEAD` names, else the local `refs/remotes/origin/HEAD`,
  else (no origin, or one never fetched) the primary checkout's current branch. Readiness at
  dispatch is judged on the policy committed at that base, not on the working tree, when another
  branch is checked out. A controller logs the base before its first job in a repository and
  `orch status` prints it (decision
  [2026-12-26-new-job-base-is-origin-default-branch](decisions/2026-12-26-new-job-base-is-origin-default-branch.md)).

**Ownership is advisory at the filesystem level.** The CLI enforces that only the owner records
changes about a job, but any process with filesystem access (including a subagent pointed at the
wrong directory) can write into another job's worktree, the initiating checkout, the artifact
directory, or the SQLite file itself. What the CLI can do is refuse to count such writes as
progress: evidence is accepted only from a clean worktree at a recorded HEAD, re-hashed at every
gate, and the plan reports dirty files in both trees. Skills pass the worktree path explicitly to
every subagent. A worktree on the base branch, or inside the initiating checkout, cannot be adopted.

## GitHub integration

`orch gh` wraps the GitHub CLI (`gh`, authenticated with `gh auth login`). No GitHub SDK, no
tokens handled by `orch`.

```sh
orch gh repo [--repo <path>]            # nameWithOwner, default branch, identity for a checkout
orch gh issue <#N|N|url> [--repo <path>]
orch gh push <id>                       # git push --set-upstream origin <job branch>; never force
orch gh pr create <id> --body-file <md> [--title <t>]   # draft PR, or the existing open one
orch gh pr status <id>                  # state, draft/ready/merged/closed, CI rollup; recorded with --token
orch gh pr status <id> --record [--session <name>] [--force]   # Refresh PR from the CLI: records a merge made on GitHub, closes the ticket
orch gh ci <id> --token <t>             # ci stage: GitHub's verdict for the exact PR head, acted on (see above)
```

Before pushing or creating a PR, `orch` checks that the job is in the `pr` stage, that
`decision.md` is a registered `APPROVE` tied to a commit, that every commit since that commit is a
base-integration merge (`rev-list --no-merges <approved>..HEAD ^<base>` is empty), that the job
branch is not the base branch, that GitHub's repository for the checkout matches the job's
identity, that the base branch exists on `origin`, and (for the PR) that `origin/<branch>` equals
the worktree HEAD. Dispatch (`orch factory dispatch`, the controller's, and `orch factory start`)
and a person's return of a job to `pr` (dashboard Resume, Approve, or a choice) check the base
branch on `origin` too, and refuse with the push command when origin answers without it; a
repository whose `origin` was never fetched, or that does not answer, is not refused there.
An open (or merged) PR for the
branch with the same base is reused instead of creating a duplicate. The PR is recorded on the job
(`prUrl`, `prState`) together with the CI rollup (`ciStatus`: `none`, `pending`, `passing`,
`failing`) but no head (`ciHead` is written by `orch gh ci` alone). `orch` never force-pushes, and marks the
PR ready only after `orch gh ci` completes the job (or, with `verification.preReviewChecks`, in the
approved `pr` pass); a recorded draft PR is not a passing CI run, which is what the `ci` stage then establishes.
Merging a completed job is `mergeJob` ([Merging](#merging)), not the factory session: a dashboard
Merge click, or `orch job merge` and the controller where the repository is opted in to
`mergeRepos`. After completion, `prState` (`draft`, `ready`, `merged`, `closed`) changes
only from GitHub's answer: the dashboard's Refresh PR, `orch gh pr status <id> --record` (the same
operation under a short lease of its own, no token needed), and `orch gh pr status <id> --token`
re-read the PR and keep the completed verdict's `ciHead` and `ciStatus` (`refreshPr` and
`refreshAs` in `src/ops/merge.ts`; the pure rule is `refreshDecision` in `src/core/workflow.ts`).
An open or closed PR is recorded as `prState` (event `pr.observed`). A PR GitHub reports merged,
on a finished job (completed or cancelled) and only when it is the job's own PR, is recorded as a
merge through `recordMerge`, exactly as `mergeJob` records one, with `source: refresh-pr` on the
`pr.merged` event: a person merged it on GitHub. That record closes the job's ticket unless the
job was superseded, another job is working on the ticket, or a checklist item is unchecked; a
merge at another head than the verified one still closes it and is recorded `verified: false`
with both heads. A refresh never merges, never marks a PR ready, and needs no merge opt-in. On a
job waiting in `needs-human` only `prState` is recorded: Accept delivery finishes the job, and a
Refresh PR after it records the merge and closes the ticket. Once a merge is recorded a further
refresh is refused. `--record` is refused on a running job and with `--token` (decision
[2026-12-04-refresh-pr-records-a-merge](decisions/2026-12-04-refresh-pr-records-a-merge.md)).
`orch gh ci` reads check runs and statuses with `gh api` for the head SHA (not the PR rollup), the
base branch's protection and rulesets for the required list, and Actions job logs for failures.

Tests never call GitHub: setting `ORCH_GH_SHIM=<file.cjs>` makes `orch` run `node <file> <args>`
instead of `gh`, and the suite uses a stateful shim plus a local bare repository as `origin`.

## Merging

A completed job is not a merged one, and a merged PR is not a closed ticket. Merging is one
operation, `mergeJob` in `src/ops/merge.ts`, reached by the dashboard's Merge and by:

```sh
orch job merge <id> [--json] [--session <name>] [--force]
orch factory config merge enable|disable|status [--repo <path>]
```

**Authorization.** A click on the dashboard's Merge is a human's decision and needs nothing else.
`orch job merge` is refused (`blocked`, `not-authorized`) unless the repository was opted in with
`orch factory config merge enable`. The opt-in is a list of repository identities (`mergeRepos`)
in your own `factory.json` in the orch config directory (`orch factory config` prints its path): off
by default, per repository, never read from a repository, and never set by `orch install`, a
migration, or a job. It lifts no gate below. Recording a merge GitHub already made needs no opt-in.

**Eligibility.** Every call reads the PR from GitHub and decides from that answer and the job row
(`mergeDecision` in `src/core/workflow.ts`); nothing recorded earlier about the PR is trusted. A
new merge needs all of:

- the PR belongs to the job's repository, targets `job.baseBranch` (whatever that branch is; the
  repository's default branch is never substituted), and comes from `job.branch`, not a fork;
- the job is `completed` by a passing CI verdict (`ciHead` set, `ciStatus` `passing`; not a human
  close-out, not a merge before CI) and no job superseded it;
- the PR is open, not a draft, its head is exactly `ciHead`, and GitHub reports it `MERGEABLE`;
- `ciHead` contains the current tip of the base: GitHub's compare
  (`repos/<repo>/compare/<base>...<ciHead>`, the base URL-encoded) answers `behind_by` 0. Neither
  the local clone nor `mergeStateStatus` is consulted. No usable answer (a 404, a failed call, a
  missing or non-numeric `behind_by`) is `waiting`. A base that moved (`behind_by` above 0) is the
  `base-moved` step, checked after every refusal above and after a `CONFLICTING` PR, which still
  re-lands (decision 2026-11-24-merge-requires-current-base).

**A moved base.** Under the lease, in this order: when another unfinished job holds the ticket, the
result is `blocked` `reopen-refused` and nothing is integrated. Otherwise `integrateBase` merges the
base into the branch while the job is still completed (a clean merge commit, never a rebase). Only
once that merge commit exists is the job reopened from `completed` to `pr`/`pending`
(`job.reopened` with the reason, `fromHead`, `mergeHead`, `baseSha`, and `kind`; `completedAt` cleared);
a merge with material edits then reworks to `build` as an integration in `pr` does. The controller
(`orch do`, `orch start`) then runs `/factory <job>` for `pr` like any delivery (with a fresh
`orch verify` on the merge commit, unless the repository opted in to base-merge-ci and the merge
qualifies, see [Verification evidence](#verification-evidence)), and a later merge
happens only at the new `ciHead`. A conflict is not reopened: it re-lands (or is `blocked`
`conflict` where re-landing was not asked for). When an earlier call made that merge commit on the
verified head and died before the reopen, the next call finds the base already in the branch and
reopens at the recorded commit instead of merging again. Any other `up-to-date` integration (origin and GitHub
disagree) is `error` and safe to repeat; a missing worktree, a dirty tree, or a Git failure is
`reopen-refused`. Each reopen has a kind, recorded as `kind` on `job.reopened`: `expected` when
every first-parent commit the base gained over `ciHead` is a verified orch merge of the same
repository (GitHub's compare of `ciHead...base`, read only when the base moved), else `external`
(an older event without `kind` counts as external). A job is reopened at most twice for external
moves (`MAX_BASE_REOPENS`) and at most six times for expected ones (`MAX_EXPECTED_BASE_REOPENS`);
one more move of a kind whose budget is spent is `base-moving`, a step only a person takes
(decision 2026-12-02-expected-base-moves-have-their-own-budget). The reopen is a storage rule of its own, not an
`orch job transition` action, and refuses a job not completed by CI, superseded, or without an
open PR. The base can still move between the compare read and `gh pr merge`
(`--match-head-commit` pins only the head); orch does not close that window, and there is no merge
queue.

**The merged tree.** Once GitHub's second read says MERGED (on the `merge` step and on the `record`
step for a merge GitHub already made), `mergeJob` reads the merge commit and the verified head from
GitHub (`gh api repos/<owner>/<repo>/git/commits/<sha>`, never the local clone) and compares their
trees (`mergedTreeVerdict` in `core/workflow.ts`). `pr.merged` records `baseSha` (the merge commit's
first parent), `verifiedTree`, `mergedTree`, `treeMatches`, `reason`, and `assurance`. The merge is
`verified` only when the merged head is `ciHead` and the trees are equal. A different tree means the
base moved in the window: the merge is recorded with `verified: false`, the ticket stays open,
`orch job merge` exits 1, the controller's outcome is `unverified-merge`, and the reason names the
merge commit and the next step (run the base's checks on it, or revert it). A commit GitHub cannot
read is the same, with `treeMatches: null`; it is never assumed to match, and nothing retries it.
`assurance` is `prevented` when the base branch requires an up-to-date head (classic protection
`strict`, or a ruleset with a strict `required_status_checks` or a `merge_queue` rule, from
`branchRuleFacts`), so GitHub could not merge a tree nobody checked; otherwise, or when the rules
could not be read, it is `detected`: orch finds a moved base after the merge, it does not prevent it.
The first `pr.merged` evidence for a merge commit is final: a repeat call reports it and never
re-reads, upgrades, or closes the ticket from a fresh comparison. One deliberate exception closes a
ticket on an unverified merge: a merge a person made on GitHub that Refresh PR (or
`orch gh pr status --record`) finds on a finished job closes its ticket even when it is recorded
`verified: false` (decision
[2026-12-04-refresh-pr-records-a-merge](decisions/2026-12-04-refresh-pr-records-a-merge.md)).
`orch job merge`, `orch do`, and `orch start` still leave the ticket open on an unverified merge.
After a merge is newly recorded,
the PR body is rewritten once more with the receipt. A failure never undoes the merge: it is
recorded as `receipt.failed`, named in the result's reason, and retried with `orch job receipt <id>`.

The merge is `gh pr merge <url> --merge --match-head-commit <ciHead>`: a merge commit GitHub
refuses if the head moved. There is no `--admin`, `--auto`, squash, rebase, or branch deletion, so
branch protection decides; a refusal is reported with gh's message and recorded (`pr.merged`,
`ok: false`).

**Outcomes** (`outcome` in the JSON; the text output starts with it). The command exits 0 only for
the first two, and only with `verified: true`: a merge recorded as unverified exits 1.

| `outcome`        | meaning                                                                                            |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `merged`         | this call merged the PR, GitHub confirmed it, and the evidence is recorded                         |
| `already_merged` | GitHub had merged it before (an earlier call, the dashboard, a person); the record is complete now |
| `waiting`        | GitHub reports mergeability `UNKNOWN`; nothing was attempted or held, call again                   |
| `reland`         | the PR conflicts; `relandJob` was created to replace this job                                      |
| `base-moved`     | the base moved after CI passed; it was merged into the branch and the job reopened into `pr`       |
| `blocked`        | refused, with a `code`; calling again changes nothing until that state does                        |
| `error`          | a tool or GitHub failure left the outcome unknown; calling again is safe                           |

`blocked` codes: `no-pr`, `not-completed`, `wrong-completion`, `no-ci-evidence`, `superseded`,
`wrong-repository`, `wrong-base`, `wrong-head-branch`, `pr-closed`, `pr-draft`, `head-changed`,
`awaiting-acceptance` (an acceptance item of the job is not accepted for the verified head; see
[Acceptance items](#acceptance-items); a human's click does not lift it),
`workflow-changed` (GitHub's file list for the PR, `pulls/<n>/files`, adds, edits, deletes, or
renames (either side) a file under `.github/workflows/`, or names exactly `.github/workflows` or
`.github` (a symlink or gitlink in place of the directory), matched case-insensitively; or GitHub
could not answer, or the list is shorter than the PR's `changedFiles`; local Git is not consulted;
only the dashboard's Merge, a human's click, proceeds; decision
2026-11-22-workflow-changes-need-a-human-merge),
`human-review-required` (the repository's `humanReview` command asked for a person at the verified
head, or the policy declares the command and no answer is recorded for that head; the user's
`mergeRepos` opt-in does not lift it, only the dashboard's Merge proceeds; see
[Human-review command](#human-review-command)),
`not-authorized`, `conflict` (only where re-landing was not asked for: the dashboard's Merge),
`second-conflict`, `reland-refused`, `base-moving` (the base moved again after two external or
six expected reopens, the reason names which; a person merges), `reopen-refused` (a moved base, but the job could not be reopened: another job holds
the ticket, or the base could not be integrated), `github-refused`. The result also carries `jobId`,
`ticketId`, `prUrl`, `base`, `prHead`, `verifiedHead`, `mergeCommit`, `verified`, `ticket`, and
`relandJob`.

**Evidence and retries.** GitHub is the authority on whether a merge happened. After the merge
command, whatever it exited with, the PR is read again, and only `MERGED` with a merge commit is
recorded: `prState` `merged` and one `pr.merged` event with the merged head, the merge commit, the
verified head, `verified` (the two heads are equal), the base, the PR URL, and the ticket id.
Because every call starts from GitHub's answer, a call after a timeout, a crash between the merge
and the write, or a merge made elsewhere records it and merges nothing; a repeated call after that
writes nothing at all. A PR merged at a head other than `ciHead` is recorded as observed with
`verified: false`. Nothing is run on the merged result: verified means GitHub merged the commit CI
passed on.

**The worktree.** Once a call records a verified merge, it removes the job's worktree the way
`orch worktree remove` does, in the same episode: the branch is kept and `worktree.removed` is
recorded. A dirty worktree, or one Git cannot remove, is left in place with a `worktree.kept` event
naming the path and the reason; the merge result is the same either way, and its `reason` ends with
"Removed the worktree <path>." or "Kept the worktree <path>: <why>.". An unverified merge, or a
repeat call that records nothing, leaves the worktree alone.

Git removes the worktree with long paths enabled (`git -c core.longpaths=true worktree remove`), so
a deep `node_modules` path on Windows does not stop it. A job worktree directory
(`<data>/worktrees/<repo>/<job>`) that Git left without its `.git` is finished by the same call or
a later one, which records `worktree.removed`; any other path that is not a worktree is kept
(decision
[2026-12-09-finish-a-half-removed-job-worktree](decisions/2026-12-09-finish-a-half-removed-job-worktree.md)).

**The ticket.** In the transaction that records the merge, the job's ticket is closed when the
merge is verified, the job is not superseded, no other job is working on the ticket, and its body
has no unchecked Markdown task item (`- [ ]`). Otherwise its status stays as it is and the reason
is recorded once on the ticket (`ticket.job-merged`, listing the remaining items); a ticket someone
already closed, dropped, or marked duplicate is not touched. The merge never ticks a box: the
approve stage did (see below); otherwise tick what was delivered (`orch ticket edit`) and run
`orch job merge` again, or close the ticket with `orch ticket done`.

**Conflicts.** A completed job cannot rework, so a `CONFLICTING` PR is re-landed: one new job with
`(re-land)` in its title, the same ticket, and the old job marked superseded, all in the
transaction that creates it. Its branch starts at the superseded job's branch head (local, else
`origin/<branch>`; `worktree.created` records `from`), so the reviewed commits are its ancestors.
In `build` the builder merges the base, resolves the conflicts, and commits the merge; until then
the `base-moved` notice and the plan say not to run `orch worktree integrate` (in spec or build a
conflicting integrate only aborts and records the conflict). When that branch is not found, the
re-land starts from the base and the plan says the work is re-implemented. It goes through the
whole factory and is merged like any job, the resolution reviewed as new code. The superseded job
never merges and its PR is left open (orch closes no PRs). A re-land that conflicts
again is `second-conflict`: no third job.

**Ownership.** The read and the decision need no lease, so a refusal or a wait claims nothing. A
step that writes claims the job for one short episode under the caller's session (the dashboard,
or a per-process `orch-merge-<pid>`), reads GitHub again inside it, and releases; another
session's live lease is exit 4. There is no merge queue, lock, or background service: merges of
different jobs are independent, GitHub serializes them, and whatever runs jobs unattended calls
this one command and retries on `waiting`
(`docs/decisions/2026-11-20-orch-job-merge.md`).

### Acceptance items

Some work only a person can judge: how a screen looks, a recorded run, the wording of a document,
the answer to a question. A ticket names that evidence, the job produces it, and the merge waits
until the person accepts it (decision
[2026-12-05-acceptance-items-gate-the-merge](decisions/2026-12-05-acceptance-items-gate-the-merge.md);
every rule is in `src/core/acceptance.ts`).

**Declare.** A section `## Acceptance items` in the ticket body, one line per item
(`- <kind>[ <target>]: <instruction>`; see [tickets.md](tickets.md#acceptance-items)). `createJob`
copies the items onto the job in its insert transaction as one `acceptance.declared` event, ids
`a1..aN`; editing the ticket afterwards changes no existing job. A session may add an item the
ticket did not anticipate with `orch job acceptance propose <job> --kind <k> [--target <t>]
--instruction "<one line>" --token <t>` (`acceptance.proposed`, `source: agent`, at most 10 per
job). A proposed item gates exactly like a declared one, and nothing removes or edits an item.
`orch factory next|status` lists the items with their state and where their files go
(`plan.acceptance`), and `orch job show` prints the same view.

**Produce.** An item's files live under `acceptance/<id>/` in the job's artifact directory and
are registered with `orch job artifact add <job> acceptance/<id>/<file> --token <t>` from a clean
worktree, so each row carries the HEAD it describes. They are the only artifacts that need not be
Markdown: any type up to 50 MB, hashed over the bytes.

| kind         | files                                                                           |
| ------------ | ------------------------------------------------------------------------------- |
| `screenshot` | one or more `.png`, `.jpg`, `.jpeg`, `.webp`; `light.*` and `dark.*` are a pair |
| `video`      | one `.mp4` or `.webm`, and `transcript.md` saying what the recording shows      |
| `document`   | one file named as the target's base name, byte-equal to the target at HEAD      |
| `question`   | `answer.md` with the headings `Proposed answer` and `Evidence`                  |
| `artifact`   | the one file the item names                                                     |

Registration refuses a dirty worktree, an id the job lacks, a name or extension the kind does not
take, a document copy that differs from the committed file, an `answer.md` missing a heading, a
file over the cap, and a path or link that leaves the artifact directory. An item is _produced_
for a head when its set is complete and every one of its rows was registered at that head.
Completing the `pr` stage is refused while any item is not produced for the worktree HEAD, naming
the items; since every head passes `pr` (in fast mode too, and after a base-move reopen), a new
commit means registering every item again, with `--replace`. An item that cannot be produced is
never skipped: the session escalates (`orch job transition <job> escalate --reason "<which item
and why>"`), and the brief lists each item with its state.

**State.** `acceptanceOf` derives each item's state for a head from the events and the artifact
rows: `missing` (not produced for that head), `pending`, `accepted`, `rejected`, or `stale`. What
a person accepts is the item's _digest_, sha256 over its sorted `path sha256` pairs; the decision
records the digest and the head. On a later head an item is `accepted` only if it is produced
there with the same digest: byte-identical evidence keeps its acceptance, other bytes are `stale`
(after a rejection, `pending`). Evidence that is not byte-stable, such as most recordings, asks
again on every new head.

**The gate.** `mergeDecision` returns `blocked` / `awaiting-acceptance` ("2 items await acceptance
(a1 pending, a3 stale)") while any item is not `accepted` for `ciHead`, after `head-changed` and
before `workflow-changed` and `not-authorized`, for the controller, `orch job merge` (exit 1),
and the dashboard's Merge alike. The controller reports the ticket `needs-human` with a step
naming the panel URL and `orch job accept`, and goes on to the next ticket; `orch do <ticket>`
merges once the items are accepted. A PR someone merged on GitHub is only recorded, as with every
other gate, and the receipt shows which items were not accepted.

**Answer.** On the job or ticket page's "Awaiting your acceptance" panel, or from a terminal:

```sh
orch job accept <job> <item> [--note <text>] [--digest <sha256>]
orch job reject <job> <item> --note <text> [--answer <text>] [--session <name>] [--force]
```

An accept records `acceptance.decided` and changes nothing else, so it takes no lease; it is
refused for a `missing` item and for a digest that is no longer current. A reject needs a note
(or, for a question, your own `--answer`) and, in one write, records the decision and returns the
job to `build`/`pending`: an unfinished job as Request rework does (`job.blocked`, then
`job.resumed` to build), a job completed on CI with an open PR by `reopenForRejection`
(`job.reopened` with `kind: rejected`, which no base-move budget counts). A merged, superseded,
or cancelled job refuses. The note, or your answer marked as yours, is the rework reason and a
notice for the job's next session. Both commands are a person's: they are refused (exit 4) inside
a factory session the controller started (`ORCH_JOB` is set there) and for the session that holds
the job, so a job cannot decide its own evidence; without `--session` an accept records
`cli:<OS user>` as who decided. Exit codes: 1 refusal, 2 usage, 3 unknown job or item, 4
another session's live lease or a factory session. Every decision is on the merge receipt: item, kind, who, when, the
digest, the head, and the note, with each item's state at the merged head.

### Verified integration and reconciliation

**A merged PR is not automatically a verified successful integration.** It is one only when
GitHub merged exactly the head whose required checks passed (`ciHead`), as a merge commit, on the
job's own PR into the job's base branch, and the job was completed by that CI verdict. Code that
passes locally is not enough either: the gates require `orch verify` for the commit, the reviews
and approval for it, and GitHub's verdict for the PR head, in that order.

**Why reconciliation, not a transaction.** GitHub and the local SQLite database are two systems,
and no transaction spans both: a timeout, a dropped connection, or a crash can fall between
GitHub accepting a merge and `orch` writing it down. `orch` does not pretend otherwise. GitHub is
the authority on the PR, every call starts from a fresh read of it (`mergeDecision`), and every
step is safe to repeat: the merge is pinned with `--match-head-commit`, a merge GitHub already
made is recorded instead of attempted, `recordMerge` writes the evidence and the ticket's
settlement in one local transaction, and a second call over a complete record writes nothing. So
the answer to any interruption is to call again (`orch job merge`, the dashboard's Merge,
`orch do`, or `orch resume`).

The cases, as implemented in `src/ops/merge.ts`:

| case                                                         | what happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gh pr merge` times out after GitHub accepted the merge      | gh's exit status is only a hint: the PR is read again. `MERGED` with a merge commit is recorded as `merged`. If that read fails too, the outcome is `error` and nothing is recorded; the next call sees `MERGED` and records it as `already_merged`. `MERGED` without a merge commit yet is `error`: call again.                                                                                                                                                                                           |
| the controller crashes after the merge, before the write     | nothing local says merged. `orch resume` re-runs the ticket: it is in progress and its last job completed, so it goes to `mergeJob`, which reads `MERGED` and records `already_merged`, with the ticket's settlement, in one transaction.                                                                                                                                                                                                                                                                  |
| the PR is already merged (a person on GitHub, the dashboard) | `already_merged`: recorded without the opt-in, nothing merged. It is `verified: true` only when the merged head equals `ciHead`, the job completed on a CI verdict, and the merge commit's tree is the verified head's tree; otherwise it is recorded as observed with `verified: false`, the ticket stays open (except Refresh PR), and `orch job merge` exits 1 (the controller: `unverified-merge`).                                                                                                    |
| the PR head changed after CI passed                          | an open PR whose head is not `ciHead` is `blocked` / `head-changed` and nothing is called: those commits were never verified. If the head moves between the read and the merge, `--match-head-commit` makes GitHub refuse it (`github-refused`). A head that moved while the job was still in `ci` escalated there.                                                                                                                                                                                        |
| the PR conflicts with the base                               | `orch job merge` and the controller create a re-land job; the dashboard's Merge refuses with `conflict` (Fix merge conflicts re-lands instead). A completed job cannot rework, so the conflict is resolved as new code in a new job.                                                                                                                                                                                                                                                                       |
| a re-land produces a new job                                 | one transaction creates `<title> (re-land)` on the same ticket and marks the old job `supersededBy` it. Its branch starts at the old job's branch head and its builder merges the base. The re-land runs every stage and is merged like any job; the superseded job is `blocked` / `superseded` forever and its PR is left open. A re-land that conflicts again is `second-conflict`: no third job. An interrupted re-land is simply the ticket's unfinished job, continued by `orch do` or `orch resume`. |

**Ticket settlement** (`settleTicketForMerge` in `src/storage/tickets.ts`, called by `recordMerge`
in `src/storage/jobs.ts` inside the merge's transaction):

- a ticket already `done` is reported complete and left as it is; a `dropped` or `duplicate`
  ticket is never touched;
- an `open` or `in-progress` ticket becomes `done`, with a `ticket.completed` event carrying the
  job, the PR, the head, and the merge commit, only when the merged head is the verified one, the
  job is not superseded, no other unfinished job works on the ticket, and the body has no
  unchecked checklist item;
- an unchecked item is any Markdown list item with an empty box, anywhere in the body
  (`uncheckedItems` in `src/core/tickets.ts`): optional leading spaces or tabs, a `-`, `*`, `+`, or
  numbered (`1.` or `1)`) marker, then `[ ]`;
- otherwise the ticket's status stays as it is and one `ticket.job-merged` event records why (the
  verified flag, the reason, the remaining items); the same job and reason are not recorded twice.

The boxes are ticked before the merge, in the approve stage: the approver's `decision.md` lists
every unchecked box under `## Ticket checklist` (item text verbatim, then a space, an em dash, and a space, then the evidence
for `- [x]` or the reason for `- [ ]`), the factory session ticks the delivered ones with
`orch ticket edit <id> --body-file -` and notes each reason with `orch ticket note` (best effort),
and `orch job transition <job> complete` in `approve` is refused while an unchecked box is neither
ticked nor recorded by a `- [ ] <item> — <reason>` line there (`unaccountedItems`, decision
2026-11-21-approval-accounts-for-the-ticket-checklist). A box deliberately not delivered keeps the
ticket open after the merge, unless the line hands it to a follow-up:
`- [ ] <item> — deferred to <key>[: <why>]` (`deferredItems`). Then completion is also refused
until the box is gone from the body (removed or rewritten without `[ ]`), a `ticket.note` names
the follow-up key, and the follow-up is another open or in-progress ticket, checked even when no
box remains (decision 2026-11-22-deferred-box-leaves-the-ticket); the merge then closes the ticket.
A box the PR shows does not apply is `- [ ] <item> — does not apply: <why>` (`inapplicableItems`):
completion is refused until it is gone from the body and a `ticket.note` contains
`<item>: does not apply` (`orch ticket note <id> "<item>: does not apply: <why>"`), also checked
when no box remains (decision 2026-11-23-inapplicable-box-leaves-the-ticket). Otherwise tick what was delivered and run `orch job merge <job>`
again, which settles the ticket without merging anything, or close it with `orch ticket done <id>`.

## Verification evidence

`orch verify <id>` is the only source of automated validation evidence. It runs the repository's
verification policy inside the job's clean worktree and records what happened; `build`, `approve`,
and `pr` cannot complete, and nothing is pushed, without a run that is still valid for the exact
HEAD.

```sh
orch verify <id> --token <t>     # run the policy; exit 1 on a failed required check or no policy
orch verify show <id>            # latest run and whether it is still valid for HEAD (read-only)
orch verify history [--repo <r>] [--test <text>] [--days <N>]   # failing tests across jobs, classed
orch verify backfill             # record the failing tests of earlier failed runs from their logs
```

**Policy.** A `factory.json` at the repository root (committed, like any file) declares the checks:

```json
{
  "verification": {
    "commands": [
      { "id": "check", "command": "npm", "args": ["run", "check"], "required": true },
      {
        "id": "e2e",
        "command": "npm",
        "args": ["run", "test:e2e"],
        "cwd": "web",
        "required": false,
        "timeoutMs": 900000
      }
    ]
  }
}
```

`command` is an executable name resolved on `PATH` (no paths, no shell strings); `args` is an
array; `cwd` is relative to the worktree and must resolve inside it (links out are refused);
`required` defaults to true; `timeoutMs` defaults to ten minutes. Checks run in order and stop at
the first failed required one. Nothing from job titles, descriptions, issues, or the dashboard is
ever executed.

**Patterns.** For a runner whose summary orch does not read (anything but Vitest and Playwright), a
check may also carry `successPattern` and `skipPattern`, each a JavaScript regular expression
source of at most 200 characters on one line, compiled with the `u` flag only (case-sensitive, no
other flags). Each is matched line by line against the check's stdout and stderr as saved
(scrubbed, capped, CRLF normalised, escape and control sequences removed). A check that exits 0
with no line matching `successPattern` records `pattern-missing` and counts as failed; a non-zero
exit, a timeout, or a spawn error keeps its own status. When no Vitest or Playwright summary was
parsed, the number of lines matching `skipPattern` becomes the check's skipped count, so a rise
against the base run is listed like any other (passed and failed stay unknown); a parsed summary
always wins. Both keys are part of the policy and its fingerprint, and a malformed pattern makes
the policy invalid. A success line lost to output truncation fails closed, and a pattern aimed at
secret-looking text never matches its redaction. Example:
`{ "id": "test", "command": "pytest", "successPattern": "^=+ .*passed", "skipPattern": "SKIPPED" }`.
Decision [2026-12-07-check-success-and-skip-patterns](decisions/2026-12-07-check-success-and-skip-patterns.md).

**Trusted baseline.** The effective policy is the `factory.json` at the merge base of the job
branch and its base branch: code the job did not write. A job editing its own `factory.json`
changes nothing by itself; `orch verify` keeps running the baseline, the plan reports
`policy.authorization: required`, `approve` and delivery are refused, and a human can accept the
proposed file from the dashboard (**Accept verification policy**), which snapshots it on the job
(`jobs.policy`) and makes every earlier run stale. A repository with no policy at the baseline
gets `configuration-required`: the gate stays closed until a policy exists on the base branch or a
proposed one is accepted. Nothing is invented.

### Verification authority

`verification.authority` says which run is the authoritative test gate. It is optional:

```json
{
  "verification": {
    "authority": "ci",
    "commands": [
      { "id": "typecheck", "command": "npm", "args": ["run", "typecheck"] },
      { "id": "lint", "command": "npm", "args": ["run", "lint"] },
      { "id": "format", "command": "npm", "args": ["run", "format:check"] },
      { "id": "build", "command": "npm", "args": ["run", "build"] }
    ]
  }
}
```

- `local` (the default, also when the key is absent): the policy's commands are the full checks,
  tests included, and run locally; GitHub CI runs once more at the end, after approval. Use it for
  a repository without GitHub CI, or whose CI does not run the full suite. Its fingerprint is the
  same as before the key existed.
- `ci`: GitHub CI is the one full test run. The policy's commands are only the fast checks (for
  example typecheck, lint, format, build), and `orch verify` runs exactly those. The order becomes
  spec → build → simplify → **pr → ci** → review → approve → pr → ci → completed: the verified
  commit is pushed to the draft PR (no approval needed for this pre-review pass, the one exception
  to decision 39), and review and approve complete only while `ciStatus` is `passing` with
  `ciHead` equal to HEAD. The second pr/ci pass is today's delivery: it integrates the base if it
  moved, pushes (a no-op when nothing changed), reuses the PR, re-reads GitHub for a fresh verdict,
  and marks the PR ready. The pre-review pr pass and approve never integrate the base.

**Two tiers: `preReviewChecks`.** Under `ci` the policy may name the GitHub checks the
pre-review pass waits for, for example `"preReviewChecks": ["fast"]`; the final pass still waits
for the base branch's required checks. The approved `pr` pass marks the draft PR ready, which
starts the repository's full suite. orch's own repository runs `.github/workflows/fast.yml` (check
`fast`) and declares `"preReviewChecks": ["fast"]`; its `ci.yml` skips the full suite on draft
PRs and runs it once the PR is marked ready and on push to `main` (ticket 0527). The counting rule,
rollout, and costs are in decision
[2026-12-16-two-tier-github-ci](decisions/2026-12-16-two-tier-github-ci.md).

**`ci` needs GitHub-required checks.** Under `ci`, `orch gh ci` takes a verdict only when GitHub
requires at least one check on the base branch (classic branch protection or a ruleset). When it
requires none, or the settings cannot be read, the job escalates to `needs-human` on that
observation with outcome `unconfirmed`, whatever the reported checks say and before any wait,
re-run, or rework; the stored rollup is `pending` for the head, so review, approval, the merge,
and `resume --to completed` stay refused. Two ways out: require the full-suite check(s) on the
base branch on GitHub, then `resume --to ci`; or set `verification.authority` to `local`. orch
cannot tell whether the required checks run the full suite; that stays the repository's
responsibility (decision
[2026-12-05-ci-authority-needs-required-checks](decisions/2026-12-05-ci-authority-needs-required-checks.md)).

One exception carries the CI pass forward: when HEAD is the result of exactly one clean
`orch worktree integrate` recorded from `ciHead`, review and approve complete for that merge
commit, and the pr/ci pass after approval checks it. The bound is one integration per CI pass; a
second one, an edited merge, or a merge made by hand is refused as before (decision
[2026-11-26-clean-integration-carries-ci-to-approval](decisions/2026-11-26-clean-integration-carries-ci-to-approval.md)).

Any commit moves HEAD, so a repair, a commit during review, or a commit after approval makes the
verdict, the verdicts, and `decision.md` stale; under `ci` review and approval are refused until a
new pr/ci pass passes for the new HEAD (the one clean integration above aside), and a commit after
approval sends the job through review again instead of completing it. A token-bearing `orch gh pr status` records a rollup without a head,
which clears `ciHead`: review then fails closed and a human runs `resume --to ci`. Changing the
authority in the worktree is a policy change (`authority: local -> ci` in the refusal; local → ci
counts as weakening) and needs **Accept verification policy**; the next transition follows the
accepted authority (decision 2026-11-22-ci-authoritative-verification).

**The CI repair budget under `ci`.** `maxCiRepairs` stays 2. Test failures that local verification
used to catch now reach CI, so they spend repairs: each failure that survives the one automatic
re-run sends the job to build with the saved logs and costs a whole CI cycle (push, wait, re-read)
plus a new pr/ci pass before review. A re-run (`ci.rerun`) spends none, and neither do
infrastructure failures, which escalate. A repository whose builds often fail tests in CI can raise
the limit for new jobs with `maxCiRepairs` in the orchestrator's `factory.json`
(`<config>/factory.json`, read when a job is created); a running job keeps the limit it was created
with, and a human resuming a job blocked with `max CI repair cycles reached` decides its next step.

**Test counts under `ci`.** Test counts are read only from local checks. A repository under `ci`
whose policy runs no local test check (this one) records no counts, so a drop in how many tests
run is not covered locally; only CI and the reviewers see it.

### Human-review command

`humanReview` is an optional top-level command beside `verification`:

```json
{
  "verification": { "authority": "ci", "commands": [] },
  "humanReview": { "command": "node", "args": ["scripts/needs-human.mjs"], "timeoutMs": 600000 }
}
```

It takes `command`, `args`, `cwd` (default `.`), and `timeoutMs` (default ten minutes) with the
same rules as `verification.regression`, and no other key. It joins the fingerprint only when set;
adding it is a policy change, and removing it or changing its `command` or `args` is listed as
`weakened`.

`orch verify` runs it after the required checks pass (and after a bug job's regression evidence is
recorded and accepted), under the same verification lock, and records the answer as a
`verification.human-review` job event. The merge reads that answer and never runs the command.

When it says a person is required, the merge is refused with `human-review-required` (see
[Merging](#merging)). A policy that declares the command with no answer recorded for the verified
head (a run older than the command, or a head delivered without a run under `base-merge-ci`) is
refused the same way: missing evidence fails closed. The gate is only as good as the command
(decision [2026-12-11-repository-review-check-gates-the-merge](decisions/2026-12-11-repository-review-check-gates-the-merge.md)).

|                                              |                                                                                                                                                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it runs                                | The job's worktree, at the clean head being verified, started like a check (no shell, executable resolved on `PATH`, timeout enforced)                                                                                                                                                      |
| What it is told                              | Two environment variables added to the inherited environment, and no others: `ORCH_REVIEW_BASE` (the merge-base commit) and `ORCH_REVIEW_BASE_BRANCH` (the base branch name). The head is `HEAD`; the command computes its own diff, e.g. `git diff --name-only "$ORCH_REVIEW_BASE"...HEAD` |
| Exit 0                                       | No person is required for this head                                                                                                                                                                                                                                                         |
| Any other exit, a timeout, or a launch error | A person is required. It fails closed                                                                                                                                                                                                                                                       |
| Its output                                   | The first lines of stdout (20 lines, 2000 characters) are the reason shown to the person. The full output, scrubbed and capped like a check log, is saved as `verification/<run>/human-review.log`                                                                                          |
| What it may do                               | Anything read-only a check may do. It must leave the worktree clean                                                                                                                                                                                                                         |

The event carries `run`, `required`, `exitCode`, `failure` (`timeout`, `launch-error`, `dirty`,
`head-moved`, `no-merge-base`, or null), `reason`, `head`, `tree`, `fingerprint`, and `log`;
`orch verify --json` shows the same object as `humanReview`. The rules (`humanReviewAnswer` in
`src/core/human-review.ts`):

- **It never fails the run.** The checks passed; the answer only says who merges. A command that
  cannot start, times out, exits non-zero, moves `HEAD`, or leaves the worktree dirty records
  `required` with a reason that says which. `orch` does not clean a worktree the command dirtied:
  restore it with `git checkout HEAD -- .` and remove the untracked files, since every later gate
  asks for a clean tree.
- **One answer per head.** The command runs once per head, tree, and policy fingerprint. A
  verification reused for an unchanged head returns the recorded answer and runs nothing, so a
  command that asks an agent is asked once. A valid run without a recorded answer (recorded before
  orch ran the command, or interrupted before the event) has none.
- **A change cannot answer for itself.** When the job's diff against the merge base touches a
  repository path the command names (the same set as for checks, `policyScriptPaths`), the answer
  is `required` with the reason `this change edits the review check itself`, whatever the command
  returned.
- It runs for a fast job exactly as for a full one. It does not run for a failed run, or where no
  run is made for the head (`base-merge-ci`).

A path rule is about fifteen lines and needs no dependency:

```js
// scripts/needs-human.mjs
import { execFileSync } from 'node:child_process';
const base = process.env.ORCH_REVIEW_BASE;
const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);
const guarded = [/^src\/storage\//, /^drizzle\//, /^src\/core\/workflow\.ts$/, /^infra\//];
const hits = changed.filter((f) => guarded.some((r) => r.test(f)));
if (hits.length > 0) {
  console.log(`Changes to guarded paths: ${hits.slice(0, 5).join(', ')}`);
  process.exit(1);
}
```

A size rule (`git diff --shortstat` over a threshold) or a rule on a dependency manifest is the
same few lines. A repository may also start a headless reviewer and exit non-zero on its verdict;
then it owns the prompt, the model, the cost, and the timeout. `orch` starts no agent for this.
Such a command inherits `ORCH_SESSION` and `ORCH_JOB` from the controller, its timeout is capped
by `MAX_TIMEOUT_MS` (one hour), and the machine-wide verification lock is held while it runs, so
no other job verifies meanwhile.

The same recorded answer (`humanReviewFor` in `src/ops/verify.ts`, the reader the merge uses) is
shown wherever a person looks at the job, and only when the policy declares the command:

- `orch factory status <job>` prints `Human review:  required — <reason>` or `not required`
  (`humanReview` in `--json`), and the dashboard's job page shows the same line.
- The published PR body's `## What needs you` says
  `Review required by this repository: <reason>. Merge on the dashboard.`, before any other
  sentence except `Nothing: merged.`, followed by the acceptance sentence when items are
  unaccepted.
- The merge receipt carries one line, `- Human review: required — <reason>`, `not required`, or
  `not declared`, for the verified head.
- The status mail of a job the controller stopped lists the person step the stop recorded.

The reason is the command's output, so it is never rendered: plain text on the dashboard and the
CLI, folded to one line with Markdown and HTML characters escaped and no `@` mention in the PR body
and receipt.

### Bug-fix regression evidence

`verification.regression` is an optional command that proves a bug job's fix:

```json
{
  "verification": {
    "commands": [{ "id": "check", "command": "npm", "args": ["run", "check"] }],
    "regression": { "command": "npx", "args": ["vitest", "run"] }
  }
}
```

It takes `command`, `args`, `cwd` (default `.`), and `timeoutMs` (default ten minutes) with the
same rules as a check, and no `id` or `required`. It joins the fingerprint only when set, so a
policy without it keeps its fingerprint; changing it in a worktree needs **Accept verification
policy** like any policy change.

When a job linked to a `bug` ticket passes `orch verify` under a policy with `regression`, orch
picks the tests itself: the files the job added or modified since the merge base that
`src/core/sensitive.ts` labels `tests` (renamed ones do not count). It appends them, relative to
`cwd`, to the command's arguments and runs it twice under the verify lock: once with every
non-test change reverted to the merge base (modified and deleted files restored, added files
removed), which must fail (red), and once at HEAD, which must pass (green). The worktree is
restored to HEAD in a `finally`; if it is not clean at the same HEAD afterwards, `orch verify`
fails and names the files. Logs go to `<artifacts>/verification/<run>/regression-red.log` and
`regression-green.log`.

Each attempt is a `regression_runs` row (merge base, HEAD, tree, fingerprint, test files, red and
green exit codes and logs) and a `verification.regression` event, with status `passed`, `not-red`
(the tests also pass at the base; green is not run), `not-green`, `no-tests` (no changed test file;
nothing runs), or `exempt` (every changed path is `*.md`; nothing runs). `orch verify` reports it
as `regression` (`null` for a non-bug job or a policy without the command); a reused run reports
the latest attempt for the same HEAD and fingerprint. Any non-zero exit at the base counts as red,
including a test that cannot import code the base lacks; such a red does not show the bug, so a
reviewer should not accept it. When a test needs a fixture module the base lacks, put the fixture
under a path `src/core/sensitive.ts` labels `tests` (for example `tests/`): test paths stay at HEAD
on the red side, while a non-test module is removed there, so the red is the test's own assertion.
Changed files labelled `tests` that are not test files themselves (`tests/helpers.ts`,
`*-fixture.ts`, `e2e/`) are appended too; when they are the only ones, the runner finds no test
file on either side and the record is `not-green`.

orch's own `factory.json` sets the command, so orch's bug tickets carry this evidence:
`{ "command": "npx", "args": ["vitest", "run"], "timeoutMs": 1800000 }` (Vitest on the changed
test files; 30 minutes per side, since a file's tests run serially and one CLI-heavy file can take
minutes on a loaded Windows machine). `tests/verify-regression-vitest.test.ts` proves it: it reads
that block from the committed file and drives a fixture bug red at the base and green at HEAD.
`orch init --force` keeps an existing parseable file's `regression` block when it rewrites the
policy.

The record is a gate (decision
[2026-11-25-bug-regression-evidence](decisions/2026-11-25-bug-regression-evidence.md)). It applies
when the job has a ticket whose type is `bug` at the moment the gate runs (read live, never cached
on the job) and the effective policy sets `regression`. `verificationStatus` is then valid only
when a policy run is valid for HEAD and the latest record for HEAD and fingerprint is `passed` or
`exempt` with the current tree and merge base. Otherwise `reason` names the cause: "the test passed
at the base (not red)", "the test failed at HEAD", "no test file changed", or "no regression run
for this head" (no matching record, including a null merge base, which never skips the gate). The
policy run's own reason wins when it has one. Every gate that asks `verificationStatus` inherits
this: completing build, simplify, and approve, delivery, and the integration row's verified run.
`orch verify` reports such a run as `failed` (exit 1) with a hint naming the reason and the
regression logs, and never reuses it. There is no waiver flag: a human who decides the ticket is
not a bug reclassifies it (`orch ticket edit <key> --type chore`), which lifts the gate at once
and stays in the ticket's history. Agents never reclassify.

Intermittent and environmental defects (flaky, load- or timing-dependent) cannot show a
deterministic red. The decided rule for them (decision
[2026-12-01-intermittent-defects-are-reclassified](decisions/2026-12-01-intermittent-defects-are-reclassified.md))
is reclassification by a person: such a job escalates, the needs-human reason names
`orch ticket edit <key> --type chore`, a person (never an agent) decides and runs it, and the
change is recorded in the ticket's history as `ticket.reclassified`. There is no statistical
evidence kind and no marker that routes around the gate. A red obtained by chance, by rerunning
until the test happens to fail, is never evidence. The refusal hint of `orch verify` for a bug job
says so with the ticket's key. A ticket with a deterministic part as well is split, so that part
stays a `bug` and meets the gate.

**What a run records** (`verification_runs`, `verification_checks`): job, run id, commit and tree,
dirty files (always none, since a dirty worktree is refused), the policy fingerprint and where it
came from, start and end times, and per check the executable, argument array, working directory,
required flag, timeout, status (`passed`, `failed`, `timed-out`, `error`, or `pending` when an
earlier required check already failed), exit code or signal, duration, and the log file under
`<artifacts>/verification/<run>/<check>.log` with its SHA-256 (long output keeps its head and tail
and is marked truncated). All expected checks are rowed before anything runs, so an interrupted run
is visibly incomplete; starting a new run marks any still-`running` one `interrupted`.

**Likely flakes.** After a run finishes, `orch verify` labels a failed run a likely flake with a
`verification.flaky` event (run id, head, tree, check, failing tests, rule, one-line reason) when
every failing test that the first failed required check's log names (Vitest ` FAIL  <file> > ...`
lines and Playwright list-reporter failure lines, `N) [project] › <file>:<line>:<col> › <title>`
and the same entry in the end-of-run summary, read by `src/core/flake.ts`) is in a file the job did not change (`unchanged-file`), or
when a later run at the same tree and policy passes (`passed-on-rerun`). Paths are compared
worktree-relative after joining the check's `cwd`; a path that is absolute or leaves the worktree
counts as changed. A run is flagged at most once. The flag is a label for a human: it never
changes the run's status, its validity, a gate, or a retry. The newest one shows as `Flaky:` in
`orch factory status`, as `plan.flake`, on the dashboard, and in status mails, until the job
finishes or a newer run of the job passes (decision
2026-11-18-flag-likely-flaky-verification-failures). When the latest run failed at HEAD with an
`unchanged-file` flag and the base branch moved (`worktree.behind > 0`), the plan for `build`,
`simplify`, `approve` and `pr` says "integrate base, then verify again" and lists
`orch worktree integrate` before `orch verify`, and the failing `orch verify` hint says the same.
When other unfinished jobs show a flag naming the same first test, `flake.sharedWith` lists them and
the one `Flaky:` line reads "likely machine-wide flaky test (also failing in ...)"; a new flag's
event reason names those jobs, so mail says so too (decision
2026-11-19-integrate-base-before-reworking-unchanged-failures).

**Failure history.** A failed run also records every failing test its check logs name, flagged or
not, in `verification_failures` (run, check, file, name, and whether the job changed the test file
or a file with the same stem, its subject). `orch verify history` reads them across jobs over the
last `--days` (default 30) and gives each test a failure count, a job count, and a class from the
pure `classify` in `src/core/flake-history.ts`, first match wins: `baseline` (it failed in a run
whose head was its merge base, a job with no commits), `intermittent` (it failed where the job did
not change it and some run passed on the same tree and policy), `regression-candidate` (every
failing job changed it or its subject), `unknown`. `--repo` takes a path, an identity, or a name,
and exits 3 when no job was created in that repository; `--test` a substring of `file > name`;
an empty result names the filter that matched nothing. `orch verify backfill` records the failing tests of
earlier failed runs from the logs still on disk, skips runs whose logs are gone, and adds nothing
twice. Like the flag, a class is a label: no gate, run status, validity, or retry reads it
(decision
[2026-12-01-verification-failure-history](decisions/2026-12-01-verification-failure-history.md)).

**One at a time.** Checks run for one `orch verify` at a time per runtime home (a lock file,
`verify.lock` in the data directory, holding the holder's PID and job id). Another `orch verify`
waits inside its own command, prints `orch verify: waiting ...` (naming the holder's job and how
many runs are queued ahead of it) to stderr once, and polls; a lock whose holder is no longer
running is taken over. While it waits it keeps a queue entry in `verify-queue/` in the data
directory, touched on every poll and removed once it holds the lock or exits. Waiters are served
in the order they asked: a run takes the lock only when no live entry is older than its own
(`since`, ties by PID), and a run that arrives while others are queued joins behind them even if
the lock is free at that moment. An entry is live while its PID is running and it was touched in
the last 60 seconds; any other entry is ignored, and the next `orch verify` deletes it (decision
[2026-12-26-verify-lock-serves-waiters-in-order](decisions/2026-12-26-verify-lock-serves-waiters-in-order.md)).
`orch verify show`, `plan.verification`, and the dashboard's Verification tab carry the job's
`queue` state: `running` (it holds the lock) or `queued` (since when, behind which job, and
`ahead`, the number of live waiters served before it), or `null`. The state never affects
validity. A job without a policy (`configuration-required`) never waits.
Under the lock the worktree and policy are checked again, since either may have moved meanwhile.
The lock file records `requestedAt` (when the run asked) and `startedAt` (when it took the lock,
which `queue.since` reports while running; a lock written by an older build has only `startedAt`).
`verification.started` carries `requestedAt`, `waitedMs`, and `waiters` (other live queue entries
when the lock was taken). Before the first check the run samples the machine for about one second
under the lock (`VerifyOptions.loadSampleMs`), and `verification.completed` carries
`load: { cpus, start, end }`, each point with `busy` (0..1, from `os.cpus()` times), `freeMem`,
`claudeChildren` (live controller-launched children over every runner slot), and
`otherControllers` (live controllers not working on this job), and `otherChildRepos` (the
repository of each live child of another job, `null` for one whose job is unknown; also on
`runner.session` as `{ start, end }`, decision 2026-12-10-company-of-other-children-is-evidence);
`end.busy` spans the rest of the run. These figures are evidence only: no gate, hint, or flake
rule reads them (decision 2026-11-29-verification-wait-and-load). A reused run records none of this.

**Validity.** A run is evidence only while HEAD and its tree are unchanged, the worktree is clean,
the policy fingerprint matches the effective policy, every currently required check passed in
that run, and the run completed. Anything else is reported as the reason it is stale.

**Reuse.** When the latest run is still valid for the clean HEAD under the effective policy,
`orch verify` returns it (`reused: true`, same run id) without taking the lock or running anything,
so a simplify that commits nothing costs seconds. Any new commit, tree, or policy change, or a
latest run that failed, was interrupted, or is still running, starts a new run. A base integration
that only brings in docs still reruns: the tree changed, and in this repository Markdown is
checked too (decision 2026-11-18-verify-reuses-a-valid-run).

**Clean base merges under `ci` (opt-in, off by default).** In a repository opted in with
`orch factory config base-merge-ci enable`, the delivery gate (push, `orch gh pr create`,
completing `pr` and `ci`) does not ask for a new run at HEAD when all of this holds: the policy's
authority is `ci` and GitHub requires checks on the base branch; HEAD is the job's latest recorded
integration, `merged` with nothing edited inside the merge commit; every commit the base gained is
one of orch's own verified merges; the files the base brought in and the job's files are disjoint;
and the run recorded before the integration was valid for the head it started from under the
policy in force now. The run for that earlier head stands, CI on the integrated head is the proof,
and no run is reused for a tree it did not run on: `orch verify show` still says `valid: false`,
with `skip` naming the run, both heads, the integration, and the base tip. `orch verify` in `pr`
or `ci` then starts nothing and returns `skipped`; the `pr` plan lists no `orch verify` and says
why; `orch gh push` records one `verification.skipped` event per head. Completing `build`,
`simplify`, and `approve` still needs a run valid for HEAD, and `orch verify` runs the checks
there. Any condition failing (an external base move, a shared file, a material merge, a conflict,
a changed policy, a second move on a head without a run of its own) requires the run as before.
Disjoint files are not semantic independence, and CI may run other checks than the local policy:
leave it off where a local-only check matters (decision
[2026-12-10-ci-proves-clean-disjoint-base-merge](decisions/2026-12-10-ci-proves-clean-disjoint-base-merge.md)).

**Sensitive changes.** The plan classifies the job's diff (`plan.sensitive`): application tests
(added, modified, deleted), test or lint configuration, CI workflows, dependency manifests, and
`factory.json`, for JavaScript, Python, Go, Rust, and Ruby layouts; the diff of changed test files
is scanned for skipped, focused, or commented-out tests and for removed test definitions, and the
policy is diffed against the baseline (added, removed, modified, weakened checks). Newly added
tests alone need no special attention; everything else sets `needsReview`, and `orch` refuses a
`round-N/consolidated.md` or `pr.md` that lacks a `Sensitive changes` section naming each path.
Reviewers are told to read those diffs. Classification is a label, not a block: disabling a test is
caught because a reviewer must address it, not because the CLI understands the test.

**Test coverage changes.** For a full job, each skipped, focused, or commented-out test line, each
test file with more test definitions removed than added, and each deleted test file is one item in
`plan.sensitive.coverage`, with a fixed label (`<file>: disabled test: <line>`,
`<file>: test definitions removed`, `<file>: test file deleted`); the plan's notes give the line to
copy. Completing `review` needs the round's `consolidated.md` (whatever its BLOCKING count), and
completing `approve` needs an APPROVE `decision.md`, to carry a `Test coverage changes` heading
with one `- <label> — <reason>` line per item and a non-empty reason; both gates recompute the
items for HEAD and name each missing one. The merge receipt lists the items at the verified commit
with the reason `decision.md` gave. This proves the weakening was seen and accepted by the
reviewing agents; it does not prove the reason is good, and nothing is blocked outright. A test
file renamed out of the test classification is not a deleted test file here (the plan's diff
follows renames); a fast job that touches tests this way is still refused outright.

**Test count items.** `orch verify` stores tests passed, failed, and skipped on a check's row when
the check's captured stdout ends with a Vitest or Playwright list/line summary, and nulls
otherwise. "Ends with" is the only rule: after removing escape codes and trailing blank lines (and
Playwright's `To open last HTML report run:` / `npx playwright show-report` hint), the last lines
must be Vitest's `Tests … (T)` line followed only by its summary labels up to `Duration …`
(`todo` counts as skipped), or Playwright's run of count lines (`N passed (…)`, `failed`, `flaky`,
`skipped`, `did not run`, `interrupted`, with the test entries under `failed`, `flaky`, and
`interrupted`; `flaky` counts as passed, `did not run` and `interrupted` as skipped). Any other
line after the summary (a later script step, a second runner) records nulls. The job's passing run
is then compared, check by check, with its base run: the newest passed run of any job in the same
repository under the same policy fingerprint whose head is the merge base or an ancestor of it
(the newest 20 such runs are tried). Fewer tests run (passed + failed) adds
`<check>: tests run dropped from <base> to <now>`; more skipped adds
`<check>: skipped tests rose from <base> to <now>`. They join the coverage items above, with the
same entries required at review and approve and the same receipt listing. Without a base run, a
merge base, or counts on either side there is no item; a repository that squash-merges finds no
base run (decision
[2026-12-03-test-counts-per-check](decisions/2026-12-03-test-counts-per-check.md)).

## Ownership and resumability

Several VS Code sessions may run at once, so each job has at most one owner.

- `orch job claim <id> --session <name>` atomically takes the job and returns a **token**. The lease
  lasts `--lease` minutes (default 30). Pass the token as `--token` or `ORCH_TOKEN` on every
  mutation; `ORCH_SESSION` can stand in for `--session`.
- **Renewal is explicit.** There is no daemon. Every successful mutation by the token holder extends
  the lease by the claimed length. `claim` or `resume` again, even from the same session name,
  issues a new token and kills the old one: two processes resuming under one name cannot both keep
  driving the job. A session that goes quiet simply lets the lease lapse. `orch verify` renews
  the lease without rotating the token when it starts (before waiting for the verify lock), every
  five minutes while it waits, and with each record it writes.
- **Expiry and takeover.** Another session may claim an expired lease, or any lease with `--force`.
  Takeover rotates the token, so commands from the previous owner fail with exit code 4, and marks
  a `running` job `interrupted` so it must be explicitly resumed.
- **`orch job resume <id> --session <name>`** claims the job and, if it was interrupted, failed,
  blocked, or in `needs-human`, puts it back to `pending` (use `--to <stage>` from `needs-human`).
  It returns the full job detail: artifacts, reviews, recent events, and the artifact directory.
  Registered artifacts from completed stages are preserved, so a new session can continue without
  the original conversation.
- **`--revision <n>`** on any mutation rejects the command if the job has changed since the caller
  last read it (optimistic concurrency). Re-registering the same artifact or reviewer is idempotent;
  repeating `start` on a running stage is refused.
- `orch job release <id>` gives the job up voluntarily.
- **Finishing releases.** The write that makes a job `completed` or `cancelled` clears its owner and
  lease, and its events name the finishing session. `orch gh ci` holds the lease while it marks a
  draft ready; the `pr.ready` write releases it. A later write to a finished job (archive,
  supersede, recording PR state) claims it first.

### Checkout ownership (cooperative)

A job lease protects the job record; it does not stop two Claude Code sessions from editing the
same checkout, which is how the intermittent failures in decision 45 happened. `orch
checkout` adds a lease per **checkout**, identified by its Git directory (`.git` for the primary
checkout, `.git/worktrees/<name>` for each linked worktree, compared canonically so case, 8.3
aliases, and junctions are one checkout and two repositories that merely share a directory name are
not). Claims live as JSON files under `<data>/checkouts/`, never inside a repository and never in
the database, so the guard can run from any checkout without touching the shared store.

- `orch checkout claim --session <s> [--path <p>] [--lease <min>] [--force]` takes or renews the
  checkout containing `<p>`; exit 4 while another session's lease is live. `--force` takes it over
  deliberately. `status` and `list` are read-only; `release [--all]` gives claims back.
- `orch checkout hook` is a Claude Code hook. This repository ships it in `.claude/settings.json`:
  `PreToolUse` on `Edit|Write|MultiEdit|NotebookEdit` claims the checkout that contains the file
  and exits 2 (the tool call is refused, with the holder and the recovery command as the reason)
  while another live session holds it; `SessionStart` only reports a live holder as context, so a
  read-only session never claims anything; `SessionEnd` releases the session's claims. A write
  to a file Git ignores (a local scratch or archive directory) is in no commit, so it is
  neither claimed nor refused. The claim
  records the session's transcript file (`transcript_path` in the hook payload), which Claude Code
  appends to on every turn and tool call, so the holder stays live for 30 minutes after its last
  activity, not its last write: a session that reads, reasons, or runs a long test suite without
  editing keeps its checkout. A session that died without `SessionEnd` lets both lapse, after
  which the next session reclaims; the old session's next write is then refused instead of racing.
  The shipped command runs this checkout's own source when `src/cli/checkout.ts` exists and the
  checkout's dependencies are installed (`node_modules/drizzle-orm`; a factory job worktree has
  the source but no `node_modules`), otherwise the installed `orch` if it has the `checkout` command, and otherwise prints a warning and exits
  1: Claude Code shows the warning and lets the edit through, so a session on a branch without the
  guard sees that it is unprotected rather than being locked out or silently exposed (Claude Code
  keeps the hook configuration it loaded at startup across branch switches, and an exit 2 from any
  cause would refuse every write). To protect every repository, add the same three entries to
  `~/.claude/settings.json` with the installed `orch` (`orch checkout hook`) instead of the
  source path.

This detects accidental sharing of one checkout between sessions. It is not filesystem isolation:
Bash commands are not hooked, a process that writes without asking is not stopped, and the hook
session id is Claude Code's, unrelated to the `--session` names used for job leases. Hooks run
with Claude Code's own environment, so claims go to the `ORCH_HOME` Claude Code was started with
(by default the user's data directory), not one set inside a Bash command; sessions see each
other's claims only when they share that location. Two sessions reclaiming one lapsed claim in the
same instant is last-writer-wins, and the loser's next write is refused.
