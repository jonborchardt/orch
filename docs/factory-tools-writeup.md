# Four tools we can build a team factory from: review-tools, DEGAS, bang, orch

Written 2026-12-14 for the team that will build a shared software factory. It describes four
internal tools: why each exists, how it works, where it fits in the factory in the software factory diagram from Taylor ([software-factory-v2.svg](software-factory-v2.svg)), and where it stops. The companion
[factory-plan.md](factory-plan.md) says what to do with them.

All three allenai repositories are internal, so this file is for readers inside Ai2. Each description is one reader's account of someone else's work; the authors know their tools better than this page does, and corrections are welcome.

## How to read the claims

| tool         | read at                    | how                                                                                                                                                                              |
| ------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| review-tools | `97c0884`, 2026-12-14      | READMEs, the review loop, retro and feedback files read directly; the rules were read in full on 2026-12-10 (`86789f8`) for [review-tools-and-orch.md](review-tools-and-orch.md) |
| DEGAS        | `576f738`, 2026-12-08      | a delegated read of the README, the spec, the plan, and five decision records; code was checked for existence and size, not behaviour                                            |
| bang         | `0ca2d3a`, 2026-12-03      | a delegated read of the README, `docs/SWARM.md`, and the claim, gate, review, and merge paths in code                                                                            |
| orch         | `05d02e7`, this repository | its own docs and `CLAUDE.md`                                                                                                                                                     |

Nothing was installed or run. "Code" below means the source was read; "docs" means only the
project's documents say so. Both DEGAS and bang move fast; re-read before a decision rests on a
detail.

## The short version

|                        | review-tools                                                                    | DEGAS                                                                   | bang                                                                                 | orch                                                                               |
| ---------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| What it is             | A Claude Code plugin: prose rules for one reviewer and a fix loop               | A governed runtime for workflows of people, agents, and code            | A local swarm: one planner, several containerised implementers, a verifier           | A local controller that takes a ticket to a merged PR through code-enforced stages |
| Made of                | About 224 KB of Markdown, no code                                               | Go engine and daemon, Python workers, Electron editor; about 275k lines | About 62k lines of Python, Docker, tmux, an MCP server                               | About 43k lines of TypeScript, SQLite, a React dashboard                           |
| State                  | None; the conversation, plus a personal feedback log                            | Its own state store and an append-only record                           | Files in `.bang/`: an artifact Git repo, JSONL events                                | One SQLite database per user; GitHub for PR and CI truth                           |
| Who enforces the rules | The model following prose                                                       | The engine: wiring decides what an agent may call                       | Guards inside the tools agents call, plus a Python scheduler                         | TypeScript transitions and gates the agent cannot skip                             |
| Ends at                | A report, or a fixed local diff                                                 | A recorded, authorized run                                              | A local integration branch a person merges                                           | A merge confirmed on GitHub                                                        |
| Users today            | Sarah's team, and anyone who installs it                                        | Its own developers                                                      | Its author; DEGAS is built with it                                                   | Jon, on one machine                                                                |
| Strongest idea         | Decide what is worth saying, and say it to someone who has not read the code    | Agents never hold credentials; every operation is recorded              | Parallel workers in containers, progress judged by state rather than by agent output | Evidence is executed and bound to a commit; code decides every transition          |
| Where it stops today   | A reviewer by design, not a workflow; rules for Python, Go, and protobuf so far | Milestone 2 of 11; Claude Code does not run inside it                   | No PR, no CI, no remote; single user                                                 | One user, one machine, about one ticket at a time per repository                   |

No tool covers the left edge (the team's spec) or anything right of the merge (deploy, smoke
tests, monitoring, incidents). The SVG says the same.

## 1. review-tools (Sarah Tattersall)

`allenai/sarah-tattersall`, folder `claude/code-review`. A fuller reading, with the prompts quoted,
is in [review-tools-and-orch.md](review-tools-and-orch.md).

### Why it exists

To make an AI review worth a colleague's time. Most agent reviews produce many findings of mixed
value in the model's voice. This plugin's rules are about which findings deserve to exist, how
sure the reviewer must be, how severe each is, and how to word one so that it lands with someone
who has not read the code. Its README states the design in one line: "The review rules are shared:
everyone gets the same findings, buckets, and wording. How the report is presented is a per-person
choice."

### How it works

