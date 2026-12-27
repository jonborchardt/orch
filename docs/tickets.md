# Tickets

`orch` keeps one private ticket queue for every repository on the machine, in the same SQLite
database as jobs. A ticket is the unit of "something to do": a bug, a feature, a chore, or a
question to decide. Jobs are attempts to do one. There is no server, no synchronisation, and no
file in any repository; `orch ticket` works with nothing else running.

`orch start` and `orch do <id>` run tickets from this queue in a foreground controller
([workflow.md](workflow.md#factory-controller); operating it: [operations.md](operations.md)).
The dashboard's Tickets section shows and edits the same queue ([dashboard.md](dashboard.md)).
How a ticket relates to its jobs is drawn in [overview.md](overview.md#tickets-and-jobs). What is
not built: any background scheduler.

## Identity

Every ticket has one number from a single global sequence (`0085` when printed; `85`, `0085`, and
`#85` are all accepted). The column is SQLite `INTEGER PRIMARY KEY AUTOINCREMENT`: allocation is
atomic across concurrent CLI processes, a number is never reused, and nothing renumbers. A ticket
is never deleted; a mistake is dropped or marked a duplicate.

## Repository

A ticket belongs to a repository and records it the way a job does: `repo`, the remote identity
(normalized `origin`, else the directory name), and `repoPath`, the primary checkout. Filing from a
linked worktree records the primary checkout. `orch ticket add` uses the repository containing the
cwd, or `--repo <path>`; outside a repository it refuses rather than guess.

Lists are global. `--repo` narrows them:

- a path (absolute, or containing a separator or a leading dot, such as `.`) selects the tickets
  of that local repository, matched by Git common directory, plus tickets of other clones of its
  remote. This is the rule jobs use (`inRepositoryAt` in `src/ops/repo.ts`), so a remote that was
  added or changed after a ticket was filed does not hide it, and two unrelated repositories with
  the same directory name stay apart;
- a bare name is first a repository's alias, case ignored: every repository orch knows gets one
  by itself, the last segment of its identity (`web`), numbered (`web2`) when an older repository
  has it already, and it never changes (`orch repo list` shows them; decision
  [2026-12-27-repository-aliases](decisions/2026-12-27-repository-aliases.md));
- anything else is an identity in full (`github.com/acme/web`). An unknown bare name exits 3 and
  lists the known aliases.

`orch ticket edit <id> --repo <path>` re-associates a ticket (a moved checkout). Creating a job for
a ticket refreshes a stale identity. When the recorded checkout is missing, the ticket is kept
unchanged and reported as blocked by its repository.

### Pausing a repository

`orch repo pause [<repo>]` (and Pause on the dashboard's Repos tab) pauses a repository;
`orch repo resume [<repo>]` lifts it (decision
[2026-12-09-pause-stops-only-new-work](decisions/2026-12-09-pause-stops-only-new-work.md)). While
it is paused, every `open` ticket of it is blocked with a `repository` reason that starts with
`repository paused`: `orch ticket ready` and the controller leave it alone, and `orch do` and
`orch ticket start` refuse it like any blocked ticket. A ticket filed while the repository is
paused is held the same way, with no extra step, because the block rule reads the flag. Pause stops
only new work: an `in-progress` ticket, its job, a later job for it (a re-land), and a controller's
current ticket run to their outcome. Nothing is stopped, cancelled, or signalled, and a ticketless
job (`orch job create`) or a `/factory <job>` session on an existing job is not held either; use
`orch stop` to stop a controller. An open ticket whose job was cancelled is new work and is held.

The pause is one row per repository identity, the value a ticket carries in `repo`, and it is
matched exactly:

- with no argument (the cwd), or a path (absolute, or with a separator or a leading dot) inside a
  Git repository, the command pauses the identity `orch ticket add` would record there (a linked
  worktree names its primary checkout; a repository without `origin` is its directory name). No
  ticket or job needs to exist;
- a bare name is a repository's alias, case ignored (decision
  [2026-12-27-repository-aliases](decisions/2026-12-27-repository-aliases.md)), and pauses that
  alias's identity;
- anything else must be an identity in full that is already known: the `repo` of a ticket or a
  job, an entry of `mergeRepos` or `baseMergeCiRepos`, or a paused repository. Anything else
  exits 3 and writes nothing, listing the known aliases for an unknown bare name and the known
  identities for an unknown identity.

A ticket still recorded under a stale identity (its remote was added or re-pointed after it was
filed) is not held until its identity is refreshed: `orch ticket edit <id> --repo <path>`. Both
commands may be repeated and take `--json` (`{ repo, paused }`).

## Fields

| field         | values                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------- |
| `status`      | `open`, `in-progress`, `done`, `dropped`, `duplicate`. Blocked is derived, not stored.      |
| `type`        | `bug`, `feature`, `chore`, `question` (a decision to make, never executable)                |
| `area`        | one of the thirteen built-in areas (`orch ticket area list`) or one added with `area add`   |
| `priority`    | `P0` drop everything, `P1` fix now, `P2` next, `P3` someday, `P4` parked, `P5` below parked |
| `effort`      | 24-hour days: `0.05, 0.075, 0.1, 0.15, 0.25, 0.5, 1, 2, 3, 5` (see [Effort](#effort))       |
| `rank`        | a person's explicit place in the order, any number, lowest first; empty is unranked         |
| `classified`  | `auto` or `user`: whether a person gave the area, priority, or effort                       |
| `body`        | the whole Markdown description, stored as text: What, Why, checklists, Screenshot           |
| `duplicateOf` | set exactly while `status` is `duplicate`                                                   |
| `seedBranch`  | with `seedSha`: the pushed seed of an adopted ticket (see [Seed](#seed)); empty otherwise   |
| `revision`    | incremented by every change; pass `--revision <n>` to refuse a concurrent one (exit 4)      |

Defaults for `add`: `feature`, `other`, `P3`, `0.075`, `auto`. Areas are one shared list, not per
repository.

Status changes: `start` (open to in-progress), `done`, `drop`, `duplicate --of <id>` (from open or
in-progress), `reopen` (from anything but open; clears `duplicateOf`). `done`, `drop`, and
`duplicate` are refused while an unfinished job is working on the ticket. `start` is refused while
the ticket has an unfinished dependency or is a question, as creating a job for it is.

## Seed

A ticket can carry a person's code. `orch ticket adopt "<title>" [classification flags] --body-file <file|->`
(behind the `/adopt` skill) hands the changes in the cwd's checkout to orch (decision
[2026-12-08-adopt-seeds-a-ticket](decisions/2026-12-08-adopt-seeds-a-ticket.md)):

- Without `--yes` it prints the files it would commit (`git status --porcelain`, untracked files
  included, ignored ones not), the commits already ahead of the base, and the seed branch name,
  and changes nothing.
- With `--yes` it creates `orch/seed/<YYYYMMDD-HHMMSS>-<slug>` (UTC) at HEAD, commits everything
  not ignored (no commit when the tree is clean and only commits ahead of the base exist), pushes
  the branch to origin, files the ticket, and switches back to the branch the person was on. The
  ticket records `seedBranch` and `seedSha`; nothing else writes them and no command edits them.
- It refuses (exit 1, nothing changed) outside a checkout with an `origin`, on a detached HEAD,
  during a merge, rebase, or cherry-pick, and when there is nothing to seed. The base is the one
  a job for the repository gets: origin's default branch, `origin/<base>` when it exists.
- If the commit, the push, or the filing fails, the checkout stays on the seed branch with the
  work, no ticket is filed, and the message names the commands that retry or undo it. It never forces,
  resets, or switches back over unpushed work.
- If only the switch back fails, the ticket is filed and its seed pushed; the checkout stays on
  the seed branch and the message names the `git switch <branch>` to run once the cause is fixed.

A job created for a seeded ticket starts its branch at `seedSha`: `createWorktree` fetches
`origin <seedBranch>`, checks the commit is on it, and records `from: { ref: origin/<seedBranch>, sha }`
on `worktree.created`. A seed that cannot be fetched, or that does not contain the commit, fails
worktree creation; the job never starts from the base instead. A re-land of a seeded ticket keeps
the re-land rule: it starts at the superseded job's branch, which already descends from the seed.
No stage is skipped: the plan tells spec to write from the ticket body, not the diff, and build
to treat the seed as a draft (merge the base, complete, test, verify); everything after reviews
it as new code. A fast job (`orch do <id> --fast`) does the same in its one build stage, and its
refusal of policy, CI, test-configuration, and dependency changes covers the seed's files too.

When a recorded merge completes the ticket, orch deletes the seed branch on origin
(`git push origin --delete`), once; a failure is recorded on the job as a `seed.kept` event and
never fails the merge. A ticket closed any other way (`done`, `drop`, `duplicate`, a disposition)
keeps its branch.

Once any job of the ticket has a recorded merge (a `pr.merged` event with `ok: true`, verified or
not), the seed's work is in the base: a later job on the ticket (after `orch ticket reopen`, or
while an unticked box keeps it open) starts from the base, whether or not the seed branch still
exists. The rule reads the recorded merge, never whether the branch is missing; with no recorded
merge a missing seed still fails worktree creation (decision
[2026-12-08-merged-seed-starts-from-base](decisions/2026-12-08-merged-seed-starts-from-base.md)).

## Origin

Every ticket records who filed it, once, at creation; no command edits it. `origin` is one of:

- `agent`: filed during a job, by `orch ticket add --from-job <job>` or with `ORCH_JOB` set (the
  flag wins). The factory controller sets `ORCH_JOB` for the Claude session it launches, so an
  agent under it passes nothing. The ticket also records `originJob`, that job's ticket
  (`originTicket`), the job worktree's HEAD then (`originCommit`, empty when the worktree is gone),
  and `originRole` when `--role <name>` (a role from `src/core/roles.ts`) was given. An unknown job
  exits 3 and files nothing. The ticket detail's `originArtifact` is the origin job's registered
  artifact the role writes (`round-N/review-<role>.md`, `round-N/simplify-review.md`,
  `decision.md`, `build.md`, `spec.md`): the first registered at or after the ticket was created,
  else the latest; null without a role or a matching artifact. The ticket page shows the role, the
  job, the origin ticket, and that artifact as links.
- `person`: `orch ticket add` without a job, and every ticket the dashboard files (it ignores any
  origin fields a request sends).
- `orch`: the follow-up `orch ticket split` writes, the `chore` ticket orch files for a
  recurring unreliable test, and the corrective ticket it files for a recurring intervention
  cause (both below).

### Unreliable tests orch files

After every finished `orch verify` run, failed or passed, orch looks at that run's sightings: the
tests a failed run failed on, or the tests this job's earlier failed runs on a passed run's tree
and policy failed on. A test qualifies when the history (`orch verify history`) over the last 7
days classes it `intermittent` and it failed in at least 3 jobs. The rule is `flakyDecision` in
`src/core/flaky-tickets.ts`, applied by `src/ops/flaky-tickets.ts`; decision
[2026-12-03-orch-files-recurring-flaky-tests](decisions/2026-12-03-orch-files-recurring-flaky-tests.md).

- The ticket is titled `Unreliable test: <file> > <name>`, and the repository's tickets are
  matched to it with `findDuplicates`. An open or in-progress match (the lowest id) gets a
  `ticket.note` naming the run, job and log; nothing new is filed. Else the most recently closed
  `done` match decides: a sighting after its close (and, when its merged job recorded a merge
  commit, on a head containing it) files a new ticket that names it and is linked `related`;
  otherwise nothing. Only `dropped` or `duplicate` matches file nothing.
- Priority: P1 when a job that failed on the test was escalated (`job.blocked`) at or after that
  failure, else P2. An open ticket below P1 is raised to P1 on a P1 sighting; never lowered.
- A new ticket is a `chore` in area `tests`, origin `orch`, with `originJob` the run's job,
  `originTicket` that job's ticket, and `originCommit` the run's head. Its body and its
  `ticket.created` event carry the run id; the body lists every failing run of the test in the
  window (run, time, job, log). The agent rules below do not apply. It is a `chore`, not a
  `bug`, because the bug-fix regression gate asks for a test red at the merge base and green at
  HEAD, which an intermittent failure cannot give (decision
  [2026-12-23-flaky-filings-are-chores](decisions/2026-12-23-flaky-filings-are-chores.md)).
- A ticket filed after a `done` match names it: "covered this test and is done; this sighting
  came after its fix", or "covered this test and was closed without a recorded fix", by the
  corrective rule's condition below (`fixRecorded`).
- At most 5 such tickets per repository in the last 24 hours (a split's follow-up, which has no
  `originJob`, does not count). A qualifying test that is not filed (cap, only dropped or
  duplicate matches, not after the fix) leaves a `flaky.not-filed` event on the run's job. A
  filing error leaves `flaky.filing-failed` and never changes the run's result.
- An agent's later `orch ticket add` for the test is refused in favour of the tracked ticket (the
  rule in Duplicates), and `orch factory next` shows its key on the `Flaky` line.

### Corrective tickets orch files

When the factory controller gives a job up (`blocked` or `needs-human`), right after it records
`runner.stopped`, orch looks at the causes of that job's unresolved interventions (the incidents
`orch metrics` attributes). A cause qualifies when it stopped at least 3 controller-run jobs of
the repository in the last 7 days. The rule is `correctiveDecision` in
`src/core/corrective-tickets.ts`, applied by `src/ops/corrective-tickets.ts`; decision
[2026-12-06-orch-files-corrective-tickets](decisions/2026-12-06-orch-files-corrective-tickets.md).

- Classes: `recoverable`, `unnecessary`, and `system-defect` causes qualify; `inherently-human`
  never; `external` only `ci-provider` and `environment`, which orch could detect or route;
  `unknown` only as a question.
- The ticket is titled `Recurring intervention: <cause>`, and the repository's tickets are matched
  to it with `findDuplicates`, a person's ticket of that title included. An open or in-progress
  match (the lowest id) gets a `ticket.note` naming the job and its event; nothing new is filed.
  Else the most recently closed `done` match decides: an occurrence after its close (and, when
  its merged job recorded a merge commit, in a job whose `HEAD` contains it) files a new ticket
  that names it and is linked `related`; otherwise nothing. Only `dropped` or `duplicate` matches
  file nothing. This is the unreliable-test rule's decision (`filingDecision`), not a copy.
- A new ticket is P2, area `core`, origin `orch`, with `originJob` the stopped job and
  `originTicket` that job's ticket. For `ci-not-reported`, `ci-provider`, and `environment` it is
  a `bug` with the template's boxes, ready at once. For every other cause it is a `question` whose
  brief says what was seen and what would decide it. The agent rules below do not apply.
- The body gives the pattern and its count, up to 5 jobs with their event ids, how the
  occurrences were resolved, the impact (jobs, stops handed to a person, hours in `needs-human`),
  the autonomous behaviour wanted as the cause's template states it, and the related tickets.
  It says the occurrence came after the `done` match's fix only when a correction is recorded
  for that ticket: a verified merge of the ticket itself, or of a ticket with a `related` link
  to it (`orch ticket related add <fix> <closed>`). Otherwise it says the ticket was closed
  without a recorded fix. Closing a ticket does not ask for the one that corrects it (decision
  [2026-12-08-closed-corrective-question-is-not-a-fix](decisions/2026-12-08-closed-corrective-question-is-not-a-fix.md)).
- The cap is the one above: at most 5 `orch` tickets with an `originJob` per repository in the
  last 24 hours, counted over both rules.
- Every evaluated cause leaves one `corrective.decision` event on the job (`kind`: `none`, `file`,
  `note`, or `not-filed`; `reason`, `cause`, `class`, `jobs`, `ticket`), and is not evaluated
  again for the same intervention. A filing error leaves `corrective.filing-failed` and never
  changes the controller's result for the ticket.

Tickets filed before the field existed have no origin (`null`, shown as `unknown`), and no filter
matches them. `list` (and `order`, `ready`, `blocked`, `next`) take `--origin person|agent|orch`,
and `/api/tickets?origin=` filters the same way. `show` prints the origin on one line; the job read
model (`GET /api/jobs/<id>`) lists the tickets a job filed as `filedTickets`. Origin is evidence,
not authorization: a person who sets `ORCH_JOB` by hand is recorded as an agent.

### When an agent's ticket may run

`orch` decides an `agent` filing at creation (`agentFiling` and `filingDepth` in
`src/core/tickets.ts`, applied by `addTicket`; decision
[2026-12-01-agent-filed-ticket-eligibility](decisions/2026-12-01-agent-filed-ticket-eligibility.md)).
A person's and orch's tickets are never changed.

- **What was seen** (decision
  [2026-12-14-agent-questions-stand-alone](decisions/2026-12-14-agent-questions-stand-alone.md)):
  an agent's body needs a `## What` that says what was seen, with an example (the word `example`,
  as in "for example, ..."), the change it proposes, and why it is needed. `agentWhat` refuses
  (exit 1, nothing filed) a filing with no `## What`, an empty one, or one without an example,
  naming the missing part and showing the expected shape; a duplicate is refused first. Only the
  example is checked, never its quality or that a change and a reason are stated.

- **Defect or prerequisite** (`bug`, `chore`): ready at once. Its priority is capped at the
  originating ticket's (`originTicket`) and never above P2.
- **Discretionary** (`feature`): filed held, as a `question`; recorded, not run, until a person
  changes its type (`orch ticket edit <id> --type feature`, or the dashboard). Its brief asks its
  `## What`, says why it was held, and recommends that retype (see [Questions](#questions)).
- **Limits**: a job's sixth and later filings (five per job, counted by `originJob`), and a filing
  three agent tickets deep, are held the same way. Depth counts the chain of `originTicket`s
  whose origin is `agent`: a person's ticket is 0, a ticket an agent files from its job is 1,
  one filed from a job on that ticket is 2, and the next is held.
- **Blocker**: a ticket a job's ticket depends on (`orch job wait --on`, or any dependency) sorts
  where that ticket would, also while it is in progress (see Order and readiness). A blocker
  filed as `bug` or `chore` within the limits is ready at once; one filed as `feature` or held
  by a limit waits for a person like any held ticket.

Nothing is refused for these rules. What changed and why is `filing` in the `orch ticket add`
output (text and `--json`) and on the `ticket.created` event; a hold also says to file a ticket
the job must wait on as `bug` or `chore`.

## Duplicates

`orch ticket add` (and `POST /api/tickets`) compares a new ticket with the open and in-progress
tickets of the same repository by three deterministic keys, any one of which is a match
(`findDuplicates` in `src/core/ticket-duplicates.ts`, decision
[2026-12-01-deterministic-ticket-duplicates](decisions/2026-12-01-deterministic-ticket-duplicates.md)):

- the **title**, lower-cased with ticket numbers (`0205`, `#205`, `ticket 205`), run numbers
  (`run 3`, `attempt 2`, `round 2`), job ids, and punctuation removed;
- a **`path:line`** in title or body (`e2e/studio-audio.spec.ts:21`), the same line and one path a
  `/`-boundary suffix of the other;
- a **`file > test name`** (or Playwright's `›`) reference, the same file rule and the same test
  chain after case and spacing are folded.

An **agent**'s matching ticket is refused (exit 1) naming the existing ticket;
`--not-duplicate-of <ids>` files it anyway and links those ids as related. A **person**'s is filed
and the result's `likelyDuplicates` lists the matches.
`node scripts/duplicate-report.ts <snapshot.json>` reports what the keys would have matched over an
exported list of tickets (an array of `orch ticket show <id> --json` `.ticket` objects).

## Effort

`effort` is the expected elapsed wall-clock time from starting the ticket to its merge, in days of
24 hours: `0.05` is 1.2 hours, `0.1` is 2.4 hours, `0.25` is 6 hours. It includes everything the
factory does (worktree, verification runs, CI, reviews, rework), not only the implementation. The
`log-todo` skill holds the estimation rubric; `orch` only checks that the value is on the scale.

A ticket filed without an effort gets `0.075` (1.8 hours, `DEFAULT_EFFORT` in
`src/core/tickets.ts`): about the 70th percentile of measured start-to-merge time. The scale
itself is unchanged, so every stored value stays valid (decision
[2026-12-04-effort-calibration](decisions/2026-12-04-effort-calibration.md)).

An estimate aims at 70% confidence: about 7 of 10 tickets should finish within theirs. To check,
run `orch metrics --since 2026-11-22` and read "Effort against actual"
([metrics.md](metrics.md#effort-against-actual)). It takes one sample per merged ticket job: that
job's `startedAt` to `completedAt` against `effort × 24` hours of its ticket's current effort.
Earlier jobs of the same ticket are not summed in. The cutoff is `--since`, not built in: values
from before 2026-11-22 were nominal working days and are not comparable. Estimates are never
rewritten after the work; a re-estimate is a `ticket.reclassified` event that keeps the old value.

## Dependencies and related tickets

Three separate things:

- `orch ticket dep add <id> <other>`: `<id>` **depends on** `<other>` and cannot be ready until
  `<other>` is `done`. Repositories do not matter. A dependency on itself, on a missing ticket, or
  one that would close a cycle is refused with the cycle spelled out.
- `orch ticket related add <id> <other>`: informational, directed as stated, never affects
  readiness.
- `orch ticket duplicate <id> --of <other>`: `<id>` is closed as a duplicate.

Only `done` satisfies a dependency. A dropped or duplicate dependency keeps blocking, and the
reason says what to do (remove the dependency, or depend on the original).

### A job waiting on another ticket

A job **waits** when it is linked to a ticket, is not finished, is not in `needs-human`, and its
ticket has a dependency that is not `done` (`waitsOn` in `src/core/tickets.ts`, read by
`waitingOn` in `src/storage/tickets.ts`). Nothing else says it: no status, stage, table, or column.
The waiting tickets are `plan.waitingOn` and `waitingOn` on the ticket view (decision
2026-11-28-named-blocker-waits-on-a-ticket).

- `orch job wait <job> --on <ticket> [--on <ticket> ...] --reason <r> --token <t>` is how a
  session names a blocker another ticket tracks (a flaky test, a CI stall) instead of escalating.
  In one transaction, as the job's owner, it adds each missing "the job's ticket depends on
  `<ticket>`" link with its `ticket.dependency-added` (an existing link is kept), appends
  `job.waiting` `{stage, on, reason}`, and sets the job `pending` in its stage, released. It needs
  at least one `--on` and a reason (exit 2), and refuses (writing nothing) a wrong token (4), a
  missing ticket (3), and with exit 1 the job's own ticket, a ticket that is `done`, `dropped`, or
  a duplicate, a dependency cycle (spelled out as `orch ticket dep add` prints it), a job with no
  ticket, and a finished job or one in `needs-human`.
- `orch ticket dep add` on an in-progress ticket parks its job the same way: the rule is the
  dependency, not the command. `orch ticket dep remove` lifts it, and the job continues by the
  normal paths. A dropped or duplicate blocker keeps the job waiting, with the hint above.
- While it waits the factory controller passes the ticket over (code `waiting-on-ticket`, not
  run-ending, no person needed), the queue never resumes it as stranded, the recovery worker skips
  it, and its plan step is `waiting` with no stage command. Once every dependency is `done` the
  controller takes the ticket again (pick `resume`, the same session included) and the job
  continues from the stage it waited at.
- In the next stage that integrates (build, simplify, approve, pr; under `ci` authority build,
  simplify, and the pr pass after approval), when the newest `job.waiting` named only tickets that
  are now `done`, no integration started after it, and the worktree is behind its base, the plan
  puts `orch worktree integrate <job>` before the stage's verify or push, so the blocker's merge is
  in the branch. A conflict is handled as any base integration.

## Order and readiness

`orch ticket order` is the proposed order of the open tickets: dependencies before dependents, then
ranked tickets by rank, then priority, effort (smallest first), area, id. A ticket's effective rank
is the lowest rank among itself and its open or in-progress dependents (transitively), so an
unranked dependency of a ranked ticket comes right before it; its effective priority, which
replaces its own in the order, is likewise the best priority among them. A blocker of an
in-progress ticket therefore sorts where that ticket would. Stored fields are not changed. With no ticket ranked the order is priority first. It is
deterministic. An in-progress dependency no longer holds its dependents back in this order.
`orch ticket order|ready|next`, `GET /api/tickets`, the dashboard, and the controller
(`orch start`, `orch do`) all take this one order from `orderTickets` in `src/core/tickets.ts`.

Priority stays the label of importance; rank is the explicit order a person sets.
`orch ticket edit <id> --rank <n>` sets it (`--rank none` clears it). `orch ticket move <id>`
with `--up`, `--down`, `--top`, `--before <other>`, or `--position <n>` moves an open ticket in the global order by
writing ranks in one transaction: the moved ticket gets a rank between its new neighbours, and
every unranked ticket above it gets one too (a ticket below is ranked only when that is what keeps
its place). `--top` places it right after its own open dependencies. `--position <n>` puts it at
place `n` of the order (1 is first, the numbering `orch ticket order` and the dashboard's Queue
column show) and shifts the tickets in between by one. A move is refused (exit 1, nothing
written) when the ticket or `--before` target is not open, `--up` is on the first, `--down` on
the last, `--position` is outside 1 to the open count or is the ticket's current place, or it would pass one of its dependencies or let a dependent pass it; the
message names the dependency. `--revision` guards the moved ticket. Rank is global, like ids
(decision [2026-11-24-explicit-ticket-rank](decisions/2026-11-24-explicit-ticket-rank.md)).

`orch ticket ready` is that order filtered to tickets that can be executed now. A ticket is ready
when it is `open`, is not a `question`, every dependency is `done`, no unfinished job is linked to
it, its repository is not paused (`orch repo pause`, above), and its repository checkout exists
and answers a Git check within the read's 2 s budget (a
checkout that timed out stays blocked and is asked again after 60 s). `orch ticket blocked` is the
rest of the open tickets, each with `blockedBy`: a list of `{kind, detail}` where `kind` is
`dependency`, `question`, `active-job`, or `repository`. `orch ticket next` is the first ready ticket. Reading never claims anything.
A `question` reason says who the question waits on (`waits on you: <needs>` or
`waits for <event>`), and the text of `orch ticket blocked` ends with the questions in two
groups: those waiting on you, then those waiting on an event.

## Questions

A `question` is a decision, so what a person reads is its **brief** (decision
[2026-12-05-question-tickets-carry-a-brief](decisions/2026-12-05-question-tickets-carry-a-brief.md)):
what it asks, what the person must do or decide, or the event it waits for and who records that
event's evidence, what is known of each box, and the recommended option. It is the latest
`ticket.brief` event of the ticket; there is no column for it. The rules are pure, in
`src/core/question.ts`.

- **Writing it.** `orch ticket brief <id> --asks <text>` with `--needs <text>`, or
  `--waits-for <event> --recorded-by <who>`; `--box "<n>:<met|not-met|person|event>=<evidence>"`
  per unticked box (numbered as `orch ticket split` numbers them); `--recommend <option>`;
  `--type bug|feature|chore` (what the retype option makes it) and `--of <id>` (the ticket the
  duplicate option names). Only an open question takes one (exit 1 otherwise); writing it again
  replaces it, which is how a session records an event's evidence.
  `orch ticket add --type question` takes `--asks`, `--needs`, `--waits-for`, `--recorded-by`,
  `--box`, and `--recommend` and stores the brief with the ticket; on another type they are a
  usage error. `--asks` carries an example ("for example, ..."), so the question makes sense
  without opening the code or the job; without one it is refused (exit 1).
- **orch writes it when it holds a ticket**, in the same transaction: a follow-up filed as a
  question (`split --hold`, the `split:hold` answer, a split of a question), the needs-human
  `question` answer, and an agent's filing held as a question. `needs` is the split's `--note` or
  the escalation's reason. A held agent filing asks its `## What` (on one line, never the title),
  its `needs` is `Build this as a <type>, or drop it?`, and its `why` is the hold's reason,
  shown as `Why you're asked:`. Briefs orch writes are not checked for an example. Box notes of an escalation or of the source
  question are carried by item text (an escalation's `cannot` becomes `person`); the recommended
  option is retyping to the type the ticket had or was asked for, never `question`. A follow-up
  records the ticket it was split from as `originTicket`.
- **Who it waits on.** On an event when the brief names one and no unticked box is `person`;
  otherwise on the person. A question with no brief waits on the person and is flagged:
  `briefMissing: true` with `briefHint`, the command that writes one.
- **Options**, always in this order, one recommended, each an existing ticket operation:

  | Option      | Offered when                                         | Command                                                                |
  | ----------- | ---------------------------------------------------- | ---------------------------------------------------------------------- |
  | `retype`    | always                                               | `orch ticket edit <id> --type <t> --note <answer>`                     |
  | `close-met` | an unticked box is recorded met, or none is unticked | `orch ticket done <id> --tick-met` (plain `done` with no unticked box) |
  | `split-met` | unticked boxes are both met and not                  | `orch ticket split <id> --boxes <not met> --tick-met`                  |
  | `drop`      | always                                               | `orch ticket drop <id>`                                                |
  | `duplicate` | always                                               | `orch ticket duplicate <id> --of <id>`                                 |

  The brief's `--recommend` is the recommended one when it is offered; otherwise `close-met` when
  no unticked box is short of met, else `retype`. Closing is never the recommended one for a
  question with no brief or one that waits on an event, whatever the brief records: `retype` is.
  `--tick-met` ticks only the boxes the brief records as met: `done --tick-met` is refused when
  there is none, `split --tick-met` when there is none or `--boxes` names one. `close-met` leaves
  the other unticked boxes unticked on the closed ticket and moves them nowhere; its label says
  how many ("Tick the met boxes and close, leaving 2 unticked") and its confirm on the ticket
  page names them, from the option's `ticks` and `leaves`. `edit --note` records the answer as a
  note in the same write.

  Every option carries an `outcome`, one line of what taking it leads to (retype names the type
  and the ticket's priority; drop says nothing is built), printed after its label and shown beside
  its button on the ticket page.

- **Where it shows.** `orch ticket show` leads with it (`Asked:`, `Needs:`, `Why you're asked:`,
  `Boxes:`, `Options:`, each option with its outcome, its `#/tickets/<id>?finish=<option>` link,
  and its command) and `--json`
  carries `brief`, `briefMissing`, `waits`, and `questionOptions` on the ticket, as every list
  row does. `orch status` and `GET /api/runner` list every open question of every repository
  (`questions`), read from the ticket store whatever the controllers are doing; the
  end-of-session report lists those of the session's scope; the status mail of a job lists its
  own ticket when a person made it a question, and the questions that name the job or its ticket
  as their origin.

## History

`ticket_events` is an append-only log per ticket, separate from job events:
`ticket.created` (with `filing` when the agent-filing rule held or capped it), `.edited` (title, body, repository), `.reclassified` (type, area, effort,
classified), `.priority-changed`, `.rank-changed`, `.dependency-added` / `-removed`, `.related-added` / `-removed`,
`.started`, `.completed`, `.dropped`, `.reopened`, `.duplicate-marked`, `.job-linked`, `.note`,
`.asset-added`, `.cause-added` (job, corrected ticket, status, basis, category), and
`.cause-status-changed` (job, from, to). Field changes carry `from` and `to`; a body change records only its
size. `orch ticket note <id> <text>` adds a dated note; lifecycle commands take `--note`.

## Tickets and jobs

`jobs.ticketId` is a nullable foreign key: a job works on at most one ticket, a ticket has any
number of jobs over time (a cancelled attempt, a re-land), and jobs without a ticket are unchanged.
`issueRef` still means a GitHub issue and nothing else.

- `orch factory start --ticket <id>` and `orch factory dispatch --ticket <id>` create the job for
  a ticket. In the one transaction that inserts the job, the ticket is checked (open or
  in-progress, not a question, dependencies done, no unfinished job), marked `in-progress`, and
  linked. If anything fails, neither the job nor the claim exists. The ticket's title and body are
  the default title and description. `start` must run inside the ticket's repository (from another repository, or outside any, it is
  refused with the ticket's repository and path); `dispatch`
  defaults to it.
- A partial unique index (`jobs_active_ticket_idx`, on `ticketId` where the job is not completed or
  cancelled) makes a second unfinished job for a ticket impossible, whatever races.
- Cancelling a job returns its ticket to `open` in the same transaction (`ticket.reopened`
  with the job and the cancel reason as its note), when the ticket was `in-progress` (the index
  above makes the cancelled job its only unfinished one); any other ticket is left alone. The controller then gives it a new job,
  so to stop the work for good, `orch ticket drop` it
  (decision 2026-11-24-cancel-returns-ticket-to-open). The one exception is a needs-human
  `duplicate:<ticket>` choice answered in the dashboard: that cancel marks the ticket `duplicate`
  of the named one instead (decision 2026-12-05-duplicate-choice-closes-the-ticket). The others
  are the ticket decisions a person answers on a needs-human job, on the dashboard or with
  `orch job answer <job> <n>`: `close` and `split` / `split:hold` close the ticket as done (the
  boxes the escalation recorded as met ticked; with a split, the other unticked boxes moved to a
  follow-up, held as a question with `split:hold`), `drop` drops it, and `question` returns it to
  `open` as a question. Each writes one ticket event carrying `disposition` and `cancelledJob`
  ([workflow.md](workflow.md), decision
  [2026-12-05-escalation-brief-and-ticket-dispositions](decisions/2026-12-05-escalation-brief-and-ticket-dispositions.md)).
- A re-land (created by `orch job merge` or the dashboard's Fix merge conflicts when the PR
  conflicts) keeps the ticket of the job it replaces.
- A job finishing never closes its ticket: the factory completes before the PR is merged. Four
  things close one: the explicit `orch ticket done`, a verified merge recorded by
  `orch job merge` or the dashboard's Merge, a merge a person made on GitHub that Refresh PR
  (or `orch gh pr status <job> --record`) found on a finished job, and a person's `close`,
  `split`, or `split:hold` answer on a needs-human job (above). The merge closes the ticket in the transaction that
  records it (`ticket.completed` with the job, PR, head, and merge commit) only when the merged
  head is the CI-verified one, the job was not superseded, no other job is working on the ticket,
  and the body has no unchecked task item (`- [ ]`). Otherwise the status is left alone and a
  `ticket.job-merged` event says why, once; a ticket already done, dropped, or duplicate is not
  touched. A merge found by a refresh is marked `source: refresh-pr` on `ticket.completed` and
  `ticket.job-merged`; its `ticket.completed` also carries `prNumber`, `verified`, `verifiedHead`,
  and a note that Refresh PR found the PR merged on GitHub by a person, and it closes the ticket
  even when the merged head is not the verified one (`verified: false`), since a person chose to
  merge it (decision
  [2026-12-04-refresh-pr-records-a-merge](decisions/2026-12-04-refresh-pr-records-a-merge.md)). A ticket is never marked done and reopened: tick what was delivered and run
  `orch job merge <job>` again, or `orch ticket done`
  ([workflow.md](workflow.md#verified-integration-and-reconciliation)).
- A ticket left in progress that way (its newest job finished with a merged PR, boxes still
  unticked, no job working on it) needs a person, and `showTicket` says so in `finish`:
  `{ jobId, prUrl, remaining, knownGaps, steps }`, the unticked boxes in order and the `## Known gaps`
  section of that job's registered `build.md` (null when there is none or it cannot be read).
  There are three ways to finish it, each one revision-checked transaction (decision
  2026-11-27-finish-a-merged-ticket):
  - `orch ticket split <id>` files a follow-up ticket (`splitTicket`): title
    `Follow-up of NNNN: <title>`, a body naming this ticket and its PR followed by the moved
    boxes as `- [ ]` items, `related` to this ticket, in the same repository, area, and
    priority unless `--repo`, `--area`, or `--priority` says otherwise, with this ticket's type,
    or `question` with `--hold` (a question is never picked up by the controller). The moved
    boxes are ticked here as `- [x] <item> (moved to NNNN)` and this ticket closes as done
    (`ticket.completed`, its note naming the PR and the follow-up). `--boxes 1,3` picks boxes by
    number, 1..n in the order the unticked boxes appear in the body; without it every one
    moves. A closed ticket, a job still working on it, no unticked box, or a number that is
    not one refuses the whole thing: no follow-up, nothing changed.
  - `orch ticket done <id> --tick-all` ticks every unticked box and closes, in one write.
  - `orch ticket reopen <id>` is rework: the ticket is open again with its boxes, and
    `orch start` or `orch do <id>` gives it a new job as for any open ticket.

  `finishOptions` in `src/ops/tickets.ts` is the one ordered list of these that every surface
  shows, each way to finish with its `outcome` (`orch ticket show`, which leads with them as
  `Finish:` lines, the ticket page, beside each button, the job detail, the status mail,
  Home's Needs you, and the controller's `ticket-open` next step). A box can be marked as a step
  a person takes after the merge: `- [ ] <item> — post-merge step: <step>` under `decision.md`'s
  `## Ticket checklist` (the approver) or `build.md`'s `## Known gaps` (the full workflow's
  builder; a fast job marks nothing), read by `postMergeItems` into `finish.steps`, one per
  remaining box. When every remaining box is marked, the list asks one question: a
  `Do: <step>, then tick box N and close` line per box, then `Done: tick box N and close`
  (recommended; `orch ticket done <id> --tick-all`), then split and rework. With any unmarked box
  it is the generic three (decision
  [2026-12-05-escalation-brief-and-ticket-dispositions](decisions/2026-12-05-escalation-brief-and-ticket-dispositions.md)).

- The factory's approve stage ticks the boxes: the approver's `decision.md` lists every unchecked
  box under `## Ticket checklist`, item text verbatim, as `- [x] <item> — <evidence>` (delivered)
  or `- [ ] <item> — <reason>` (not delivered), and the factory session ticks the delivered ones
  with `orch ticket edit <id> --body-file -` and copies each reason with `orch ticket note` (best
  effort). `orch job transition <job> complete` in `approve` is refused while an unchecked box is
  neither ticked nor recorded by such a `- [ ]` line, which is the enforced record of the reason
  (`unaccountedItems` in `src/core/tickets.ts`, decision
  [2026-11-21-approval-accounts-for-the-ticket-checklist](decisions/2026-11-21-approval-accounts-for-the-ticket-checklist.md)).
- A box handed to a follow-up ticket is `- [ ] <item> — deferred to <key>[: <why>]` there. The
  session removes the box from the body (or rewrites it as plain text) and runs
  `orch ticket note <id> "<item>: deferred to <key>"`; completing `approve` is refused while the
  box is still unchecked, no note names the follow-up, or the follow-up is missing, this ticket,
  or not open or in progress (`deferredItems`, decision
  [2026-11-22-deferred-box-leaves-the-ticket](decisions/2026-11-22-deferred-box-leaves-the-ticket.md)).
  The original then closes on its verified merge and a follow-up that depends on it becomes ready.
- A box the PR shows does not apply (its condition is false, its branch was not taken) is
  `- [ ] <item> — does not apply: <why>` there, with a non-empty why; only the approver's line
  permits it, never for work left undone. The session removes the box from the body and runs
  `orch ticket note <id> "<item>: does not apply: <why>"`; completing `approve` is refused while the
  box is still unchecked or no note contains `<item>: does not apply` (`inapplicableItems`, decision
  [2026-11-23-inapplicable-box-leaves-the-ticket](decisions/2026-11-23-inapplicable-box-leaves-the-ticket.md)).
  The ticket then closes on its verified merge.
- `orch ticket start <id>` only marks a ticket in progress (work done by hand); it creates no job.
  It is refused (exit 1, nothing written) while the ticket has an unfinished dependency or is a
  question. A ticket in progress by hand that is blocked later (a dependency added or reopened, its
  type edited to `question`) stays in progress and waits until the reason is gone; until then
  `orch do <id>` refuses it and names the reason (decision
  [2026-12-04-ticket-start-refuses-a-blocked-ticket](decisions/2026-12-04-ticket-start-refuses-a-blocked-ticket.md)).

`orch ticket jobs <id>` lists a ticket's jobs; `orch job show <job>` includes `job.ticketId`.

## Acceptance items

A ticket can name evidence a person must accept before its PR merges, in a section of its body:

```markdown
## Acceptance items

- screenshot: Accept the dashboard's empty state in light and dark
- video: The export flow, start to finish
- document README.md: Is this wording right for new users?
- question: Should export be opt-in by default?
- artifact report.pdf: The generated report
```

One line per item, `- <kind>[ <target>]: <instruction>`: the kind is `screenshot`, `video`,
`document`, `question`, or `artifact`; `document` takes the repository-relative path of the file
and `artifact` a file name with an extension, the others take no target; the instruction is one
line of at most 300 characters. These are not task boxes, so they never hold a ticket open after
its merge. `orch ticket add` and `orch ticket edit` (and the HTTP API) parse the section and
refuse, with exit 1 and the line, an unknown kind, a missing or unwanted target, an empty or
multi-line instruction, a `- [ ]` box, anything else in the section, an empty section, and a
second section. A heading inside a code fence is not the section.

A job takes a snapshot of the items when it is created, so editing the ticket afterwards changes
no existing job (propose the item on the job instead: `orch job acceptance propose`), and a ticket
whose stored section does not parse gets no job until it is edited. What the job does with them,
and how a person accepts or rejects them, is in
[workflow.md](workflow.md#acceptance-items). `GET /api/tickets/<id>` carries `acceptance`, the
view of the ticket's unfinished job (else its newest), or null.

## Causes

A cause records that ticket B corrects work delivered by job J (and through it, J's ticket T,
read from `jobs.ticketId` at view time): one `ticket_causes` row per (B, J) with a `status`
(`suspected`, `inferred`, `confirmed`, `rejected`), a `basis` (free text or a rule name, `manual`
by default), an optional category (`stranded-state`, `controller-outcome`, `incomplete-fix`,
`test-reliability`, `presentation`, `security`, `other`), and who recorded it. Rules are in
`core/tickets.ts`; each write goes through B's revision and history.

- `orch ticket cause add <B> <job-or-ticket> [--status] [--category] [--basis]` needs a job whose
  PR merged before B was created (its first successful `pr.merged` evidence, else its completion
  time); a ticket id names that ticket's newest such job. Anything else is refused (exit 1), as is
  a second record for the same pair; an unknown job or ticket exits 3. Status defaults to
  `suspected`.
- `orch ticket cause set <B> <job> --status <s>` changes the status. `rejected` is kept, never
  deleted, so a rejected proposal is not proposed again; there is no remove.
- `orch ticket cause list <id>` gives `corrects`, `correctedBy`, and `proposed`: merged-before jobs
  B's title or body names (job id or PR URL) with no record yet. Nothing records a proposal.
- `orch ticket show` carries `corrects` and `correctedBy`.

**Inferred from blame.** When `mergeJob` first records a verified merge for a job whose ticket
has type `bug`, `inferCauses` (`src/ops/causes.ts`) proposes causes in code. For each line the
fix deleted or modified in a non-test file (any path `classifyPath` in `core/sensitive.ts` does not
label `tests`, the rule that marks a job's test changes sensitive; binary files are skipped), `git blame` at the merge's `baseSha` names a commit. A commit that reached
the base only through a merge commit recorded in a successful `pr.merged` event belongs to that
event's job; a direct commit on the base, or a squash or rebase merge, belongs to none. Jobs are
ranked by line count (ties by job id) and at most three are recorded on the bug ticket with status
`inferred`, basis `blame: <n> lines`, recorded by `orch`. A pair that already has a cause
(`rejected` included) and a job that did not merge before the ticket was created are skipped.
Nothing else is ever written: `confirmed` and `rejected` come from a person, with
`orch ticket cause set` or the dashboard's Confirm and Reject.

Blame is a candidate, not causality: it says who last touched the lines, not who introduced the
defect, and a fix that only adds lines names nobody. The fix's job carries the result as one of two
events: `cause.inferred` (`candidates` with `job`, `lines`, `recorded`, and a `reason` for one
not recorded; a top-level `reason` when there are none) or `cause.inference-failed` (`error`:
a missing `baseSha`, objects this checkout does not hold, a Git failure). The inference runs once,
reads only local objects in the job's checkout, never fetches or retries, and can never change the
merge's outcome, its evidence, or the ticket's completion. There is no back-fill.

A cause is evidence: nothing orders, gates, merges, or starts work from it. The Agents section's
escapes and `orch metrics`' corrective tickets per 100 merged jobs count `confirmed` and `inferred`
causes separately, show `suspected` without counting it, and ignore `rejected` (decisions
[2026-11-30-recorded-ticket-causes](decisions/2026-11-30-recorded-ticket-causes.md),
[2026-11-30-escapes-from-cause-statuses](decisions/2026-11-30-escapes-from-cause-statuses.md);
[metrics.md](metrics.md#corrective-tickets)).

## CLI

`orch ticket --help` is the reference. All commands take `--json`; lists print
`{ "total": n, "tickets": [...] }` (rows without the body), `show` prints
`{ originLine, ticket, dependents, jobs, assets, assetDir, here }` (`originLine`: the origin in
words; `here`: the cwd is inside the ticket's
repository), and a mutation prints the ticket. Exit codes are
the usual ones: 1 validation or a refused status change, 2 usage, 3 no such ticket, 4 stale
revision.

```sh
orch ticket add "Fix verification race" --priority P1 --area core --body-file ticket.md
orch ticket add "Flaky verify test" --from-job job-1a2b3c4d --role builder --body-file what.md  # an agent's ticket: ## What with an example
orch ticket adopt "Finish the CSV export" --body-file ticket.md          # dry run; --yes seeds and files it
orch ticket list --repo . --status open        # also: order, ready, blocked, next
orch ticket show 85 --json
orch ticket edit 85 --effort 2 --body-file -    # Markdown body from stdin
orch ticket dep add 85 62
orch ticket move 85 --top                       # also --up, --down, --before <id>, --position <n>; edit --rank <n|none>
orch ticket done 85 --note "merged https://github.com/o/r/pull/7"
orch ticket split 85 --boxes 1,3 --hold         # move boxes to a follow-up question, close 85
orch ticket done 85 --tick-all                  # the boxes are done: tick them and close
orch ticket brief 90 --asks "Ship the beta? For example, on Friday" --needs "say yes or no" --box "1:met=p95 is 80 ms"
orch ticket edit 90 --type chore --note "yes"   # answer a question: the queue runs it
orch ticket done 90 --tick-met                  # tick the boxes its brief records as met, close
```

## HTTP API

`orch ui` serves the same operations (the handlers call the functions the CLI calls, in
`src/ops/tickets.ts`) under the dashboard's guards: loopback only, Host check, and for writes a
same-origin `Origin`, `Content-Type: application/json`, and the CSRF token from `/api/session`.

| request                          | does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/tickets`               | list; query `view=all\|order\|ready\|blocked`, `repo`, `status`, `priority`, `area`, `type`, `limit`, `offset`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /api/tickets`              | create: `{title, repo, type?, area?, priority?, effort?, classified?, body?, dependsOn?, related?}`; `repo` is a path inside the repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/tickets/<id>`          | the ticket, dependents, jobs, asset names, `finish` (what is left of a merged ticket, or null), `outcome` (how a closed ticket ended, or null), `corrects`, and `correctedBy`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/tickets/<id>/history`  | its history                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/tickets/<id>/flow`     | the factory map of its newest job: `{jobId, steps, at, authority, graph}` (`graph` is the fixed steps and edges of the job's authority and mode, with each step's passes and each edge's `count` and `last`); `?at=<eventId>` draws it at that event (400 for anything but an event id); `jobId: null` and the empty map without a job                                                                                                                                                                                                                                                                                     |
| `POST /api/tickets/<id>/actions` | `{action, revision?, ...}`: `edit` (fields, `rank`, `note?`), `brief` (`asks`, `needs` or `waitsFor` with `recordedBy`, `box?`, `recommend?`, `type?`, `of?`), `move` (one of `up`, `down`, `top`: `true`, or `before: <id>`), `note` (`text`), `start`, `done` (`tickAll?` or `tickMet?`), `drop`, `reopen` (`note?`), `split` (`boxes?`, `hold?`, `tickMet?`, `area?`, `priority?`, `repo?`, `note?`; answers the ticket plus `followUp`), `duplicate` (`of`), `dep-add`, `dep-remove`, `related-add`, `related-remove` (`target`), `cause-add` (`job`, `status?`, `basis?`, `category?`), `cause-set` (`job`, `status`) |
| `GET /api/tickets/areas`         | list areas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Errors use the dashboard's mapping: 404 no such ticket, 422 invalid input, 409 a refused status
change or a stale `revision`. Creating a job for a ticket and attaching assets are CLI only.

Two read-only additions serve the dashboard's Tickets section: `GET /api/runner` returns what
`orch status` prints (no route starts or resumes the controller; the Repos tab's Stop next and
Stop file a stop request through `POST /api/controllers/stop`), and each
row of `GET /api/jobs` carries its `ticketId`, so a ticket's job is found without a request per
ticket. `GET /api/jobs/<id>` carries the same `finish` as its ticket when that job is the merged
one it names.

## Assets and privacy

Tickets, their history, and their assets live in the per-user data directory (`ORCH_HOME`, else
the platform default): the database, and `tickets/<NNNN>/assets/` for files.
`orch ticket asset add <id> <file>` copies a file there. Nothing is written into a repository, and
the HTTP API serves asset names only, never file contents or arbitrary paths. Global queries are
intentional: this is one person's machine.

## Skills

`orch install` links `log-todo` and `adopt` into `~/.claude/skills` next to `factory`, so
`/log-todo` and `/adopt` work in every repository; in this checkout they are also project skills.

`.claude/skills/adopt` hands the checkout's changes to orch as a seeded ticket ([Seed](#seed)):
it writes the body, classifies like `log-todo`, runs `orch ticket adopt` without `--yes`, shows
the file list, flags anything that looks like a secret, and asks before rerunning with `--yes`.

`.claude/skills/log-todo` files and maintains tickets through `orch ticket --json`: it decides the
split and the classification, and acts on `orch ticket add`'s duplicate answer; `orch` allocates ids and enforces every rule.

`orch do <ticket>` runs a ticket autonomously: it creates or continues the ticket's job, runs
`/factory <job>` headless, reads CI, and merges. To run one by hand, continue its job with
`/factory <job>` in an interactive session, then merge with `orch do <ticket>` or
`orch job merge <job>`. A ticket whose work is already on the job's base branch is closed by a person:
`orch factory cancel` on the job, then `orch ticket done <id> --note ...`
(decision 2026-11-23-manual-and-autonomous-ticket-runs).

## What was taken from Beads

[Beads](https://github.com/steveyegge/beads) (read at commit `7862410`) informed the model; none
of it is a dependency. [overview.md](overview.md#compared-with-beads) compares the two: what is the
same, what differs, and why. The functions that were read are listed in
`docs/decisions/2026-11-20-global-ticket-queue.md`.
