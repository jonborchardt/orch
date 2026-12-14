<picture>
  <source media="(prefers-color-scheme: dark)" srcset="web/public/brand/orch-horizontal-dark.svg">
  <img alt="orch" src="web/public/brand/orch-horizontal-light.svg" width="260">
</picture>

# orch

**Give Claude Code a backlog. Get verified merges.** `orch` takes a backlog of small tickets
from the one queue of all your repositories through to verified merges on those where you enabled
unattended merge. For each ticket, independent Claude Code sessions write a spec, build it in its
own Git worktree, and review it. `orch` runs your repository's committed checks itself, waits for
GitHub's required checks on the exact PR head, merges that head, and records a receipt of what it
checked.

Unattended, not unchecked.

**Who it's for:** a solo developer with GitHub repositories, Claude Code signed in, a backlog of
tractable tickets, and checks they trust. You also need Node.js 24+, Git, and the GitHub CLI
([Install](#install)).

**Off by default:** auto-merge is off for every repository until you turn it on for that
repository in your own user config (`orch factory config merge enable`). Without it, `orch` still
works a ticket up to a ready PR with CI passing, and the merge is yours. One ticket taken to a
CI-passing PR is a complete first run.

**Try it:** [docs/getting-started.md](docs/getting-started.md) goes from clone to a first ticket
on one of your repositories. A real run is [below](#a-real-run-ticket-0370-to-pr-296).

It builds itself: as of 2026-11-25, `orch` had merged 117 of this repository's PRs from its
`factory/` branches, and 120 of its tickets were done. Of the 155 jobs the controller ran to an
end on one machine, over this repository and one other, up to 2026-11-29 02:15 UTC, 130 ended in
a verified merge with no person stepping in (`orch metrics --until 2026-11-29T02:15:00Z`;
definition and cut-off in [docs/metrics.md](docs/metrics.md#baseline)).

## What orch checks, and what it does not

The evidence is only as good as the repository's checks and its GitHub settings. Four things are
kept apart:

- **What `orch` executes.** The workflow: a one-shot CLI over one SQLite database decides which of
  eight stages, `spec` to `completed`, is legal next and validates every artifact; Claude Code
  changes state only through it
  ([docs/workflow.md](docs/workflow.md#the-ticket-lifecycle-end-to-end)). The verification: the
  checks committed in `factory.json`, pinned to the commit. GitHub's result: the required checks
  for the exact PR head, which is the only head it merges. The evidence: the recorded merge and
  its receipt. Details: [What orch automates and enforces](#what-orch-automates-and-enforces).
- **What agents judge.** The spec, the reviews, and the approval are Claude Code sessions'
  judgments. `orch` checks that they exist, have the required structure, describe the verified
  commit, and that reviewers did not edit the code; it cannot check that they are right.
- **What GitHub enforces.** The base branch's required checks, and its rule that a branch be up to
  date before it merges. With that rule the receipt says `prevented`; without it, `detected`
  ([what each means](#a-real-run-ticket-0370-to-pr-296)).
- **What a person decides.** Turning on unattended merge per repository, merging a PR that
  changes `.github/workflows/` or that the repository's own review check holds for a person
  ([Configure](#configure-a-repository)), and the decisions in
  [What still needs a human](#what-still-needs-a-human).

## A real run: ticket 0370 to PR #296

The ticket queue is local SQLite, so there is no public ticket page; the public evidence is the
PR, its checks, and the receipt in its description.

1. **Queue.** Ticket 0370, "Make repository readiness report what orch actually verified", a P2
   bug in this repository, was filed on 2026-12-05 at 05:02 UTC.
2. **Job.** The controller (`orch start`) took it and created job `job-2e3aa97b` at 14:55 UTC.
   Agents wrote the spec and the build; `orch` ran the committed checks (typecheck, lint, format,
   build) on `45797fc`, which passed as verification run 808, with a regression check red at the
   base and green at the head.
3. **PR.** [PR #296](https://github.com/jonborchardt/orch/pull/296) went up as a draft. GitHub's
   required checks passed on `45797fc`; one review round of six reviewers passed, with no CI
   repairs.
4. **Merge.** The controller merged `45797fc` at 15:51:36 UTC and recorded this receipt in the PR:

```text
Merged head `45797fc953c429e251bcfd29e55650ff32a7cbd8`, merge commit `6df4b2557783e3bbd0365d5b0d8fb6a9083f48e5`, verified: yes
- Trees match: yes
Assurance prevented: the base branch required an up-to-date head, so the merged tree was the checked one.
```

`prevented` means this repository's `main` requires a PR to be up to date before it merges, so the
tree GitHub merged is the tree the checks ran on. On a repository without that rule the receipt
says `detected`: the base could have moved between the check and the merge, and `orch` found out
afterwards by comparing trees; a mismatch is recorded as an unverified merge and the ticket stays
open.

## Who it isn't for

Choose something else for parallel tickets within one repository (`orch` works one ticket at a
time per repository, two with opt-in CI overlap), live steering (it never messages a running
session), a team tracker (the queue is local and single-user), other agents or hosts (Claude Code
and GitHub only), a weak test suite (the evidence is only as good as the checks), or large,
ambiguous work (tickets must be small enough to specify).

| category                   | who decides the steps   | who runs the checks                     | what stops a wrong merge                           | what runs unattended                          |
| -------------------------- | ----------------------- | --------------------------------------- | -------------------------------------------------- | --------------------------------------------- |
| Cloud, tracker, OSS agents | the agent               | the agent, then CI                      | branch rules: human review, or auto-merge on green | one task, to a PR or, with auto-merge, merged |
| Claude Code, worktree GUIs | the person and agent    | the agent, or the person                | a person, or branch rules and a policy check       | sessions and cloud threads                    |
| Spec frameworks            | a written procedure     | the agent                               | human review                                       | one feature's steps                           |
| Review bots                | (review only)           | an LLM reading the diff                 | a person, or a required check if configured        | a review per PR                               |
| Merge queues               | (merge only)            | CI, on the merged result                | the queue's test of the merged result              | merging approved PRs                          |
| Gas Town                   | agents, from procedures | the merging agent                       | the merging agent's judgement                      | a daemon and supervising agents               |
| AO                         | an orchestrating agent  | GitHub                                  | a person asks for each merge                       | many sessions, under a daemon                 |
| `orch`                     | code                    | `orch`, pinned to a commit, then GitHub | code: exact-head merge, verified evidence          | a backlog, to merged if opted in              |

Categories from a 2026-11-24 survey, corrected; named comparisons of Beads, Gas Town, AO, and six
more systems read from primary sources on 2026-12-06, every claim labelled and sourced:
[docs/landscape.md](docs/landscape.md#named-comparisons).

## Key capabilities

- **Global ticket management.** One queue across every repository on the machine: priorities,
  types, areas, efforts, dependencies that may cross repositories, history, and computed
  readiness ([docs/tickets.md](docs/tickets.md)).
- **Autonomous ticket execution.** `orch start` works the ready queue in the foreground, one
  ticket at a time (one controller per repository may run at once), continuing a stranded
  in-progress ticket (its job released), or merging one whose acceptance items a person has all
  accepted since, before a new one, launching `claude -p "/factory <job>"`
  for each job.
- **Independent review and rework.** A spec challenger, a simplifier, three always-on reviewers
  (security, correctness, code quality) plus three UI reviewers when the diff renders UI, and an
  approver; findings send the job back to build, within a budget.
- **CI verification and repair.** GitHub's verdict for the PR head is read and acted on: one
  re-run per head, then a bounded repair cycle through build, review, and approval.
- **Recovery and human escalation.** State lives in the database, artifacts, and Git, never in a
  conversation; every retry is bounded; a decision only a person can make is a `needs-human`
  stage the job cannot leave by itself ([docs/operations.md](docs/operations.md)).
- **Dashboard and CLI.** `orch ui` shows what needs you, each repository, jobs, tickets, the
  controller's status, and the human decisions; it can file a controller stop request, while
  starting and resuming one stays a command you run; the CLI does everything else
  ([docs/dashboard.md](docs/dashboard.md)).

## How it fits together

`orch` is the control plane; Claude Code is the execution plane; GitHub holds the pull request
and its checks.

```mermaid
flowchart TD
    U["You"]
    subgraph ORCH["orch: control plane"]
        UI["CLI and dashboard"]
        R["Foreground controller: orch start, do, resume"]
        G["Gates: transitions, artifacts, verification, merge decision"]
        DB[("SQLite: tickets, jobs, events, evidence")]
    end
    subgraph EXEC["Claude Code: execution plane"]
        C["claude -p /factory job"]
        F["The /factory skill and its subagents"]
        W["Isolated Git worktree per job"]
    end
    subgraph GH["GitHub"]
        PR["Pull request"]
        CI["Required checks"]
    end
    U -->|"tickets and decisions"| UI
    U -->|"start, stop, resume"| R
    UI --> G
    R -->|"select ready ticket, resolve job"| DB
    R -->|"launch, then read the job row"| C
    C --> F
    F -->|"edits, commits"| W
    F -->|"every state change is an orch command"| G
    G --> DB
    G -->|"push, draft PR"| PR
    PR --> CI
    G -->|"read verdict for the exact head; merge that head"| PR
```

The controller never performs a stage: it launches `/factory`, and the skill runs the stages by
calling `orch`, whose gates decide. SQLite is authoritative for tickets, jobs, events, artifacts,
verification runs, and leases; GitHub for the PR, its checks, and the merge; small runner files
for the controller's own lock and stop requests. The full authority table and architecture are in
[docs/overview.md](docs/overview.md).

## The autonomous loop

```mermaid
flowchart TD
    S["orch start, or orch start repo"] --> L{"Controller lock free?"}
    L -->|"No"| X0["Refused: a controller is running"]
    L -->|"Yes"| N{"Stop next requested?"}
    N -->|"Yes"| E["Exit"]
    N -->|"No"| Q{"Next ready ticket?"}
    Q -->|"None left"| E
    Q -->|"Yes"| J["Resolve the job: continue it, create it, or go to its merge"]
    J --> F["Launch claude -p /factory job; on exit read the job row"]
    F --> CI["ci stage: the controller reads GitHub's verdict"]
    CI -->|"sent back to build"| F
    CI --> M["mergeJob: merge the verified head"]
    M -->|"conflict: one re-land job"| F
    M -->|"repository not opted in to merging: not-authorized"| H
    M --> O{"Ticket outcome"}
    O -->|"done, or claimed by another process"| N
    O -->|"ticket-local: needs-human, blocked, refused, merge-no-answer, a GitHub refusal that is not transient, one claude failure"| H["Release the job, runner.stopped on it; pass over, report at the end"]
    H --> N
    O -->|"run-ending: Claude limit or outage, claude failing twice, GitHub failing transiently at merge, rebuilt orch, bad factory.json; over one repository, GitHub unreadable or checkout timeout"| X["End the run with the reason; runner.stopped on the job"]
    O -->|"stopped by orch stop"| Z["Exit; orch resume continues"]
```

What the code guarantees (`drive` and `runLoop` in `src/ops/run.ts`):

- one controller per repository, enforced by a lock per repository; a second one for the same
  repository is refused, and a controller for the whole queue (`orch start`) runs alone;
- one Claude session at a time in each controller, and one ticket at a time. CI overlap, a
  second ticket built while one job waits for CI, is opt-in per repository, off by default, and
  not recommended by the measurement so far
  ([why you would or would not](docs/operations.md#running-up-to-four-tickets-at-once-ci-overlap)).
  Several tickets of one repository building at once, each with its own Claude session
  (`maxChildren`, up to 4), is opt-in per repository too, off by default, and not evaluated yet
  ([how](docs/operations.md#several-claude-sessions-on-one-repository-maxchildren)); merges stay
  one at a time;
- a global queue across repositories, or one repository with `orch start --repo <path>` (or
  `orch start repo` for the current directory's);
- dependencies decide readiness: the queue is `orch ticket ready`;
- the merge opt-in decides only whether `orch` merges, not whether the controller works a
  repository: without it, `orch start` and `orch do <ticket>` run the ticket to a ready PR with CI
  passing and stop at `needs-human` / `not-authorized`, with a link to the job's Merge on the
  dashboard; a merge made directly on GitHub is recorded by `orch do <ticket>`; once you enable
  the opt-in, the running session takes the ticket again and merges it;
- a ticket outcome of `done` continues to the next ready ticket; every other outcome does what
  the table below says (`endsRun` in `src/core/workflow.ts`); a passed-over ticket is taken again
  only once its condition changed (a lease released, merging enabled, a decided escalation; the
  list is in `docs/operations.md`), at most three attempts per ticket per session (tickets that
  depend on it stay unready; the end-of-session summary lists it with its next step and the exit
  status is 1); `orch stop next` ends the run before the next ticket, and so does an empty ready
  queue;
- before an empty queue ends the session, it waits for passed-over tickets that clear without a
  person (CI still running, or a job another session holds) and for a ticket in scope whose
  checkout did not answer Git in time, reading CI once per tick, at most 60
  minutes in a row; tickets that wait for a person never hold it (`docs/operations.md`);
- `orch do <ticket>` runs that one ticket and exits, whatever its outcome;
- it is not a daemon: nothing keeps running after the command exits.

| effect                                                                                            | ticket outcomes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| in queue mode, release the job, pass the ticket over, and continue                                | `needs-human`, `claimed`, any `blocked` or `refused` (for example a merge that left a checklist box open), `merge-no-answer`, a `github-refused` that is not transient, a single `claude-failed`                                                                                                                                                                                                                                                                                                                                                                                                  |
| end the run with that reason                                                                      | `usage-limit` or `api-unreachable` (a Claude limit or outage past the controller's wait), `claude-failed` on two tickets in a row, a transient `github-refused` (GitHub failing at merge past the backoff), `claude-signed-out` (Claude signed out: `claude /login`, then `orch resume`), `orch-rebuilt`, `database-newer` (the database was migrated by a newer orch: upgrade the installed orch, then `orch resume`) and `bad-config` (an invalid `factory.json`), all resumable, the controller after a rebuild continuing under a new build in the same terminal; `stopped`, a resumable stop |
| end a run over one repository; `orch start` over every repository leaves it alone for the session | `github-unreadable` (GitHub cannot be read), `checkout-timeout` (a checkout that does not answer Git)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Install

Requirements: Node.js 24+, Git, the GitHub CLI (`gh auth login`), Claude Code (the native
`claude` executable on PATH, signed in, for `orch start`; VS Code for interactive sessions).

```sh
git clone https://github.com/jonborchardt/orch && cd orch
npm install && npm run build && npm link   # `orch` on PATH, running dist/
orch install                               # link skills/ and agents/ into ~/.claude
orch doctor                                # Node, Git, Claude Code, gh, paths, database, links
```

Restart Claude Code afterwards (skills are read at session start). After pulling a new version,
run `npm run build` and `orch install` again; `orch doctor` reports stale agent copies.
`npm run build` records its commit in `dist/build-info.json`, and `orch status` and the dashboard
warn when the install checkout or its upstream has moved past it. The check reads local refs only:
it never fetches, pulls, or rebuilds, so it sees upstream commits only after a `git fetch`.

## Configure a repository

`orch` runs only the checks a repository has committed in `factory.json`, read from the merge
base of the job branch (code the job did not write). Onboard a repository once:

```sh
cd ~/code/my-app
orch init --from-package-json      # package.json scripts via npm, pnpm, or yarn (by lockfile); plain orch init prints the proposal, also for Cargo, Go, Python
cat factory.json                   # executables on PATH, argument arrays, no shell strings
git add factory.json && git commit -m "Add factory verification policy" && git push
orch init --check                  # READY, or exactly what is missing; plus a readiness grade A-D
orch init --check --run            # also run the policy once on the base branch as a baseline
orch factory config merge enable --repo ~/code/my-app   # let orch merge this repository's verified PRs (shows the grade)
```

The readiness grade counts four facts, and `orch init --check` prints each on its own line as
`yes`, `no`, or `unknown`. `local tests`: the policy has a required check named or invoking `test`
(`test`, `npm test`, `run test:unit`, `go test ./...`); when no required check's name shows it
(`typecheck`, `lint`, `format:check`, `build`, even `check`), orch cannot tell and says `unknown`.
Read with `gh` when origin is on github.com: `required checks` (the base branch requires status
checks), `up to date` (it requires branches to be up to date), and `protection`. (A merge queue
rule already on the branch counts as up to date, but orch cannot merge through a queue, so do not
enable one for it.) A = 4, B = 3, C = 2, D = 0 or 1; an unknown fact never counts.
`orch factory config merge` and the dashboard's Merge dialog show the same grade and facts. It is
advice only: it never changes an exit code, a gate, or a merge.

```json
{
  "verification": {
    "commands": [
      { "id": "check", "command": "npm", "args": ["run", "check"] },
      { "id": "build", "command": "npm", "args": ["run", "build"] }
    ]
  }
}
```

A job that edits `factory.json` changes nothing by itself: the baseline policy keeps running, the
plan reports `policy.authorization: required`, and a human accepts or rejects the proposal from the
dashboard. A repository with no policy cannot pass the gates until one is committed on the base
branch. Details: [docs/workflow.md](docs/workflow.md#verification-evidence).

A repository whose GitHub CI runs the full suite as checks the base branch requires can add
`"authority": "ci"` to `verification` and list only fast checks (typecheck, lint, format, build):
the commit then goes to the draft PR and must pass CI before review and approval. The default,
`local`, keeps today's order and suits a repository without CI. Details:
[docs/workflow.md](docs/workflow.md#verification-authority). A PR that changes
`.github/workflows/` is merged only by a human's click on the dashboard.

A repository can also say which changes need a person: an optional top-level `humanReview`
command in `factory.json`, your own script, run by `orch verify` for each verified head. Exit 0
lets `orch` merge as usual; anything else (or no recorded answer) leaves the merge to Merge on the
dashboard, with the script's first output lines as the reason, even where you opted in to
unattended merge. The gate is only as good as that command. Details:
[docs/workflow.md](docs/workflow.md#human-review-command).

The merge opt-in lives in your own `<config>/factory.json`, never in a repository. To keep `orch`
off a repository's work, pause it: `orch repo pause` (or Pause on the dashboard's Repos tab) blocks
every open ticket of it, also ones filed later, until `orch repo resume`. Pause stops only new
work; jobs in progress run to their outcome. Model overrides, `maxRounds`,
`maxCiRepairs`, and the session permissions go in the same file (`orch factory config` prints
it). `models.<role>` is a model (`opus`, `sonnet`, `haiku`, `fable`, `inherit`) or a pool, a
non-empty array of distinct ones such as `{"builder": ["opus", "fable"]}`: orch draws one model per
role when it creates a job, keeps it for the whole job, and records it on the job and on every
review. You maintain the pools; orch never prunes them. The controller's Claude session gets
`--permission-mode auto` plus an allow-list for `orch`, `git`, `npm`, `npx`, `node`, and `cd`,
never a permission bypass. A repository whose builder needs other tools (`pnpm`, `cargo`,
`pytest`) gets them from `"extraAllowedTools"` (every repository) or `"repoAllowedTools"` (keyed by
repository identity), added to the defaults; `orch init --check` names any check executable the
list does not cover. `"maxJobsInFlight"` (keyed by repository identity) is CI overlap: opt-in,
off by default (absent is 1), and not recommended by the measurement so far; what it trades and
how to turn it on and off are in
[docs/operations.md](docs/operations.md#running-up-to-four-tickets-at-once-ci-overlap).
`"maxJobsInFlight"` accepts 1 to 4, and `"maxChildren"` (same keys, 1 to 4, never above the
repository's `maxJobsInFlight`, absent is 1) is how many of those tickets may have a Claude
session at once: opt-in, honoured only by `orch start --repo <path>`, and described in
[docs/operations.md](docs/operations.md#several-claude-sessions-on-one-repository-maxchildren).
A Windows
`claude.cmd` shim is refused, because the prompt cannot be passed through `cmd.exe` safely.
Details and an example: [docs/workflow.md](docs/workflow.md#claude-code-configuration).

## Common operations

```sh
# tickets
orch ticket add "Fix verification race" --priority P1 --area core   # for the cwd's repository
orch ticket adopt "Finish CSV export" --body-file t.md   # or /adopt: lists the files, changes nothing; read the list, then add --yes to seed a ticket with them
orch ticket dep add 85 62             # 0085 waits until 0062 is done
orch ticket ready                     # what can be worked on now, in order, every repository
orch ticket blocked                   # what cannot, and why
orch repo pause                       # start no new ticket of the cwd's repository; orch repo resume lifts it
orch ticket show 85

# the controller
orch start                # every repository's ready tickets, best first, one at a time
orch start repo           # only the repository containing the current directory
orch start --repo ../api  # only that repository; one such controller per repository at a time
orch do 85                # one ticket: start its job, continue it, or merge it
orch do 85 --fast         # the same, but a new job is a fast job (see below)
orch status               # what needs you (a link per choice), controller, ticket, job, what happens next
orch metrics              # unattended rate, time to merge, stage times, controller sessions, queue liveness, recovery cost, tickets per active hour, corrective tickets per 100 merged jobs (--since, --until, --repo, --type, --mode, --build, --max-in-flight)
orch stop next            # finish the current ticket, start no other, exit
orch stop                 # end the current session now; the job is kept, never cancelled
orch stop --repo ../api   # with several controllers: that repository's (also stop next, resume)
orch resume               # continue an interrupted session: same scope, ticket, job, stop request

# jobs
orch factory list                     # every job, every repository
orch factory status job-1a2b3c4d      # where it is, what blocks it, next step, numbered commands
orch job events job-1a2b3c4d          # the audit log, runner.session and runner.stopped included
orch job merge job-1a2b3c4d           # where opted in: merge the verified PR and close the ticket
orch ui                               # dashboard at http://127.0.0.1:4777/

# backup (safe while orch runs; restore only into an empty, inactive data directory)
orch backup create D:\backups\orch-2026-11-22.tar.gz
orch backup restore D:\backups\orch-2026-11-22.tar.gz --data-dir C:\tmp\orch-test   # test restore
ORCH_HOME=C:\tmp\orch-test orch ticket list                                         # inspect it
```

A job can also run without the controller. In a Claude Code session in the repository,
`/factory Add CSV export` starts a job and `/factory job-1a2b3c4d` continues one, in one
interactive session per job; for unattended work use `orch start` or `orch do <ticket>` (the skill
no longer launches sessions for other jobs). To run a ticket
by hand, start its job with `orch factory start ... --ticket <id>` (or take one `orch do` created
or stopped), continue it with `/factory <job>` in a session you can talk to, and once it is
`completed` merge with `orch do <ticket>` or `orch job merge <job>`; `orch do` is the autonomous
way. How each works, and what happens at every step of a
controller run, is in [docs/operations.md](docs/operations.md). A job that stops records why on
itself (`runner.stopped`, next to a `runner.session` event per Claude session); decide a job that
needs a person on the dashboard, then `orch do <ticket>` continues the same job.

For work built by hand, `/review-local` runs the simplifier and every reviewer over the checkout's
uncommitted changes, applies their findings, and reviews once more, with no job or ticket.

For a small, low-risk ticket you choose (nothing classifies tickets for you),
`orch do <ticket> --fast` creates a fast job: one agent builds, verifies, and writes `build.md`,
then PR, CI, and merge as usual, with no spec, simplify, review, or approval. The gates still hold,
a risky diff is refused and escalates, and a fast job never turns into a full one. Refusals,
gates, and cancel: [docs/workflow.md](docs/workflow.md#fast-jobs).

Optional email reports when a job needs a person or merged, and of each controller session's end:
[docs/operations.md](docs/operations.md#email-reports).

## What `orch` automates and enforces

- Job state, leases, tokens, and the audit log; one owner per job; stale commands fail with exit 4.
- Ticket readiness and claiming: a job is created for a ticket only in the transaction that marks
  the ticket in progress, and a unique index allows one unfinished job per ticket. A job that cannot
  pass until another ticket lands (`orch job wait --on <ticket>`) waits on it as a dependency and
  continues from its stage once that ticket is done, with no person.
- Artifact validation (location, structure, marker line) and registration pinned to the worktree
  HEAD; replacing registered evidence needs `--replace` and is logged.
- Verification: the committed policy, run in the clean worktree, logs saved per check; its validity
  recomputed from HEAD, tree, and policy fingerprint at every gate.
- Review rounds: security, correctness, and code-quality must all report, against the commit
  `build.md` describes; reviewers are read-only (fingerprint-checked); blocking findings or
  `CHANGES` return the job to build, until round `maxRounds`: there a blocking finding
  escalates, and `CHANGES` with no blocking finding goes on to approval.
  Base-integration rework, CI repairs, and a human's resume to build, simplify, or review raise
  `maxRounds` by one instead of using it up.
- Delivery: only an approved commit (plus clean base merges) is pushed or counts as delivered; the
  draft PR is created or reused, never duplicated; the job completes only inside `orch gh ci` after
  GitHub reports passing required checks for that exact head on the job's own PR, and `orch` then
  marks the PR ready; failed checks get one re-run, then a repair cycle through build, review, and
  approval (bounded by `maxCiRepairs`); a failure the base branch shares waits for a green base
  instead.
- Merging, where you opted in: `gh pr merge --merge --match-head-commit <ciHead>`, confirmed by a
  second read of GitHub, and only when GitHub's compare says `ciHead` contains the base's current
  tip; a base that moved after CI passed is merged into the branch and the job reopened into `pr`
  (outcome `base-moved`; at most twice for an external move and six times for a move made only of
  `orch`'s own verified merges, then `base-moving` waits for a person; a job that cannot be
  reopened is `reopen-refused`); a conflict becomes one re-land job; the ticket closes only on a
  verified merge with no unchecked checklist item.
- Sensitive changes (tests, CI, dependencies, the policy, and files the policy's commands run
  directly) are labelled and must be named in the consolidated review and the PR body; each
  disabled, removed, or deleted test must also be justified with a reason in the consolidated
  review and the decision, and the merge receipt lists them. Labelling is not prevention: the
  policy fixes which commands run, not what the job's scripts do, and a reason is checked for
  presence, not quality.
- Isolation: worktrees outside every checkout (under the data directory for jobs `orch` starts;
  VS Code's `<repo>.worktrees/<slug>` beside the repository for a job that adopted a session's
  worktree with `--adopt`); two jobs never
  share a worktree or branch; the primary checkout is never written to.

## What still needs a human

- Merging a repository you have not opted in (on GitHub, or Merge in the dashboard). Marking a PR
  ready when `gh pr ready` failed (reported, not retried; Refresh PR records it afterwards). Fixing
  GitHub Actions itself (billing, runners, a workflow that never reports): `orch` escalates after
  two re-runs.
- Merging a PR the repository's own `humanReview` command asked a person to look at: the
  controller reports it as `needs-human` with the command's reason and goes on, and only Merge
  in the dashboard merges it. It catches what that command catches, nothing more.
- Accepting a verification policy a job proposed, or onboarding a repository that has none.
- Deciding on an approver's `ESCALATE`, a review round at the limit that still counts a blocking finding, a
  spent CI repair budget, a second merge conflict, a PR closed or moved outside the job. The
  mail, the dashboard, `orch job show <job>`, and `orch status` give the same brief: what the
  ticket asked, each of its boxes with a status and evidence, why the job stopped, and the
  choices, the first one recommended. Besides continuing or cancelling the job you can decide its
  ticket in one answer, on the dashboard or with `orch job answer <job> <n>`: close it as done,
  close it and move its open boxes to a follow-up (run by the queue, or held for you), drop it,
  or turn it into a question.
- Accepting evidence a ticket asked you to look at before its PR merges. A ticket lists it under
  `## Acceptance items` (a screenshot, a recording, a document's wording, the answer to a
  question, any named file); the job produces each item for the commit it delivers, and the merge
  is refused until you accept every one on the job or ticket page ("Awaiting your acceptance") or
  with `orch job accept <job> <item>`. Rejecting one (`orch job reject <job> <item> --note ...`)
  sends the job back to build with your note; new evidence asks you again
  ([docs/workflow.md](docs/workflow.md#acceptance-items)).
- Doing a step a ticket leaves for after the merge (running an installer, trying the feature by
  hand): the ticket then asks one question, "Done: tick box N and close", with the step shown.
- Answering a `question` ticket. Each open one carries a brief: what it asks, what you must do or
  decide (or the event it waits for and who records its evidence), each box with a status and
  evidence, and its options, one recommended: make it a bug, feature, or chore so the queue runs
  it, tick the met boxes and close, split the rest into a follow-up, drop it, or mark it a
  duplicate. Each is one button on the ticket page and one `orch ticket` command.
  `orch ticket show <id>`, `orch status`, the end-of-session mail, and the status mail of the job
  that left it print the same brief; a question nobody wrote one for is flagged with
  `orch ticket brief <id> ...`.
- Restarting after a stop: `orch do <ticket>` or `orch resume` for the controller, `/factory <id>`
  in any session otherwise. The opt-in recovery worker (`orch recover start`) continues only the
  `ci` stage on its own.
- Ending a Claude process that outlived a crashed controller: `orch resume` and `orch stop` refuse
  while the process at the recorded PID started when the child did (or its start time cannot be
  read), and never signal or adopt it. The refusal says how to inspect the PID; end it yourself
  and rerun, or use `orch resume --force` only if it is another program. A PID reused by another
  program is recognised by its start time and does not block.
- Anything cooperative: stated in prose and at most verified after the fact, not prevented. The one
  list is the table in
  [docs/completion.md](docs/completion.md#enforced-and-cooperative-guarantees).

## Two repositories at once

Run one controller per repository, each in its own terminal:

```sh
orch start --repo ~/src/api     # terminal 1
orch start --repo ~/src/web     # terminal 2
orch status                     # one block per controller
orch stop --repo ~/src/api      # stop, stop next, and resume take --repo when several exist
```

Each still works one ticket at a time (two with CI overlap on for its repository), and a second
controller for the same repository (another clone or a worktree included) is refused, as is
`orch start` for the whole queue while any other runs. What changes when two run (decision
[2026-11-25-one-controller-per-repository](docs/decisions/2026-11-25-one-controller-per-repository.md)):

- Both use one Claude account, so a long run reaches its usage limit sooner; each controller then
  waits for the reset (at most 12 hours) before it ends its own run, and `orch resume --repo <path>`
  continues it.
- Ticket priority is per repository: a lower-priority ticket in one can run while a higher one
  waits in the other.
- Every controller's gates run the installed build. Rebuilding `dist/` (from `main` only) while
  any controller runs changes the gates under it and halts it; that matters most when one
  controller works on the `orch` repository itself.
- Machine load grows: builder and reviewer runs overlap, while verifications still run one at a
  time.

## Limitations

Each limit is the price of a guarantee ([why](docs/operations.md#intentional-limitations)): one
ticket and one headless `claude -p` session at a time per repository (up to four of each,
opt-in), never steered, keeps evidence pinned to each job's own head; no daemon means no
hidden state outlives a command; bounded retries and no adoption of surviving processes make
every stop explicit; GitHub only, through `gh`, gives one source for checks and the merge (one
automatic re-run per commit, so a run Actions never started costs a repair cycle); a
loopback-only, single-user dashboard needs no login and cannot start the controller.

Still open: the base can move between the compare read and `gh pr merge` (`--match-head-commit`
pins only the head), and orch does not close that window. It is detected after the fact (a merge
commit it cannot read counts as a mismatch, and the controller reports `unverified-merge`); the
merge records `assurance` (`prevented` or `detected`), see
[A real run](#a-real-run-ticket-0370-to-pr-296). GitHub's "require branches to be up to date"
rule, or a merge queue rule, prevents it (orch does not merge through a queue: decision
[2026-12-03-no-merge-queue-support](docs/decisions/2026-12-03-no-merge-queue-support.md)).
GitHub's free plan hides a private repository's required checks (HTTP 403), so every reported
check must pass there. Ownership is advisory on the filesystem: a write outside the worktree is
not counted as progress, but it is not prevented. No cost accounting: token counts come from
Claude Code's undocumented transcript format (the dashboard's Usage section).

## Where things live

| Purpose   | Windows                                                                                                                                                             | macOS                                                | Linux                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------- |
| config    | `%APPDATA%\orch`                                                                                                                                                    | `~/Library/Application Support/orch`                 | `$XDG_CONFIG_HOME/orch` |
| data      | `%LOCALAPPDATA%\orch`                                                                                                                                               | same as config                                       | `$XDG_DATA_HOME/orch`   |
| database  | `<data>\orch.sqlite`                                                                                                                                                | `<data>/orch.sqlite`                                 | `<data>/orch.sqlite`    |
| artifacts | `<data>\jobs\<id>\artifacts\`                                                                                                                                       | `<data>/jobs/<id>/artifacts/`                        | same                    |
| worktrees | `<data>\worktrees\<repo slug>\<id>`                                                                                                                                 | `<data>/worktrees/<repo slug>/<id>`                  | same                    |
| tickets   | the database; `<data>\tickets\<id>\assets\`                                                                                                                         | `<data>/tickets/<id>/assets/`                        | same                    |
| runner    | whole queue: `<data>\runner-lock\`, `runner.json`, `runner.stop-next`, `runner.stop-now`; each repository: the same plus `scope.json` under `<data>\runners\<key>\` | the same under `<data>/` and `<data>/runners/<key>/` | same                    |

`ORCH_HOME=<dir>` redirects all of it (tests and side-by-side campaigns use this).

`orch backup create <file>` archives the database, artifacts, and ticket assets into one
`.tar.gz`; `orch backup restore <file> [--data-dir <dir>]` puts them back into an empty data
directory. Worktrees, repositories, runner state, logs, and configuration are not included.
An upgrade that changes the schema first writes such an archive to `<data>/backups/` (never
pruned), and a database newer than the installed orch is refused.
Details: [docs/operations.md](docs/operations.md#backup-and-restore).

## Documentation

- `orch <command> --help` for every command and option.
- [docs/getting-started.md](docs/getting-started.md): from clone to a first merged ticket, for a
  newcomer.
- [docs/overview.md](docs/overview.md): the architecture: control and execution planes, sources of
  truth, tickets and jobs, ownership, verification boundaries, recovery, and how `orch` compares
  with Beads, agent-orchestrator, and Gas Town.
- [docs/landscape.md](docs/landscape.md): where `orch` sits among AI coding tools, by category
  and in named comparisons with Beads, Gas Town, AO, and six more, each claim dated, labelled, and
  sourced.
- [docs/workflow.md](docs/workflow.md): the ticket lifecycle end to end, stages, transitions,
  artifacts, events, worktrees, verification evidence, CI reconciliation, merging, the controller,
  ownership.
- [docs/operations.md](docs/operations.md): operating `orch`, stop and resume, diagnosing
  blocked tickets, needs-human, recovery budgets, limitations, metrics, backup and restore, email
  reports.
- [docs/metrics.md](docs/metrics.md): what `orch metrics` reports, with each definition, source,
  and denominator.
- [docs/tickets.md](docs/tickets.md): the ticket queue, its CLI and HTTP API.
- [docs/dashboard.md](docs/dashboard.md): the dashboard's views, actions, and security model.
- [docs/brand.md](docs/brand.md): the logo, its assets, and the rules for using them.
- [docs/development.md](docs/development.md): stack, layout, build, tests, migrations, install
  mechanics, Windows notes, CLI reference. `CLAUDE.md` has the rules for changing the code.
- [docs/completion.md](docs/completion.md): when `orch` is finished (eight dimensions) and
  what is enforced versus cooperative.
- [docs/decisions/](docs/decisions/): one file per architectural decision.
- [docs/session-launch.md](docs/session-launch.md): historical; what VS Code can and cannot do
  about independent sessions (the dispatch launch it supported is retired).

## License

MIT. See [LICENSE](LICENSE).
