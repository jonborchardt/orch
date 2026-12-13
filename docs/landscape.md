# Landscape: where `orch` sits among AI coding tools

This page has two layers. The first is the category view from a positioning study of about 45
tools on 2026-11-24, corrected where a later reading contradicts it. The second is the
[named comparisons](#named-comparisons) of 2026-12-06: Beads, Gas Town, and seven other
orchestration or autonomous-delivery systems, each read from current primary sources (cloned
repositories pinned to a commit, official documentation with read dates), plus shorter adjacent
comparisons with task-to-PR agents and merge queues. A reading on 2026-12-07 added the
[operating-model cells](#operating-model-cells) the Tour's landscape slide lacked. The deeper,
older readings of Beads, AO, and Gas Town stay in [overview.md](overview.md); where the
2026-12-06 reading contradicts them, overview.md was corrected. The README has the short version
of the category table.

## How to read the claims

Every claim carries one of five labels:

- **demonstrated**: the implementation was read, with the repository, the full commit, and
  `file:line` given. For `orch` itself, "this repository".
- **documented**: the product's official documentation says so; the page is in the
  [sources](#sources) with its read date.
- **claimed**: marketing, a third party, or the 2026-11-24 study's summary; not verified here.
- **unverified**: looked for in the sources read and not found. It never means "cannot".
- **not applicable**: the question does not fit the tool.

Nothing was run or benchmarked: no competitor was installed or exercised hands-on. Tools in every
category change weekly; check a claim before relying on it, and re-read rather than copy it (the
refresh rule is in [tour.md](tour.md#competitors-and-sources)).

## By category

The columns are the four axes the README uses: who decides the steps, who runs the checks, what
stops a wrong merge, and what runs unattended. Category rows describe a typical tool; any one
product may differ, and the named comparisons below are the better source for a product.

| category                   | who decides the steps                                       | who runs the checks                                               | what stops a wrong merge                                                                                                     | what runs unattended                                                      | basis                                                   |
| -------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| Cloud agents               | the agent, from a task prompt                               | the agent in its sandbox, then the repository's CI                | the host's branch rules (required checks, reviews if configured); several merge on green through the host's auto-merge       | one task, up to a PR, and with auto-merge on, up to the merge             | claimed 2026-11-24; merge column documented 2026-12-06  |
| Claude Code's own features | the agent and the person in the session, or a lead agent    | the agent, when told to, then the repository's CI                 | branch rules, a Claude Approvals policy check if required, a person, or GitHub auto-merge                                    | sessions, cloud threads, scheduled tasks, PR watches                      | documented 2026-12-06                                   |
| Worktree GUIs              | the person, choosing what each session does                 | the agents, or the person                                         | human review                                                                                                                 | several sessions side by side, each watched by the person                 | claimed, 2026-11-24                                     |
| Spec frameworks            | a written procedure the agent follows                       | the agent                                                         | human review                                                                                                                 | the steps of one feature, as long as the agent keeps to the procedure     | claimed, 2026-11-24                                     |
| Open-source agents         | the agent                                                   | the agent, or CI                                                  | branch rules and human review; OpenHands ships a deterministic merging watchdog                                              | one task; OpenHands' software factory runs issue to merge                 | claimed 2026-11-24; OpenHands demonstrated 2026-12-06   |
| Tracker agents             | the agent, from an issue assigned to it                     | the repository's CI                                               | branch rules, and human review or auto-merge                                                                                 | an issue to a PR                                                          | claimed, 2026-11-24                                     |
| Review bots                | not applicable: they comment on PRs others open             | an LLM reading the diff                                           | nothing by themselves unless made a required check; some approve low-risk PRs by policy                                      | a review of every PR                                                      | claimed 2026-11-24; approvals documented 2026-12-06     |
| Merge queues               | not applicable: they order merges, they do not write code   | CI, on the PR merged with the latest base and the PRs ahead of it | the queue tests the integration candidate before landing                                                                     | merging approved PRs                                                      | documented, 2026-12-06                                  |
| Gas Town                   | agents, from written procedures                             | the merging agent, locally, which may merge past a failure        | the merging agent's judgement; its strict Go merge engine is not on the running path                                         | a daemon and supervising agents that restart workers                      | demonstrated, re-read 2026-12-06 (`94cc822`, unchanged) |
| AO (agent-orchestrator)    | an orchestrating agent, from its prompt                     | GitHub, read fresh before a merge                                 | a person asks for the merge; the head must match and checks pass                                                             | many sessions, kept alive by a daemon; nothing merges automatically       | demonstrated, 2026-12-06 (`94ee525`)                    |
| `orch`                     | code: `orch factory next` and TypeScript transitions, gates | `orch` itself, pinned to a commit, then GitHub's checks           | `mergeDecision`: exact-head merge, current base, verified evidence, opt-in per repository; the merged tree compared after it | a backlog to merged; 1 Claude session, 1 ticket (up to 4 of each, opt-in) | demonstrated, this repository                           |

"Branch rules" means what the host enforces: required status checks, and optionally required
approving reviews, an up-to-date branch, or a merge queue. Requiring a person's approval is one
option, not part of the definition (documented, GitHub [GH3]); `orch`'s own `main` requires checks
and no approval. The `orch` row is this repository: [workflow.md](workflow.md),
`src/core/workflow.ts`, `src/ops/merge.ts`.

## The finding

The 2026-11-24 study's summary (claimed) was that other tools buy autonomy by delegating assurance
to branch protection and human review. Corrected on 2026-12-06, that is too broad. Several systems
land agent-written work with nobody acting at merge time: GitHub Copilot's Agent Merge combined
with GitHub auto-merge [GH2], Claude Code threads with auto-merge on and a Claude Approvals policy
that need not ask for a person [CC6] [CC10], Factory's per-PR auto-merge [F2], Devin's stacks with
GitHub auto-merge [DV2] (all documented), and OpenHands' software factory, whose watchdog merges in
code (demonstrated, [OHX] `worker.py:43-79`). Automatic merging is therefore not what
distinguishes `orch`, and neither is running unattended, a ticket queue, review, verification, or
an exact-head merge on its own: each exists elsewhere.

What this comparison found less often is the combination: one lifecycle from a persistent backlog
to a confirmed merge whose stage order and gates are code the agent cannot skip, with verification
`orch` executes itself and binds to a commit, and a recorded history of the decisions. The
[conclusion](#conclusion) states it with its limits. What that position does and does not cover is
recorded in
[decisions/2026-11-24-positioning-and-non-goals.md](decisions/2026-11-24-positioning-and-non-goals.md).
In short: **Unattended, not unchecked.**

## The merge-result gap

Demonstrated, this repository: `mergeDecision` refuses a base that moved since `ciHead`
([decisions/2026-11-24-merge-requires-current-base.md](decisions/2026-11-24-merge-requires-current-base.md)),
and since 2026-11-30 (PR #241,
[decisions/2026-11-29-merged-tree-is-compared.md](decisions/2026-11-29-merged-tree-is-compared.md))
`mergeJob` compares the merged tree with the verified tree after every merge. The receipt says
`prevented` where the base's rules require an up-to-date head, and `detected` otherwise; a mismatch
is recorded as an unverified merge and the ticket stays open.

What remains open: on a repository without the up-to-date rule, the base can still move between
`orch`'s compare and GitHub's merge. `orch` then finds the mismatch afterwards rather than
preventing it, and nothing tests an integration candidate before landing the way a merge queue does.
A merge queue gives stronger pre-merge integration assurance than `orch`; see
[the four merge assurances](#adjacent-merge-queues-and-the-four-merge-assurances).

<a id="named-comparisons"></a>

## Named comparisons, 2026-12-06

Read on 2026-12-06 from the sources listed under [Sources](#sources). Open-source tools were cloned
into a temporary directory outside any repository and read as data: no code, build, or script of
theirs was run. Hosted products were read from their official documentation. Each entry answers
the same ten questions: the problem and what counts as completed work; work and dependencies; agent
coordination; autonomy and merging; what decides whether work may progress; what executes
verification and how evidence is tied to code; what prevents an incorrect merge; evidence and
decision history; what it does better than `orch`; and what `orch` does differently. The `orch`
side of every entry is demonstrated from this repository ([workflow.md](workflow.md),
[overview.md](overview.md)).

### Matrix

| tool                       | primary operating model                                                       | coordination and autonomy                                                                                      | what enforces delivery                                                                                 | distinctive strength or trade-off                                                                  |
| -------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Beads                      | a dependency-aware work graph agents read and write (`bd`)                    | any number of agents claim ready work; no delivery of its own                                                  | not applicable: it records work state; gates can wait on a PR or CI run                                | shared, distributed, version-controlled work state; deliberately not a factory                     |
| Gas Town                   | a town of long-lived agents (Mayor, polecats, Refinery) under a daemon        | many agents at once, restarted and nudged; merges by an agent                                                  | agents following written procedures; Go transports and proves a few steps                              | breadth: concurrency, persistent coordination, self-restart; the merge is a judgement              |
| AO (Orchestrator.inc)      | a desktop app supervising a fleet of agent sessions, one worktree each        | an orchestrating agent spawns workers; CI and review feedback routed back; a person merges                     | the app's code for feedback routing and the merge check; the person for the decision                   | many agents and about 35 CLIs, live board, mobile; no enforced stages                              |
| Gas City                   | a platform for building factories: formulas run as graphs over beads          | an out-of-session orchestrator fans ready steps to pools of agents; publishes a PR only when authorized        | the formula graph and step checks the Go dispatcher executes                                           | configurable, concurrent, crash-surviving; you assemble the factory and its gates                  |
| Claude Code (own features) | Claude sessions locally and in the cloud: teams, projects, scheduled tasks    | lead agents and threads in parallel; auto-fix and PR Steward push fixes; the host merges                       | the agent and the person; hooks block tool calls; GitHub rules plus a Claude Approvals policy check    | zero setup, first party, cloud scale, team policy; no enforced lifecycle                           |
| OpenHands software factory | four independent scheduled automations: triage, developer, reviewer, watchdog | concurrent developer agents; a deterministic watchdog merges                                                   | GitHub statuses on the exact head plus the watchdog's code                                             | issue to merge with a code-run merge and a current-base rule; review evidence is an agent's status |
| Factory (Droid)            | hosted orchestrator agents: Missions, Workstreams, automations                | an orchestrator delegates to Droid agents; auto-fix on by default; auto-merge per PR                           | the orchestrator agent, autonomy tiers on commands, the provider's branch rules                        | scale, cloud computers, integrations; its merge-after-approval rule is an instruction              |
| Tessl Factory              | hosted loops that turn a labelled issue into a PR and shepherd it             | event loops run agents; a separate reviewer app; a person merges                                               | declarative loops and the person's review                                                              | zero local setup and a separate review identity; delivery stops at the PR                          |
| Mastra Factory             | a self-hosted or hosted board: issues move through phases to a reviewed PR    | an agent per phase moves its own card; plans wait for a person; a person merges                                | board phases and rules, and the person                                                                 | team boards and integrations; the agent moves the card and has a merge tool                        |
| `orch`                     | a local foreground controller draining one queue through code-gated stages    | one Claude Code child and one ticket per repository at a time (up to four of each, opt-in); merges if opted in | TypeScript transitions and gates, verification `orch` runs, `mergeDecision`, the post-merge tree check | evidence and predictability; gives up concurrency, teams, other agents and hosts                   |

### Beads

[Beads](https://github.com/gastownhall/beads) (`bd`; the repository moved from `steveyegge/beads`,
which now redirects) describes itself as a "distributed graph issue tracker for AI agents" that
gives agents "persistent, structured memory" (demonstrated, [B] `README.md:3,15`).

**What `orch` shares and took from it** (concepts only, no code;
[decisions/2026-11-20-global-ticket-queue.md](decisions/2026-11-20-global-ticket-queue.md), which
read Beads at `7862410`). Every function that decision names is still present at `c9d5848`:

- durable work items with dependencies, only some kinds blocking: `AffectsReadyWork` blocks on
  `blocks`, `parent-child`, `conditional-blocks`, `waits-for` (demonstrated, [B]
  `internal/types/types.go:1559-1561`); `orch` blocks on `depends_on`;
- computed readiness: `BuildReadyWorkWhere` (demonstrated, [B]
  `internal/storage/sqlbuild/ready.go:241`); `orch ticket ready` adds "no unfinished job" and "the
  checkout exists";
- cycles refused when a link is added: `WouldCreateSchedulingCycleInTx` (demonstrated, [B]
  `internal/storage/issueops/dependencies.go:608`);
- an atomic claim: a compare-and-swap that sets assignee and in-progress (demonstrated, [B]
  `internal/storage/issueops/claim.go:79`, `internal/storage/dolt/issues.go:348-353`); in `orch`
  the claim is the job's insert transaction;
- agent-discovered work: a `discovered-from` link (demonstrated, [B]
  `internal/types/types.go:1480`); in `orch`, `orch ticket add --from-job`;
- state outside the conversation: a database, not the chat (demonstrated, both).

**Scope difference.** Beads is a work-state and coordination system: it tells any agent what is
ready and records what was claimed and closed. Closing is the agent's call, and "issue state is
decoupled from code state" (documented in-repo, [B] `docs/core-concepts/dependencies.md:206`).
`orch` adds a specification-to-delivery control plane on top of a similar model: stages, executed
verification, review, and a merge that closes the ticket only on proof. That is a different job,
not something Beads lacks; Beads does not try to be a software factory and should not be judged as
one.

**Overlap with delivery.** Beads itself stops short of delivery but reaches toward it: gate issues
wait on a GitHub PR or Actions run (`gh:pr`, `gh:run`) before releasing dependent work
(demonstrated, [B] `internal/formula/types.go:310`; documented in-repo,
`docs/core-concepts/dependencies.md:200-212`). Systems built on it do deliver: Gas Town and Gas City
store their work as beads (demonstrated, [GT] `README.md:16`; [GC] `README.md:48-50`), and Beads'
community list names orchestrators on top of it, such as Foolery and LoopTroop (claimed, [B]
`docs/community-tools.md:96,104`).

The ten questions, briefly:

1. Problem and done: agents losing track of long-horizon work; done is `bd close` (demonstrated,
   [B] `README.md:15-25`).
2. Work: a persistent, dependency-aware graph, per project, shareable through Dolt remotes
   (demonstrated, [B] `README.md:17-25`).
3. Coordination: agents claim ready work atomically; concurrent writers through a Dolt server
   (demonstrated, [B] `internal/storage/dolt/issues.go:348-370`).
4. Autonomy and merging: not applicable; Beads does not run agents or merge.
5. What decides progress: the dependency graph decides readiness; the agent decides the rest
   (demonstrated, as above).
6. Verification: not applicable; gates can wait on a CI run (demonstrated, as above).
7. Preventing a bad merge: not applicable.
8. Evidence: an events history of every change, version-controlled in Dolt (demonstrated,
   decision above; [B] `README.md:3`).
9. Better than `orch`: sharing between people and machines, hierarchy, many integrations, and use
   without any factory (demonstrated and documented, [B] `README.md`; [overview.md](overview.md#compared-with-beads)).
10. `orch`'s different choice: one local queue across repositories that a factory drains, closed
    only by a verified merge, never by an agent's word (demonstrated, this repository).

### Gas Town

[Gas Town](https://github.com/gastownhall/gastown) is a "multi-agent workspace manager": a Mayor
agent coordinates, polecat workers run in worktrees, and a per-rig Refinery merges (demonstrated,
[GT] `README.md:1-13,47-96`). Its default branch is still `94cc822`, the commit `overview.md` read
on 2026-11-20, whose commit date is 2026-11-12; its authors now develop Gas City, "the
platform that machinery was extracted into" (demonstrated, [GC]
`docs/getting-started/coming-from-gastown.md:8`). Everything below was re-read at that commit.

- **Agent coordination**: agents talk by mail and nudges typed into tmux sessions; the design rule
  is "Agent decides. Go transports" (demonstrated, [GT] `docs/agent-provider-integration.md:619-623`,
  `docs/design/plugin-system.md:26`).
- **Work state**: beads in a Dolt-backed ledger; convoys bundle beads (demonstrated, [GT]
  `README.md:16,72-76`).
- **Concurrency**: many polecats; an optional scheduler caps them across rigs (`max_polecats`;
  default `-1`, direct dispatch) (demonstrated, [GT]
  `internal/scheduler/capacity/config.go:10-45`).
- **Daemon model**: a long-running daemon with a heartbeat loop and per-rig checks, plus
  supervising agents (Deacon, Witness) (demonstrated, [GT] `internal/daemon/daemon.go:75-120`).
- **Scheduling**: the Mayor and `gt sling` assign work; with a cap set, the daemon dispatches
  deferred work per heartbeat (demonstrated, as above).
- **Recovery**: the Witness restarts dead or zombie polecat sessions; the daemon restarts with
  exponential backoff; a hung session threshold of 30 minutes (demonstrated, [GT]
  `internal/witness/handlers.go:1309,2110`, `internal/daemon/daemon.go:93-94,346-354`,
  `internal/config/operational.go:19-20`).
- **Delivery authority**: the Refinery is an agent session that merges by itself, by default
  pushing a merge commit straight to the target branch, or merging the PR in PR mode; a required
  review is opt-in and only in PR mode (demonstrated, [GT]
  `internal/formula/formulas/mol-refinery-patrol.formula.toml:69-70,627-632,789`).
- **Verification failures and merge decisions**: the Refinery runs the rig's test command if one is
  configured (empty means skip), then decides whether a failure is the branch's or pre-existing; for
  a pre-existing failure it files a bug and proceeds with the merge (demonstrated, same file
  `:59-63,540-592`).
- **Enforced outside the agent versus left to it**: outside, in Go, are transport, restarts, the
  scheduler cap, and the post-merge proof `gt mq post-merge`, which checks that the target contains
  the submitted head before closing the request and the issue (demonstrated, [GT]
  `internal/cmd/mq.go:172-181,588,601`). Left to the agent is the merge itself. The README
  describes a Bors-style bisecting merge queue (claimed by the project, [GT] `README.md:96,651-661`),
  and that engine is in the tree (`internal/refinery/batch.go:211`, `engineer.go:504`), but the CLI
  calls only its claim, release, and listing methods (`internal/cmd/refinery.go:626,653,741,866`)
  and nothing outside its package and tests calls `ProcessMRInfo` or `ProcessBatch`
  (demonstrated). `overview.md`'s statement that the running merge path is an agent following a
  procedure and the strict Go engine is not called still holds.
- **Sessions**: Claude starts with `--dangerously-skip-permissions` by default (demonstrated, [GT]
  `internal/config/agents.go:236`).

The ten questions: the problem is coordinating 20 to 30 agents without losing work state, and done
is a merged branch proved by `gt mq post-merge` (demonstrated, above); work is a persistent bead
ledger; coordination is agent-to-agent mail; delivery is fully autonomous and merges
automatically; progress is decided by agents following procedures; verification is the merging
agent running a configured command, tied to nothing but its judgement; what prevents a bad merge is
that judgement plus the post-merge containment proof; evidence is the bead ledger and mail
(demonstrated, above).

**Where Gas Town is broader** (demonstrated, above): concurrency, persistent coordination between
long-lived agents, self-restart and supervision, many agent CLIs, and work that keeps going without
a person or a terminal. **`orch`'s different choice**: not a smaller Gas Town but the opposite
trade. `orch` keeps one foreground controller and one Claude child, puts every stage decision and
the merge rule in TypeScript, runs the checks itself from committed policy, and never merges past a
failing check; it gives up the breadth above to get a per-change record of what was proven.

### agent-orchestrator (AO, Orchestrator.inc)

[agent-orchestrator](https://github.com/OrchestratorInc/agent-orchestrator), now branded
Orchestrator.inc, is the project `overview.md` read at `7919c96`; Composio's repository
(`ComposioHQ/agent-orchestrator`) redirects to it (demonstrated, see
[Name collisions](#name-collisions)). It describes itself as "Plan, run and supervise fleets of
agents from task to merged PR" (documented, GitHub repository description).

- **Concurrent sessions**: an orchestrator agent plans work and starts a worker per piece; no
  overall limit found (documented, [AO] `README.md:42`; limit unverified).
- **Worktree isolation**: every task gets its own agent, branch, and worktree (documented, [AO]
  `README.md:36`; demonstrated, `backend/internal/adapters/workspace/gitworktree/workspace.go:308`).
- **Supported agents**: about 35, from Claude Code and Codex to Devin and Aider (documented, [AO]
  `README.md:66-145`; the repository description says "35+").
- **Session management**: a desktop app running a local daemon, a CLI, a mobile app, remote hosts,
  and hosted cloud workers (documented, [AO] `README.md:149-172`). Claude Code starts with no
  permission flag by default, or with `acceptEdits`, `auto`, or `bypassPermissions` when chosen
  (demonstrated, `backend/internal/adapters/agent/claudecode/claudecode.go:148-166`).
- **Reactive feedback**: failing CI, review comments, and merge conflicts are typed into the owning
  session; a CI nudge repeats for every new failure signature without a limit, review nudges at
  most three times (demonstrated, `backend/internal/lifecycle/reactions.go:20,244,1235`).
- **CI and PR handling**: GitHub is observed and every session sorted into lanes such as "Ready to
  merge" (documented, [AO] `README.md:48`); a PR that becomes ready raises a notification, not a
  merge (demonstrated, `reactions.go:581-597`).
- **Merge behaviour and head pinning**: `Merge` requires the caller's expected head to equal the
  stored head and a fresh read from GitHub, CI passing for that head, no change request or
  unresolved comment, and exactly-mergeable; it squashes by default, and adds the PR to GitHub's
  merge queue where the base requires one (demonstrated,
  `backend/internal/service/pr/action_service.go:211-298,469-490`).
- **Human authorization**: the merge runs when a person asks, in the app or with `ao pr merge`
  (demonstrated, `backend/internal/httpd/controllers/prs.go:210`,
  `backend/internal/cli/pr.go:52-60`); the orchestrator agent is told "Do not merge unless
  explicitly asked" (demonstrated, `backend/internal/session_manager/prompt.go:392`), an
  instruction rather than a gate: the command is available to any caller.
- **Lifecycle enforcement**: the code tracks sessions and PRs and routes feedback; what a session
  does next is the agent's decision (demonstrated, above). No stage gates were found
  (unverified).
- **Evidence retention**: a local SQLite store of projects, sessions, PRs, checks, comments,
  reviews, and a change log (demonstrated,
  `backend/internal/storage/sqlite/migrations/0001_init.sql:8-105`, `0021_pr_reviews.sql:4`).

The ten questions: the problem is running a fleet without babysitting it, and done is a merged PR
(documented, [AO] `README.md:7`); work arrives as tasks to the orchestrator, with no persistent
dependency-aware backlog found (unverified); coordination is orchestrator-to-worker plus
feedback routing; delivery is autonomous to "ready to merge", and it does not merge automatically
(demonstrated); progress is decided by agents, with feedback routing in code; verification is the
repository's CI on GitHub, tied to the head by the merge check; what prevents a bad merge is that
check plus the person; evidence is the SQLite store. **Better than `orch`**: many agents and agent
types at once, a live board, mobile control, cloud workers, and feedback typed straight into a
session.

**The precise remaining difference.** AO orchestrates sessions: it starts, observes, and feeds
agents, and checks the head carefully at the one moment a person asks for a merge. `orch` enforces
a delivery lifecycle: the stages between ticket and merge are TypeScript transitions an agent
cannot skip, `orch` itself executes the verification and binds it to a commit before the merge is
even considered, review and approval are recorded artifacts, and the merge can run without a person
because those gates already hold. AO's merge check and `orch`'s are close; what precedes them is not.

### Gas City

[Gas City](https://github.com/gastownhall/gascity) is "the open-source platform for building
software factories from teams of coding agents" (demonstrated, [GC] `README.md:4`). It runs
formulas as graphs: it breaks a job into beads, fans ready ones out to many agents, gates steps on
dependencies and reviews, and finishes outside the person's session (documented in-repo, [GC]
`README.md:146-156`).

1. Problem and done: running teams of agents through a formula; done is the formula's root bead
   closed; the default `build-basic` formula runs "from requirements through clean review and
   optional publish" (demonstrated, [GCP] `gascity/formulas/build-basic.formula.toml:16`).
2. Work: beads in a versioned store, decomposed by formulas, with dependency edges gating readiness
   (documented in-repo, [GC] `README.md:48-50,146-156`, `docs/guides/understanding-formulas.md:12`).
3. Coordination: an out-of-session orchestrator under a supervisor service dispatches to pools of
   agents sized up to `max_active_sessions` (documented in-repo, [GC] `README.md:74`,
   `docs/getting-started/how-gas-city-works.md:66-68`).
4. Autonomy and merging: autonomous through implementation and review; pushing and opening a PR
   need positive authorization, default false (demonstrated, [GCP]
   `gascity/formulas/publish.formula.toml:20-46`). The default `gascity` pack has no merge step
   (demonstrated by search of [GCP] `gascity/`); a `gastown` pack ports the Refinery agent
   (demonstrated, [GCP] `gastown/agents/refinery/prompt.template.md:9`), and the third-party
   `gstack` pack has a skill that runs `gh pr merge --auto` (demonstrated, [GCP]
   `gstack/skills/land-and-deploy/SKILL.md:1436`).
5. What decides progress: the formula graph (declarative TOML) and its step checks: an `exec` check
   script the Go dispatcher runs, with bounded attempts, before a step counts (demonstrated, [GC]
   `internal/dispatch/ralph.go:79-83,279`, `internal/formula/types.go:781-791`; [GCP]
   `build-basic.formula.toml:31-37`). Agents decide everything inside a step.
6. Verification: check scripts validate artifacts and the review verdict (demonstrated, [GCP]
   `gascity/assets/scripts/checks/build-artifact-valid.sh:4-16`); tests run inside agent steps; a
   binding of results to a commit was not found (unverified).
7. Preventing a bad merge: the default pack does not merge; the host's rules apply to the PR
   (demonstrated, above).
8. Evidence: beads in a Dolt store, check results persisted on the bead, an attempt log fed back as
   repair context (demonstrated, [GC] `internal/dispatch/ralph.go:700`; [GCP]
   `build-artifact-valid.sh:14-16`).
9. Better than `orch`: concurrency, any mix of agents and runtimes (tmux, subprocess, ACP,
   Kubernetes), formulas and packs you can change, schedules and event-driven orders, a live
   dashboard, crash survival (documented in-repo, [GC] `README.md:146-156`).
10. `orch`'s different choice: `orch` is one fixed pipeline rather than a toolkit; its gates run the
    repository's own committed checks and bind them to a commit, and it merges itself with an
    exact-head rule and a post-merge tree comparison. Gas City is the closest design here to
    code-run gates; with it you build the factory and choose its gates, with `orch` they are fixed.

### Claude Code's own orchestration

Claude Code has five ways to run work in parallel: subagents, agent view, agent teams (a lead with
teammates, a shared task list, and messaging; experimental, off by default), dynamic workflows, and
projects (parallel cloud threads with shared memory) (documented, [CC1] [CC2]). Around them: cloud
sessions with auto-fix [CC3], scheduled tasks (formerly routines) on a schedule, an API call, or a
GitHub event [CC4], hooks [CC5], `/ship` [CC11], and Claude Ship: Code Review, PR Steward, and
Claude Approvals [CC7].

1. Problem and done: delegating tasks to Claude in parallel, locally or in the cloud; done is
   usually a PR ready for review, or a thread marked resolved once its PR merges (documented,
   [CC6] `claude-projects.md:227-234`).
2. Work: a team's shared task list and a project's memory files of requirements and decisions
   (documented, [CC2], [CC6] `:321-329`); a persistent, dependency-aware backlog across tasks was
   not found (unverified).
3. Coordination: a lead agent assigns tasks and teammates message each other; projects start and
   track threads (documented, [CC2] `:13`, [CC6]).
4. Autonomy and merging: cloud threads open PRs; auto-fix and PR Steward push fixes for failing
   checks and review comments; PR Steward "is designed not to approve or merge"; Claude Approvals
   can post an approving review where its policy allows; with GitHub auto-merge or a merge queue
   and a policy that does not ask for a person, "a change can merge without anyone acting"
   (documented, [CC3] `:393-420`, [CC7], [CC9], [CC10] `:77`). Claude Code does not merge itself;
   the host merges.
5. What decides progress: the agent, and the person supervising; hooks are code that can block a
   tool call (exit code 2) (documented, [CC5] `:243-268`); Claude Approvals is a declarative policy
   file enforced only where GitHub requires its check (documented, [CC9], [CC10] `:9`).
6. Verification: the agent runs tests in its session or cloud VM; CI runs on the host; the binding
   to a commit is GitHub's checks on the PR head; a record of its own binding evidence to a commit
   was not found (unverified).
7. Preventing a bad merge: GitHub's branch rules and a required Approvals check; PR Steward's own
   limits on merging are permission rules plus a model's judgement, and "a command that's written
   another way can pass both" (documented, [CC8] `:57-61`).
8. Evidence: session logs and shared sessions, project memory, Approvals' comment with reasons
   (documented, [CC6], [CC9]).
9. Better than `orch`: zero setup, first-party support, parallel cloud execution, team policies per
   path, many surfaces (terminal, desktop, web, mobile, Slack) (documented, above).
10. `orch`'s different choice: `orch` uses Claude Code as its worker and adds what sits outside the
    session: a local controller that decides each stage in code, verification `orch` executes and
    binds to a commit, recorded review and approval, and its own exact-head merge with a tree
    comparison. They compose rather than compete; the risk for `orch` is that the platform absorbs
    more of this.

### OpenHands software factory

OpenHands' repository is now Agent Canvas, "the self-hosted developer control center for coding
agents and automations", running OpenHands or third-party agents on local, remote, or cloud
backends (demonstrated, [OH] `README.md:5-10`). Its documented "software factory" is four
independent automations: triage, developer, reviewer, and a delivery watchdog (documented, [OHD1]
`:9`).

1. Problem and done: a GitHub issue turned into a tested, reviewed PR and merged when acceptance
   checks pass (documented, [OHD1] `:9`).
2. Work: GitHub issues, picked up by a readiness label (`ready-for-dev`) after triage
   (documented, [OHD1] `:75`); dependencies between issues unverified.
3. Coordination: none between agents directly; automations run on a schedule with separate tokens
   and hand off through labels and commit statuses (documented, [OHD1] `:21-65`).
4. Autonomy and merging: issue to merge with no person; the watchdog starts no agent and merges by
   API with the head SHA pinned, squash method (demonstrated, [OHX]
   `skills/github-delivery-watchdog/scripts/worker.py:43-79`); a recorded run merged six PRs from
   six concurrent developers (documented, [OHD1] `:97`).
5. What decides progress: labels and statuses on GitHub; agents for implementation and review;
   executable code for the merge (demonstrated and documented, above).
6. Verification: the reviewer "checks out the exact PR head ... runs its relevant tests ... and
   records exact-head review and test statuses" (documented, [OHD1] `:81`); the watchdog requires
   those two statuses, every other status, and every GitHub Actions run on that SHA to have
   succeeded (demonstrated, `worker.py:12-41,55-62`). Whether the test status is written from an
   executed command or by the agent was not read (unverified).
7. Preventing a bad merge: the watchdog merges only an open, non-draft, mergeable PR on its branch
   prefix whose head still equals the accepted SHA; a branch behind its base is updated and must be
   accepted again before it merges (demonstrated, `worker.py:46-54,63-79`).
8. Evidence: the PR, its reviews and statuses on GitHub, and one JSON line per PR per run
   (demonstrated, `worker.py:92`); a separate decision record was not found (unverified).
9. Better than `orch`: concurrency, any agent and model, self-hosted or cloud backends, and an
   automatic update-and-re-review of a stale branch before merging (documented and demonstrated,
   above).
10. `orch`'s different choice: in `orch` the verification is executed by `orch` from the policy at
    the merge base and pinned to a commit and tree, rather than reported as a status by a review
    automation; the stages before the merge are code-gated; it records review and approval
    rationale as artifacts; it merges with a merge commit, not a squash, and compares the merged
    tree afterwards. OpenHands is the closest system here to `orch`'s merge rule.

### Factory (Droid)

Factory (docs now at `docs.factory.com`) offers Missions, which plan features and milestones up
front and run them from Mission Control, and Workstreams, where an orchestrator splits a goal
across agents and brings the work back as PRs (documented, [F1] `:11-41`, [F3] `:9-31`).

1. Problem and done: large multi-feature or multi-week work; done is reviewed PRs, or merged fixes
   in CVE remediation (documented, [F1] `:11`, [F4] `:3-9`).
2. Work: a mission's plan of features and milestones; a workstream's tasks, created for example by
   a scanner listener (documented, [F3] `:63-64`, [F4] `:9`); dependency-awareness unverified.
3. Coordination: an orchestrator agent delegates to Droid agents, which report back and can be
   addressed directly (documented, [F1] `:22`).
4. Autonomy and merging: auto-fix is on by default and pauses after 250 updates per PR; Auto-merge
   per PR merges as soon as its requirements pass, using the provider's merge (documented, [F2]
   `:21-29,58,70-72`). In CVE remediation, fix droids "are instructed to merge only after a person
   selects Merge PR. Factory doesn't enforce this" (documented, [F4] `:99`).
5. What decides progress: the orchestrator agent; autonomy tiers (`--auto low|medium|high`) gate
   which commands may run (documented, [F5] `:128-139`); people approve plans (documented, [F4]
   `:92-99`).
6. Verification: missions run user-facing QA validation as they go; CI on the PR (documented, [F3]
   `:49`, [F2] `:7`); binding evidence to a commit unverified.
7. Preventing a bad merge: the provider's branch protection, which Factory recommends because it
   does not enforce the approval itself (documented, [F4] `:99`).
8. Evidence: each task records its steps; PRs show walkthrough and validation views (documented,
   [F4] `:21`, [F2] `:15`).
9. Better than `orch`: scale and parallelism, cloud computers, many integrations, QA with visual
   evidence, enterprise controls (documented, above).
10. `orch`'s different choice: `orch`'s rule that a merge needs verified evidence is code in
    `mergeDecision`, not an instruction to an agent, and its stages are gates rather than an
    orchestrator's plan.

### Tessl Factory

Tessl's factory is a set of loops that "turn an issue labeled `tessl` into a pull request and
answer feedback on it" (documented, [T1] `:10`).

1. Problem and done: the issue-to-PR loop; done when a person has merged a PR the factory opened
   (documented, [T1] `:12,128-135`).
2. Work: labelled GitHub issues, or Linear when routed; findings from past runs can be triaged into
   tickets (documented, [T1] `:105,167`, [T3]); dependencies unverified.
3. Coordination: one loop with actions (Implement ticket, Shepherd PR, a merge-conflict sweep) and a
   separate Tessl Review app "so the factory never reviews its own work" (documented, [T1]
   `:38-45`).
4. Autonomy and merging: automatic from label to PR and through review feedback; the person merges
   (documented, [T1] `:122-128`); automatic merging not found (unverified).
5. What decides progress: declarative loops started by an event, a schedule, or a person (documented,
   [T2]); on a public repository, only listed people can start runs by comment (documented, [T1]
   `:49`).
6. Verification: Shepherd PR fixes failing checks on private repositories; the separate reviewer
   reviews each update (documented, [T1] `:43,90,126`); binding to a commit unverified.
7. Preventing a bad merge: the person's review and the host's rules (documented, [T1] `:124-128`).
8. Evidence: a factory floor per issue with run logs (documented, [T1] `:104,135`).
9. Better than `orch`: hosted with no local setup, a separate reviewer identity, a skills and evals
   platform around it (documented, [T1]).
10. `orch`'s different choice: `orch` continues past the PR to a verified merge, with stages and
    evidence gates in code.

### Mastra Factory

Mastra itself is a TypeScript framework for building agents and workflows, not a delivery system;
its "Mastra Factory" is the delivery product: "an open source environment for building software
with coding agents" that turns issues into plans, implementations, and reviewed PRs (demonstrated,
[MAT] `README.md:1-3`; source in [MA] `mastracode/factory`).

1. Problem and done: issue to reviewed PR; a work card reaches Done when its PR merges (documented,
   [MF1] `:59`).
2. Work: a Work board with phases Intake, Planning, Building, Review, Done, plus custom boards and
   rules, stored in Postgres (documented, [MF3] `:7-9`; demonstrated, [MAT]
   `src/mastra/index.ts:25-38`); dependencies unverified.
3. Coordination: a session per work item; sessions can message each other (documented, [MF1]).
4. Autonomy and merging: the built-in board starts no run on its own and plans wait for a person; a
   custom board can approve plans automatically (documented, [MF1] `:41`). The person makes the
   merge decision through the repository's normal review (documented, [MF2] `:34`); agents also
   have a tool that merges a PR by number with no head pin (demonstrated, [MA]
   `mastracode/factory/src/session/source-control-tools.ts:875-891`); which phases expose it is
   unverified.
5. What decides progress: board phases and rules; the agent ends a phase by calling the exit tool
   and moves the card itself (documented, [MF3] `:53-56`).
6. Verification: agents in sandboxes; "Check acceptance criteria and required checks before
   merging" is advice to the person (documented, [MF2] `:34`); binding unverified.
7. Preventing a bad merge: the person and the host's rules (documented, as above).
8. Evidence: every rule effect is recorded with its status; "Factory doesn't store a separate
   acceptance record" (documented, [MF3] `:81`, [MF1] `:31`).
9. Better than `orch`: team boards, Linear, Jira, Slack, and incident.io intake, custom boards,
   hosted or self-hosted (documented, [MF3]).
10. `orch`'s different choice: in `orch` no agent moves a ticket to its next stage; the controller
    does, after code validated the stage's artifact.

### Examined and not compared

- **Mastra (the framework)**: a library for building agents, not a delivery system; covered through
  Mastra Factory above (documented, `mastra.ai/llms.txt`).
- **New since 2026-11-24**: a GitHub search on 2026-12-06 for software-factory and orchestration
  repositories created since mid-October found small projects (under 250 stars each), among them
  `mitaku/andon`, `cbeeswax/software-factory`, `kaithoughtarchitect/toppingout`,
  `openfabriq/openfabriq`, `volekerb/hivemill`, and `ai-sdlc-factory/ai-sdlc-factory`. Not read: too
  young and too small to be credible alternatives yet; listed so a later refresh can check them.
- **Attestation projects** (AgentMarshal, attest) named in the 2026-11-24 study: looked for on
  2026-12-07 and not read, because neither could be tied to the study's project. This repository
  records no URL for either. A GitHub repository search for "AgentMarshal" returned five
  repositories under four owners, none with a description and none above two stars; a search for
  "attest" with "agent" returned 306 repositories, several of them unrelated projects with that
  exact name. Reading one would be a guess, so nothing about them here is current, and the
  [operating-model cells](#operating-model-cells) for review and attestation systems rest on the
  review products only.

### Adjacent: task-to-PR coding agents

Shorter, because these run one task rather than orchestrate a delivery lifecycle.

- **GitHub Copilot coding agent**: plans and makes changes in a session on GitHub Actions (59
  minutes at most) or a cloud sandbox and opens a PR (documented, [GH1] `:107,175-178`). Agent
  Merge watches a PR and fixes failed workflows and conflicts; it does not enable auto-merge, but
  combined with GitHub auto-merge it lets "GitHub merge it as soon as all requirements are met"
  (documented, [GH2] `:54-58`). Enforcement is GitHub's rulesets. Better than `orch`: native to
  GitHub, team scale, governance. `orch` differs in running its own staged pipeline and verification
  before any merge is considered.
- **Devin**: works in its own VM, runs tests, and opens PRs; "subject to the exact same branch
  protections ... as any human engineer", and the docs recommend branch protection "before Devin
  can merge changes" (documented, [DV3] `:25,75`, [DV1] `:47`). Stacked PRs land bottom-up through
  a stack merge or GitHub auto-merge, with Devin watching CI on every layer (documented, [DV2]
  `:26,44,66`).
- **Cursor cloud agents**: `cursor.com/docs` now redirects to xAI's Grok Build documentation, which
  documents the same cloud agents (documented, [CU1]). They run in VMs in parallel, produce
  "merge-ready PRs", and fix CI failures on PRs they create automatically; a PR Routing & Approval
  agent can approve low-risk PRs within a risk threshold (documented, [CU1] `:13,93`, [CU2]
  `:164`, [CU3] `:5,27-59`). Automatic merging by the agent itself was not found (unverified).

Each of these is broader than `orch` (many tasks at once, cloud execution, teams) and leaves the
merge decision to the host's rules, which may include auto-merge on green.

### Adjacent: merge queues and the four merge assurances

A merge queue (GitHub Merge Queue, Mergify) writes no code. It tests each PR "when applied to the
latest version of the target branch and any pull requests already in the queue", on a temporary
branch whose SHA differs from the PR's (documented, [GH4] `:13,46`; [MG1] `:3,35`). Four different
things are easy to confuse:

1. **Pinning a delivered head to successful verification** (`orch`): `orch` merges only the commit
   its verification and GitHub's checks passed on (`gh pr merge --match-head-commit <ciHead>`)
   (demonstrated, this repository). AO and the OpenHands watchdog also pin the head (demonstrated,
   above).
2. **Requiring an up-to-date branch** (GitHub's strict required checks, "Require branches to be up
   to date before merging") (documented, [GH3] `:82-87`). On such a repository `orch`'s receipt
   says `prevented`: GitHub would not merge a head behind its base.
3. **Verifying an integration candidate before merging** (a merge queue): the queue builds the PR
   merged with the latest base and the PRs ahead of it and runs the checks on that candidate before
   landing (documented, [GH4] `:9-13`).
4. **Comparing the resulting tree after merging** (`orch`'s `detected`): without the up-to-date
   rule, `orch` compares the merged tree with the verified tree after the merge and records a
   mismatch as an unverified merge (demonstrated, this repository).

A merge queue gives stronger pre-merge integration assurance than `orch`: it tests the combination
before it lands, where `orch` either relies on GitHub's up-to-date rule or detects a difference
afterwards.

<a id="operating-model-cells"></a>

### Operating-model cells, 2026-12-07

The Tour's `landscape` slide compared operating models on eight dimensions when this was read (it
now shows one, and [tour.md](tour.md) keeps three more), and the readings above state only some of
them. This section covers the 19 cells the slide lacked, by model, each read on
2026-12-07 from a product this page already names; the Specification frameworks paragraph gives
the four it cannot fill. Each entry carries one label and its sources; line numbers refer to the
page or commit as read on 2026-12-07 ([Sources](#sources)). Nothing was installed or run. An entry
describes the products named in it, not every tool of its kind.

**Autonomous task-to-PR agents** (GitHub Copilot coding agent, Devin, Cursor cloud agents).

- **Expected supervision** (documented): none while the task runs, then a person's review of the
  PR. Copilot implements changes "in the background", and its page says to "review and test the
  output before using it in production"; Agent Merge "does not remove the need for human review"
  ([GH1] `:105,169`, [GH2] `:36`). Devin handles tasks "asynchronously", and "human engineers
  review PRs created by Devin before choosing whether to merge"; on a stack it asks only when a
  conflict "reflects a substantive decision" ([DV3] `:25,51`, [DV2] `:43`). Cursor's cloud agents
  do not need the person's machine, teammates can steer a running agent, and a subscription lets an
  agent wait for CI or review comments and keep working "without you re-prompting it" ([CU1]
  `:13`, [CU2] `:128`).
- **What enforces progression** (documented): inside the task, the agent, which researches, plans,
  and implements ([GH1] `:105`). Around it, the host's rules: a ruleset or branch protection rule
  "can prevent Copilot from creating or updating pull requests", and a Copilot session on GitHub
  Actions stops at 59 minutes ([GH1] `:178,184`); Devin "is subject to the exact same branch
  protections and SDLC policies as any human engineer" ([DV3] `:25`). Hooks can run commands
  during the agent's work, for validation or policy checks ([GH1] `:149`, [CU1] `:83-85`).
- **What evidence is kept** (documented): Copilot's session logs "show the work and tools used",
  and "logs do not replace your own review and testing"; chat data is retained 28 days for a
  session on GitHub Actions and for the life of the account in a cloud sandbox ([GH1] `:67,129`). Cursor's agents attach
  screenshots, videos, and log references to the PR, and a run's transcript, events, and setup
  logs can be fetched ([CU2] `:17,64,84-89`). Devin leaves the PR, and for a session started from a
  PR comment a reply on the PR that links the session ([DV1] `:81`).

**Worktree and agent-session managers** (AO only, re-read at a newer commit, [AO2]). No worktree
GUI is named on this page, so these three cells describe AO, a desktop app supervising agent
sessions with one worktree each, and not worktree GUIs in general.

- **What enforces progression** (demonstrated): AO's code observes each PR and sends failed checks,
  unresolved review comments, and merge conflicts to the session that owns the branch ([AO2]
  `backend/internal/lifecycle/reactions.go:237,256,326,343`). The orchestrating agent is steered by
  its prompt, for example "Do not merge unless explicitly asked"
  (`backend/internal/session_manager/prompt.go:400`); the merge check itself is code
  (`backend/internal/service/pr/action_service.go:211-271`).
- **What counts as delivery** (demonstrated): a merged PR, merged when asked. A PR that becomes
  ready raises a ready-to-merge notification, not a merge ([AO2]
  `backend/internal/lifecycle/reactions.go:588-597,664`); the merge runs on a request to the app
  or `ao pr merge`, only for the exact head the caller names
  (`backend/internal/httpd/controllers/prs.go:27,185`, `backend/internal/cli/pr.go:52-60`,
  `backend/internal/service/pr/action_service.go:211-271`).
- **What evidence is kept** (demonstrated): a local SQLite store of projects, sessions, PRs, their
  checks and comments, reviews and review runs, and a change log written by database triggers
  ([AO2] `backend/internal/storage/sqlite/migrations/0001_init.sql:8-105`,
  `0012_add_review_tables.sql:8,23`, `0021_pr_reviews.sql:4`).

**Dependency-aware work trackers** (Beads, [B], cloned again on 2026-12-07 at the same commit).

- **Expected supervision** (demonstrated): none to choose the next work: "the graph — not a human
  dispatcher — decides what is workable next" ([B] `docs/core-concepts/index.md:22-24`). A person
  is needed only where a formula puts a `human` gate, which parks a step until someone runs
  `bd gate resolve` ([B] `internal/formula/types.go:305-310`,
  `docs/core-concepts/dependencies.md:229,286-292`). Beads runs no agents, so who watches them is
  the business of whatever runs them.

**Specification frameworks.** No statement, for all four cells. No specification framework is named
in this comparison: the "By category" row is the 2026-11-24 study's summary of a typical one
(claimed), and nothing here was read from a product. Naming and reading one is outside ticket 0401
("tools not already compared" are out of scope), so these four cells stay "not covered"
until a later ticket names the products to read.

**Review and attestation systems** (Claude Code Review and Claude Approvals, Cursor's PR Routing &
Approval agent, Tessl Review, OpenHands' reviewer automation). The attestation projects could not
be read; see [Examined and not compared](#examined-and-not-compared).

- **Expected supervision** (documented): a person still reviews, unless a policy says otherwise.
  Cursor's agent "does not replace a full code review" ([CU3] `:13`), and Tessl's guide says to
  "review the change yourself" beside its reviewer's findings ([T1] `:124-126`). Where the
  policy allows it, nobody acts: Claude Approvals can post an approving review and "a pull request
  can merge without human review when your policy or your GitHub rules allow it" ([CC9]
  `:29,86`), Cursor's agent "can approve low-risk PRs when your criteria are met" ([CU3] `:11`),
  and the statuses OpenHands' reviewer records are what its watchdog merges on ([OHD1] `:81,87`).
- **What enforces progression** (documented): nothing in the reviewer itself; the host does, where
  the review is made a requirement. The Claude Approvals check "blocks a merge only where you make
  it a required check in GitHub" ([CC7] `:45`, [CC10] `:9`), and its conditions cannot read CI
  results ([CC9] `:67`). Cursor's "Fail Check When Not Approved is off by default, so a finished
  run reports a successful status check" ([CU3] `:139`). OpenHands' watchdog "merges only a current
  branch with passing independent acceptance statuses" ([OHD1] `:87`).
- **What counts as delivery** (documented): a review on the PR, not a merge. Code Review posts
  inline comments ranked by severity, and "your settings and GitHub branch rules determine what
  merges" ([CC7] `:15,35`); Claude Approvals adds a check, a comment, and where allowed an
  approving review ([CC9] `:27-29`); Cursor's agent requests reviewers or approves ([CU3] `:11`);
  Tessl's reviewer leaves findings on the PR ([T1] `:126`); OpenHands' reviewer posts a native
  review and exact-head review and test statuses ([OHD1] `:81`).
- **What evidence is kept** (documented): what the review leaves on the PR. Claude Approvals' check
  title says what is still needed and its comment gives the reasons ([CC9] `:27-29`); Code Review's
  findings are inline comments ([CC7] `:35`); Cursor's agent reports a status check ([CU3]
  `:139`); OpenHands' reviewer "records exact-head review and test statuses" ([OHD1] `:81`).

**Merge and integration automation** (GitHub Merge Queue, Mergify).

- **Expected supervision** (documented): someone or something queues the PR, then nobody acts.
  On GitHub "a user with write access to the repository can add the pull request to the queue",
  and GitHub merges once the required checks pass ([GH4] `:13,82`). Mergify queues a PR by a
  person's command or checkbox, through the API, or automatically from `auto_merge_conditions`
  ([MG2] `:13-24`).
- **What enforces progression** (documented): the queue's own rules, run by the service. GitHub
  merges in first-in-first-out order "where the required checks are always satisfied" and removes a
  PR whose merge group fails a required check, conflicts, or times out ([GH4] `:80,98,110-115`).
  Mergify admits a PR on `queue_conditions` and merges it only when `merge_conditions` hold after
  it was temporarily merged with the base branch and CI ran again ([MG2] `:26-28,106-118`).
- **What counts as delivery** (documented): the PR merged into the base branch after the checks
  passed on the combined changes ([GH4] `:82,94`; [MG2] `:115-116`; [MG1] `:3`).
- **What evidence is kept** (documented): the queue's own reports on the PR. On GitHub "the pull
  request timeline will display the reason why the pull request was removed from the queue"
  ([GH4] `:98`). Mergify's check run and status comment say what a held PR waits on, and a
  dequeue carries a reason such as `checks-timeout` with the checks still running ([MG2]
  `:153-156,284-287`).

### Sources

Read on 2026-12-06, except the entries marked 2026-12-07 at the end of this list. Repositories were
cloned with `git clone --depth 1` and read at the commit shown; nothing in them was executed.

- **Beads** [B]: <https://github.com/gastownhall/beads> at
  `c9d5848a9f844883f269ec59442bb95a0fdc5311`; <https://github.com/steveyegge/beads> answered `301`
  to `gastownhall/beads`.
- **Gas Town** [GT]: <https://github.com/gastownhall/gastown> at
  `94cc82289d2ead275a62e1db4ef1d4ada4a1f98e` (last push 2026-11-14 per the GitHub API).
- **AO** [AO]: <https://github.com/OrchestratorInc/agent-orchestrator> at
  `94ee5259cde5b2c0d8a83573697594f993e50ffb`; <https://github.com/ComposioHQ/agent-orchestrator>
  answered `301` to it and cloned to the same commit;
  <https://api.github.com/repos/OrchestratorInc/agent-orchestrator> for the description.
- **Gas City** [GC]: <https://github.com/gastownhall/gascity> at
  `51edabb809b9b6ac439f55659ac5b573222ae7d1`; [GCP] <https://github.com/gastownhall/gascity-packs>
  at `44b9db7168f6e983d5b6798164724f405d105a4b`.
- **Claude Code**: [CC1] <https://code.claude.com/docs/en/agents.md>; [CC2]
  <https://code.claude.com/docs/en/agent-teams.md>; [CC3]
  <https://code.claude.com/docs/en/claude-code-on-the-web.md>; [CC4]
  <https://code.claude.com/docs/en/routines.md>; [CC5]
  <https://code.claude.com/docs/en/hooks-guide.md>; [CC6]
  <https://code.claude.com/docs/en/claude-projects.md>; [CC7]
  <https://code.claude.com/docs/en/claude-ship.md>; [CC8]
  <https://code.claude.com/docs/en/pr-steward-security.md>; [CC9]
  <https://code.claude.com/docs/en/approvals.md>; [CC10]
  <https://code.claude.com/docs/en/approvals-github-rules.md>; [CC11]
  <https://code.claude.com/docs/en/ship-command.md>.
- **OpenHands**: [OH] <https://github.com/OpenHands/OpenHands> at
  `1e2037a643dd9e18e2e4dd6624f0e178fe25e12c`; [OHX] <https://github.com/OpenHands/extensions> at
  `76c7aa6fdc45bbc6e8e4f93a38370886f44d690b`; [OHD1]
  <https://docs.openhands.dev/openhands/usage/use-cases/software-factory.md>.
- **Factory**: [F1] <https://docs.factory.com/workstreams/overview.md>; [F2]
  <https://docs.factory.com/workstreams/pull-requests.md>; [F3]
  <https://docs.factory.com/missions/overview.md>; [F4]
  <https://docs.factory.com/automations/cve-remediation.md>; [F5]
  <https://docs.factory.com/droid-exec/overview.md> (index at <https://docs.factory.ai/llms.txt>).
- **Tessl**: [T1] <https://docs.tessl.io/introduction-to-tessl/build-your-first-factory.md>; [T2]
  <https://docs.tessl.io/automations/overview.md>; [T3]
  <https://docs.tessl.io/automations/learn-from-past-work.md>.
- **Mastra**: [MA] <https://github.com/mastra-ai/mastra> at
  `19cb0ec071d168f671e16a2f756e255c3e6d84c8`; [MAT] <https://github.com/mastra-ai/template-factory>
  at `9acbccfbba09e82f41d97bc7a82aa2aa2e971cf1`; [MF1]
  <https://factory.mastra.ai/using/work-and-approvals.md>; [MF2]
  <https://factory.mastra.ai/using/reviews.md>; [MF3]
  <https://factory.mastra.ai/configure/boards-and-rules.md>; <https://mastra.ai/llms.txt>.
- **GitHub**: [GH1]
  <https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent>; [GH2]
  <https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/get-pull-requests-ready-to-merge>;
  [GH3]
  <https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches>;
  [GH4]
  <https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue>
  (each fetched through `https://docs.github.com/api/article/body?pathname=<path>`).
- **Devin**: [DV1] <https://docs.devin.ai/integrations/gh.md>; [DV2]
  <https://docs.devin.ai/work-with-devin/stacked-prs.md>; [DV3]
  <https://docs.devin.ai/essential-guidelines/sdlc-integration.md>.
- **Cursor**: <https://cursor.com/docs/cloud-agent> answered `308` to [CU1]
  <https://docs.grok.com/build/agents-window/cloud-agent.md>; [CU2]
  <https://docs.grok.com/build/agents-window/cloud-agent/capabilities.md>; [CU3]
  <https://docs.grok.com/build/agents-window/approval-agents.md>.
- **Mergify**: [MG1] <https://docs.mergify.com/merge-queue.md>.
- **Search**: <https://api.github.com/search/repositories> with queries for coding-agent
  orchestration and software-factory repositories created after 2026-10-15.

Read on 2026-12-07, for the [operating-model cells](#operating-model-cells):

- **Documentation read again** at the URLs above: [GH1], [GH2], [GH4], [DV1], [DV2], [DV3], [CU1],
  [CU2], [CU3], [CC7], [CC9], [CC10], [T1], [OHD1], [MG1]. Each answered `200`; line numbers in that
  section refer to the bodies served on 2026-12-07, which may differ from the 2026-12-06 ones.
- **Mergify**: [MG2] <https://docs.mergify.com/merge-queue/lifecycle.md>.
- **AO** [AO2]: <https://github.com/OrchestratorInc/agent-orchestrator> at
  `117d16aa1735d9e3a14277b0a74602579182b91d`, the default branch on 2026-12-07 (it had moved since
  [AO]).
- **Beads** [B]: cloned again; the default branch was still at
  `c9d5848a9f844883f269ec59442bb95a0fdc5311`.
- **Search**: <https://api.github.com/search/repositories> with `q=AgentMarshal` and with
  `q=attest+agent+in:name,description`, for the attestation projects.

Line numbers for documentation pages refer to the Markdown served at those URLs on the read date.

## Name collisions

Demonstrated, 2026-12-06: "agent-orchestrator" is one project, not two. Composio's repository,
<https://github.com/ComposioHQ/agent-orchestrator>, answers `301 Moved Permanently` to
<https://github.com/OrchestratorInc/agent-orchestrator>, and cloning either gives the same commit
(`94ee525`); it is the project `overview.md` read and is now branded Orchestrator.inc. Beads also
moved, from `steveyegge/beads` to `gastownhall/beads`.

"Factory" is used by several products compared here, which are unrelated: Factory (Droid,
`docs.factory.com`), Tessl Factory, Mastra Factory, OpenHands' "software factory" recipe, and Gas
City, which calls itself a platform for building software factories (documented and demonstrated,
[Sources](#sources)). `orch` uses the word for its own pipeline (`/factory`).

## Conclusion

`orch`'s differentiation is not inventing ticket queues, autonomous agents, review, verification, or
auto-merge: every one of them exists in a system above. It is integrating them into a locally
controlled, code-gated, traceable delivery lifecycle:

- a persistent dependency-aware backlog;
- autonomous progression;
- a code-enforced workflow;
- evidence bound to commits;
- verification `orch` runs itself;
- recorded review and approval rationale;
- exact-head delivery;
- a confirmed merge outcome;
- inspectable local history.

Among the nine systems compared on 2026-12-06, the closest on parts of this are OpenHands' software
factory (a code-run, exact-head merge with a current-base rule), Gas City (step checks the
orchestrator executes), and AO (a careful exact-head merge check a person triggers); none read here
combines all nine. That is a statement about these systems on that date, not about the market, and
it comes with the trade stated plainly: one person, one machine, about one ticket at a time per
repository, Claude Code and GitHub only, and assurance no stronger than the checks the repository
commits. A merge queue's pre-merge integration test is stronger than `orch`'s merge.
