# A shared software factory: proposal for 2027

2026-12-14 · Draft proposal, not yet reviewed by the team

In short:

- We propose building a shared software factory for the team in six phases. Each phase is useful on its own, and each ends on evidence, not on a date.
- The first phase is mostly work that already exists: Sarah Tattersall's review-tools, adopted across the team, plus one new command that runs a repository's checks and records the result on the commit.
- Agents do the work, code decides what may happen next, and people own intent and risk. A person merges every change until the evidence says a rule can.
- Work, claims, and evidence live in a shared record the whole team can see. GitHub is proposed as the first one, because it needs no new service, and it is kept replaceable.

The rest of this document:

1. [Why we are doing this](#why-we-are-doing-this-2027): what engineering teams at Ai2 have been asked to do in 2027.
2. [Possible collaboration with the Beaker team](#possible-collaboration-with-the-beaker-team): early talks.
3. [Why build, not adopt](#why-build-not-adopt): what we would use as it is, and the small part we would write.
4. [Proposed implementation plan](#proposed-implementation-plan): what to build, from which existing tools, in what order, and what a working day looks like after each phase.
5. [Goals and requirements](#goals-and-requirements-shared-agentic-engineering-system): the team's goals document in full. Numbers in parentheses in the plan, such as (2.4), are its section numbers.

The picture we are building toward is the software factory diagram from Taylor ([software-factory-v2.svg](software-factory-v2.svg)). What each existing tool is, and where it stops, is in [factory-tools-writeup.md](factory-tools-writeup.md).

![The software factory diagram from Taylor](software-factory-v2.svg)

_Diagram: Taylor._

Taylor's diagram, reduced to its stages. The work plan fills in this picture phase by phase.

![The factory, simplified](factory-overview.svg)

_Simplified from Taylor's diagram._

Each stage is marked by who decides there: people, an agent (a model's judgment), or code (deterministic software, no model).

- **Spec creation** (people): the team agrees what to build and why, in as much detail as the work needs. Architecture and design are settled here, and the approved spec is the contract. A spec can carry a branch, code, and images from earlier exploration, which happens outside the factory.
- **Planning agents**: a high-capability model breaks the approved spec into tasks. Each task enters the queue with its acceptance criteria already set, and a second agent challenges those criteria before the task is queued. What done means is settled, and tested, before the queue.
- **Task queue** (decided by code): a shared, ordered list of tasks with their dependencies. Software, not a model, works out which task is ready and who holds it.
- **Build loop, per task**: the stages below, repeated for a bounded number of rounds. The same finding twice, or the budget spent, goes to a person.
  - **Impl agent**: a cheaper model builds one task in its own worktree. Its first step is to check the task against the code as it is now, and it can stop there if the task no longer makes sense: the work is already done, or it depends on something not yet merged. It runs the repository's checks as it works.
  - **Reviewer agents**: separate contexts review the change. Each finding says what happens if it is ignored.
  - **Verify** (code): when the agent says it is done, the controller runs the same checks once more on the clean commit and records the result. That run is the evidence; the agent's own runs are for its benefit.
  - **Sandbox with tooling**: where the build and the checks run, isolated from anyone's laptop. To start, this is a Claude remote session. A browser, a throwaway database, and stand-ins for external APIs are added as the work needs them.
- **Submit PR, watch CI** (code): the change becomes a pull request and its CI is watched to a result.
- **Merge gate** (code): rules, not a model. CI green, verified on this commit, and the repository's own review rule. A model may add a flag, never clear one.
- **Human review** (people): only when a rule asks for a person. The reviewer gets a short written summary of what the change does, how it works, and what order to read it in, so they can review it without having followed the work.
- **Deploy, smoke test** (code): on merge the change goes to dev, smoke tests run, and a pass promotes it to prod.
- **Monitoring** (code): telemetry, SLOs, periodic smoke tests, alerting, and A/B tests on the running product.
- **Incident report, fix plan** (agent): on a failure, the team is alerted first, by code, so the alert does not depend on a model. An agent then writes an incident report and a fix plan.
- **Triage** (code): every fix is a ticket. Urgency only moves it up the queue; a fix that changes the design goes back to spec. Nothing skips the merge gate.
- **Deterministic control** (code): software, not a model, moves a task from one stage to the next, all the way from the queue to the merge. An agent cannot mark its own work done. It asks to move on, and the software checks that the required proof exists for the current commit (the checks ran and passed, the review was recorded) before allowing it.

## Why we are doing this: 2027

This year we learned to use tools like Claude in our day-to-day work. For 2027, Jeremy is asking every engineering team at Ai2 to spend real time trying new ways of building software and to share what it learns. By the start of 2028 the aim is to have practices and tools tested well enough to use in everyday work, and for our experience to help shape Ai2's engineering practices.

For this team that means:

- **Experiments run alongside our other engineering work.** We make room for them; they do not replace the roadmap.
- **Everyone takes part** in shaping what we try.
- **Different views are expected and wanted.** They should give us better experiments to run.
- **A negative result counts.** If an experiment shows that a workflow makes things worse, that is useful to know.

The hard engineering questions we want answers to:

- How do we verify that a change is correct and solves the right problem?
- Where does human judgment matter most?
- Can we move faster while keeping the codebase healthy and avoiding extra work downstream?

We start by exploring what we would want from an engineering orchestrator. orch gave us a concrete example to react to; what we build, and how we measure whether it helps, we decide together.

## Possible collaboration with the Beaker team

These are early talks. Nothing here is agreed, and the plan below does not depend on it.

- **What we already get from them.** Our review tooling starts from review-tools, which Sarah Tattersall built on the Beaker team. Phase 1 of the plan is largely that work, adopted.
- **What they might contribute.** They have thought hardest about what makes an agent's review worth reading, and their [on-call triage](https://github.com/allenai/sarah-tattersall/tree/main/claude/oncall) and [canary-analysis](https://github.com/allenai/sarah-tattersall/tree/main/claude/rollouts) plugins (in the internal `allenai/sarah-tattersall` repository, beside [review-tools](https://github.com/allenai/sarah-tattersall/tree/main/claude/code-review)) are the closest thing either team has to the right-hand side of the factory (incidents, rollouts). They may help build parts of the factory, not only the review part.
- **What they might use.** The factory itself, on their own repositories, once it is useful there.
- **Why it would help both teams.** Two teams with different codebases and different opinions make better experiments than one, which is what 2027 asks for. Shared review rules also improve faster when feedback comes from more reviewers.

Open questions for those talks:

- Who owns the shared review rules, and how does a change to them get made when two teams depend on them?
- Does the factory live in one repository both teams contribute to, or does each team keep its own and share a plugin?
- Which of their repositories, if any, would join, and when?
- The rules cover Python, Go, and protobuf today; we would add TypeScript and React. Where do the additions live?

## Why build, not adopt

Most of this plan uses things we already have. The part we would write ourselves is small, and it is the part nothing we looked at provides.

**What we would start from**

These are starting points to test, not commitments. Each is open to being changed or replaced, and the two most contested (the work tracker and the agent harness) are in the decisions for phase 0.

- **GitHub** for the shared record: pull requests, checks, rulesets, the merge queue, and, to start, issues for tracking work.
- **Claude Code** for the agents: its plugins, subagents, headless mode, and hooks. Whether it is the right harness for unattended runs is an open decision.
- **review-tools** as the place to start for what a review should say and how. We expect to change and extend it.
- **The deploy and monitoring we already run**, changed where automatic promotion or rollback needs it.

**What we write**

One state machine and a command-line tool around it: the code that decides whether a stage is complete, runs the checks itself, records the evidence against a commit, and posts the result where the team can see it. Much of that logic already exists, with tests, in orch and can be ported.

**Where it runs.** You start a task with a command on your own machine. The agents do their work in a Claude remote session, a cloud environment Claude Code provides, and not on your laptop. The work, the claims, and the evidence are recorded where the whole team can see them. So this is a shared factory from the start, with a local command as the way in, and not a personal tool. Starting agents this way is untested; proving it is the first thing phase 0 does, and the fallback is to run them in a local worktree until it works.

**Why not one of the existing tools, whole**

| option                                                                                                                  | what it gives us                                                                                                                                  | why it is not the answer by itself                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [orch](https://github.com/jonborchardt/orch) as it is                                                                   | The enforced lifecycle, from a ticket to a confirmed merge                                                                                        | Built for one person on one machine: the queue and the evidence live in one user's local database, where a team cannot see them                                                       |
| [bang](https://github.com/allenai/bang) (internal)                                                                      | Planning, parallel workers in containers, strong observability                                                                                    | Works on local branches; it does not open pull requests or read CI, which is where a team reviews                                                                                     |
| [DEGAS](https://github.com/allenai/degas) (internal)                                                                    | Per-operation credentials and a record of everything an agent did                                                                                 | A runtime under a factory, and its support for outside coding agents is still ahead on its roadmap. We expect to come back to it in phase 4                                           |
| [olmo-post-training-ledger](https://github.com/allenai/olmo-post-training-ledger) (internal)                            | A Git-only record of experiments: one file per hypothesis, a falsifier written before the run, verdicts checked in CI                             | A record above their training tools, not a lifecycle: an agent session following a skill moves the work. We take its brief and its spec test (phases 1 and 2)                         |
| Claude Code's own orchestration features                                                                                | No setup, first-party, improving quickly                                                                                                          | The agent or the person decides the steps; there is no lifecycle that code enforces, and that is the property we most want to test                                                    |
| [OpenHands](https://github.com/OpenHands/extensions) software factory (open source)                                     | Four scheduled automations (triage, developer, reviewer, watchdog) that take an issue to a merge, with the merge done by code on the exact commit | The closest to what we want at the merge. The review evidence is an agent's status, there is no spec stage or enforced stage order, and the rules are not ours to shape from feedback |
| [Gas Town](https://github.com/gastownhall/gastown) and [Gas City](https://github.com/gastownhall/gascity) (open source) | Many long-lived agents under a daemon; Gas City is a platform for assembling your own factory from step graphs                                    | Breadth and concurrency. In Gas Town the merge is an agent's judgement; with Gas City we would still build the factory and its gates ourselves, on someone else's engine              |
| [agent-orchestrator](https://github.com/OrchestratorInc/agent-orchestrator) (open source)                               | A desktop app supervising a fleet of agent sessions, one worktree each, with a careful merge check                                                | A person triggers every merge and there are no enforced stages. It supervises sessions; it does not run a lifecycle                                                                   |
| [Beads](https://github.com/gastownhall/beads) (open source)                                                             | A dependency-aware work graph that agents read and write                                                                                          | A work tracker, deliberately not a factory, and a second system of record beside GitHub Issues                                                                                        |
| GitHub Copilot coding agent                                                                                             | An issue to a pull request inside GitHub, with fixes for failed checks and auto-merge on green                                                    | Native and zero setup. The agent decides the steps and the only gate is branch rules; nothing verifies before the pull request or binds a review to the commit                        |
| Devin, Cursor cloud agents                                                                                              | A task to a merge-ready pull request in a cloud machine, many in parallel                                                                         | The same shape: the merge decision is left to the host's rules, and the workflow inside is not ours to change or measure                                                              |
| Factory (Droid), Tessl Factory, [Mastra Factory](https://github.com/mastra-ai/mastra)                                   | Hosted or self-hosted orchestrators with boards, integrations, and scale                                                                          | The stage rules are instructions to an agent or a board the agent moves itself. We could not tune the review rules from our own feedback or read the evidence behind a decision       |

What all the third-party options have in common: 2027 is about learning which workflows help, and that needs a system we can open up, change, and measure.

The four internal tools are described in more detail in [factory-tools-writeup.md](factory-tools-writeup.md). The third-party rows come from the survey in [landscape.md](landscape.md), read from each project's source or official documentation on 2026-12-06. None was installed or run, and these tools change weekly, so re-read before a decision rests on a row. The ledger row comes from reading [allenai/olmo-post-training-ledger](https://github.com/allenai/olmo-post-training-ledger) (internal, the Olmo post-training team's) on 2026-12-15; the part we take is _The brief_ and step 3 of _The loop_ in its [`skills/ledger/SKILL.md`](https://github.com/allenai/olmo-post-training-ledger/blob/main/skills/ledger/SKILL.md). Its [`skills/ledger-manager/SKILL.md`](https://github.com/allenai/olmo-post-training-ledger/blob/main/skills/ledger-manager/SKILL.md) is the one to read before building phase 3's queue controller and review rule: it lists what a supervising role has to cover (what it may do alone, what goes to a person, what to watch for), written for an agent session where ours is code.

**When we would change our mind.** If a product arrives that enforces the lifecycle in code, binds evidence to commits, and keeps team-visible state, we should adopt it. The review rules, the repository rule files, and the plugin would carry over, because they are files in our repositories and not features of the tool.

## Proposed implementation plan

Everything in this part is a proposal. It carries no dates: a phase ends when its exit evidence exists.

### High-level roadmap

| phase                                     | what the team gets                                                                                                                                                 | who merges                                         | exit evidence                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 0\. Decide and set up                     | The factory repository (its own pilot), a baseline, the open decisions made                                                                                        | people                                             | Decisions recorded; baseline numbers from GitHub history                                                     |
| 1\. Crawl: shared tools, no orchestration | A team plugin built on Sarah Tattersall's review-tools: her review and review-and-fix loop, spec drafting and challenge, and a `verify` that posts a commit status | people, as today                                   | Everyone has it installed; `verify` is a required check on the pilot repo; review feedback is being recorded |
| 2\. Walk: one issue to one PR             | `factory do <issue>`: a code-enforced loop from an issue to a ready PR with CI green and an evidence summary                                                       | a person, every PR                                 | A meaningful set of real issues run; unattended-to-ready-PR rate and intervention causes measured            |
| 3\. Walk: the gate and the queue          | The merge gate as a required check, the repository's own review rule, low-risk auto-merge on the pilot repo, spec to tasks, a controller that drains the queue     | the gate, for low risk; a person where a rule asks | Zero gate bypasses; escaped defects no worse than baseline; human review time per change down                |
| 4\. Run: parallel and shared execution    | Several tasks at once, tooling in the sandbox (browser, throwaway database), a controller that does not need a laptop, budgets, notifications                      | as phase 3, on more repos                          | Throughput up with quality held; no conflicting work; cost per delivered change known                        |
| 5\. Run: right of merge                   | Dev deploy, smoke tests, prod deploy, monitoring, incident to ticket, and the factory improving itself from its own records                                        | as phase 3                                         | An incident produces an evidence-backed ticket that goes through the same gate                               |

Three things hold in every phase:

- **Each phase is useful on its own** (2.13). Phase 1 helps an engineer who never delegates a ticket.
- **Rules land before autonomy.** A capability is built with its gate in code first; whether a person must also look is a setting that is loosened later on evidence (2.7, 2.8).
- **Measurement starts in phase 0**, because a baseline cannot be collected afterwards (5).

How much is delegated, and when a person is asked, after each phase:

![Who decides, phase by phase](factory-who-decides.svg)

### The design in one page

**A new TypeScript repository, seeded from orch's rules, with a shared record everyone can see: GitHub to start.**

![Where state lives](factory-state.svg)

- **Why TypeScript.** The largest body of reusable, tested rule code among the four tools is orch's `src/core/` (the transition function, verification validity, sensitive paths, acceptance items, intervention causes), and it is pure: no I/O. bang's and DEGAS's logic is tied to their storage and runtimes.
- **Why not orch itself.** orch keeps the queue, the claims, and the evidence in one user's SQLite file. A team cannot see any of it. That assumption runs through its storage, dashboard, and controller, so the storage and queue layers are replaced, not ported.
- **Where shared state lives: a shared record, GitHub to start.** The design needs one team-visible place for three things: work items, who holds each one, and evidence tied to a commit. GitHub is proposed as the first because it needs no new service, not because it is the best tracker. Two parts are worth judging separately. Evidence as a check run or commit status on a head SHA suits GitHub well: it already invalidates the evidence when the head moves (2.11), and it is where merge rules are enforced. Work tracking in Issues (an issue per task, a claim as an assignee plus a label, dependencies as GitHub's issue dependencies) is the weaker fit and the contested one; it is decision 1 in phase 0. The CLI reaches the record through one narrow interface, so the tracker can be replaced without touching the stages or the gates. The aim either way is team visibility, ownership, and traceability (3.1, 3.11), with nobody maintaining a work item in two systems.
- **Where in-flight state lives: with the controller.** The controller is the command you run. It keeps a job's stage, round, budgets, and artifacts in a local store (orch's job model), so a crash or a closed laptop resumes from persisted state (2.14). It is disposable; the shared record is what counts.
- **Where execution happens: Claude's remote sessions, started from a local command** (3.19). The controller starts one remote session per task; the agents work there, on a fresh checkout, and push a branch. This gives isolation from the first phase that runs agents, without our building or operating sandboxes. It is untested: we have not yet confirmed that a session can be started and followed from a command, that it loads the team plugin, or what tooling and network access it allows. The controller's own verify run needs a clean checkout of the pushed commit, either fetched locally or run in CI; which one is part of the same test. If remote sessions fall short, the fallback is a local Git worktree, and our own containers are built only for what the sessions cannot do.
- **Agents judge, code decides** (2.2). Agents request a transition by calling the CLI. The CLI checks registered evidence against HEAD and decides. The merge gate is a required check posted by code plus GitHub's own rulesets; a model may add a flag and never clear one.
- **Shared knowledge is a plugin** (3.10, 2.12). Skills, agents, and review rules ship as a Claude Code plugin from the factory repository, as Sarah's does. A rule changes by PR. Rules are read at the base of a change, so a PR cannot loosen what it is judged by.

The alternative considered and set aside is forking orch whole and bolting a GitHub Issues adapter on. It is faster at first, and then every team feature fights the single-user storage.

Four more points are built into the rest of this plan:

- **The factory repository is the pilot.** The factory is built with the factory: every phase is proven on this repo first, and a second repository joins in phase 3. The alternative, letting any repository add itself from the start, is set aside until the gate has evidence behind it. Because the pilot is also the repo that defines the gates, its gate code, rule files, and role definitions need a person's approval from the first commit (see Risks).
- **Execution** is in Claude's remote sessions from phase 2, as described above. We do not wait for sandboxes of our own to start delegating work.
- **Human review to start**: a person merges every factory PR until phase 3's exit evidence exists; after that a rule file in the repository decides when a person is required.
- **Phase 1 stands on Sarah Tattersall's review-tools.** Her plugin already does the hard part of review: deciding which findings are worth raising, proving them before reporting them, wording them for someone who has not read the code, and learning from what reviewers change. That work exists and is in use today, which is why the team can have something useful first instead of waiting for a factory. Since it is all Ai2 code, the team plugin can vendor the rules or depend on her plugin directly; which is better is a detail to settle with Sarah. Her team may also help build more of the system than the review part, and the plan welcomes that wherever they want to be involved.

### Exploration, before the factory

A lot of work starts with exploration: trying things, changing direction, building something rough that works well enough to show what is wanted. That phase should stay as unconstrained as it is today. It is not part of this system, and none of the factory's stages, checks, or gates apply to it. People explore however they like, in a cloud session or locally, with or without agents.

What the factory has to do is accept what exploration produces. So a spec is not only prose. It can carry:

- **A branch**, either as the starting point for the work or as a reference to read and not to keep.
- **Code**, such as a working prototype that shows the intended behaviour and interaction.
- **Images and recordings**: screenshots, mock-ups, a capture of the prototype in use.
- **Notes on how to read them**: what the prototype is meant to demonstrate, and what in it is rough and should not be copied.

Two rules keep the boundary clean:

- **Hard constraints apply at delivery, not during exploration.** A prototype does not have to be responsive, accessible, or tested. The change the factory delivers from it does, and those constraints are enforced by checks, not by a reviewer's memory.
- **There is always a way back.** If implementation turns up something that changes what is wanted, the work goes back to exploration and the spec is amended by a person. The factory stops and says why; it does not push on against a spec that no longer fits.

### What to use for each box

![Which tool each box builds on](factory-builds-on.svg)

The tags show where each box starts from; the table gives the detail.

**Use** means depend on it or run it. **Build on** means take the design or port the code into the factory repository. **Don't** means leave it out, with the reason.

| box in the diagram             | use                                                                                                                                                                                                                                                                                             | build on                                                                                                                                                                                                                                          | don't                                                                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spec creation** (team)       | Markdown specs in the product repo, approved by PR and CODEOWNERS; a merged spec is the versioned contract (2.3)                                                                                                                                                                                | orch's spec writer and spec challenger agents and its `## Acceptance criteria` checkbox format; GitHub Spec Kit's templates as a starting shape; orch's seeded tickets, where a ticket carries a person's branch as the place the work starts     | Gherkin now: evaluate once acceptance tests exist (3.4). A separate spec tool                                                                               |
| **Planning agents**            | Claude Code, high-capability model, as a skill that turns a merged spec into issues                                                                                                                                                                                                             | orch's spec writer and spec challenger, moved before the queue: one agent writes each task's criteria, another challenges them; bang's decomposition (`decompose_task`, `flag_task_oversized`, dependencies set at plan time)                     | bang's orchestrator as a long-lived agent: planning is one step, not a supervisor                                                                           |
| **Task queue**                 | GitHub Issues with native dependencies and sub-issues; a Projects board as the team view                                                                                                                                                                                                        | orch's `core/tickets.ts` (derived blocked state, cycle check, order, one unfinished job per ticket); bang's fail-closed claim with an expiry                                                                                                      | orch's SQLite queue and bang's artifact repo (both local to one person); Beads (a second system of record)                                                  |
| **Deterministic control**      | The new CLI                                                                                                                                                                                                                                                                                     | orch's `core/workflow.ts` transition function, artifact registration against HEAD, exit codes, leases, events; its scenario tests                                                                                                                 | Gas Town, Gas City, agent-orchestrator, a workflow engine: we need one small state machine we own. DEGAS's engine: generic, and our agents do not run in it |
| **Impl agent**                 | Claude Code in a remote session started by the controller, cheaper model, one task; a local worktree as the fallback                                                                                                                                                                            | orch's `launchClaude`, builder agent, and `core/roles.ts` (one place names models); bang's pre-launch dispatcher and exit classification; orch's stops at pick-up for a task that is already done or waits on unmerged work                       | Codex and local models for now (3.17: Claude first)                                                                                                         |
| **Reviewer agents**            | review-tools' rules as the shared rule set, vendored into the team plugin, plus TypeScript and React rules                                                                                                                                                                                      | orch's structure (separate read-only reviewers per lens, a simplifier, an approver, a verdict artifact per round); bang's typed findings and adversarial tests from the verifier; review-tools' stable finding key and "same finding twice stops" | Third-party review bots: a second opinion we cannot tune from our feedback                                                                                  |
| **Verify**                     | The repo's own checks, declared in a file read at the merge base                                                                                                                                                                                                                                | orch's `ops/verify.ts` and `core/verification.ts`; bang's `success_pattern`, read-only gate config, and flag for a task that edits its own gate                                                                                                   | Any path where an agent reports that tests passed                                                                                                           |
| **Sandbox with tooling**       | A Claude remote session per task, from phase 2. Phase 4 adds only what the sessions lack: Playwright for the browser; Testcontainers or compose for a throwaway database; recorded or mocked external APIs; our own container with an egress allowlist if the sessions' isolation is not enough | bang's container, egress, and read-only mounts; later, DEGAS's per-operation credentials                                                                                                                                                          | DEGAS as the runtime now: Claude Code cannot run inside it until its milestone 3, and its GKE sandbox is milestone 8. Revisit when 3 passes                 |
| **Submit PR, CI watched**      | `gh`; GitHub Actions as it is today                                                                                                                                                                                                                                                             | orch's PR stage, CI reconcile, bounded CI repair, and the PR body from ticket 0466 (what it does, how to read it, what it needs from a person)                                                                                                    |                                                                                                                                                             |
| **Merge gate**                 | GitHub rulesets (required checks) and a merge queue, plus one required check the factory posts                                                                                                                                                                                                  | orch's `mergeDecision`, exact-head merge, second read, and post-merge tree compare; the repository-defined review rule proposed in [review-tools-and-orch.md](review-tools-and-orch.md) section 6; `core/sensitive.ts` for path labels            | A model that decides whether a person is needed. orch's per-user merge opt-in: the policy belongs to the repository's protected config                      |
| **Human review**               | The PR on GitHub                                                                                                                                                                                                                                                                                | review-tools' report schema and `--learn` tour for "summary for a newcomer"; orch's escalation brief and acceptance items                                                                                                                         | A separate review UI in the early phases                                                                                                                    |
| **Deploy to dev, smoke, prod** | The team's existing deploy pipeline; Playwright smoke tests run by the pipeline; Argo Rollouts or Flagger if canaries are wanted                                                                                                                                                                | Sarah's `canary-analysis`: the statistics live in a tested script, not in a model. bang's "merged is not verified"                                                                                                                                | A model deciding promotion. New deploy tooling                                                                                                              |
| **Monitoring**                 | What production has today; OpenTelemetry where instrumentation is missing; an OpenFeature-compatible flag service if A/B tests are wanted                                                                                                                                                       |                                                                                                                                                                                                                                                   | Building any of it into the factory: the factory only needs an alert to become an issue                                                                     |
| **Incident**                   | A skill that reads the alert, logs, and recent merges and writes a report and a fix plan                                                                                                                                                                                                        | Sarah's `triage-ticket` (sources, rules, report, facts as separate files; read-only; evidence, then a next step)                                                                                                                                  | Auto-remediation in production before phase 5 evidence                                                                                                      |
| **Triage rules**               | Code that turns an incident into an issue with a priority                                                                                                                                                                                                                                       | orch's corrective tickets and its closed set of causes                                                                                                                                                                                            | Any path that skips the gate. Urgency moves a ticket up the queue only                                                                                      |
| **Factory observability**      | Check runs and PR comments as the record; a metrics command                                                                                                                                                                                                                                     | orch's job events, `orch metrics` definitions, and intervention causes; bang's hooks that record tool calls and working or waiting state; DEGAS's record model as the standard to aim at                                                          | More than a minimal view at first                                                                                                                           |
| **Learning loop**              |                                                                                                                                                                                                                                                                                                 | review-tools' feedback log and `--retro`, aggregated across the team; orch's corrective tickets                                                                                                                                                   | Shared agent memory that changes without a PR (2.12)                                                                                                        |

Claude Code features worth checking before building the equivalent: the plugin marketplace (distribution), hooks (blocking a tool call in code), subagents with per-agent models, headless mode, the GitHub Action, its OpenTelemetry export for cost and usage, and Claude Approvals (a policy file that can run as a required check).

### Decisions to make in phase 0

Each has a recommendation so that work can start, and the alternative worth weighing against it. Decisions 1 and 2 are to be tested, not settled up front: the recommendation is only what we start with, phase 0 investigates the alternatives, and the early phases compare them. All are from the open decisions in section 6 of the goals.

| \#  | decision                          | recommendation                                                                                                                                                                     | reasonable alternative                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | reversible?                       |
| --- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| 1   | Work tracker                      | GitHub Issues, with native dependencies, as the simplest thing to start with                                                                                                       | Two separate alternatives from Taylor. (a) A traditional message queue holds the work, so tasks need not fit the shape of a GitHub ticket and we do not depend on GitHub's ticketing; it costs a service to run and needs some way for people to see the work. (b) [Linear](https://linear.app/) as the tracker in place of Issues; it costs a second system beside GitHub. Keeping the tracker behind one interface makes any of the three swappable                                                                                                                                                                                   | Costly after phase 3              |
| 2   | Agent harness for unattended runs | Claude Code, run in its remote sessions and started by the controller: the skills, plugins, and review rules already run in it, and the session outlives a closed laptop. Untested | Taylor's proposal: a harness purpose-built for durable workflows. [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable) is early but promising and may be able to handle more of the workflow than Claude Code can, which could shrink what we write ourselves; Pydantic AI has durable execution too. It would mean porting or calling the Claude Code plugins, skills, and review-tools rules from the new harness, and Claude's remote sessions would no longer be the execution model. Not yet read or tried by us. Keep launching and resuming an agent behind one interface so the harness can be changed | Yes, if kept behind one interface |
| 3   | Change ownership                  | The person who dispatches an issue owns the change; the assignee field says so (2.1)                                                                                               | The repository's owner (CODEOWNERS) owns every factory change in it; clearer for on-call, a bottleneck for dispatch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Yes                               |
| 4   | Spec format                       | Markdown with a checkbox list of acceptance criteria, able to carry or point to a branch, code, and images                                                                         | Gherkin scenarios for the criteria, executable from the start; more precise, slower to write and to adopt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Yes                               |
| 5   | Data governance                   | Confirm which repos may be sent to Claude before a second repo joins                                                                                                               | Start with open-source or already-approved repos only and widen later                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Blocks phase 3                    |
| 6   | Accounts and cost                 | A team API key with a spend cap for factory runs; personal seats for interactive use                                                                                               | Personal Claude seats for everything; no new billing, but one person's usage limit bounds each run and cost is not attributable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Yes                               |

### Work plan

Each phase opens with the same picture: Taylor's software factory diagram ([software-factory-v2.svg](software-factory-v2.svg)), simplified, with the boxes that exist once the phase is complete drawn solid and the rest left grey. A thick outline marks what the phase adds. The six pictures are generated by `python3 docs/factory-phases.py docs`.

#### Phase 0: decide and set up

![The factory after phase 0](factory-phase-0.svg)

**A day after this phase.** Nothing changes in how you work. You may be asked for an opinion on the open decisions.

1. Make decisions 3 to 6, and record each as a short file in the new repo. For decisions 1 and 2, investigate the alternatives (a message queue, Linear, pi-durable, Pydantic AI's durable execution) far enough to say what each would take, pick what to start with, and write down how the choice will be tested.
2. Create the repo: TypeScript, strict, a test runner, CI, a plugin marketplace manifest, a `CLAUDE.md`. Protect `main` with required checks from the start, since this repo defines the gates for the others.
3. Collect the baseline from the GitHub history of the team's existing repositories, since the factory repo has none: time from PR open to merge, review rounds, reverts and corrective PRs, CI failure rate. Start a one-line log of what cannot be read from history: human review time and interventions (5).
4. Write the factory repo's check file: the commands that mean "verified" there.
5. Test the execution model before anything is built on it: start a Claude remote session from a local command, have it make a small change with the team plugin loaded, and get a pushed branch and a result back. Write down what worked, what tooling and network access the session had, whether it has a browser, and where the controller's verify run will happen, given that its result must be one an agent cannot post for itself. Check the interactive case too, since some of the team already work mainly in cloud sessions: the team plugin loads there, and `verify` can post its result from one. If it does not work, phase 2 starts on local worktrees.
6. Pick a few hypotheses to test, each stated so that it can turn out false, and write down how two workflows will be compared: which measures, on which kinds of task, against which baseline (3.16).

Exit: decisions recorded, the remote-session test written up, hypotheses and the comparison method written down, baseline collected, an empty plugin installs.

#### Phase 1: crawl. Shared tools, people still do everything

![The factory after phase 1](factory-phase-1.svg)

**A day after this phase.** You write code as you do today, with or without Claude. Before you open a pull request you run `/review` on your branch. It reports the findings worth a colleague's time, and the loop can fix them for you. When you disagree with a finding you say so, and that is recorded so the rules improve. `verify` runs the repository's checks and puts the result on your commit. A colleague reviews and merges as today, with less left to catch. When you start something new, `/spec` drafts the issue with acceptance criteria and the questions still open.

**This phase is mostly Sarah Tattersall's work, adopted by the team.** Three of its four steps (review, the review-and-fix loop, and the `--learn` tour) are her review-tools plugin as it exists today: the rules, the modes, the report, and the feedback loop. What the team adds is TypeScript and React conventions, a shared home for the feedback, spec drafting, and `verify`. How changes to the shared rules flow between her plugin and the team's is something to work out with her.

The delegation level is "manual implementation with automated review and verification" (3.5).

1. **Review.** Start from review-tools as Sarah built it: `/pr-review`, the `pr-reviewer` agent, `/review-loop`, and the feedback log with `--retro`. Bring them into the team plugin. Add TypeScript and React conventions. Ship `/review` and the review-and-fix loop for local changes. Turn the feedback log on for everyone and collect it somewhere shared.
2. **Spec.** Ship `/spec`: a writer and a challenger that turn a request into an issue with acceptance criteria and open questions, having read the repo. Taken from the olmo-post-training-ledger's brief: the skill names the facts only a person can supply, and the writer asks for every missing one in a single message, each with the default it would otherwise take, then waits. It does not guess, and it does not ask twice. The challenger's test is also the ledger's: can a check decide each criterion? One that no check can decide is rewritten or marked as needing a person.
3. **Verify.** The first real code: `factory verify`. It reads the check file at the merge base, refuses a dirty tree, runs the checks, and posts a commit status for that SHA. Port orch's validity rules with their tests. Make the status required on the pilot repo. One requirement on that status: it must come from a run that an agent, or anyone's token, cannot post for itself without running the checks. Where that run happens is settled by the phase 0 test; CI running the same command is the obvious candidate.
4. **Understanding.** Ship review-tools' `--learn` tour as `/explain` for a PR or a subsystem (3.9).

Exit: everyone has used the plugin on real PRs; enough feedback has been recorded to see patterns; `verify` has blocked or passed every PR on the pilot repo; review precision (findings kept over findings raised) is known.

What this deliberately leaves out: any state machine, any agent that writes product code unattended.

#### Phase 2: walk, part one. One issue to one ready PR

![The factory after phase 2](factory-phase-2.svg)

**A day after this phase.** You pick an issue that has acceptance criteria, run `factory do <issue>`, which starts the work in a remote session, and go and do something else. You come back to one of two things. Either a pull request with CI green and a summary: what it does, how to read it, and the evidence for each criterion. Or a stop, with a short brief: what was asked, how far it got, why it stopped, and the options, one recommended. You review and merge the pull request yourself.

The delegation level is "delegation of complete work items", with a person merging.

Until the sandbox has a browser, phases 2 and 3 take only work whose hard constraints can be checked without one. A constraint such as responsiveness counts as hard only when a check can run it, so interface work that depends on one waits for the browser, or is delegated with a person accepting screenshots before the merge. If the phase 0 test shows the remote sessions already have a browser, this limit goes.

1. **State machine.** Port `transition` and the stage rules. Stages: pick-up check, build, simplify, review, verify, approve, PR, CI. A stage completes only when its artifact is registered against HEAD.
2. **Job store and recovery.** A local store for the job, its artifacts, and its events; `resume` from it; `cancel` that leaves the repo clean (2.14).
3. **Claim.** Assignee plus label on the issue, set in one step, refused if already held.
4. **Agents.** Builder, simplifier, reviewers by lens (using the phase 1 rules), approver. One file names roles and models.
5. **Bounds.** Review rounds and CI repairs are budgeted. The same finding surviving two rounds stops the job. A stop produces a brief: what was asked, each criterion with evidence, why it stopped, the options, one recommended (2.10).
6. **PR and CI.** Open the PR with the evidence summary, watch CI, repair within budget, post the factory's own status. The summary carries two lists, as the ledger's PRs do: what a person decided, and what the agent defaulted (criteria and design choices it filled in). The reviewer reads the second list first. The job ends at "ready, CI green".
7. **Metrics.** Unattended-to-ready rate, interventions by cause from a closed list, stage time, cost per job.
8. **A view of what is going on.** Some visual way for the team to see the work at a glance: what is queued, what is running and at which stage, what stopped and why, and what is waiting for a person. What it is built on follows the tracker decision; it may be the tracker's own board or a small page of our own. It shows state and decides nothing.

Exit: a meaningful set of real issues run on the pilot repo by several engineers; every stop had a usable brief; the intervention causes are ranked; no factory PR was merged with a stale status.

#### Phase 3: walk, part two. The gate and the queue

![The factory after phase 3](factory-phase-3.svg)

**A day after this phase.** The team agrees a spec in a pull request. `/plan` proposes how to break it into issues, and you check the breakdown. The queue then works through them while your controller command is running; close the laptop and the task in flight finishes in its remote session, and the queue waits until you resume. Small, low-risk changes merge on their evidence. You are asked to look only when the repository's rule says a person is needed, and the request comes with a summary written for someone who has not read the code. More of your review time goes to specs and to the changes that were flagged.

1. **Merge gate.** `mergeDecision` as code, published as a required check: verified on this commit, CI green, acceptance criteria evidenced, no open blocking finding, the repo's review rule satisfied. Turn on the merge queue.
2. **The repository's review rule.** One file in the repo, read at the base, that says when a person is required: paths, change size, risk labels, or a script's exit code. A model may add a "needs a person" flag; nothing but a person's approval clears one (2.8, 3.7).
3. **Auto-merge for the lowest risk class** on the pilot repo, after the phase 2 evidence is reviewed by the team. Compare the merged tree with the verified one.
4. **Planning.** `/plan`: a merged team spec becomes issues with dependencies and acceptance criteria. A person reviews the breakdown before it enters the queue.
5. **Queue controller.** A foreground command that takes the next ready issue, runs it, and continues; one at a time. Bounded waits for usage limits and CI.
6. **Spec protection.** A builder cannot edit the accepted criteria; a change to them is an amendment that goes back to a person (2.3).
7. **Second repository.** Onboard one product repo to find what was specific to the factory repo. Needs the data governance answer.

Exit: a sustained run of gated merges with none that bypassed the gate; reverts and corrective PRs no worse than baseline; human review time per change measurably down; the team agrees the rule file in writing.

#### Phase 4: run, part one. Parallel and shared

![The factory after phase 4](factory-phase-4.svg)

**A day after this phase.** Several tasks run at once, and the controller no longer runs on your laptop, so nothing depends on it being open. You get one message when something needs you, carrying the brief. A change to the interface arrives with screenshots taken in the sandbox's browser, and a change that touches data has been run against a throwaway database.

1. **Fill the gaps in the sandbox.** Whatever the phase 0 test and phases 2 and 3 showed the remote sessions cannot do. Our own container per task, with an egress allowlist and the gate config mounted read-only, only if their isolation is not enough.
2. **Tooling in the sandbox**: browser, throwaway database, mocked external APIs, per repo.
3. **Concurrency.** Several tasks at once, bounded per repo; conflicts handled by rebase-and-reverify, never by trusting an old run.
4. **A shared controller**, so a queue does not need someone's laptop to stay open. An execution identity per run with least-privilege tokens (3.18).
5. **Budgets and notifications.** A spend cap per job and per day; one Slack message per stop, carrying the brief.
6. **Adversarial verification.** A verifier that writes tests meant to break the change (2.4).
7. **Team view.** Grow phase 2's minimal view only now, and only where it has proved insufficient.

Exit: throughput up against phase 3 with defect measures held; no duplicated or conflicting work; cost per delivered change reported.

Re-check DEGAS here. If its coding-agent milestone has passed, per-operation credentials and its record are the right replacement for home-made tokens and logs.

#### Phase 5: run, part two. Right of merge, and self-improvement

![The factory after phase 5](factory-phase-5.svg)

**A day after this phase.** A merged change is deployed to dev, smoke-tested, and promoted without you. When something fails you are alerted straight away, an incident report and a fix plan follow, and the fix is a ticket in the same queue as everything else. From time to time the factory proposes a change to its own rules as a pull request, with the evidence behind it, for a person to approve.

1. **Deploy to dev on merge, smoke tests, promote on pass**, all in the existing pipeline; the factory records the outcome against the change (3.8).
2. **Alert to incident.** The owner is alerted as soon as the failure is detected, by code. A triage skill then writes the report and a fix plan.
3. **Triage rules in code.** An incident becomes an issue with a priority. A fix that changes the design goes back to spec. Nothing skips the gate.
4. **Retro loop.** Aggregate review feedback and intervention causes on a regular cadence; the factory proposes rule changes as PRs, each with its evidence; a person approves each (3.15). A recurring stop files a ticket against the factory.
5. **Quality sweeps** (3.14): accessibility, dependencies, flaky tests, as ordinary tickets with a cap on how many are open.
6. **Experiments** (3.16): versioned configurations, compared on the same metrics.

### What we are choosing not to build

- A central service or database before phase 4 shows GitHub is not enough.
- Our own sandboxes or runners while Claude's remote sessions do the job.
- More than that minimal view of the work before phase 4.
- Support for agents other than Claude Code (3.17, 7).
- A daemon. The controller is a foreground command; a shared controller is a job that starts and ends.
- Our own deploy, monitoring, or feature-flag system.
- A general workflow engine. One state machine for one workflow.

### Risks

| risk                                                                                             | what to do about it                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The team waits for the factory instead of using phase 1                                          | Ship the plugin first, with review only                                                                                                                                           |
| Claude's remote sessions cannot be driven the way the plan assumes                               | Test it first, in phase 0. Keep starting and resuming an agent behind one interface; fall back to a local worktree, and build our own containers only for the gap                 |
| The shared record turns out to be the wrong one, in particular GitHub Issues as the work tracker | Keep it behind one interface. Keep in-flight state with the controller and write to the record only at stage boundaries. Revisit at the end of phase 2, with what the runs showed |
| Porting orch code brings its single-user assumptions with it                                     | Port `core/` (pure) with its tests; rewrite storage, queue, and controller                                                                                                        |
| Review noise burns trust early                                                                   | Measure precision from the first reviews; tune rules from feedback before adding reviewers                                                                                        |
| Auto-merge is turned on by enthusiasm                                                            | It needs the phase 3 exit evidence and a written team decision; it is one line in a protected file and one line to turn off                                                       |
| Usage limits cap throughput                                                                      | Decide accounts in phase 0; record cost per job from phase 2                                                                                                                      |
| One person holds the whole design                                                                | Two owners for the factory repo from phase 0, one of them from Sarah's team if they join; decisions written down as they are made                                                 |
| The rules repo is itself changed by an agent                                                     | Protect it: required human approval on the gate, the rule files, and the role definitions                                                                                         |

# Appendix

## Goals and requirements: Shared Agentic Engineering System

### 1. Purpose and strategic direction

Establish a shared engineering system that substantially increases the team's capacity to deliver, maintain, and operate high-quality software through increasingly autonomous execution.

The system should progressively reduce the human effort required to move from an identified problem to a verified outcome. Engineers should be able to delegate increasingly substantial portions of software development while retaining accountability, engineering judgment, and control over consequential decisions.

Increasing trustworthy autonomy is an explicit objective.

The goal is not simply to make existing engineering practices more efficient. It is to develop better engineering practices based on what is now technically possible.

Success should translate into greater organizational impact through:

- Solving more meaningful problems.
- Delivering capabilities that were previously impractical.
- Improving software quality and user experience.
- Reducing operational and maintenance burdens.
- Increasing the scope of work individual engineers can effectively own.
- Improving the engineering system itself.

The transition toward this operating model will be progressive. Engineers will need time to develop confidence, learn new practices, establish effective verification mechanisms, and adjust their understanding of engineering ownership.

The system should accommodate this transition without treating existing engineering practices as permanent constraints on its design.

### 2. System rules and invariants

These rules should apply regardless of the implementation, execution environment, or current level of autonomy.

#### 2.1. Every change has an accountable human

Every change must have an identifiable human owner responsible for its intended outcome, correctness, integration, and appropriate operational follow-through.

Ownership can be explicitly transferred. An agent cannot be the accountable party.

Ownership does not require the engineer to personally implement, inspect, or repair every line of code. It requires them to ensure that the appropriate work occurs and that sufficient evidence exists to support the outcome.

The system must distinguish between:

- Ownership of an individual change.
- Ownership of a repository or subsystem.
- Ongoing operational and on-call responsibilities.

Delegation changes how work is performed, not who is accountable for its outcome.

#### 2.2. Agents exercise judgment; software enforces policy

Agents can interpret requirements, propose solutions, evaluate implementations, identify defects, and recommend actions.

Deterministic software must enforce critical engineering policies, including:

- Workflow transitions.
- Execution permissions.
- Required verification.
- Approval requirements.
- Specification integrity.
- Merge and deployment eligibility.
- Retry and execution limits.

Critical policies must not depend exclusively on agents consistently following prompt instructions.

Where a reliable programmatic check can replace subjective agent judgment, it should generally be preferred.

#### 2.3. Intent is established independently of implementation

The intended outcome, scope, constraints, and acceptance criteria must be established independently of the implementation attempting to satisfy them.

Agents may assist in drafting, challenging, and improving specifications.

Once accepted, a specification becomes a versioned contract. Builders cannot silently redefine requirements, remove constraints, or weaken acceptance criteria.

Legitimate specification changes must follow an explicit amendment process appropriate to their significance.

The implementation should be evaluated against the agreed intent, not against a retrospective description of what was built.

#### 2.4. Verification is independent of implementation

The agent producing an implementation must not be its sole evaluator.

Verification should combine appropriate mechanisms, including:

- Deterministic programmatic checks.
- Independently established acceptance criteria.
- Independent agent review.
- Adversarial testing.
- Human judgment where warranted.

Independent verification should attempt to discover why an implementation might be incorrect, rather than simply confirm that existing tests pass.

Multiple agents agreeing with one another does not, by itself, establish correctness.

Verification mechanisms should be evaluated and improved based on their demonstrated ability to detect meaningful defects.

#### 2.5. Software quality is a delivery requirement

Agent-generated code must meet the same engineering standards as human-generated code.

The system should evaluate:

- Functional correctness.
- Readability and maintainability.
- Architectural consistency.
- Security.
- Accessibility.
- Performance.
- Operational reliability.
- User experience.

Code that satisfies immediate functional requirements but introduces unreasonable complexity or maintenance costs is not necessarily acceptable.

However, quality standards should be grounded in meaningful engineering and user outcomes rather than individual implementation preferences.

Passing tests and CI is necessary but not always sufficient.

#### 2.6. Automation must not externalize its costs

Automation should reduce the total engineering effort required to deliver, maintain, and operate software.

It must not create disproportionate downstream burdens through:

- Excessive or low-quality review requests.
- Unnecessary implementation complexity.
- Increased debugging and maintenance.
- Increased on-call responsibilities.
- Poorly scoped or overlapping changes.
- Excessive context switching.
- Unnecessary coordination demands.

Automatable checks should complete before human attention is requested.

Individual productivity improvements should translate into improved team effectiveness, rather than transferring work from one engineer to another.

#### 2.7. Increasing autonomy is an explicit objective

The system should progressively increase the scope of work that can be completed without routine human intervention.

Human involvement should be concentrated where it produces meaningful value, resolves consequential uncertainty, or protects against risks that automated mechanisms cannot yet adequately address.

The autonomy permitted for a particular workflow should reflect:

- Demonstrated reliability.
- Quality of available verification.
- Consequences of failure.
- Reversibility.
- Operational maturity.
- Organizational readiness.

Autonomy must be earned through evidence and remain reversible when outcomes deteriorate.

However, existing human involvement should not be presumed necessary indefinitely. The system should actively identify opportunities to replace routine intervention with more reliable automated mechanisms.

#### 2.8. Human oversight protects consequential outcomes

Human involvement must remain available and enforceable for the most consequential decisions and changes.

Mandatory human review should be proportionate to actual risk rather than broadly applied to every change affecting an important system.

Human oversight may be warranted when:

- Failure would have severe or irreversible consequences.
- Security, authorization, or sensitive data handling is materially affected.
- A significant architectural commitment is being made.
- Product or user experience decisions require subjective judgment.
- Available verification cannot establish sufficient confidence.
- An important external or organizational commitment is involved.

The set of changes requiring mandatory human involvement should become narrower and more precisely defined as verification capabilities mature.

The system must support conservative oversight policies while the team develops confidence, without embedding those policies as permanent architectural restrictions.

#### 2.9. Engineering competence must be preserved

Engineers must retain the ability to reason about, investigate, validate, modify, and operate the systems they own.

They do not need to maintain detailed mental models of every implementation or personally reproduce every delegated solution.

The system should make acquiring technical understanding easier when that understanding is required.

Engineering competence should be evaluated through the ability to solve problems, establish correctness, make sound decisions, and recover from failures, rather than through the amount of code manually written or inspected.

The transition toward this model must account for the team's existing practices and the time required to develop confidence in new mechanisms for establishing understanding.

#### 2.10. Human intervention is intentional

The system should execute routine work without requiring continuous supervision.

When human input is necessary, the system should stop at an appropriate boundary and present:

- The decision or problem requiring attention.
- Relevant context and evidence.
- Available options.
- Consequences of those options.
- A recommended action, where appropriate.

Engineers should not need to babysit agents, continuously correct their direction, or monitor execution simply to prevent predictable failures.

Repeated human interventions should be treated as opportunities to improve the engineering system.

#### 2.11. Execution is observable and auditable

The system must provide sufficient evidence to understand what happened, why it happened, and what justified the outcome.

Specifications, decisions, implementation attempts, review findings, verification results, approvals, interventions, and final outcomes must be traceable.

Verification and approval evidence must correspond to the exact code revision being evaluated. Material changes must invalidate affected evidence.

Observability should make it possible to investigate work after the fact without requiring engineers to follow every execution in real time.

#### 2.12. Shared knowledge is governed

Engineering knowledge should accumulate across the team rather than remain isolated within individual agent sessions.

Shared instructions, architectural conventions, review rules, and learned behaviors must be inspectable, versioned, and subject to an appropriate change process.

Individual sessions must not silently modify shared behavior.

The system should distinguish useful, durable knowledge from incidental, temporary, or potentially misleading context.

#### 2.13. Capabilities are composable

Individual capabilities should provide value independently of the complete delivery pipeline.

Engineers should be able to use specification assistance, repository exploration, implementation, review, testing, and operational investigation independently.

Composability should facilitate adoption, experimentation, specialized engineering work, and continuous improvement of the system.

It should not prevent the team from converging on effective shared delivery workflows.

#### 2.14. Failures are recoverable

Interrupted, unsuccessful, or abandoned executions must leave the repository and associated workflow in a known state.

The system must support safe cancellation, retries, resumption, and disposal of unsuccessful work without compromising unrelated changes.

Recovery behavior must not depend on an agent remembering what happened in a previous session.

Where practical, the system should automatically detect and recover from known failure conditions.

#### 2.15. Engineering effectiveness is measured at the system level

The system should optimize for the long-term effectiveness and organizational impact of the engineering team.

Delivery speed must be evaluated alongside:

- Software quality.
- Human effort.
- Maintainability.
- User outcomes.
- Operational burden.
- Execution cost.
- Organizational impact.

Producing more code is not inherently valuable. Solving more meaningful problems, improving existing products, and enabling previously impractical capabilities are valuable.

Substantial productivity improvements should result in demonstrably greater engineering impact.

### 3. Functional requirements

#### 3.1. Shared work management

The system should provide a common understanding of available, active, blocked, and completed work.

Required capabilities:

- Integration with a shared source of work.
- Explicit assignment and ownership.
- Dependency management.
- Protection against duplicate or conflicting execution.
- Visibility into work performed by humans and agents.
- Concurrent execution of independent tasks.
- Traceability between work items, specifications, execution attempts, and delivered changes.
- Identification of work that is ready for execution.
- Explicit handling of blocked work and unresolved dependencies.

Engineers should not need to maintain the same work item in multiple systems.

The system should minimize the coordination required to execute independent work safely.

#### 3.2. Specification development and challenge

The system should reduce the effort required to translate intended outcomes into sufficiently precise, verifiable specifications.

Required capabilities:

- Agent-assisted specification drafting and refinement.
- Identification of ambiguities, contradictions, and missing requirements.
- Independent specification challenge.
- Recording of product intent and expected outcomes.
- Recording of technical constraints and architectural decisions.
- Identification of unresolved questions.
- Support for collaborative specification development.
- Configurable specification review and approval.
- Versioning and protection of accepted specifications.
- Explicit amendment procedures.
- Separation of requirements from implementation decisions where appropriate.

Engineers should be able to produce highly prescriptive technical specifications or delegate implementation decisions within established constraints.

The system should actively reduce unnecessary specification effort through repository awareness, existing architectural knowledge, and identification of relevant precedents.

Collaborative specification development should be supported without becoming mandatory for routine or independently owned work.

#### 3.3. Architectural and technical investigation

The system should assist engineers in evaluating technical approaches before committing to implementation.

Required capabilities:

- Repository and architecture analysis.
- Investigation of libraries, frameworks, and technologies.
- Comparison of alternative approaches.
- Prototyping and technical experimentation.
- Evaluation of trade-offs and compatibility.
- Recording architectural decisions and their rationale.
- Identification of consequential decisions requiring human judgment.

Engineers should be able to delegate technical investigations, conduct them directly, or work interactively with agents.

The system should distinguish between significant architectural decisions and routine implementation decisions that can safely be delegated.

#### 3.4. Acceptance criteria and testing

Acceptance criteria should establish whether the intended behavior has been delivered.

Required capabilities:

- Human-authored and agent-assisted acceptance criteria.
- Executable acceptance tests where practical.
- Behavioral testing from a user perspective.
- Protection of independently established acceptance criteria.
- Detection of weakened, removed, or bypassed tests.
- Unit, integration, and end-to-end testing.
- Identification of missing, redundant, or low-value tests.
- Deterministic verification independent of an LLM.
- Verification of important negative and failure scenarios.

Gherkin or other structured behavioral specification formats should be evaluated where they provide meaningful advantages.

Markdown need not be the only representation of a specification.

Test quality should be evaluated by the behavior and failure conditions established, not simply by coverage or test count.

#### 3.5. Execution and progressive delegation

The system should support increasingly comprehensive delegation of engineering work.

Supported workflows should include:

- Manual implementation with automated review and verification.
- Interactive agent-assisted implementation.
- Delegation of individual implementation tasks.
- Delegation of complete work items.
- Concurrent execution of independent work.
- Autonomous delivery within established policy boundaries.
- Independent investigation and improvement of existing software.

Engineers must be able to inspect, modify, redirect, or take over agent-generated work.

The system should support different levels of delegation as engineers develop experience and confidence. It should not require immediate adoption of full autonomous delivery.

However, these workflows should not be treated as equally desirable permanent operating models regardless of their effectiveness.

The team should progressively converge on approaches that demonstrate superior engineering outcomes.

#### 3.6. Independent review and adversarial verification

The system should provide review and verification capabilities independent of the implementation context.

Required capabilities:

- Repository-specific review rules.
- Architectural and maintainability review.
- Correctness and security review.
- Independent examination of requirements.
- Adversarial generation of tests and failure scenarios.
- Identification of untested behavior and invalid assumptions.
- Validation of test effectiveness.
- Concrete, evidence-backed review findings.
- Automated remediation and re-verification.
- Escalation when meaningful verification cannot be completed.
- Mechanisms for challenging or rejecting incorrect review findings.

Review agents should distinguish substantive defects from preferences, speculative concerns, and low-value stylistic observations.

The system should support human code review while actively improving automated mechanisms for detecting the classes of defects humans currently identify.

Human review findings should provide evidence for improving future automated verification.

#### 3.7. Risk classification and configurable human oversight

The system must support explicit, configurable oversight requirements based on the nature and consequences of a change.

Risk classification should consider:

- Security and authorization implications.
- API contracts and compatibility.
- Data integrity.
- Operational consequences.
- Blast radius.
- Reversibility.
- Architectural significance.
- Quality and completeness of available verification.
- Subjective product and UX decisions.

Repository areas and file paths may inform risk classification, but they should not be its sole basis.

A routine change to an important subsystem may be adequately verifiable through automated mechanisms, while a small change elsewhere may introduce substantial risk.

Required capabilities:

- Configurable risk categories.
- Mandatory human approval for designated risks.
- Optional additional human inspection.
- Specialist review requirements where warranted.
- Automated verification requirements by risk category.
- Escalation when risk cannot be adequately established.
- Evidence-based refinement of oversight policies.

The system should distinguish between:

- Direct code inspection.
- Architectural approval.
- Product acceptance.
- Risk acceptance.
- Authorization to merge or deploy.

These are different activities and should not be treated as interchangeable.

Oversight requirements must be adjustable independently of the underlying execution architecture.

#### 3.8. Delivery and integration control

The system should govern the progression of work from an accepted specification through verified integration.

Required capabilities:

- Explicit and enforced delivery requirements.
- Pull request creation and management.
- CI integration.
- Tracking of the exact revision under evaluation.
- Invalidation of stale reviews and approvals.
- Detection and handling of integration conflicts.
- Configurable merge policies.
- Automatic merging of qualifying changes.
- Verification of successful integration.
- Post-merge and post-deployment validation where applicable.
- Rollback or corrective action where practical.

The system should be capable of completing delivery autonomously when all applicable requirements are satisfied.

Human approval may be required by policy, but it should not be an inherent architectural prerequisite for delivery.

The system should distinguish between an implementation being complete, a PR being approved, a change being merged, and the intended outcome being successfully delivered.

#### 3.9. Repository understanding and technical investigation

The system should make it easier for engineers to acquire the technical understanding necessary to make decisions, validate outcomes, and resolve problems.

Required capabilities:

- Guided repository exploration.
- Architectural explanations and repository tours.
- Data flow and dependency explanations.
- Explanations of unfamiliar code and subsystems.
- Summaries of architectural and implementation decisions.
- Contextual explanations of proposed and delivered changes.
- Traceability from explanations to actual source code.
- Identification of assumptions and constraints.
- Comparison of intended and actual implementation behavior.
- Assistance with debugging and impact analysis.

Engineers should be able to request different levels of explanation, from system-level architectural summaries to detailed code walkthroughs.

The system should reduce the amount of implementation knowledge engineers must continuously maintain while improving their ability to acquire reliable understanding when needed.

Generated explanations must not substitute for verification when consequential decisions depend on them.

#### 3.10. Shared knowledge and configuration

The system should provide a governed mechanism for accumulating and sharing engineering knowledge.

Required capabilities:

- Version-controlled repository instructions.
- Shared engineering and review standards.
- Shared workflow definitions.
- Shared agent configurations and prompts.
- Capture of useful discoveries from execution sessions.
- Identification of potentially reusable knowledge.
- Proposal and review of shared knowledge updates.
- Repository-specific and team-wide knowledge scopes.
- Separation of shared knowledge from temporary individual context.
- Identification and removal of obsolete or contradictory instructions.
- Visibility into the instructions influencing a particular execution.

The system should progressively reduce the need for engineers to repeatedly explain the same conventions, constraints, and architectural decisions.

Useful individual discoveries should be promotable into shared knowledge without indiscriminately sharing every prompt, conversation, or agent memory.

#### 3.11. Observability and execution evidence

The system should provide visibility into individual executions and overall team activity.

Required capabilities:

- Current execution status.
- Work ownership and active assignments.
- Agent inputs and outputs, subject to appropriate access controls.
- Execution logs and telemetry.
- Specification versions.
- Technical decisions and supporting evidence.
- Review findings and their resolutions.
- Test and CI results.
- Human interventions and approvals.
- Model and configuration versions.
- Execution time and cost.
- Failure and recovery history.
- Final delivery outcomes.

Engineers should be able to trace a delivered change back to its originating work item, requirements, decisions, and verification evidence.

The system should make important information accessible at the appropriate level of abstraction without requiring engineers to consume all available execution data.

Observability should support accountability, investigation, experimentation, and continuous improvement rather than continuous supervision.

#### 3.12. Notifications, intervention, and recovery

The system should surface actionable information when human involvement is required.

Required capabilities:

- Notification of blocked or failed work.
- Requests for consequential decisions.
- Escalation of repeated unsuccessful attempts.
- Notification of failed integration or deployment.
- Safe cancellation and resumption.
- Bounded retries and execution budgets.
- Preservation of relevant execution context.
- Manual takeover of agent-generated work.
- Recovery from interrupted sessions.
- Detection of persistent orchestration failures.
- Automatic recovery from understood failure conditions.

The system should consolidate routine execution information rather than overwhelm engineers with notifications.

Requests for human intervention should contain sufficient context to act without reconstructing the entire execution history.

#### 3.13. Operational monitoring and incident response

The system should extend beyond software delivery to assist with operating and maintaining software.

Required capabilities:

- Analysis of application logs and telemetry.
- Detection of recurring errors and anomalies.
- Deduplication and prioritization of operational issues.
- Identification of affected components and likely causes.
- Creation of evidence-backed bug tickets.
- Agent-assisted incident investigation.
- Implementation of corrective changes.
- Independent verification of remediations.
- Post-remediation validation.
- Escalation of incidents requiring human judgment.
- Integration with existing on-call responsibilities.

Operational automation should progressively reduce the amount of routine human investigation and remediation required.

Actions with significant operational consequences must remain subject to appropriate permissions, verification, and escalation policies.

Human operational accountability remains explicit.

#### 3.14. Continuous software quality improvement

The system should identify and address existing software deficiencies independently of new feature development.

Areas should include:

- Accessibility.
- Performance.
- Reliability.
- Security.
- Maintainability.
- Architectural consistency.
- Dependency health.
- Test effectiveness.
- Operational observability.
- Technical debt.

Required capabilities:

- Establishment of measurable quality standards.
- Detection of violations and regressions.
- Prioritization based on impact.
- Generation of actionable work items.
- Automated remediation where appropriate.
- Independent verification of improvements.
- Protection against regressions introduced by remediation.
- Continuous monitoring of relevant quality indicators.

This should enable quality improvements that would previously have been impractical because of engineering time constraints.

Continuous improvement should focus on meaningful outcomes rather than generating an unlimited queue of speculative improvements or low-value cleanup work.

#### 3.15. Continuous improvement of the engineering system

The engineering system should itself improve based on observed outcomes.

Required capabilities:

- Identification of recurring execution failures.
- Identification of recurring implementation mistakes.
- Analysis of valid and invalid review findings.
- Analysis of defects that escape verification.
- Detection of ineffective or redundant workflow stages.
- Identification of recurring human interventions.
- Proposed improvements to instructions, prompts, policies, and checks.
- Identification of checks that can be converted from agent judgment into deterministic verification.
- Creation of actionable system improvement tickets.
- Comparison of outcomes before and after changes.

Changes to shared engineering policies or verification requirements must follow a governed review process.

The system must not improve its apparent success rate by silently weakening its definition of success.

Where the system repeatedly requires human intervention for the same problem, that intervention should be investigated as a potential system deficiency.

#### 3.16. Measurement and experimentation

The system should support evidence-based evaluation of models, workflows, prompts, verification methods, and automation policies.

Required capabilities:

- Establishment of existing engineering baselines.
- Collection of comparable execution data.
- Versioned experimental configurations.
- Controlled comparisons between workflows.
- Measurement of both positive and negative outcomes.
- Analysis by repository, task type, risk category, and workflow.
- Identification of regressions following configuration changes.
- Evidence-backed recommendations for expanding or reducing autonomy.
- Comparison of automated and human verification effectiveness.
- Measurement of total human effort rather than implementation effort alone.

The system should support experimentation without requiring engineers to maintain competing delivery systems.

Experiments should ultimately inform shared engineering practices rather than simply establish which approaches individuals prefer.

#### 3.17. Model selection and provider architecture

The system should use the models and execution mechanisms that provide the strongest practical engineering outcomes.

Claude should be the primary development and execution target until the factory provides a complete, reliable delivery workflow.

The architecture should avoid unnecessary coupling between core delivery logic and provider-specific interfaces where doing so is straightforward and does not materially increase implementation effort.

Required capabilities:

- Configurable model selection by task or role within the supported environment.
- Recording of model and configuration versions.
- Model-specific cost and performance measurement.
- Visibility into which models receive which information.
- Enforcement of organizational data governance requirements.
- Separation of core delivery policy from model judgment.

Broader provider support, open-weight models, locally hosted models, and self-hosted execution should be evaluated when they address demonstrated needs.

They should not be prerequisites for establishing a fully functioning factory.

The system should not incur significant architectural complexity or implementation effort to accommodate hypothetical future providers.

Model selection should ultimately be based on demonstrated effectiveness, cost, security, data governance, operational requirements, and resource consumption where relevant and measurable.

#### 3.18. Security and execution boundaries

Agent execution must operate within explicit permission and trust boundaries.

Required capabilities:

- Identifiable execution identities.
- Least-privilege credentials.
- Configurable repository and filesystem access.
- Restrictions on sensitive data and secrets.
- Explicit permissions for network and external service access.
- Approval requirements for sensitive or destructive actions.
- Isolation between unrelated executions.
- Protection against unauthorized changes to workflow policies.
- Protection against untrusted instructions encountered during execution.
- Auditable access and execution history.
- Resource and spending limits.

Execution isolation should reflect the permissions, risks, and consequences associated with the work.

The system must not rely on prompt instructions as its primary security boundary.

#### 3.19. Shared execution and coordination

The system should provide common engineering capabilities across the team while minimizing unnecessary coordination and execution overhead.

Required capabilities:

- Common engineering and delivery policies.
- Shared work coordination.
- Shared knowledge and configuration.
- Team-level visibility.
- Individual exploratory and temporary context.
- Consistent identity and ownership.
- Consistent execution evidence.
- Protection against conflicting concurrent work.

The architecture should not assume that a shared engineering system necessarily requires all execution to occur through a centralized service.

Conversely, it should not impose single-user assumptions that prevent team-wide coordination.

Local execution, centralized execution, and hybrid approaches should be evaluated against actual coordination, security, reliability, and operational requirements.

### 4. Engineering operating agreements

These are team-level expectations that the system should support. They are not all matters that can be solved through software.

#### 4.1. Adoption and professional development

The team is moving toward increasingly agentic and autonomous engineering.

Adoption of more effective engineering practices is a professional expectation, not exclusively an individual preference.

However, engineers will require time to:

- Develop confidence in automated verification.
- Learn effective delegation and specification techniques.
- Understand new execution and ownership models.
- Develop new approaches to code review and technical investigation.
- Identify opportunities to contribute at higher levels of abstraction.
- Build confidence in operating software they did not directly implement.

The system should support incremental adoption and provide useful capabilities at different levels of delegation.

Engineers should not be expected to immediately abandon familiar practices before reliable alternatives exist.

At the same time, personal familiarity or preference should not permanently prevent adoption of demonstrably more effective practices.

#### 4.2. Individual autonomy and team collaboration

Engineers should have sufficient autonomy to execute agreed work without unnecessary coordination overhead.

Collaboration should occur where it improves outcomes, particularly when decisions:

- Affect multiple engineers or systems.
- Establish shared architectural direction.
- Introduce substantial or difficult-to-reverse commitments.
- Require expertise distributed across the team.
- Involve significant uncertainty about product intent.
- Alter shared engineering standards.

Routine, reversible, or well-understood decisions should not require collective agreement.

Increased implementation capacity does not inherently justify increased coordination.

The system should enable engineers to independently own increasingly substantial outcomes while preserving appropriate collective ownership of shared systems and standards.

#### 4.3. Product and specification development

Engineers should retain the ability to participate in defining what is built, why it is valuable, and how success is established.

Reduced implementation effort creates opportunities for better problem definition, technical investigation, and product development.

These activities should be pursued where they improve outcomes, not simply because implementation has become less expensive.

Collaborative specification development is valuable when the decision warrants collaboration. It should not become a mandatory process for every work item.

The appropriate amount of discussion should reflect the significance, uncertainty, and reversibility of the decision.

#### 4.4. Technical competence and evolving engineering work

The team must retain strong technical competence as the nature of engineering work evolves.

Engineers should remain capable of:

- Understanding system behavior.
- Evaluating architectural decisions.
- Establishing implementation correctness.
- Investigating unfamiliar code.
- Diagnosing and resolving failures.
- Assessing technical trade-offs.
- Designing effective verification mechanisms.

Direct implementation, detailed code inspection, technical experimentation, and debugging remain useful engineering activities.

However, preserving these activities for their own sake is not an organizational objective.

As reliable abstractions and verification mechanisms emerge, engineers should be able to operate effectively at higher levels of abstraction.

The team should evaluate competence through demonstrated engineering capabilities and outcomes rather than adherence to traditional development activities.

#### 4.5. Human review and confidence development

Engineers should be able to inspect agent-generated work in detail while developing confidence in automated delivery.

The team should maintain meaningful human involvement in decisions and changes that carry substantial consequences or cannot yet be adequately verified.

Mandatory human review should be informed by demonstrated risk and verification limitations, rather than a general assumption that human inspection is inherently superior.

Human review requirements should be periodically reassessed as:

- Automated verification improves.
- Evidence accumulates.
- Engineers gain experience with the system.
- Previously unidentified risks become understood.
- Operational outcomes demonstrate reliability.

The objective is to retain meaningful oversight while progressively eliminating routine human work that can be performed reliably by the system.

#### 4.6. Consistent standards and convergence of workflows

Engineers may use different workflows while developing experience, experimenting with approaches, or performing specialized work.

All workflows must remain compatible with shared engineering and delivery standards.

Where evidence demonstrates that particular approaches are more effective, the team should converge on those approaches.

Composability and individual flexibility should facilitate learning and experimentation rather than preserve indefinitely competing methods of accomplishing the same work.

The system should make the most effective workflows increasingly easy to adopt.

#### 4.7. Allocation of productivity gains

Increased engineering capacity should translate into increased organizational impact.

Potential uses include:

- Delivering additional valuable capabilities.
- Taking ownership of broader or more complex problems.
- Improving existing user experiences.
- Addressing previously neglected quality issues.
- Improving reliability and maintainability.
- Reducing operational burdens.
- Conducting valuable technical investigations.
- Improving the engineering system.

Productivity gains should be allocated according to organizational priorities and the relative value of available work.

Neither increased feature volume nor increased refinement, discussion, or technical investment should be an automatic default.

The team should be able to demonstrate that increased capabilities produce meaningfully better outcomes for the organization and its users.

#### 4.8. Operational responsibility

The team must explicitly establish how agent-generated changes interact with repository ownership, deployment responsibilities, and on-call arrangements.

Engineers cannot avoid accountability by delegating implementation.

Equally, ownership of an individual change should not imply indefinite personal responsibility for every subsequent issue affecting the surrounding system.

The system should support established operational ownership, escalation, investigation, and remediation practices.

Where appropriate, routine operational responsibilities should increasingly be delegated to automated systems.

### 5. Success metrics

The system must establish baselines and collect evidence across multiple dimensions.

| Dimension                   | Candidate measures                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Organizational impact       | Valuable outcomes delivered, scope of ownership, previously impractical capabilities enabled                |
| Delivery efficiency         | Time from ticket readiness to verified integration, human effort per change, waiting time                   |
| Implementation quality      | Valid defects, escaped defects, corrective PRs, regressions, reverts                                        |
| Maintainability             | Complexity trends, architectural violations, unnecessary duplication, recurring maintenance problems        |
| Review effectiveness        | Review precision, estimated recall, substantive findings, false positives, review rounds, human review time |
| Specification effectiveness | Requirement ambiguities, scope-related findings, rejected implementations, amendments, rework               |
| Verification effectiveness  | Defects detected before merge, meaningful behavioral coverage, ineffective tests, verification failures     |
| Human burden                | Intervention frequency, supervision time, review effort, context switching, coordination overhead           |
| Operational reliability     | Incident frequency and severity, recurring errors, recovery time, on-call effort                            |
| User experience             | Accessibility violations, performance regressions, usability findings, user-reported problems               |
| Product outcomes            | Adoption, task completion, user satisfaction, and feature-specific success criteria where available         |
| Technical competence        | Ability to reason about, investigate, diagnose, validate, and modify software                               |
| Collaboration               | Conflicting changes, duplicated work, specification alignment, shared knowledge contributions               |
| Execution economics         | Token consumption, model costs, compute costs, execution duration, cost per delivered outcome               |
| Automation reliability      | Successful completion rate, failed executions, retries, recovery success, unexpected intervention           |
| Trustworthy autonomy        | Work completed without unnecessary intervention, evaluated alongside quality and risk                       |
| System improvement          | Recurring problems eliminated, manual checks automated, reduction in repeated interventions                 |

Not every dimension will have a reliable quantitative measure. Qualitative evidence should be collected where meaningful quantitative measures are unavailable.

Comparisons should account for differences in task complexity, risk, repository maturity, and expected outcomes.

Historical GitHub data can establish some baselines, but measures such as human effort, intervention frequency, and technical competence will generally require prospective collection.

Measurements should inform decisions about workflows, verification mechanisms, engineering practices, and the permitted scope of autonomy.

Lines of code, PR volume, token consumption, and percentage of agent-generated code should not be primary success metrics.

### 6. Open decisions

The following decisions concern implementation details and operating policies. They should not reopen the strategic direction established by this document.

| Decision                 | Considerations                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Human review policy      | Which specific risks require human approval, direct inspection, specialist review, or product acceptance?              |
| Risk thresholds          | What evidence is sufficient to permit autonomous execution, merging, and deployment?                                   |
| Change ownership         | Who owns dispatched work, how is ownership transferred, and how does it interact with operational ownership?           |
| Specification approval   | Which consequential decisions require broader participation or explicit approval?                                      |
| Specification format     | Markdown, Gherkin, structured schemas, executable specifications, or a combination?                                    |
| Work management          | GitHub Issues, an existing internal system, or another shared source of work?                                          |
| Execution architecture   | Local execution, centralized execution, or a hybrid model?                                                             |
| Knowledge promotion      | How are individual discoveries evaluated and promoted into shared engineering knowledge?                               |
| Data governance          | What source code, internal information, and operational data may be transmitted to external providers?                 |
| Technical competence     | How do we assess and develop the team's ability to understand and operate increasingly agent-generated software?       |
| Operational automation   | Which investigation, remediation, deployment, and recovery actions may agents perform independently?                   |
| Measurement              | Which metrics provide reliable evidence of improved engineering effectiveness?                                         |
| Adoption support         | What training, tooling, and experience will engineers need to develop confidence in increasingly autonomous workflows? |
| Additional model support | What demonstrated needs would justify investment in providers or execution environments beyond Claude?                 |

### 7. Non-goals

The system is not intended to:

- Maximize the volume of generated code.
- Increase autonomy at the expense of correctness or consequential safeguards.
- Eliminate meaningful human judgment.
- Eliminate direct implementation or code inspection as available engineering activities.
- Preserve traditional engineering activities simply because engineers currently perform or enjoy them.
- Require consensus for routine engineering decisions.
- Mandate additional collaboration without a corresponding benefit.
- Permanently accommodate ineffective workflows based solely on individual preference.
- Replace engineering judgment with agent agreement.
- Introduce continuous agent supervision as a new engineering responsibility.
- Accumulate unrestricted shared agent memory.
- Treat successful CI as proof of overall correctness.
- Optimize individual throughput at the expense of team effectiveness.
- Adopt a particular orchestration product wholesale.
- Build a generalized multi-provider execution platform before establishing a reliable factory.
- Introduce architectural complexity to address hypothetical future requirements.
- Resolve every ethical or societal concern associated with AI through technical architecture alone.

### 8. Desired outcome

A shared engineering system capable of autonomously delivering an increasing proportion of engineering work, with reliable verification, explicit accountability, meaningful human oversight, and recoverable execution.

Engineers should be able to establish intent, delegate substantial work, and obtain trustworthy outcomes without continuously supervising implementation.

They should remain capable of understanding, investigating, modifying, and operating the systems they own, without being required to maintain detailed knowledge of every implementation.

The team should progressively move toward more effective engineering workflows as evidence, experience, and technical capabilities justify doing so.

The resulting engineering capacity should allow us to solve larger and more meaningful problems, improve existing software, reduce operational burdens, and deliver greater organizational impact.

The ultimate measure of success is not how much engineering work we have automated. It is what the engineering team becomes capable of accomplishing because that automation exists.
