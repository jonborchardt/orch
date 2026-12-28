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
on one of your repositories. A real run, from ticket to merge receipt, is in
[docs/operations.md](docs/operations.md#a-real-run-ticket-0370-to-pr-296).

It builds itself: this repository's own tickets go through `orch`, from spec to verified merge,
under the same gates as any other repository's. The dated baseline, with its definition and
cut-off, is in [docs/metrics.md](docs/metrics.md#baseline).

## What orch checks, and what it does not

The evidence is only as good as the repository's checks and its GitHub settings. Four things are
kept apart:

- **What `orch` executes.** The workflow: a one-shot CLI over one SQLite database decides which of
  eight stages, `spec` to `completed`, is legal next and validates every artifact; Claude Code
  changes state only through it
  ([docs/workflow.md](docs/workflow.md#the-ticket-lifecycle-end-to-end)). The verification: the
  checks committed in `factory.json`, pinned to the commit. GitHub's result: the required checks
  for the exact PR head, which is the only head it merges. The evidence: the recorded merge and
  its receipt ([details](docs/operations.md#what-orch-automates-and-enforces)).
- **What agents judge.** The spec, the reviews, and the approval are Claude Code sessions'
  judgments. `orch` checks that they exist, have the required structure, describe the verified
  commit, and that reviewers did not edit the code; it cannot check that they are right.
- **What GitHub enforces.** The base branch's required checks, and its rule that a branch be up to
  date before it merges. With that rule the receipt says `prevented`; without it, `detected`
  ([what each means](docs/operations.md#a-real-run-ticket-0370-to-pr-296)).
- **What a person decides.** Turning on unattended merge per repository, merging a PR that
  changes `.github/workflows/` or that the repository's own review check holds for a person
  ([Configure](#configure-a-repository)), and the decisions in
  [What still needs a human](#what-still-needs-a-human).

## Who it isn't for

Choose something else for parallel tickets within one repository (`orch` works one ticket at a
time per repository, up to four with opt-in CI overlap), live steering (it never messages a running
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

Categories from a 2026-11-24 survey, corrected; named comparisons, every claim labelled and
sourced: [docs/landscape.md](docs/landscape.md#named-comparisons).

## Key capabilities

- **Global ticket management.** One queue across every repository: priorities, dependencies
  that may cross repositories, and computed readiness ([docs/tickets.md](docs/tickets.md)).
- **Independent review and rework.** A spec challenger, a simplifier, three always-on reviewers
  (security, correctness, code quality) plus three UI reviewers when the diff renders UI, and an
  approver; findings send the job back to build, within a budget. A round sent back by one
  reviewer, fixed inside the files it named, runs only that reviewer again; the others' PASS is
  carried forward and marked as such ([docs/workflow.md](docs/workflow.md)).
- **CI verification and repair.** GitHub's verdict for the PR head is read and acted on: one
  re-run per head, then a bounded repair cycle through build, review, and approval.
- **Recovery and human escalation.** State lives in the database, artifacts, and Git; every retry
  is bounded; a decision for a person is `needs-human` ([docs/operations.md](docs/operations.md)).
- **Dashboard and CLI.** `orch ui` shows what needs you, each repository, jobs, tickets, the
  controller's status, and the human decisions; starting the controller stays a command you run
  ([docs/dashboard.md](docs/dashboard.md)).

## How it fits together

`orch` is the control plane; Claude Code is the execution plane; GitHub holds the pull request
and its checks. The controller never performs a stage: it launches `/factory`, and the skill runs
the stages by calling `orch`, whose gates decide. The diagram, the authority table, and the
architecture are in [docs/overview.md](docs/overview.md).

`orch start` takes the next ready ticket, resolves its job, launches `claude -p "/factory <job>"`,
reads GitHub's verdict in `ci`, and merges the verified head where you opted in; `orch stop next`
or an empty ready queue ends the run. One controller per repository, and one Claude session and
one ticket at a time in each unless you opt in; it is not a daemon: nothing keeps running after
the command exits. The loop, its guarantees, and what each ticket outcome does:
[docs/operations.md](docs/operations.md#the-autonomous-loop).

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
run `npm run build` and `orch install` again; `orch doctor` reports stale agent copies, and
`orch status` and the dashboard warn when the install checkout has moved past the build.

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

A job that edits `factory.json` changes nothing by itself: a human accepts or rejects the
proposal from the dashboard ([an example policy](docs/workflow.md#verification-evidence)).
Optional: `"authority": "ci"` when GitHub's CI runs the full suite (with `"preReviewChecks"`
naming a faster workflow's checks that review waits for instead), and a `humanReview` command,
your own script, that leaves a head it flags to Merge on the dashboard. The merge opt-in and every
other setting (models, permissions, CI overlap, `maxChildren`, `jobCheckouts` naming the clone a
repository's jobs are created from) live in your own
`<config>/factory.json`, never in a repository; `orch repo pause` keeps `orch` off a repository's
new work. The readiness grade and every setting:
[docs/operations.md](docs/operations.md#configuring-a-repository).

## Common operations

```sh
orch ticket add "Fix verification race" --priority P1 --area core   # for the cwd's repository
orch ticket ready         # what can be worked on now, in order, every repository
orch start                # every repository's ready tickets, best first, one at a time
orch start --repo my-app  # only that repository's, from any directory: --repo takes its alias
orch repo list            # every repository orch knows, with its alias (github.com/o/my-app is my-app)
orch do 85                # one ticket: start its job, continue it, or merge it
orch status               # what needs you (a link per choice), controller, ticket, job, what happens next,
                          # and Waiting on you: Home's Needs you list, each item with its command or link
orch stop next            # finish the current ticket, start no other, exit
orch ui                   # dashboard at http://127.0.0.1:4777/
```

The full list, `/factory` without the controller, `/review-local`, fast jobs, two repositories at
once, email reports, and backup: [docs/operations.md](docs/operations.md#common-operations); where
data lives on each platform: [Where things live](docs/operations.md#where-things-live).

## What `orch` automates and enforces

Job state, leases, and the audit log; ticket claiming; artifact validation pinned to HEAD;
verification it runs itself; bounded review rounds with read-only reviewers; delivery of only an
approved commit, completed only when GitHub's required checks pass for that exact head; merging
that head where you opted in; labelling sensitive changes; isolated worktrees. The full list:
[docs/operations.md](docs/operations.md#what-orch-automates-and-enforces).

## What still needs a human

Merging where you have not opted in or where the repository's `humanReview` command asks for a
person; accepting a verification policy; deciding an escalation (an approver's `ESCALATE`, a
spent review or CI repair budget, a second merge conflict); accepting a ticket's acceptance items;
post-merge steps; answering `question` tickets; restarting after a stop. The full list:
[docs/operations.md](docs/operations.md#what-still-needs-a-human).

## Limitations

Each limit is the price of a guarantee ([why](docs/operations.md#intentional-limitations)): one
ticket and one headless `claude -p` session at a time per repository (up to four of each,
opt-in), never steered, keeps evidence pinned to each job's own head; no daemon means no
hidden state outlives a command; bounded retries and no adoption of surviving processes make
every stop explicit; GitHub only, through `gh`, gives one source for checks and the merge (one
automatic re-run per commit, so a run Actions never started costs a repair cycle); a
loopback-only, single-user dashboard needs no login and cannot start the controller.

Still open ([details](docs/operations.md#still-open)): the base can move between the compare read
and `gh pr merge` (detected after the fact; GitHub's "require branches to be up to date" rule
prevents it); ownership is advisory on the filesystem; there is no cost accounting.

## Documentation

`orch <command> --help` covers every command and option. Start with
[getting-started.md](docs/getting-started.md) (clone to a first merged ticket); then
[overview.md](docs/overview.md) (architecture), [landscape.md](docs/landscape.md) (where `orch`
sits among AI coding tools, each claim dated and sourced), [workflow.md](docs/workflow.md)
(lifecycle, stages, gates, merging), [operations.md](docs/operations.md) (running, stopping,
diagnosing, recovery, backup, email reports), [metrics.md](docs/metrics.md),
[tickets.md](docs/tickets.md), [dashboard.md](docs/dashboard.md), [brand.md](docs/brand.md),
[development.md](docs/development.md) (stack, build, tests, Windows notes; `CLAUDE.md` has the
rules for changing the code), [completion.md](docs/completion.md) (when `orch` is finished; what
is enforced versus cooperative), [decisions/](docs/decisions/) (one file per architectural
decision), and the historical [session-launch.md](docs/session-launch.md).

## License

MIT. See [LICENSE](LICENSE).