- **Three parts.** `/pr-review` reviews a PR or the current branch, read-only. The `pr-reviewer`
  subagent runs the same review and returns a fixed, machine-readable shape (`## Findings`,
  `## Prior findings`, `## Verdict:`, `## Report`). `/review-loop` reviews, fixes blocking and
  polish findings, and re-reviews, three rounds by default.
- **Rules are files.** `rules/` holds correctness, verification, the reporting bar, severity,
  tests, comments, eight lenses, and language conventions for Python, Go, and protobuf.
  `report/schema.md` fixes what every report contains; `layouts/` (an HTML page, terminal, agent)
  may change order and styling and nothing else.
- **Modes.** `deep` runs eight lenses in parallel and then a false-positive pass. `--rereview`
  judges the author's response to round one, without opening new fronts on unchanged code.
  `--learn` adds a tour of the surrounding code. Others check a person's own draft comments or
  only the structure.
- **The rules that matter most.** Severity comes from what happens if the finding is ignored. A
  finding is reported only after the reviewer tried to disprove it; a test gap is proved by
  deleting the line and seeing no test fail. Each finding has a stable key, and the loop stops
  when the same finding survives two rounds. The repository's own rules are read at the base, so
  a PR cannot loosen the rules it is judged by.
- **It learns, with consent.** New since 2026-12-10. Each review saves its suggested comments, and
  records to `~/.claude/pr-review/feedback.jsonl` whenever a person drops, re-tiers, or rewrites a
  finding, with a reason from a closed list (`wrong`, `not-worth-raising`, `too-prescriptive`,
  `already-answered`, `wrong-severity`, `wording-only`). `/pr-review --retro` compares what was
  suggested with what the person actually posted on GitHub, groups the records by lens and
  reason, and proposes rule changes one at a time. Shared rules change by PR; voice changes stay
  personal. "Nothing changes without a yes for that change."
- **Install.** A Claude Code plugin marketplace: `/plugin marketplace add
allenai/sarah-tattersall`, then `/plugin install review-tools@sarah-tattersall`. Every commit to
  `main` is a new version.

The same repository holds two sibling plugins worth knowing about: `oncall-tools`
(`/triage-ticket`: a read-only first look at an on-call ticket from logs, metrics, and past
tickets, ending in an evidence summary and a recommended next step) and `rollout-tools`
(`/canary-analysis`: compares canary machines with the rest of a cluster, with the statistics in a
tested Python script "so the numbers are the same however the skill is run").

### Where it fits

The reviewer agents box and the human review box. It is also the only one of the four with a
working answer to two goals in the requirements: improving review from human feedback (3.15) and
governed shared knowledge with a personal layer (3.10, 2.12). The plugin marketplace is a ready
distribution channel for a team's shared skills and agents. The sibling plugins are the only
material in any of the four that touches incidents and rollouts.

### What it does not cover

- **It is a reviewer by design, not a workflow.** It keeps no state and has no gates of its own, so the loop's round cap and its repeat-finding stop are instructions the model follows. In a factory, the code around it would enforce those.
- **Its conventions cover the languages its author works in**: Python, Go, and protobuf. The README says it has not yet been tuned for other teams' repositories; TypeScript, React, and SQL rules would be ours to add.
- **Feedback is recorded per person today.** The log lives in each user's home directory; collecting it across a team is a natural next step.
- **It reviews; it does not run the checks.** It reads and reasons, and runs a test only to prove a gap. Running a repository's checks is a separate box in the diagram.
- **Its default layout needs `lavish-axi`**; without it the report prints to the terminal.

## 2. DEGAS (Development Environment for Governed Agentic Systems)

`allenai/degas`, Apache-2.0. Built at AI2; the visible commit and the market scan are by Jeremy
Tryba, and the implementation is done by a bang swarm.

### Why it exists

