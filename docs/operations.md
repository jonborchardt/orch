# Operating orch

How to run the factory day to day, what each command actually does, and how to recover when
something stops. [overview.md](overview.md) explains the architecture, [workflow.md](workflow.md)
the rules every job follows, [tickets.md](tickets.md) the queue, and [dashboard.md](dashboard.md)
the UI. `orch <command> --help` is the reference for every option.

## A walkthrough

### 1. Create tickets

A ticket is something to do in one repository; the queue is global. File one from inside the
repository it belongs to (or pass `--repo <path>`):

```sh
cd ~/code/my-app
orch ticket add "Export reports as CSV" --type feature --area web --priority P2 --effort 0.1 --body-file csv.md
orch ticket add "Fix verification race" --type bug --priority P1 --area core
```

The id comes from one global sequence (`0085`; `85` and `#85` name the same ticket). The body is
Markdown; a `- [ ]` checklist in it matters later, because a ticket with an unchecked item is not
closed by a merge (see [workflow.md](workflow.md#verified-integration-and-reconciliation)). The
dashboard's **New ticket** form does the same, for a repository that already has a ticket or a
job. The `/log-todo` skill files tickets through the same commands.

### 2. Prioritise and set dependencies

```sh
orch ticket edit 85 --priority P1
orch ticket dep add 85 62          # 0085 waits until 0062 is done
orch ticket related add 85 70      # informational only
orch ticket order                  # proposed order of the open tickets
orch ticket ready                  # what can be executed now, in that order
orch ticket blocked                # what cannot, each with its reasons
```

Readiness is more than priority. A ticket is ready when it is `open`, is not a `question`, every
dependency is `done`, no unfinished job is linked to it, and its repository checkout exists. The
order is dependencies first, then ranked tickets by rank, then priority, effort (smallest first),
area, and id. The controller takes the first ready ticket, so moving a ticket
(`orch ticket move <id> --top`), changing a priority, or adding a dependency changes what runs
next. Rules: [tickets.md](tickets.md#order-and-readiness).

### 3. Configure the repository

Two things must be true before the controller starts a ticket's job:

```sh
cd ~/code/my-app
orch init --from-package-json      # package.json scripts via npm, pnpm, or yarn (by lockfile); plain `orch init` prints a proposal for Cargo, Go, Python too
git add factory.json && git commit -m "Add factory verification policy" && git push
orch init --check                  # READY, or exactly what is missing
orch factory config merge enable --repo ~/code/my-app
orch factory config merge status --repo ~/code/my-app
```

`factory.json` on the base branch is the verification policy `orch verify` runs; without it no job
can pass its gates ([workflow.md](workflow.md#verification-evidence)). The merge opt-in
(`mergeRepos` in your own `<config>/factory.json`, never in a repository) lets `orch` merge that
repository's verified PRs without a click; it does not decide whether the controller works the
repository. Without it, `orch start` and `orch do` run a ticket to a ready PR with CI passing and
stop at `needs-human` / `not-authorized` for your Merge on the dashboard (decision
2026-12-02-merge-permission-does-not-gate-dispatch).

A second opt-in, also off by default and also in your own `<config>/factory.json`
(`baseMergeCiRepos`), is for a repository whose policy has `authority: "ci"` and whose base branch
has required checks on GitHub:

```sh
orch factory config base-merge-ci enable --repo ~/code/my-app    # exit 1, naming the fact, unless both hold
orch factory config base-merge-ci status --repo ~/code/my-app
orch factory config base-merge-ci disable --repo ~/code/my-app   # always allowed
```

With it on, a job whose base moved only by orch's own verified merges, merged in cleanly, with no
file in common with the job's own changes, is pushed without running `orch verify` again: the run
for the head before the merge stands and CI on the merged head is the proof. Every condition is
checked again at each push, so anything else (a commit orch did not merge, a shared file, an edit
inside the merge, a conflict, a changed `factory.json`) still runs the local checks first. It
saves most with more than one ticket in flight ([CI overlap](#running-up-to-four-tickets-at-once-ci-overlap)).
Leave it off when the local policy has a check CI does not run: that check would not run on the
merged head. `orch metrics` counts the skipped runs, and the PR's merge receipt names the run and
the CI pass that stand in for one
([workflow.md](workflow.md#verification-evidence), decision
[2026-12-10-ci-proves-clean-disjoint-base-merge](decisions/2026-12-10-ci-proves-clean-disjoint-base-merge.md)).

`orch init --check` also prints `allowed`, the tools a factory session in that repository may
run, and `uncovered`, any check executable outside that list (a pnpm repository under the
defaults lists `pnpm`). Its advice names the setting that closes the gap, for example
`{"repoAllowedTools": {"github.com/acme/web": ["Bash(pnpm *)"]}}` in your own
`<config>/factory.json`; until then the grade is at most B
([workflow.md](workflow.md#claude-code-configuration)).

### 4. `orch start`: work the whole queue

```sh
orch start
```

The controller takes the controller lock of its scope (one per repository, or the whole queue's,
which runs alone; a second start that overlaps a live one is refused, see
[workflow.md](workflow.md#two-repositories-at-once)), writes its intent to its slot's
`runner.json` (`<data>/` for the whole queue, `<data>/runners/<key>/` for a repository), and
loops:

1. First take again a ticket passed over in this session whose condition changed (see
   [Taking a passed-over ticket again](#taking-a-passed-over-ticket-again)). Else look for a stranded
   in-progress ticket: its active job is `pending` or `running`, not in
   `needs-human` or `completed`, and unowned or with an expired lease (for example one sent back
   with `orch factory resume <job> --to build --release`), and the ticket was not passed over in
   this session; or, with no unfinished job, its last job is completed on an unmerged PR with
   every acceptance item accepted (decision 2026-12-07-queue-takes-accepted-unmerged-tickets).
   Take the first in queue order and continue its job the way `orch do` does. Only when there is
   none, read the ready queue (`orch ticket ready` across every repository) (decision
   2026-11-24-queue-resumes-stranded-tickets).
2. For the first remaining ticket, find its job: continue the unfinished one, create one
   (`orch factory dispatch --ticket`, which claims the ticket in the job's insert transaction), or,
   for an in-progress ticket whose last job completed, go straight to the merge.
3. In an agent stage (`spec` to `pr`), launch `claude -p "/factory <job>"` in the job's worktree as
   session `orch-runner`, and wait for the process to exit. Only the process ending ends the
   wait. Then read the job row: the row, not the exit code, is the outcome. Meanwhile each step
   it reports is a short `claude:` line on the controller's stderr (its `stream-json` output),
   its own stderr passes through, and the Session tab shows its transcript: the session id is
   attached to the job before it starts (decision 2026-11-23-live-claude-output).
4. In `ci` with a PR, read GitHub itself (the operation behind `orch gh ci`), sleeping the
   returned `waitSeconds` between reads. A verdict that sends the job back to `build` starts a
   new Claude session.
5. When the job is `completed`, merge through `mergeJob`, the same operation as `orch job merge`.
   A conflict creates one re-land job, which runs the same way. Its branch starts at the old
   job's branch head, and its builder merges the base and resolves the conflicts.
6. A ticket whose merge was verified and whose lifecycle says `done` is finished; take the next.

A ticket whose job waits for a person is released and passed over until a person decides it on
the dashboard: the running queue then takes it again before the next ready ticket (decision
2026-11-24-default-needs-human-choices). Every passed-over ticket is reconsidered the same way
when its own condition changes ([Taking a passed-over ticket again](#taking-a-passed-over-ticket-again)). The queue takes the next ready
ticket, and the end-of-session summary lists the passed-over ticket
with its next step. So is a completed job whose merge only a person can unblock (`personMergeStep`
in `src/core/workflow.ts`): `workflow-changed` and `human-review-required` (next step: Merge on
the dashboard), `not-authorized`, `head-changed`, `pr-closed`, `pr-draft`, `second-conflict`, and `base-moving`
(decision 2026-11-23-queue-passes-over-person-merge-blocks). So is every other ticket that ends `blocked`
or `refused` for a reason of its own, such as a merge that left a checklist box open
(`ticket-open`; next step: one dashboard link per way to finish it, `#/tickets/<id>?finish=split`,
`close`, or `rework`, each with its `orch ticket` command), an
unverified merge, or a job that made no progress. The run ends when no ready ticket is left
(after [waiting](#waiting-before-the-queue-ends) for passed-over tickets that clear by themselves),
when `orch stop next` was requested, or at the first ticket whose outcome would hit every ticket:
Claude's usage or rate limit is still reached after the controller's wait (`usage-limit`), or the
Claude API is still unreachable after it (`api-unreachable`), or Claude is signed out, its
credential revoked or expired (`claude-signed-out`, at once and never counted toward
`no-progress`: no wait clears it, so the summary says to sign in with `claude /login` and then
`orch resume`; decision 2026-12-07-signed-out-claude-ends-the-run). Five more codes end the run only
when they are not one ticket's or one repository's matter (decision
2026-11-30-narrowed-run-ending-outcomes): `claude-failed` (claude cannot start) the second time in a
row on different tickets; `github-refused` at merge only when the failure is transient and the
backoff is spent; `github-unreadable` and `checkout-timeout` only in a run over one repository,
while `orch start` over every repository suspends that repository's tickets for the session and
goes on; `merge-no-answer` never. Before a limit or an outage ends the run, the
controller waits inside its own command and relaunches the same job: until a parsed reset (epoch or
worded, decision 2026-12-07-worded-limit-resets) plus a minute when it is at most 12 hours away,
a probe every 30 minutes when no reset was parsed, and 1, 2, 4, 8, then every 15 minutes for a rate limit or an unreachable API; at most 12 hours of
waiting in a row, and a reset further away stops at once (`LIMIT_WAITS`, decision
2026-11-26-controller-waits-for-limits). `orch status` says what it waits for and until when;
`orch stop`, `orch stop next`, and Ctrl+C end the wait. A `usage-limit` or `api-unreachable` stop
leaves the session unfinished with its ticket in flight: the summary names the limit and its reset
time when Claude printed one, and `orch resume` continues the same ticket and job (decision
2026-11-24-usage-limit-ends-run-resumably). A limit on `fable`, which has an allowance of its
own, does not end the run while every role of the job drawn `fable` has another model in its
pool: the controller records `models.fallback` on the job and launches again on that model
(decision 2026-11-26-per-model-limit-falls-back). The same holds when `orch` was rebuilt since the
controller started (`orch-rebuilt`), the database records a migration the controller's build
does not ship (`database-newer`: a newer orch migrated it, so every `orch` command a session runs
is refused; upgrade the installed orch, then `orch resume`; decision
[2026-12-12-newer-database-ends-the-run](decisions/2026-12-12-newer-database-ends-the-run.md)),
or `factory.json` fails validation (`bad-config`), all
checked before each ticket and each Claude launch; a stop before a ticket leaves none in flight,
and `orch resume` then takes a stranded in-progress ticket first (decision
2026-11-25-environment-stops-are-resumable). On `orch-rebuilt` the controller then hands the
session to the new build itself: it runs the installed `orch resume` for the same slot in the
same terminal, waits for it, and exits with its code; a handoff refused at once (non-zero within
10 s) is reported and leaves the session for your `orch resume` (decision
2026-11-26-rebuilt-controller-hands-off). A handoff that reaches the new build and drives is
recorded on the stopped job as `runner.handoff`, and that stop is then not counted as an
intervention (decision 2026-12-08-handed-off-rebuild-stops-are-not-interventions).
The codes that always end the run are `RUN_ENDING_CODES` in `src/core/workflow.ts`, the
conditional ones `REPO_ENDING_CODES` and `TICKET_ENDING_CODES` beside it, and `endsRun` there is
the one rule; a code in none of the lists continues the queue (decision
2026-11-30-narrowed-run-ending-outcomes). It exits 0 unless a ticket
ended blocked, refused, or waiting for a person, or the run stopped on a rebuild or a bad
`factory.json` (`interrupted` in the JSON).

The end-of-session summary (also `--json`, as `merged`) is the report to read after an
unattended run, in four parts: **Merged**, each done ticket with its job, merged head, merge
commit, and its PR as the receipt (the PR body carries the merge receipt); **Needs you**, each
ticket that ended `needs-human`, `blocked`, or `refused`, with its reason and `next:` command (a
job still waiting in needs-human leads with what is needed and one line per choice with its
`?choose=<n>` dashboard link, as the stop line, `orch status`, and the status mail do; `waiting`
in the JSON);
**Passed over**, each skipped ticket and other unfinished result, with why (and, when a run over
every repository suspended one, **Suspended repositories** with the code and reason; `suspended`
in the JSON; and, under CI overlap, **Taken out of order** with each ready ticket taken ahead of
earlier ones that share an area with a ticket in flight; `outOfOrder` in the JSON); and the cost of each
merged ticket's result job only (after a re-land, the re-land job): the summed `runner.session`
seconds and recorded token counts, or "not recorded". Nothing estimates it, and nothing decides
from it.

### 5. `orch start repo`: one repository

```sh
cd ~/code/my-app && orch start repo
```

The same loop, restricted to the tickets of the repository containing the current directory.

#### Running up to four tickets at once (CI overlap)

**What it is.** A repository's controller builds another ticket while an earlier one's job waits
for its CI verdict. With `maxJobsInFlight` 2 to 4 it holds up to that many tickets in flight.
There is still one Claude child at a time unless `maxChildren` allows up to that many ([below](#several-claude-sessions-on-one-repository-maxchildren)). The admission rule and the rest of the design are in [ci-overlap.md](ci-overlap.md)
(decision [2026-12-03-ci-overlap-mode](decisions/2026-12-03-ci-overlap-mode.md)).

**It is off by default, and the measurement so far does not recommend turning it on**
([report](ci-overlap-report.md), decision
[2026-12-05-ci-overlap-stays-opt-in](decisions/2026-12-05-ci-overlap-stays-opt-in.md)). It stays
available as an opt-in trade:

Why you would:

- More delivered tickets per active hour when CI waits dominate a repository's day: 0.74 at
  setting 2 (25 deliveries in 33.66 h) against 0.50 at setting 1 (27 in 53.82 h).
- Your runs at 2 add the setting-2 data the decision's reopen conditions ask for.

Why you would not (setting 1 to setting 2, the report's comparable window):

- Corrective tickets (a later fix inferred to a merged job): 0 of 27 merged jobs to 3 of 25.
- Unattended completion fell: 25 of 27 finished jobs to 22 of 26.
- Jobs with a blocking review finding: 4 of 27 to 7 of 25.
- The base moves under a job more often: 4 base reopens (kind `expected`) against none, 4 of
  the 9 deliveries another job merged under repeated a stage, and repeat visits per finished job
  rose from 2.00 to 2.23. The count of base integrations did not rise (25 against 26).
- The result is provisional: about 25 jobs per view, a few events each, with different ticket
  mixes, builds, and models.

**A second Claude child is a separate setting.** On 2026-12-10 the person decided that tickets
of one repository building at the same time, each with its own Claude child, is a goal (decision
[2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md)).
It is built as `maxChildren`, [below](#several-claude-sessions-on-one-repository-maxchildren);
`maxJobsInFlight` above 1 without it is still CI overlap with one child, as this section describes.

**Turning it on and off.** The setting lives in your own `<config>/factory.json`, the file whose
path `orch factory config` prints, keyed by repository identity. It is never read from a
repository's `factory.json`, and no command sets it. To turn it on for one repository:

```json
{ "maxJobsInFlight": { "github.com/acme/my-app": 2 } }
```

To turn it off, remove the entry or set it to 1. Absent means 1; 3 and 4 are accepted too
([below](#several-claude-sessions-on-one-repository-maxchildren)), and any other value makes the
file invalid. Only `orch start --repo` / `orch start repo` for that repository honours it: a
whole-queue `orch start` and `orch do` keep one ticket in flight and say so. It takes effect at
the next controller start or resume. Lowering it stops further admission; it does not end a
ticket already in flight.

**Reading it back.** `orch factory config` lists the identities set under `maxJobsInFlight`; an
identity not listed is 1. `orch status` prints an `in flight` line for a controller running at
the setting (`in flight   <n> of 2 (CI overlap, opt-in)`) and for one that ignores it.
`orch metrics --max-in-flight 1|2` compares the two.

**The first use on a repository is a watched run**, the go or no-go test in
[ci-overlap.md](ci-overlap.md#go-or-no-go): a person present until a ticket was delivered while
another was in flight, with `orch stop`, `orch stop next`, and `orch resume` used once each with
two jobs in flight. If two children were ever alive at once, a merge is unverified, an entry was
lost, or a job needed a repair by hand, turn it off and file a bug.

#### Several Claude sessions on one repository (maxChildren)

**What it is.** A repository's controller builds up to four tickets at the same time, each with
its own Claude child, and still merges one at a time through the same merge operation. The
design is [parallel-children.md](parallel-children.md) (decisions
[2026-12-12-n-children-on-one-repository](decisions/2026-12-12-n-children-on-one-repository.md)
and
[2026-12-12-n-children-reachable-opt-in](decisions/2026-12-12-n-children-reachable-opt-in.md)).

**It is off by default and not evaluated yet.** Whether it delivers more than the same number
of children over separate repositories is ticket 0486's question; until then it is an opt-in
whose cost is known only as an estimate: every merge moves the base under the other jobs in
flight, each of which then integrates the base and is verified again, and verification stays
one run at a time for the whole machine.

**Turning it on and off.** Two values per repository, both in your own `<config>/factory.json`,
keyed by repository identity, never read from a repository's `factory.json`, and set by no
command:

```json
{
  "maxJobsInFlight": { "github.com/acme/my-app": 2 },
  "maxChildren": { "github.com/acme/my-app": 2 }
}
```

- `maxJobsInFlight` (1 to 4, absent is 1): how many tickets of the repository may be in flight.
- `maxChildren` (1 to 4, absent is 1): how many of them may have a Claude child at once. It may
  not exceed the repository's `maxJobsInFlight`; that, like any other value, makes the file
  invalid, and a controller stops on it (`bad-config`).

`maxJobsInFlight` 2 alone is CI overlap as above. `maxChildren` below `maxJobsInFlight` lets a
further ticket start while the others wait for CI. To turn it off, remove the `maxChildren`
entry or set it to 1. Only `orch start --repo` / `orch start repo` for that repository honours
either value, read when the controller starts or resumes: a whole-queue `orch start` and
`orch do` keep one ticket in flight and one child, and say so. Lowering a value stops further
admission and gives no new child above it; it ends no ticket in flight and no running child.

**What is admitted.** A further ticket is taken only while fewer than `maxJobsInFlight` are in
flight, every ticket in flight either has a live child or waits for its CI verdict, a child slot
is free, no limit, outage, or checkout wait is under way, no stop was requested, and no job in
flight was reopened by one of orch's own merges. A ticket that depends on one in flight is not
ready and is never taken. Among the ready tickets, one in another area, not `related` to a
ticket in flight, and whose text names no file a job in flight has changed goes first.

**Reading it back.** `orch factory config` lists both settings. `orch status` prints
`in flight   <n> of <L>, children <m> of <C> (opt-in)` for a repository's controller with
`maxJobsInFlight` above 2 or `maxChildren` above 1, and lists every ticket in flight with its
own child. `orch metrics` groups its by-company values by the number of live children, and
`--max-in-flight` accepts 1 to 4.

**The first use on a repository is a watched run** at 2 and 2, the go or no-go test in
[parallel-children.md](parallel-children.md#go-or-no-go): a person present until a ticket was
delivered while another ticket's child ran, with `orch stop`, `orch stop next`, and
`orch resume` used once each with two children alive. A repository goes to 3 or 4 only after a
watched run at 2. If more children were ever alive than the limit, or two on one job, a merge
is unverified, a child outlived its controller's stop, an entry was lost, or a job needed a
repair by hand: set `maxChildren` back to 1 and file a bug.

### 6. `orch do <ticket-id>`: one ticket

```sh
orch do 85
```

Runs that one ticket to its outcome and exits, whatever the outcome: start its job, continue the
unfinished one, or merge the completed one. Without the merge opt-in it runs the job to a ready
PR with CI passing and ends `needs-human` / `not-authorized` (exit 1), its step a link to the
job's Merge on the dashboard. A merge made directly on GitHub is recorded by `orch do 85` (or
`orch job merge`, or the dashboard's Merge), which closes the ticket; until then the ticket stays
`in-progress` and its dependents wait. A dashboard Merge on a base that moved reopens the job;
`orch do 85` runs it to a ready PR again. Cancelling a job reopens its ticket, so `orch do 85`
then gives it a new job; `orch ticket drop 85` stops it for good.

### 7. `orch status`: what is happening

```sh
orch status
orch status --json
```

Prints the controller state (`running`, `interrupted`, or `idle`), its mode and scope, the ticket
and job in flight with stage, status, and repository, what it waits on (`agent`, `ci`, `merge`, or
`human`), the Claude child's PID and whether it is still alive, a `wait` line while the
controller waits (a limit, a slow checkout, or the empty queue: what for, and until when), any
pending stop request, one
sentence saying what happens next, and how the last finished session ended (its reason and the
done-of-attempted count). A session whose record holds two tickets in flight (CI overlap, above;
`docs/ci-overlap.md`) prints the ticket, job, and waiting lines once per
ticket, in the order they were taken, and `--json` lists them in `inFlight`. Everything except the controller's own record is read from the job
row. The dashboard's Tickets section shows the same, read-only, from `GET /api/runner`.

### 8. `orch stop next`: finish this ticket, then exit

```sh
orch stop next
```

Leaves a request (`<data>/runner.stop-next`) that the controller reads at the ticket boundary: the
current ticket runs to its outcome, re-land included, and no further ticket is started (with CI
overlap, both tickets in flight run to their outcome and nothing more is admitted). Against
an interrupted session it is kept, so `orch resume` finishes the ticket in flight and exits.

### 9. `orch stop`: stop now

```sh
orch stop          # or Ctrl+C in the controller's terminal
```

Leaves `<data>/runner.stop-now`. The controller terminates the Claude process it started, records
a `runner.session` event with outcome `stopped`, releases the job in the state it was in, and
exits, keeping the session for `orch resume`. Nothing is cancelled; the job keeps its stage,
artifacts, and worktree. With no controller alive, `orch stop` discards an interrupted session
instead (refused while that session's Claude child may still be running). No `runner.stopped`
event is written for a stop you asked for.

### 10. `orch resume`: continue an interrupted session

```sh
orch resume
orch resume --force   # only when the recorded child PID now belongs to another program
```

Continues the session `runner.json` describes, with the same scope, ticket, job, and stop
request. It re-runs the ticket from durable state: the ticket's jobs are read again, so the same
unfinished job continues from its stage, a completed job goes to the merge, and a merge GitHub
already made is recorded rather than repeated. Then the queue goes on as configured.
`orch start` and `orch do` refuse while an interrupted session exists; resume it or discard it
with `orch stop` first.

### A typical session

```sh
orch ticket ready                         # 0085 and 0091 are ready
orch start                                # takes 0085
orch status                               # in another terminal: 0085, job at review, waiting for agent
orch stop next                            # finish 0085, then exit
# ... 0085 merges and closes; the controller exits 0
orch start                                # later: takes 0091, whose job escalates, then the rest
# the summary lists: 0091 needs-human: <what is needed>, a ?choose= link per choice, then the reason
orch job events <job-id> --limit 20       # runner.stopped says why and what to run next
orch ui                                   # open a choice's link (or the job page) and confirm it
orch do 91                                # continues the same job
orch start                                # back to the queue
```

## Running a job without the controller

The controller is one way to drive jobs. A job can also be run from a Claude Code session, and
many jobs can run at once that way.

**From a session.** In a Claude Code session opened in the repository:

```
/factory Add a feature to export reports as CSV      start a job for this repository
/factory job-1a2b3c4d                                continue or adopt a job
/factory status job-1a2b3c4d                         report without changing anything
```

The session claims the job (a 30-minute lease, renewed by every command it runs), creates a
worktree under the runtime data directory on branch `factory/<id>-<slug>`, and loops on
`orch factory next <id> --json`, which returns the plan: the step, the agents to launch with their
models, the artifact each must write, the worktree state, and the exact `orch` commands to run.
Every state change is a CLI call `orch` validates. The same loop works from a shell without Claude
(`orch factory start`, `next`, `resume`; see `orch factory --help`). Every job needs its request:
`--description`, or `--issue` so the description is fetched from the issue; a job with a missing or
blank description is refused (exit 2) and nothing is created. `orch factory start --ticket 85`
creates the job for a ticket and marks the ticket in progress in the same transaction.

Run a single job in the interactive session: it shows progress and you can type to it. A headless
`claude -p` session cannot be messaged; for unattended work use the controller (`orch start`, `orch do <ticket>`), one ticket at a time
(more for a repository opted in with `maxJobsInFlight` and `maxChildren`).
Either way, `orch factory next` shows the session outside events on its next call (base moved, PR
merged, cancelled) and any message left with `orch job notice post <id> --message "<text>"`, until
the session acknowledges it ([workflow.md](workflow.md#session-notices)).

**Several jobs.** The skill no longer launches sessions for other jobs (decision
[2026-11-25-retire-dispatch-launch](decisions/2026-11-25-retire-dispatch-launch.md)). File each
request as a ticket and run `orch start` or `orch do <ticket>`, or run `/factory <job>` in one
interactive session per job. `orch factory dispatch` still creates a job without claiming it
(no worktree, no session); repeating it for the same repository and issue returns the existing
job. `orch factory list` shows one row per job with its stage, status, whether a human is needed
(ACTION), PR, and title; `--json` adds the owner, the attached session, and the resume command for
jobs no live session holds. Archiving a VS Code session whose worktree a job adopted removes that
worktree, which is the job's worktree.

**Inspecting and resuming a job.**

```sh
orch factory list                     # every job, every repository
orch factory status job-1a2b3c4d      # where it is, what blocks it, next step, numbered commands
orch job events job-1a2b3c4d          # the audit log
orch verify show job-1a2b3c4d         # latest verification run and whether it still counts
orch job usage job-1a2b3c4d           # where the job's time went
orch ui                               # dashboard at http://127.0.0.1:4777/ (optional)
```

A job whose session stopped keeps its state. `/factory <id>` in any session resumes it: it takes
over the lapsed lease (a live one needs `--force`, which rotates the token so the old session's
commands fail, and the skill forces only when the previous session has clearly died), recreates
the worktree if it is gone, re-verifies every registered artifact, and continues from the plan.

**Merging and cleaning up.** A human merges on GitHub, or clicks Merge in the dashboard, which
merges exactly the verified head; Refresh PR (or `orch gh pr status <id> --record`) records a merge done on GitHub and closes the
job's ticket, with no further step. `orch job merge <id>`
runs the same checked merge without a click, only for a repository you opted in, confirms the
result with GitHub, records the merge commit, and closes the job's ticket when no checklist item is
left unchecked ([workflow.md](workflow.md#merging)). A PR a human merges while CI is still running
completes the job when it is the verified, approved head. Nothing removes a job's worktree on its
own: once the PR is merged, or the job is cancelled, the dashboard offers Remove worktree (or run
`orch worktree remove`, no token needed for such a job); a worktree with uncommitted changes is
refused, and the branch is kept.

## Stop, stop next, and resume

| request          | read                        | effect on the Claude child                   | effect on the job                   | afterwards                                      |
| ---------------- | --------------------------- | -------------------------------------------- | ----------------------------------- | ----------------------------------------------- |
| `orch stop next` | at the next ticket boundary | none; the current ticket runs to its outcome | none                                | the controller exits; the session is finished   |
| `orch stop`      | within seconds (polled)     | terminated by the controller that started it | released as it was; never cancelled | the session is left for `orch resume`           |
| Ctrl+C           | the same as `orch stop`     | the same as `orch stop`                      | the same                            | the same                                        |
| crash, reboot    | never                       | may survive the controller                   | its lease lapses                    | `orch status` says `interrupted`; `orch resume` |

`orch resume` never trusts what was in flight: it reads the ticket's jobs, the job row, and
GitHub again, so continuing is the same as taking the ticket once more (`runLoop`). Only the stage that was
interrupted is redone, from its registered artifacts.

### A Claude process that may have survived

The controller records its child's PID and start time in `runner.json`. If the controller died,
that child may still be running and still working on the job. Two agents must never work one job,
so `orch resume` (and `orch stop` against an interrupted session) reads the OS start time of the
process at the recorded PID. If it started within 10 s before to 60 s after the recorded start, it
is the child (identity confirmed) and the command refuses. If it started at another time, the PID
was reused and the command goes ahead. If the start time cannot be read, the identity is unknown
and the command refuses:

```
The Claude process the interrupted controller started on job job-1a2b3c4d (PID 12345, recorded
start 2026-11-23T10:00:00.000Z) is still running: the process at that PID started then (identity
confirmed). orch does not signal a PID it only read from a file. Inspect it with: Get-Process -Id
12345 | Select-Object Id,StartTime,Path. If it is that Claude process, wait for it to exit or end
it yourself, then run orch resume again. Only if it is another program, run orch resume --force.
```

What to do:

1. Inspect the PID with the command the message gives (`Get-Process -Id <pid>` on Windows,
   `ps -o pid,lstart,command -p <pid>` elsewhere).
2. If it is the Claude process, either wait for it to finish its turn and exit, or end it yourself.
3. Run `orch resume` (or `orch stop`) again.
4. Only if that PID belongs to another program, run `orch resume --force`.

`orch` never signals a PID it only read from a file and never adopts a surviving process: it
cannot prove the process is still its child, and attaching to an agent mid-turn would have no
supported interface.

## Observing and diagnosing

### Blocked outcomes

Each ticket the controller attempts ends with one outcome (`TICKET_OUTCOMES` in
`src/ops/runner-state.ts`):

| outcome       | meaning                                                                        | in the queue                       |
| ------------- | ------------------------------------------------------------------------------ | ---------------------------------- |
| `done`        | the ticket's lifecycle says done: a verified merge closed it, now or earlier   | continue with the next ticket      |
| `claimed`     | another process created the ticket's job meanwhile                             | pass that ticket over and continue |
| `blocked`     | started, and cannot go on without a person (a budget, a refusal, a cancel)     | pass that ticket over and continue |
| `needs-human` | its job waits in `needs-human`, or its merge only a person can unblock         | pass that ticket over and continue |
| `refused`     | nothing was started (not open, not authorized for `orch do`, dispatch refused) | pass that ticket over and continue |
| `stopped`     | `orch stop` interrupted it                                                     | end the run, resumable             |

The one exception is a result that would hit every ticket, decided by `endsRun` in
`src/core/workflow.ts` (decision 2026-11-30-narrowed-run-ending-outcomes): it ends the run with
the reason.

| code                                                                                                  | ends the run                                                                                   | otherwise                                                                  |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `usage-limit`, `api-unreachable`, `orch-rebuilt`, `database-newer`, `bad-config`, `claude-signed-out` | always (`RUN_ENDING_CODES`); the run stays resumable                                           | –                                                                          |
| `github-unreadable`, `checkout-timeout` (`REPO_ENDING_CODES`)                                         | in a run over one repository (`orch start` in it); after `checkout-timeout` it stays resumable | a run over every repository suspends that repository's tickets and goes on |
| `github-refused` (`TICKET_ENDING_CODES`)                                                              | when the failure is transient (`transientGitHubError`) and the backoff is spent                | the ticket is passed over and tried once more                              |
| `merge-no-answer` (`TICKET_ENDING_CODES`)                                                             | never                                                                                          | the ticket is passed over and tried once more                              |
| `claude-failed` (`TICKET_ENDING_CODES`)                                                               | when the result that ended just before it was `claude-failed` on another ticket                | the ticket is passed over for the session                                  |

A suspended repository stays suspended for the session, across `orch resume` too: its other
tickets are neither started, resumed, nor taken again, and the summary lists it under "Suspended
repositories" with the code and reason. Only a new `orch start` tries it again.

A GitHub failure that `transientGitHubError` calls transient (5xx, GraphQL "Something went
wrong", timeouts, network errors; never a refusal or a rate limit) is first retried after 1, 2, 4,
8, and 16 minutes (`GITHUB_BACKOFF_SECONDS`, decision 2026-11-25-bounded-github-retry); `orch stop`
ends the wait. A ticket of a repository without the merge
opt-in runs to a ready PR and ends `needs-human` / `not-authorized`, which passes it over like any
person-merge. `orch do` reports its one ticket's outcome and exits either way.

### A paused repository

`orch repo pause [<repo>]`, or Pause on the dashboard's Repos tab, shelves a repository: its open
tickets are blocked with "repository paused" (`orch ticket blocked` lists them), so a queue
controller skips them like any other blocked ticket and ends as for an empty queue when nothing
else is ready, and `orch do <ticket>` on one ends `refused` with that reason. Pause is not a stop:
the ticket a controller is working on, and every job already started, run to their outcome (PR,
CI, merge), and nothing is cancelled or signalled. To stop a running controller use
`orch stop next` or `orch stop`. `orch repo resume [<repo>]` lifts the pause; the tickets are ready
again on the next read. Details and the identity rule: [tickets.md](tickets.md#pausing-a-repository).

### Waiting before the queue ends

When no ticket is ready, a queue session (`orch start`, `orch resume` of one; never `orch do`)
asks `waitsFor` in `src/core/retake.ts` whether a passed-over ticket will become workable
without a person (decision
2026-12-01-controller-waits-for-self-clearing-work):

| code                   | waited for while                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `ci-pending`           | its job is in `ci` and the newest CI read is not `base-failing`                        |
| `base-failing`         | its job is in `ci` and the newest CI read is `pending` (base or re-run checks running) |
| `claimed`, `ownership` | a lease with a future expiry holds its job                                             |
| `waiting-on-ticket`    | its job still waits and a live lease holds an unfinished job of a ticket it waits on   |
| any other code         | never; nor a ticket whose attempts are spent, or one of a suspended repository         |

Before each answer the controller reads CI once, as the job's owner through `orch gh ci`'s own
path (`reconcileCi`) and released after, for every passed-over `ci-pending` or `base-failing` job
that is in `ci`, unheld, and has attempts left. The read spends no attempt and may complete,
rework, or escalate the job; a job that left `ci` is then taken again and finished (a completed
one is merged). While a ticket is waited for, the controller sleeps a tick (the read's
`waitSeconds`, else 60 s) and starts its loop over, at most 60 minutes in a row
(`QUEUE_WAITS`); attempting a ticket starts the count again. Past the bound the session ends
finished with `...; waited 60 min for CI checks for ticket 0085`. `orch status` shows the wait
(`wait        CI checks for ticket 0085, until <time>`), and `orch stop`, `orch stop next`,
and Ctrl+C end it. A queue whose passed-over tickets all wait for a person ends at once.

It waits the same way, within the same bound, for an open ticket in its scope that is blocked only
because its checkout did not answer the list's Git check in time or was not checked
(`checkoutWait` in `src/core/tickets.ts`, decision
2026-12-09-scoped-ticket-reads-check-their-own-checkouts): the wait reads
`checkout <path> to answer Git for ticket <id>`. A missing checkout needs a person and is never
waited for.

### Taking a passed-over ticket again

Before each pick the queue asks `retake` in `src/core/retake.ts` about every ticket it passed
over in this session, from the job row, its ticket links, the session record, and the merge
configuration only (never GitHub or Git; decision
2026-11-29-passed-over-tickets-are-reconsidered). The first one it takes is attempted directly,
before any stranded or ready ticket, the way `orch do` would, so a completed job goes straight to
`mergeJob`. "Ended after it" means a later result of the same session.

| code                                    | taken again once                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------- |
| `needs-human` (an escalation)           | a person moved its job on: out of needs-human, not cancelled, no live lease       |
| `claimed`, `ownership`                  | its job has no live lease (released, or expired)                                  |
| `not-authorized`                        | the repository is in `mergeRepos`, or a dashboard Merge reopened its job unheld   |
| skipped (session files before 0347)     | the repository is in `mergeRepos` (`orch factory config merge enable`)            |
| `ci-pending`                            | its job has left `ci` unheld, another ticket ended after it, or 30 minutes passed |
| `pr-draft`, `head-changed`, `pr-closed` | the job row's `prState` or `ciHead` differs from when it ended                    |
| `no-progress`, `error`                  | another ticket ended after it; two attempts at most                               |
| `github-refused`, `merge-no-answer`     | the same as `pr-draft`, or another ticket ended after it; two attempts at most    |
| `waiting-on-ticket`                     | its job no longer waits on another ticket                                         |
| `base-failing`                          | its job left `ci` unheld, or another ticket ended `done` after it                 |
| any other code                          | none: it stays passed over for the session                                        |

`prState` and `ciHead` change only when something reads GitHub (`orch gh pr status`, the
dashboard, the recovery worker): fixing the PR on GitHub alone takes it again only after such a
read, and removing unverified commits leaves `ciHead` unchanged, so `head-changed` then needs
`orch do <ticket>`. Whatever the code, a ticket is attempted at most three times per session
(`MAX_ATTEMPTS`); the count is `attempts` in `runner.json`, kept across `orch resume` (continuing
the ticket in flight is the same attempt). A person's answer on the job after the ticket's newest
result (a needs-human resume, `orch factory resume --to` or a dashboard choice, or an accepted
acceptance item) gives it one more attempt past the bound; each answer counts once (decision
2026-12-24-an-answer-reopens-a-spent-budget). The end-of-session summary lists the passed-over
tickets that reached their bound under "Attempt bound reached", and `orch status` lists their
unfinished, unowned jobs as `not taken ... attempt budget spent` while the session is open.

### Runner events on the job

What the controller did to a job is written to the job's own event log as `orch-runner`, so it
outlasts `runner.json` (which the next session replaces) and the controller process. Two event
types:

`runner.session`, each time a Claude process the controller started has ended:

| field        | meaning                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `outcome`    | `exited` (ended on its own), `stopped` (by `orch stop`), `failed` (did not start)                               |
| `exitCode`   | the process exit code, or null                                                                                  |
| `signal`     | the signal that ended it, or null                                                                               |
| `error`      | why it could not be started, or null                                                                            |
| `pid`        | the child's PID; null when it never started                                                                     |
| `seconds`    | wall-clock duration                                                                                             |
| `moved`      | whether the job's stage, round, CI repairs, or artifact count changed meanwhile                                 |
| `stage`      | the job's stage afterwards                                                                                      |
| `status`     | the job's status afterwards                                                                                     |
| `sessionId`  | the `--session-id` it ran under, also attached to the job before it started                                     |
| `stderrTail` | the last 4000 characters it wrote to stderr, or null                                                            |
| `result`     | its final stream-json `result` (`subtype`, `isError`, `result` clipped, `numTurns`), or null                    |
| `pick`       | how the queue took the ticket: `resume` (stranded in-progress, or taken again) or `ready`; absent for `orch do` |

**Exit code 0 is not success.** `exited` with `exitCode` 0 says only that the process ended;
`moved` says whether the job got anywhere, and the job row says where.

`runner.stopped`, when a ticket ends `blocked` or `needs-human` and its job is not cancelled:

| field     | meaning                                                           |
| --------- | ----------------------------------------------------------------- |
| `outcome` | `blocked` or `needs-human`                                        |
| `code`    | the structured stop code (below)                                  |
| `reason`  | the human-readable reason                                         |
| `stage`   | the job's stage when the controller gave the ticket up            |
| `status`  | the job's status then                                             |
| `next`    | the command or decision that continues it                         |
| `pick`    | `resume` or `ready`, as on `runner.session`; absent for `orch do` |

Stop codes `src/ops/run.ts` can write:

- the controller's own: `no-progress` (two Claude sessions in a row without moving the job; the
  reason ends with the job branch's commits ahead of its base, such as
  `1 commit ahead of origin/main`, or says they could not be read: work to resume, or nothing),
  `claude-failed` (Claude could not be started), `usage-limit` (the session ended on a Claude
  usage or rate limit past the controller's wait; next step `orch resume`), `api-unreachable` (the
  Claude API stayed unreachable or overloaded past the wait; next step `orch resume`),
  `claude-signed-out` (the session ended on a signed-out, revoked, or expired Claude credential;
  no wait; next step sign in with `claude /login`, then `orch resume`),
  `checkout-timeout` (the ticket's checkout did not answer Git at dispatch past the wait; no job
  was created, so it is on the summary and the session only; next step `orch resume`), `ci-pending` (60 CI reads without a verdict),
  `github-unreadable` (five unreadable GitHub answers in a row during CI, six for a transient
  failure), `unverified-merge` (the
  PR merged at a head other than the verified one), `ticket-open` (merged and verified, but the
  ticket stays open, for example an unchecked checklist item), `reland-refused` (a conflict, and no
  re-land job could be created), `merge-no-answer` (five merge attempts answered `waiting`, or six
  answered `error`), `ownership` (an `orch` operation refused because another session held the job), and
  `error` (any other `orch` refusal);
- `needs-human`, the outcome used as the code, when the job waits for a person;
- any `blocked` code `mergeJob` returns (`MERGE_BLOCKS` in `src/core/workflow.ts`): `no-pr`,
  `not-completed`, `wrong-completion`, `no-ci-evidence`, `superseded`, `wrong-repository`,
  `wrong-base`, `wrong-head-branch`, `pr-closed`, `pr-draft`, `head-changed`,
  `awaiting-acceptance`, `workflow-changed`, `human-review-required`,
  `not-authorized`, `conflict`, `second-conflict`, `reland-refused`, `base-moving`,
  `reopen-refused`, `github-refused`. Those only a person can lift (`awaiting-acceptance`, `workflow-changed`,
  `human-review-required`, `not-authorized`, `head-changed`, `pr-closed`, `pr-draft`, `second-conflict`, `base-moving`) come with outcome `needs-human` and that person's step as `next`;
  the rest with `blocked`;
- `merge-blocked`, the fallback when `mergeJob` blocks without a code.

Nothing is written: for a cancelled job (its `job.cancelled` already says why); for a stop you
asked for (`orch stop`, `orch stop next`, Ctrl+C); when the same code and reason are already the
job's last news (running `orch do` again changed nothing); and to a job another session holds,
which is left exactly as it is.

Where to see them: `orch job events <id>` (newest last; `--limit <n>`, `--json` for the payloads),
the dashboard job detail's **Events** tab, and, for `runner.stopped`, the status mail when mail is
configured. They stay on the job after the controller exits. They are evidence only: nothing in
`orch` decides from them. The job's own events (`stage.*`, `job.blocked`, `ci.observed`,
`pr.merged`, ...) describe the job; runner events describe the controller.

### Diagnosing CI failures

The controller reads CI with the same rules as `orch gh ci` ([workflow.md](workflow.md#ci-reconciliation)).

- `orch factory status <id>` and the dashboard's PR tab show the head the verdict is for, the
  failing required checks with their GitHub log links, and the repair budget (`n of m repairs used`).
- Failed Actions job logs are saved under `<data>/jobs/<id>/artifacts/ci/<sha7>/` before a repair;
  the builder gets them in its plan.
- A failed check is re-run once per head (`ci.rerun`) before anything is repaired. A second
  failure for the same head sends the job back to `build` (`ciRepairs` + 1) until `maxCiRepairs`
  is spent, then `needs-human` with `max CI repair cycles reached`.
- When the base branch's tip fails the same checks, the job waits in `ci` instead (`base-failing`,
  ticket code `base-failing`): released, nothing spent, no person needed. The controller passes the
  ticket over and takes it again after another ticket lands; once the base is green the job
  integrates it (no repair spent) or gets a second re-run.
- `cancelled`, `startup_failure`, or `stale` three times (two re-runs), `action_required`, no
  checks at all, a closed PR, or a head moved outside the job escalate: they are not code defects.
  Fix GitHub Actions (or the branch), then resume `--to ci` on the dashboard (Resume at ci) and
  `orch do <ticket>`.
- `ci-pending` means the controller read GitHub 60 times without a verdict; `github-unreadable`
  means five reads in a row failed. Neither changed the job: `orch do <ticket>` reads again.

Saved logs are scrubbed. Before orch writes a check log (`verification/<run>/<check>.log`, the
regression and `orch init --check --run` logs), a saved Actions log (`ci/<sha7>/<name>.log`), or
a Claude child's `stderrTail` and result into a `runner.session` event, it replaces
credential-shaped text with `[REDACTED]` (`scrub` in `src/core/scrub.ts`): PEM private keys,
common provider token formats (AWS, GitHub, `sk-`, Slack, Google, Stripe, JWTs), the value after
`Bearer`/`Basic`/`Token`, and the value of a credential-named `name=value` or `"name": "value"`
pair. The dashboard serves these files, so it shows the scrubbed form. The scrub is best effort: a
secret in a format it does not know is kept. It labels nothing and blocks nothing; no gate reads
it. Artifacts and acceptance evidence are stored unchanged.

### Diagnosing merge failures

`orch job merge <id> --json` prints `outcome`, `code`, `reason`, `prHead`, `verifiedHead`,
`mergeCommit`, `verified`, and the ticket's settlement, and is safe to repeat.

- `waiting`: GitHub has not computed mergeability; call again. The controller tries five times,
  30 s apart, then stops with `merge-no-answer`.
- `blocked` / `not-authorized`: the repository leaves the merge to a person: click Merge on the
  dashboard, which needs no opt-in, or enable the repository (`orch factory config merge enable
--repo <path>`). The controller reports it as `needs-human` with that step. It is decided
  before any base or conflict check, so a conflicting PR shows here too; the click then starts a
  re-land job that the next session or `orch do` continues.
- `blocked` / `head-changed`: the PR head is not the CI-verified head; a person looks at what
  moved the branch.
- `blocked` / `awaiting-acceptance`: the job has acceptance items a person has not accepted for
  the verified head ([workflow.md](workflow.md#acceptance-items)). Accept or reject each on the
  job page's panel (`#/jobs/<job>?panel=acceptance`) or with `orch job accept <job> <item>`, then
  `orch do <ticket>`. The controller reports it as `needs-human` with that step and goes on. No
  setting and no click lifts it.
- `blocked` / `workflow-changed`: the PR adds, edits, deletes, or renames a file under
  `.github/workflows/` by GitHub's file list for the PR (or GitHub could not give the complete
  list), so it changed what CI runs; a person
  reviews the workflow change and clicks Merge on the dashboard. No setting lifts this.
- `blocked` / `human-review-required`: the repository's `humanReview` command asked for a person
  at the verified head, or the policy declares the command and no answer is recorded for that
  head ([workflow.md](workflow.md#human-review-command)). A person reads the reason (job page,
  `orch factory status <job>`, the PR body) and clicks Merge on the dashboard. The user's
  `mergeRepos` opt-in does not lift it; the controller reports it as `needs-human` with that step.
- `blocked` / `github-refused`: branch protection or a repository setting refused the merge; gh's
  message is recorded on `pr.merged` with `ok: false`. When the message looks transient, the
  controller (not `orch job merge`) tries again on the backoff schedule first.
- `merged` or `already_merged` with `verified: false`, or a ticket that stays open: see
  [workflow.md](workflow.md#verified-integration-and-reconciliation). Tick what was delivered
  (`orch ticket edit <id> --body-file <file>`) and run `orch job merge <job>` again, or close the
  ticket with `orch ticket done <id>`.

### Recovering an interrupted re-land

A conflict creates the re-land job, marks the old job superseded, and keeps the ticket, all in
one transaction, so there is no half-created re-land. The re-land is the ticket's unfinished job
from then on: `orch resume` (for the interrupted session) or `orch do <ticket>` continues it from
its stage like any job. Its worktree, once created, starts at the old job's branch head
(`worktree.created` records `from`); if that branch is gone, it starts from the base and the plan
says the work is re-implemented. `orch ticket jobs <id>` lists both jobs; the superseded job's PR is left
open (orch closes no PRs). If the re-land conflicts too, the merge stops with `second-conflict`
and no third job is created.

## Resolving needs-human

A job enters `needs-human` when the workflow reaches a decision code will not make: an approver's
`ESCALATE`, a review round at `maxRounds` whose consolidation still counts a blocking finding, a second scope gap, a spent
CI repair budget, CI that is not a code defect, a verification policy the job proposed, or a
failure the skill escalated. End to end:

1. The factory session escalates; `job.blocked` records the reason and the stage it came from.
2. The controller sees `needs-human` when the child exits, writes `runner.stopped`
   (`code: needs-human`), and releases the job even if the escalating session did not. `orch do`
   ends there; `orch start` passes the ticket over for the rest of the session, goes on with the
   next ready ticket, and lists it in the end-of-session summary. Either exits 1.
3. Inspect: `orch factory status <id>`, `orch job events <id>`, and the dashboard's job detail,
   which shows the blocker, the approver's `DECISION` with its rationale, and the newest round's
   blocking findings.
4. Decide, with a reason, through a real mechanism:
   - the dashboard: **Resume at `<stage>`**, **Request rework**, **Request review round**,
     **Accept verification policy**, **Accept delivery** (only for a `ci` escalation where GitHub
     reported no checks or the PR was merged by hand), or **Cancel**; for a base conflict in
     `approve`, `pr`, or `ci`, or on a completed job's open PR, **Fix merge conflicts**;
   - or the CLI: `orch factory resume <job> --to <stage>`. With `--to` the resume gives the job
     up again at once (`token: null`), so `orch do` can continue it; `--release` is redundant but
     accepted. For a spec the challenger rejected three times, edit
     `<artifactDir>/spec.md` first and resume at `spec`; the next plan registers the edit and
     re-challenges it.
5. Continue: `orch do <ticket>` runs the same job from the chosen stage; `orch start` afterwards
   goes on with the queue.

A Cancel returns the job's ticket to open, so the controller gives it a new job on its next pass.
To decide the ticket instead, answer one of the ticket decisions every needs-human job on an
in-progress ticket offers, on the dashboard or with `orch job answer <job> <n>` (`orch job show
<job>` prints the brief and each choice with its number): close it as done, close it and move its
open boxes to a follow-up, drop it, or turn it into a question. The job is cancelled and the
ticket decided in one write ([workflow.md](workflow.md)).

## Recovery budgets

Every automatic recovery is bounded. A spent budget is not a success: it stops the ticket with
its reason. The queue passes a `blocked` ticket over and goes on, except for the run-wide codes
`usage-limit` and `api-unreachable`, which end the run there after the bounded limit wait
(decision 2026-11-26-controller-waits-for-limits), and for `github-refused` on a transient failure
(after the bounded backoff, decision 2026-11-25-bounded-github-retry), `claude-failed` twice in a
row on different tickets, and, in a run over one repository only, `github-unreadable` and
`checkout-timeout` (after the bounded checkout wait, decision
2026-11-27-controller-waits-for-slow-git); see [Blocked outcomes](#blocked-outcomes) and decision
2026-11-30-narrowed-run-ending-outcomes.

```mermaid
flowchart TD
    P["Something goes wrong"] --> K{"What kind?"}
    K -->|"Review rejects the round"| R["Back to build: at most maxRounds review rounds; the last one stops only on a blocking finding"]
    K -->|"CI fails"| C["One re-run per head, then at most maxCiRepairs repairs"]
    K -->|"PR conflicts at merge"| L["One re-land job on the same ticket"]
    K -->|"Claude exits without moving the job"| N["Relaunch: two idle exits in a row stop the ticket"]
    K -->|"CI pending, GitHub unreadable, merge waiting"| T["60 CI reads; 5 failed reads; 5 merge attempts"]
    K -->|"Controller interrupted"| I["orch resume re-reads the ticket, job, and GitHub"]
    K -->|"A decision only a person can make"| H["needs-human: reason persisted"]
    R --> Q{"Recovered within budget?"}
    C --> Q
    L --> Q
    N --> Q
    T --> Q
    I --> Q
    Q -->|"Yes"| G["The factory continues"]
    Q -->|"No"| S["Ticket stops: needs-human or blocked, runner.stopped, job released"]
    H --> S
    S --> U["A person inspects and decides, then orch do or orch resume"]
```

| failure                                 | budget (code)                                                                                                                                                                                                                                                                                         | counted in                                  | survives a new controller session         |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------- |
| review rejects a round                  | `maxRounds`, default 3 (1–10 in `factory.json`, `--max-rounds` per job); base-integration rework, CI repair, a human resume to build/simplify/review, and a scope rework raise the limit instead of spending it; then `needs-human` when the last round still counts a blocking finding, else approve | job row (`round`, `maxRounds`)              | yes, durable                              |
| scope gap (`REWORK-BUILD`/`-SPEC`)      | one automatic rework, then `needs-human`                                                                                                                                                                                                                                                              | job row (`scopeReworks`)                    | yes, durable                              |
| spec challenge says CHANGES             | two revisions; a third CHANGES escalates (a bound set by the plan, not a code cap)                                                                                                                                                                                                                    | the registered `spec-review-N.md` files     | yes, durable                              |
| `orch verify` fails                     | a run that failed on a busy machine is first rerun once by `orch verify` itself, inside the same command (below); the builder then gets the failing log once, then the skill fails the stage and escalates; the gate never opens without a passing run                                                | the factory session (skill rule)            | not counted                               |
| CI fails                                | one re-run per head, then `maxCiRepairs`, default 2 (0–10), then `needs-human`                                                                                                                                                                                                                        | job row (`ciRepairs`) and `ci.rerun` events | yes, durable                              |
| PR conflicts at merge                   | one re-land job; a second conflict blocks with `second-conflict`                                                                                                                                                                                                                                      | job rows (`supersededBy`)                   | yes, durable                              |
| Claude exits without progress           | `MAX_IDLE_LAUNCHES` = 2 consecutive exits that change none of stage, round, CI repairs, artifact count (`no-progress`)                                                                                                                                                                                | the running controller                      | no: reset by `orch do`, `resume`, `start` |
| Claude cannot be started                | none: the ticket stops at once (`claude-failed`) and is passed over; a second ticket in a row ends the run                                                                                                                                                                                            | –                                           | –                                         |
| Claude usage or rate limit              | `LIMIT_WAITS`: until a parsed reset (epoch or worded) plus 60 s (at most 12 h away, else stops at once), a probe every 30 min without one, 1, 2, 4, 8, then 15 min for a rate limit; at most 12 h of waiting in a row, then ends the run unfinished for `orch resume` (`usage-limit`)                 | the session file                            | yes, until `orch resume` or `orch stop`   |
| Claude signed out                       | none: ends the run at once, never counted as idle; unfinished for `orch resume` after `claude /login` (`claude-signed-out`)                                                                                                                                                                           | the session file                            | yes, until `orch resume` or `orch stop`   |
| Claude API unreachable                  | `LIMIT_WAITS`: 1, 2, 4, 8, then every 15 min, never counted as idle; at most 12 h in a row, then ends the run unfinished for `orch resume` (`api-unreachable`)                                                                                                                                        | the session file                            | yes, until `orch resume` or `orch stop`   |
| checkout slow to answer Git at dispatch | `CHECKOUT_WAITS`: each dispatch gives Git 30 s; then 15, 30, 60, then every 120 s; at most 30 min of waiting in a row, then (`checkout-timeout`) ends a one-repository run unfinished for `orch resume`; a run over every repository suspends the repository                                          | the session file                            | yes, until `orch resume` or `orch stop`   |
| CI pending                              | `CI_MAX_POLLS` = 60 controller reads (`ci-pending`)                                                                                                                                                                                                                                                   | the running controller                      | no: reset                                 |
| queue empty, work clears by itself      | `QUEUE_WAITS`: one CI read per tick (its `waitSeconds`, else 60 s); at most 60 min of waiting in a row, then the session ends finished                                                                                                                                                                | the running controller                      | no: reset                                 |
| GitHub unreadable during CI             | `TRANSIENT_ATTEMPTS` = 5 consecutive failed reads, or 6 transient ones `GITHUB_BACKOFF_SECONDS` apart (`github-unreadable`)                                                                                                                                                                           | the running controller                      | no: reset                                 |
| merge `waiting` or `error`              | `waiting`: 5 attempts, `RETRY_SECONDS` = 30 s apart; `error`: 6 attempts, `GITHUB_BACKOFF_SECONDS` apart (`merge-no-answer`)                                                                                                                                                                          | the running controller                      | no: reset                                 |
| recovery worker episode fails           | 5 consecutive `recovery.failed` for one CI head, then `needs-human`                                                                                                                                                                                                                                   | job events                                  | yes, durable                              |
| a person must decide                    | none: the job waits in `needs-human`                                                                                                                                                                                                                                                                  | job row (`stage`, `returnStage`)            | yes, durable                              |

The runner-local counters start again with each `orch do`, `orch resume`, or `orch start`, and
each of those takes a person, so a retry loop always has someone in it. Nothing waits between two
sessions, and nothing ends a Claude session for running long.

**A verification run that fails on a busy machine.** `orch verify` reruns it once before it
returns, in the same hold of the verify lock, when the failed run's recorded load is busy: the
CPUs were at least 80% busy when it started, another Claude session ran beside it, or a check was
killed by its timeout with the CPUs at least 50% busy. Both runs are recorded; the result, exit
code, and hint are the second run's, and `rerun` in the output names the first run and the
reason. The first run stays `failed` and is flagged as a likely flake when the rerun passes, so
`orch verify history` and the unreliable-test tickets still count it. Nothing is rerun on a quiet
machine, after a second failure, for a bug job's regression refusal, or when the checks left the
worktree changed (the first failure is returned as it is). A job queued for the lock waits for
both runs. `orch metrics` prints how many runs were rerun and how many of those passed (decision
[2026-12-10-verify-reruns-once-under-load](decisions/2026-12-10-verify-reruns-once-under-load.md)).

**Recovery worker.** Separate from the controller and opt-in: `orch recover start` (or
`orch recover run` in the foreground) continues only `ci`-stage jobs with a PR that no live
session owns, as session `orch-recovery`, once GitHub answers again. It never forces a live
lease, never launches or messages a Claude session, and reports jobs stalled in an agent stage
with their resume command ([workflow.md](workflow.md#recovery-worker)).

## Intentional limitations

orch favours bounded, inspectable autonomy. Each boundary below is a design choice that keeps
failures understandable:

- **No permanent daemon.** `orch start` is a foreground command and everything ends with it.
  Nothing can keep an agent working unnoticed after you close the terminal.
- **One ticket at a time per repository, unless you opt in.** Serial work on one base
  branch needs no merge queue and causes few conflicts. The opt-in CI overlap (above) admits a
  second ticket only while the first waits for CI, with one Claude session at a time and merges
  still serial through `mergeJob`. The opt-in `maxChildren` (above) lets up to four tickets
  build at once, each with its own session; merges stay serial, in the one controller. One controller per repository may run at once, since
  repositories share no head; verifications still run one at a time on one machine.
- **No unlimited retries.** Every automatic recovery has a budget (above). An endless loop becomes
  a ticket that waits for a person, with the reason recorded.
- **No bypass of required CI or merge verification.** No flag skips a gate; the merge is pinned
  to the CI-verified head with `--match-head-commit` and never uses `--admin`.
- **No silent continuation after a ticket failure.** A ticket that ends blocked, refused, or
  waiting for a person is passed over, never hidden: it is printed with its next step, recorded
  as `runner.stopped` on its job, listed in the summary, and makes the exit status 1; tickets
  that depend on it stay unready. Only an outcome that would hit every ticket ends the run
  (`endsRun`, decision 2026-11-30-narrowed-run-ending-outcomes).
- **No wall-clock termination of Claude children.** A builder or a test run can be quiet for a
  long time; silence is not evidence of failure. Only the process ending ends the wait.
- **No automatic adoption of surviving child processes.** A PID read from a file cannot prove it
  is still orch's child, and there is no supported way to attach to an agent mid-turn. A person
  checks and resumes.
- **No second implementation of the factory in TypeScript.** The controller launches `/factory`
  and reads the job row; the stages exist once, in the skill and its gates.
- **No generic agent-chat framework.** Sessions read notices on their next `orch factory next`;
  nothing types into a session, so no job depends on a message arriving.
- **No new orchestration platform.** One SQLite database, a CLI, Git, `gh`, and Claude Code. No
  queue service, workflow engine, or process supervisor to install or keep alive.
- **No automatic resolution of genuinely ambiguous decisions.** `needs-human` is a stage the job
  cannot leave by itself; a person's decision is recorded with a reason.
- **No assumption that a successful exit is successful engineering.** Exit code 0 is a hint; the
  job row, its validated artifacts, and GitHub's verdict for the exact head are the outcome.

### Still open

Still open: the base can move between the compare read and `gh pr merge` (`--match-head-commit`
pins only the head), and orch does not close that window. It is detected after the fact (a merge
commit it cannot read counts as a mismatch, and the controller reports `unverified-merge`); the
merge records `assurance` (`prevented` or `detected`), see
[A real run](#a-real-run-ticket-0370-to-pr-296). GitHub's "require branches to be up to date"
rule, or a merge queue rule, prevents it (orch does not merge through a queue: decision
[2026-12-03-no-merge-queue-support](decisions/2026-12-03-no-merge-queue-support.md)).
GitHub's free plan hides a private repository's required checks (HTTP 403), so every reported
check must pass there. Ownership is advisory on the filesystem: a write outside the worktree is
not counted as progress, but it is not prevented. No cost accounting: token counts come from
Claude Code's undocumented transcript format (the dashboard's Usage section).

## Operational evidence and metrics

`orch metrics` (`--json`) reports the factory-level numbers computed from recorded events: the
unattended completion rate and interventions by cause, time from creation to merge, time and
repeat visits per stage, CI wait, base integrations, verification runs, dependency waits,
unfinished jobs by stage, queue liveness (idle time and run ends with an eligible ticket, ready
spans nobody took), recovery cost (what each interruption lost, duplicated, and needed to
continue), and corrective tickets per 100 merged jobs from recorded causes. Every definition, source, and denominator is in
[metrics.md](metrics.md), with what is not recorded. `orch job usage <id>` reports one job; the
dashboard has Runs, Agents, and Usage sections ([dashboard.md](dashboard.md)).

## Backup and restore

Everything orch knows lives in one data directory: `%LOCALAPPDATA%\orch` on Windows,
`~/Library/Application Support/orch` on macOS, `$XDG_DATA_HOME/orch` (default
`~/.local/share/orch`) on Linux, or `<dir>` when `ORCH_HOME=<dir>` is set. The database is
`<data>/orch.sqlite`; job artifacts are under `<data>/jobs/<id>/artifacts/` and ticket assets under
`<data>/tickets/<id>/assets/` ([Where things live](#where-things-live)).

```sh
orch backup create D:\backups\orch.tar.gz            # refuses an existing file; --force replaces it
orch backup restore D:\backups\orch.tar.gz           # into the data directory (must be empty)
orch backup restore D:\backups\orch.tar.gz --data-dir C:\tmp\orch-test   # a test restore
ORCH_HOME=C:\tmp\orch-test orch ticket list          # inspect the test restore
```

**Create** works while the controller, the dashboard, or any other `orch` command runs. The
database is copied by SQLite (`VACUUM INTO`, one read transaction, so writers keep going and
changes still in the WAL are included), never as a file. The archive holds `manifest.json`
first (format `orch-backup`, version 1, orch version, the schema's migration names, row counts per
table, every file's size and SHA-256, what is included and excluded), then `orch.sqlite`, then every
regular file under `jobs/<id>/artifacts/` and `tickets/<id>/assets/` at the same paths. Symbolic
links and other non-regular entries there are skipped and reported. Every registered artifact must
exist and match the hash in the snapshot's own row (a row registered before hashes were recorded
is only checked for presence); if an artifact is being replaced at that
moment the snapshot is retaken (three times at most), and a file still missing or changed fails
the backup and names the job and path. For a file that was edited after registration, check it,
then run `orch job artifact resync <id> <path>` if the job is finished (an unfinished job registers
it again in its stage with `orch job artifact add --replace`) and create the backup again. The archive is written to a temporary file next to
`<file>`, read back and checked (gzip, entry paths, manifest, hashes, `integrity_check`), and only
then renamed into place. `<file>` is required, and it may not be inside the data directory, the
orch installation, the Claude Code directory, or a Git working tree.

Not in the archive: `worktrees/` and `checkouts/` (Git repositories and branches live in your
repositories and on GitHub), runner state (`runner.json`, `runner-lock/`, `runner.stop-*`, `runners/`),
`verify.lock` and `verify-queue/`, the recovery worker's files, `logs/`, `tmp/`, the `-wal` and
`-shm` files (folded into the snapshot), any other file in the data directory, and user
configuration (`<config>/factory.json`, `mail.env`).

**Restore** needs an inactive, empty destination: it refuses (exit 1, nothing written) when the
destination already has `orch.sqlite` (or its `-wal`/`-shm`), anything in `jobs/` or `tickets/`,
or a live controller, recovery worker, or `orch verify` for it. There is no overwrite flag; to
replace data, move the old data directory aside first. The archive is unpacked into a staging
directory inside the destination and checked there before anything is installed: supported format
version, a complete manifest, safe entry paths only (no absolute paths, `..`, backslashes, a
colon anywhere, Windows reserved names such as `CON` or `nul.txt`, names ending in `.` or a space,
links, or paths outside the allow-list; an artifact or asset with such a name is skipped and
reported at backup time), matching hashes, `PRAGMA integrity_check`,
and every registered artifact present with its hash. A backup from an older orch is migrated
forward with the installed migrations; one whose database has migrations this orch does not know
is refused ("created by a newer orch"). The database is installed last and never over an existing
file; a failure removes the staging directory and undoes the moves. Restore does not recreate
worktrees, repositories, branches, running controllers or workers, queues, logs, or configuration;
jobs whose worktree is gone need it again before they can continue.

A backup on the same disk does not survive that disk failing: copy the archive to another drive
or machine. Archives are built in memory, which suits the usual size of a data directory.

### Upgrades and rollbacks

The first `orch` command after an upgrade that changes the schema takes a backup before it
migrates: the same validated archive, written to
`<data>/backups/pre-migration-<UTC time>-<pid>.tar.gz`. A new database, or one with nothing to
migrate, takes none. If the backup fails the command exits 1 and no migration is applied; the
message names the cause, the database, and the archive it meant to write. When the cause is a
registered artifact that is missing or was edited, put the file back, or run
`orch job artifact resync <id> <path>` with the previous orch build (this build cannot open the
database until the backup succeeds). Nothing prunes `backups/`: each schema upgrade adds one
archive (several commands started at the same moment may each add one), so delete old ones by
hand.

A database whose schema is newer than the installed orch is refused on open (exit 1, "created by
a newer orch", naming the unknown migrations) before anything is written. There are no down
migrations. To roll back, install the older build, move the data directory aside, and restore the
pre-migration archive into the empty one:

```sh
orch backup restore <old-data>\backups\pre-migration-<UTC time>-<pid>.tar.gz
```

Work recorded after that archive was taken is not in it. Otherwise, upgrade orch again.

## Email reports

Optional. Put SMTP settings in `<config>/mail.env` (see
[Where things live](#where-things-live)); an environment variable of the same name
overrides each line:

```sh
MAIL_SMTP_HOST=smtp.example.com
MAIL_SMTP_PORT=465            # implicit TLS (SMTPS) only; default 465
MAIL_USER=bot@example.com
MAIL_PASSWORD=app-password
MAIL_FROM=bot@example.com     # default MAIL_USER
MAIL_TO=you@example.com       # the only recipient
MAIL_SUBJECT_PREFIX=[orch]    # default [orch]
```

The file holds a password in plain text: keep it out of every repository and readable only by
you. With it set, mail goes out only when a person must act or a job's outcome is final: an
`orch` command (or dashboard action, recovery pass, or controller step) that records one of these
events sends one mail summarising them: the job's stage, status, PR, each event with its reason,
and `orch factory status <id>`. The mailed events are `job.blocked` (needs-human), `job.cancelled`,
`job.interrupted`, `recovery.failed`, `verification.flaky` (naming the test), `runner.stopped`
(the controller gave the ticket up), and `pr.merged` for a merge GitHub confirmed. When the job
needs something, the mail leads with it: what is needed and each choice with its link, why it
stopped, the recorded reason, and the next command or dashboard decision. The merged mail is the
receipt: the PR link, a `Merged: <merge commit>` line, and the job's cost line as the end-of-session
summary prints it (`cost of job <id> only: <time>, <tokens>`). Job creation, stage starts,
completions, and failures, resume, rework, job completion, a merge GitHub refused, CI polls, pushes,
and verification runs are not mailed; there is no option to mail them. All mails of a job share one
subject (`[orch] <id>: <title>`) and reply to the previous one, so a mail client shows them as one
conversation.
`orch mail report "<subject>" (--text "<body>" | --text-file <file>) [--reply-to <message-id>]` sends any
text the same way and prints `SENT <message-id>`.

When a controller session (`orch start`, `orch do`, `orch resume`) ends, it also sends one
session mail, subject `[orch] session ended: <n> merged, <m> need you`, whose body is the
end-of-session summary as printed. It is not threaded or recorded on any job; a configuration
error or failed send is one `session mail not sent:` line in the run's output and changes nothing
else. A controller that crashes sends none.

Limits: one recipient, plain text, implicit TLS only (no STARTTLS/587, so not providers that
require it), no replies read. A mail is sent at most once: a failed send is recorded on the job as
a `mail.failed` event, warned about on stderr, and never retried, and it never fails or undoes the
command. Unset, nothing is sent and nothing changes. Internals:
[workflow.md](workflow.md#status-mail).

Every mail's subject and body go through the same best-effort scrub as the saved logs (see
[Diagnosing CI failures](#diagnosing-ci-failures)) just before sending, so an acceptance excerpt
or event reason that holds a credential leaves the machine as `[REDACTED]`. It labels nothing and
blocks nothing: a mail is never held back for what it contained.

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
  ([why you would or would not](#running-up-to-four-tickets-at-once-ci-overlap)).
  Several tickets of one repository building at once, each with its own Claude session
  (`maxChildren`, up to 4), is opt-in per repository too, off by default, and not evaluated yet
  ([how](#several-claude-sessions-on-one-repository-maxchildren)); merges stay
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
  list is in [Taking a passed-over ticket again](#taking-a-passed-over-ticket-again)), at most three attempts per ticket per session (tickets that
  depend on it stay unready; the end-of-session summary lists it with its next step and the exit
  status is 1); `orch stop next` ends the run before the next ticket, and so does an empty ready
  queue;
- before an empty queue ends the session, it waits for passed-over tickets that clear without a
  person (CI still running, or a job another session holds) and for a ticket in scope whose
  checkout did not answer Git in time, reading CI once per tick, at most 60 minutes in a row;
  tickets that wait for a person never hold it
  ([Waiting before the queue ends](#waiting-before-the-queue-ends));
- `orch do <ticket>` runs that one ticket and exits, whatever its outcome;
- it is not a daemon: nothing keeps running after the command exits.

| effect                                                                                            | ticket outcomes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| in queue mode, release the job, pass the ticket over, and continue                                | `needs-human`, `claimed`, any `blocked` or `refused` (for example a merge that left a checklist box open), `merge-no-answer`, a `github-refused` that is not transient, a single `claude-failed`                                                                                                                                                                                                                                                                                                                                                                                                  |
| end the run with that reason                                                                      | `usage-limit` or `api-unreachable` (a Claude limit or outage past the controller's wait), `claude-failed` on two tickets in a row, a transient `github-refused` (GitHub failing at merge past the backoff), `claude-signed-out` (Claude signed out: `claude /login`, then `orch resume`), `orch-rebuilt`, `database-newer` (the database was migrated by a newer orch: upgrade the installed orch, then `orch resume`) and `bad-config` (an invalid `factory.json`), all resumable, the controller after a rebuild continuing under a new build in the same terminal; `stopped`, a resumable stop |
| end a run over one repository; `orch start` over every repository leaves it alone for the session | `github-unreadable` (GitHub cannot be read), `checkout-timeout` (a checkout that does not answer Git)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Configuring a repository

The steps are in [Configure the repository](#3-configure-the-repository) above; this is what
`orch init --check` grades and what else a repository and your own configuration can set.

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

A job that edits `factory.json` changes nothing by itself: the baseline policy keeps running, the
plan reports `policy.authorization: required`, and a human accepts or rejects the proposal from the
dashboard. A repository with no policy cannot pass the gates until one is committed on the base
branch. Details: [workflow.md](workflow.md#verification-evidence).

A repository whose GitHub CI runs the full suite as checks the base branch requires can add
`"authority": "ci"` to `verification` and list only fast checks (typecheck, lint, format, build):
the commit then goes to the draft PR and must pass CI before review and approval. With
`preReviewChecks` only the named fast checks must pass before review, and the full suite (the
base branch's required checks) runs after approval. The default, `local`, keeps today's order and
suits a repository without CI. Details:
[workflow.md](workflow.md#verification-authority). A PR that changes
`.github/workflows/` is merged only by a human's click on the dashboard.

A repository can also say which changes need a person: an optional top-level `humanReview`
command in `factory.json`, your own script, run by `orch verify` for each verified head. Exit 0
lets `orch` merge as usual; anything else (or no recorded answer) leaves the merge to Merge on the
dashboard, with the script's first output lines as the reason, even where you opted in to
unattended merge. The gate is only as good as that command. Details:
[workflow.md](workflow.md#human-review-command).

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
[CI overlap](#running-up-to-four-tickets-at-once-ci-overlap).
`"maxJobsInFlight"` accepts 1 to 4, and `"maxChildren"` (same keys, 1 to 4, never above the
repository's `maxJobsInFlight`, absent is 1) is how many of those tickets may have a Claude
session at once: opt-in, honoured only by `orch start --repo <path>`, and described in
[maxChildren](#several-claude-sessions-on-one-repository-maxchildren).
`"jobCheckouts"` (keyed by repository identity, an absolute path; on Windows write forward
slashes, `"D:/clones/my-app"`) names the checkout that repository's ticket jobs are
created from, for example a dedicated clone that stays on `main` while you work in another:

```json
{ "jobCheckouts": { "github.com/acme/my-app": "D:/clones/my-app" } }
```

`orch start`, `orch do`, and `orch factory dispatch --ticket` then create the job there whatever
checkout the ticket was filed from; an explicit `--repo` still wins, and tickets keep their
recorded checkout. The path must be a clone of that repository (its `origin` is the identity). If
it does not exist, is not a Git repository, or is a clone of something else, the entry is refused:
no ticket job of the repository is created (never in the recorded checkout instead), its open
tickets are blocked with the reason, and `orch status` shows it on a `jobs from` line. You edit
the key by hand; no command writes it (decision
[2026-12-26-job-checkout-setting](decisions/2026-12-26-job-checkout-setting.md)).
A Windows
`claude.cmd` shim is refused, because the prompt cannot be passed through `cmd.exe` safely.
Details and an example: [workflow.md](workflow.md#claude-code-configuration).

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
controller run, is in the [walkthrough](#a-walkthrough) and [Running a job without the controller](#running-a-job-without-the-controller). A job that stops records why on
itself (`runner.stopped`, next to a `runner.session` event per Claude session); decide a job that
needs a person on the dashboard, then `orch do <ticket>` continues the same job.

For work built by hand, `/review-local` runs the simplifier and every reviewer over the checkout's
uncommitted changes, applies their findings, and reviews once more, with no job or ticket.

For a small, low-risk ticket you choose (nothing classifies tickets for you),
`orch do <ticket> --fast` creates a fast job: one agent builds, verifies, and writes `build.md`,
then PR, CI, and merge as usual, with no spec, simplify, review, or approval. The gates still hold,
a risky diff is refused and escalates, and a fast job never turns into a full one. Refusals,
gates, and cancel: [workflow.md](workflow.md#fast-jobs).

Optional email reports when a job needs a person or merged, and of each controller session's end:
[Email reports](#email-reports).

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
  ([workflow.md](workflow.md#acceptance-items)).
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
  [completion.md](completion.md#enforced-and-cooperative-guarantees).

## Two repositories at once

Run one controller per repository, each in its own terminal:

```sh
orch start --repo ~/src/api     # terminal 1
orch start --repo ~/src/web     # terminal 2
orch status                     # one block per controller
orch stop --repo ~/src/api      # stop, stop next, and resume take --repo when several exist
```

Each still works one ticket at a time (up to four with opt-in CI overlap on for its repository),
and a second controller for the same repository (another clone or a worktree included) is refused,
as is `orch start` for the whole queue while any other runs. What changes when two run (decision
[2026-11-25-one-controller-per-repository](decisions/2026-11-25-one-controller-per-repository.md)):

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
Details: [Backup and restore](#backup-and-restore).