Its introduction names three gaps in how teams assemble agent systems from "a chat interface, a
workflow engine, a task queue, a database, and logging, each with its own idea of what's going
on": a laptop setup that drifts from the cloud one, no trace of why an agent did something, and
long-lived credentials ("an agent that finds a credential it shouldn't have... can reach far more
than its task needs"). Its three goals, from the README: observability built in, where "the
workflow's own agents can't read or alter that record"; authorization as the easy path, where
"components never hold credentials. Each external operation gets a short-lived credential for that
operation alone"; and the same definitions running locally and shared.

It is a general runtime, not a coding tool. Code review and incident response are example
domains, not features.

### How it works

- **Model.** A tree of entities with components, like a game engine; a workflow is a YAML
  template. Components act only in handlers that commit atomically and talk through properties,
  signals, and requests. An agent is an `AgentRunner` component whose tools are exactly the
  request types its wiring allows; a new wire allows none.
- **Processes.** A Go engine per project (handler loop, state on SQLite or PostgreSQL, decision
  service, broker, grants, records), a Go daemon per machine (sign-in, registry, secrets in the
  keychain), Python workers over gRPC, an Electron and React editor, and an unmodified
  agentgateway as the proxy.
- **Credentials.** For each external operation the decision service issues a single-use signed
  grant inside the proxy's authorization hook; the broker checks it and releases the credential as
  a header the proxy injects. A worker never holds a grant or a credential.
- **Records.** Five kinds, each tied to the originating request and the person behind it, read
  only through a record service.
- **Sandbox.** Agent-written code runs under gVisor with no network, in a Lima VM on macOS. One
  Python image exists.
- **Use.** `degas auth login`, `init`, `check`, write an agent in Python, wire it in `degas edit`,
  `degas up`, `degas request`, then `degas trace` and `degas logs`. Install is from a checkout;
  there are no installers. Models are any OpenAI-compatible endpoint.

### Maturity

Eleven milestones. Milestone 1 (one machine, first editor) is recorded as passed on 2026-11-20.
Milestone 2 (the same slice on GKE, the local sandbox, Slack, cloud identity) is built in the
repository and not marked passed. Milestones 3 to 11 are specification: coding agents over MCP
(3), deploy targets and CI (4), groups and policy (5), migrations (6), cost limits and breakers
(7), GKE sandboxes and a work queue (8), central governance (9), workflow apps (10), extensions
(11). The code agrees: it refuses a `gke-sandbox` as "comes in milestone 8" and has no `mcp`,
`plan`, or `deploy` command. The README's status section is older than the code and undersells it.

### Where it fits

Under the factory, not in it. The v2 diagram places it as "the runtime under all of it", and that
is right as a direction: per-operation credentials, an execution identity for every run, and a
record agents cannot alter are exactly requirements 3.18 and 2.11. What it has for the "sandbox
with tooling" box today is a network-less Python sandbox; no browser, no fake database.

### What it does not cover

- **Claude Code does not run inside it.** A DEGAS agent is a Python component written against its
  SDK. Connecting an outside coding agent is milestone 3, unbuilt. Using DEGAS as our runtime now
  would mean rewriting our agents for it.
- **It has no factory parts.** No ticket queue, no spec, build, or review stages, no merge gate,
  no deploy of our product, no monitoring of our product.
- **Nine of eleven milestones are unbuilt**, including spending limits (7) and group policy (5).
  Until milestone 5 a shared deployment gives everyone it admits owner rights.
- **Shared use means GCP**: GKE Autopilot, Cloud SQL, KMS, IAP, a DNS zone, applied from its
  OpenTofu, with a deploy script that milestone 4 replaces.
- **Operational weight**: an engine and proxy per project, a daemon per machine, a VM on macOS.

The v2 diagram credits DEGAS milestone 1 with sandboxing. The sandbox is milestone 2 and local
only; treat that box as a gap for now.

## 3. bang

`allenai/bang`. One author; "an experimental platform for studying software development with AI
agents". It began as a local-model chat tool, and the swarm was added later.

### Why it exists

To study what a swarm of coding agents needs in order to run "without a human in the loop": mixed
local and API models, long-term memory, observability, and security boundaries. It is a research
vehicle that became a working tool; DEGAS is built with it.

### How it works

- **Stack.** Python 3.13, one `bang` CLI with 14 subcommands, Docker, tmux, and an MCP server with
  about 80 tools that agents use to read and change work state.
- **State is files.** Epics, tasks, questions, issues, and reviews are artifacts in
  `.bang/artifacts/`, a separate Git repository with a rebuildable SQLite index. Events are
  append-only JSONL. Agents read a pre-rendered `status.md` instead of querying.
- **Roles.** An orchestrator, implementers (two by default), and a verifier. Each runs in its own
  container as `claude --print` or `codex exec`, with permission prompts bypassed and the
  container as the boundary. The model is set per role. Prompts are f-strings in Python.
- **A run.** `bang swarm start --goal "..."`. The orchestrator model plans an epic and tasks with
  dependencies. A Python dispatcher claims a task, creates its branch and locked worktree, may run
  baseline tests, and builds the prompt before any agent starts. The implementer commits and calls
  `mark_task_review_ready`, which runs the test gate. A verifier reviews, writes adversarial
  tests, and calls `create_review`. A wake daemon merges the approved branch into the epic's
  integration branch and runs the tests again on the merge commit. A person runs `bang swarm
merge` to bring the swarm branch into their checkout.
- **What code enforces (read in source).** A claim fails on unmet dependencies, an open blocking
  issue, or a live claim, and expires after 30 minutes to 4 hours by task size. Review-ready is
  refused for a dirty worktree, a tested commit that is not the branch head, or a conflict with
  the integration branch. A merge needs `approved` and an unmoved head, and never targets `main`.
- **What stays with the model.** Planning, the review verdict, and parts of orchestration: the
  orchestrator prompt lists twelve steps, including releasing stale claims.
- **Limits and recovery.** Three runs without progress open a blocking issue. A provider spend
  limit pauses the swarm until the parsed reset time. Stale claims expire, and cleanup preserves
  dirty work on a branch. There is no token or dollar budget.

### Where it fits

Planning, the task queue, parallel implementation, and verify. It is the only one of the four that
decomposes a goal into tasks and the only one that runs several implementers at once. Its
observability is the richest of the four: hooks that record tool calls and working or waiting
state, per-agent run records, a supervisor event feed, and a control-centre TUI.

### What it does not cover

- **Nothing leaves the machine.** No `gh` call, no push, no PR, no CI watching, anywhere in the
  source. The merge to `main` is manual and local. A team factory needs that surface, so it would be added around bang's ideas.
- **Single user.** Credentials come from one person's keychain and are copied into containers.
- **No single state machine.** Task state is metadata fields and tags with guards spread across a
  6,300-line `core.py`; progression still depends on agents calling the right tool.
- **One generic verifier**, no specialised reviewers, and no team spec: a goal string in.
- **Operating costs its docs describe.** Agents run the copy of bang baked into the image, so
  stale images and stale daemons get a lot of space in its docs. Three files hold most of the
  logic. The repository has no CI of its own.
- **It runs a detached daemon**, which a factory would need to account for when recovering state.

### Ideas worth taking

1. A dispatcher in code that does the claim, branch, baseline tests, and context before the agent
   starts (`src/bang/tools/swarm/dispatcher.py`).
2. Progress judged by task state, never by what the agent said (`progress.py`), with backoff and a
   blocking issue after three tries.
3. Agents cannot edit their own gate: the test config and Git hooks are read-only in the
   container; a task that edits a gate file is flagged; `success_pattern` catches a false exit 0.
4. Merged is not verified: tests run again on the merge commit, and a failure files one fix task.
5. Exit classification that tells an auth failure from a spend limit from a code failure
   (`exit_classify.py`).
6. Typed findings (`blocking acceptance`, `regression`, `spec departure`, `spec gap`) with a
   policy for spec gaps.
7. Containers with an egress allowlist as the implementer's boundary.
8. Task decomposition tools: `decompose_task`, `flag_task_oversized`.

## 4. orch

This repository. One author, first commit 2026-11-12, about 1,470 commits and 219 decision
records since, most of them produced by its own factory.

### Why it exists

To let one developer hand a backlog to Claude Code and get merged PRs back without watching, and
without trusting the agent's account of what it did. Its line is "Unattended, not unchecked."
The [landscape study](landscape.md) found every individual feature elsewhere; what it found less
often is the combination: stage order and gates in code the agent cannot skip, verification the
tool runs itself and binds to a commit, and a recorded history of each decision.

### How it works

- **Control plane and execution plane.** orch is the CLI, the SQLite database, the foreground
  controller, and the gates. Claude Code is the `/factory` skill and its subagents in an isolated
  worktree. Agents write specs, code, and reviews; they change state only by calling `orch`.
- **Three parts.** Tickets (a global, dependency-aware queue with priorities and effort), the
  factory (one job: spec, spec challenge, build, simplify, review, approve, PR, CI), and the merge.
- **Agents.** A spec writer and a spec challenger, a builder, a simplifier, reviewers for
  correctness, code quality, and security (plus accessibility, UX, and UI design when UI changed),
  and an approver. `core/roles.ts` is the one place that names agents and models.
- **Gates.** A stage completes only when its artifact is validated and registered against the
  commit that is still HEAD. `orch verify` runs the repository's own checks, from `factory.json`
  at the merge base, on a clean commit; a run is valid only for that commit and tree. Changes to
  sensitive paths are labelled. Review rounds and CI repairs are budgeted; a spent budget stops
  the job at `needs-human` with a brief: what was asked, each acceptance box with its evidence,
  why it stopped, and the choices, the first one recommended.
- **Merge.** One pure function, `mergeDecision`, fed GitHub's fresh answer: the exact verified
  head, required checks passed, acceptance items accepted, the repository opted in. A merge counts
  only after a second read says MERGED, and the merged tree is compared with the verified one.
- **Controller.** `orch start` drains the queue in the foreground: one headless Claude child at a
  time, with bounded waits for usage limits, GitHub outages, and CI. It records what it did on the
  job. There is no daemon.
- **Evidence and measurement.** Every decision is a job event. `orch metrics` computes unattended
  completion, interventions by a closed set of causes, and stage time, from recorded rows only.
  Recurring stops file corrective tickets against orch itself.

### Where it fits

Everything from the queue to the merged PR, and the deterministic-control bar under the diagram.
It is the only one of the four that reaches GitHub, watches CI, and merges, and the only one
whose workflow is a single state machine with tests. Its escalation brief and intervention causes
are working answers to requirements 2.10 and 3.15.

### What it does not cover

- **One person, one machine.** The queue is a SQLite file in a user's data directory. Nobody else
  can see a ticket, a claim, or a job. The dashboard is loopback-only with no login.
- **About one ticket at a time per repository**, by design, to keep evidence pinned to one head.
  A two-ticket overlap exists and its own measurement does not recommend it.
- **Tickets are hand-filed.** No team spec stage and no planning agent that breaks a spec into
  tasks.
- **No sandbox.** Agents run in a worktree with the user's own permissions and credentials.
- **Claude Code and GitHub only**, on one Claude account whose usage limit bounds throughput.
- **Assurance equals the repository's checks.** A merge queue's pre-merge integration test is
  stronger than orch's merge; orch detects a moved base after the fact.
- **Nothing right of merge.**
- **Size.** 43k lines and 219 decisions is a lot to inherit; much of it handles cases (Windows,
  a rebuilt binary under a running controller, slow Git) a new team factory may not meet.

## 5. Where they overlap, and where nobody is

| factory box                  | review-tools                    | DEGAS                            | bang                         | orch                               |
| ---------------------------- | ------------------------------- | -------------------------------- | ---------------------------- | ---------------------------------- |
| Team spec                    | no                              | no                               | no                           | no                                 |
| Planning into tasks          | no                              | no                               | yes, by one model            | no                                 |
| Task queue with dependencies | no                              | planned (M8)                     | yes, local files             | yes, local SQLite                  |
| Task spec, challenged        | no                              | no                               | no                           | yes                                |
| Implementer in a worktree    | no                              | no                               | yes, parallel, in containers | yes, one at a time                 |
| Reviewers                    | yes: the best rules             | no                               | one verifier                 | yes: the best structure            |
| Verify, bound to a commit    | no                              | no                               | yes                          | yes                                |
| Sandbox with tooling         | no                              | partial, and not for Claude Code | containers and egress rules  | no                                 |
| PR and CI                    | no                              | no                               | no                           | yes                                |
| Merge gate of rules          | no                              | no                               | to a local branch only       | yes                                |
| Human review surface         | yes                             | no                               | no                           | escalation brief, acceptance items |
| One state machine            | no                              | a generic engine                 | no                           | yes                                |
| Credentials and audit record | no                              | yes: its purpose                 | event log                    | event log                          |
| Deploy, smoke, monitoring    | no                              | no                               | no                           | no                                 |
| Incident to ticket           | a triage skill (sibling plugin) | no                               | post-merge failures only     | corrective tickets about itself    |
| Learning from human feedback | yes                             | no                               | no                           | intervention causes                |

Three observations follow.

1. **The tools are complementary at the level of ideas and incompatible at the level of code.**
   Markdown prose, Go, Python, and TypeScript, with four different notions of where state lives.
   Running them together is not an option; taking designs from each is.
2. **None is a team system.** Each keeps its state on one person's machine. The shared part of a
   shared factory (where work, claims, and evidence live so that everyone sees them) is new work
   whichever tool we start from.
3. **Both ends of the diagram are empty**: agreeing the spec as a team, and everything after the
   merge.
