# Tickets of one repository in parallel, each with its own Claude child: a goal, and how it is judged

Superseded in part: "until the build lands" by `2026-12-12-n-children-reachable-opt-in.md` (built: `maxJobsInFlight` and `maxChildren` 1 to 4, opt-in, default 1).

Ticket 0453. The person's decision of 2026-12-10: "two or more tickets of one repository should
run in parallel as well as tickets of separate repositories do." Revises
[2026-12-05-ci-overlap-stays-opt-in](2026-12-05-ci-overlap-stays-opt-in.md),
[2026-11-28-parallel-tickets-within-a-repository-reopened](2026-11-28-parallel-tickets-within-a-repository-reopened.md),
and [2026-11-25-one-controller-per-repository](2026-11-25-one-controller-per-repository.md), and
replaces, for this comparison, the judging rule of
[2026-12-02-ci-overlap-first-concurrent-mode](2026-12-02-ci-overlap-first-concurrent-mode.md#how-a-gain-is-judged).
It is asked for under the fifth fit criterion
([2026-11-28-fifth-fit-criterion-throughput](2026-11-28-fifth-fit-criterion-throughput.md)).

**This record changes direction and the judging rule. It changes no behaviour and permits
nothing:** until a build ticket lands, behaviour is that of `README.md` and `CLAUDE.md` (one
Claude child per controller, at most two tickets of a repository in flight at `maxJobsInFlight`
2, default 1).

## Goal

N tickets of one repository in flight, each with its own Claude child, is a goal to be built. It
is not designed here: the design is ticket 0458 ("Design N Claude children on one repository").

The reference it is judged against is **the same number of Claude children spread over separate
repositories**, which `orch` already runs (one controller per repository, each with its own
child), not serial work. The two cases share the machine's load, the one Claude account, and the
machine-wide verification lock. The one thing two tickets of one repository share that two
repositories do not is the base branch: a merge moves the base under the other job, which must
integrate it and prove its new head.

## What stays

Any design and any build under this record keeps all of:

- **Evidence pinned to one head.** Verification, review, and CI evidence stay bound to a commit;
  a job whose base moved delivers only after its branch contains the base and the checks passed
  on that head.
- **Integration and merge serial per repository**, through `mergeJob`.
- **No gate skipped or relaxed.**
- **Every wait and budget bounded.**
- **Single-job operation supported, and the default** until a measurement says otherwise. The
  default of `maxJobsInFlight` stays 1.

## What is revised

"One Claude child per controller" and "no two-builder mode", where the three records say them,
become "until the design ticket's build lands":

- [2026-12-05-ci-overlap-stays-opt-in](2026-12-05-ci-overlap-stays-opt-in.md): "Two-builder mode:
  do not proceed", and its
  [reopening conditions](2026-12-05-ci-overlap-stays-opt-in.md#what-would-reopen-the-two-builder-question),
  which no longer gate the design. Its other two decisions stand: the default is 1 and CI overlap
  stays opt-in.
- [2026-11-28-parallel-tickets-within-a-repository-reopened](2026-11-28-parallel-tickets-within-a-repository-reopened.md):
  the first mode's one Claude child at a time, and its note of 2026-12-05 that a mode with two
  builders is declined for now.
- [2026-11-25-one-controller-per-repository](2026-11-25-one-controller-per-repository.md): "one
  headless `claude -p "/factory <job>"` child per controller".

Nothing else in them is revised. Each carries a note of 2026-12-10 pointing here.

## How a result is judged

Same-repository parallel work is compared with cross-repository parallel work **at the same
number of live Claude children**, on the costs the shared base causes, and verification failure
is compared **at equal load**: a run that ran alone, one beside a child of another repository,
and one beside a child of the same repository. It is not compared with serial work, and the
whole-group rule of
[2026-12-02-ci-overlap-first-concurrent-mode](2026-12-02-ci-overlap-first-concurrent-mode.md#how-a-gain-is-judged)
("a gain that costs assurance or code quality is not a gain", read from the rates of two whole
groups) does not decide it.

Each measure, the `orch metrics` value it reads today ([metrics.md](../metrics.md)), and the value
it still needs. Every missing value is ticket 0454's ("orch metrics: compare work that ran alone,
beside a Claude child of another repository, and beside one of the same repository").

| measure                                  | exists today                                                                                                                             | does not exist yet (ticket 0454)                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Expected base reopens                    | [Overlap](../metrics.md#overlap) `Repeated stages`, which counts a reopen for a moved base together with a rework for a base integration | shared-base cost per delivered job, overlapped or not: expected reopens               |
| Re-verification after a base move        | `Cost: re-verification`, `Cost: base integration` ([Table](../metrics.md#table))                                                         | shared-base cost per delivered job, overlapped or not: re-verification count and time |
| Conflicts and material merges            | Overlap `Recorded`, `Conflicts`, `Material merges`                                                                                       | none                                                                                  |
| Repeated stages on overlapped deliveries | Overlap `Repeated stages`; `Cost: repeat visits`                                                                                         | none                                                                                  |
| Correctives blamed on overlapped jobs    | [Corrective tickets](../metrics.md#corrective-tickets) `Confirmed or inferred per 100`, over the whole cohort                            | shared-base cost per delivered job, overlapped or not: correctives blamed on the job  |
| Verification failure at equal load       | `Cost: failed and flaky`, `Flaky by rule`, `Failure by load` (buckets of `load.start.busy` only)                                         | verification failure by company: alone, another repository's child, the same one's    |
| Delivered work for the children that ran | `Delivered per active hour`, `Child time`                                                                                                | delivered per child hour by company                                                   |

The Overlap values are given per concurrency setting (`1`, `2`, `manual`). Base reopens by kind
is not an `orch metrics` value today: the 0291 report computed it by script from
`job.reopened` events. "The same number of live children" cannot be read from `orch metrics`
today either: `load.start.claudeChildren` is recorded on `verification.completed` and not
reported. So the comparison is not runnable before ticket 0454.

**Minimum sample.** A judgement needs at least 20 merged deliveries in each compared group at the
same number of live children, and at least 20 verification runs in each load group. Inside such
a sample, a difference of 3 events or fewer reads **"not shown"**, never "worse". Below the
minimum nothing is judged. The 20 is the threshold the 2026-12-05 record already uses; the 3 is
the size of the differences that decided it (1 to 3 events). Both are this record's figures, and
the design ticket (0458) may revise them, with its reason, before a result is judged.

**Note, 2026-12-12.** The design is [parallel-children.md](../parallel-children.md), decision
[2026-12-12-n-children-on-one-repository](2026-12-12-n-children-on-one-repository.md). It keeps
the list under "What stays" and does not revise the minimum sample or the "not shown" threshold.
Behaviour is unchanged until its build lands.

## Why the 2026-12-05 result does not block this

The 2026-12-05 result does not show that concurrency cost assurance. From
[ci-overlap-report.md](../ci-overlap-report.md)
([Result of Part 1](../ci-overlap-report.md#result-of-part-1),
[Part 2](../ci-overlap-report.md#part-2-a-second-claude-child)):

- **Load was that of serial work.** No setting-2 verification run met another Claude child: one
  child per controller, and no other controller beside it. 3 of 68 runs failed, all flagged
  `passed-on-rerun`.
- **The correctives are not on overlapped jobs.** The 3 inferred correctives are on two jobs,
  neither of which carries a `job.overlap` event.
- **The interventions are not concurrency causes:** `orch-rebuilt`, `ticket-open`, `needs-human`,
  and a cancel.
- **The gain is larger than the mode can explain.** Delivered per active hour rose from 0.50 to
  0.74 (+48%), more than reclaiming CI wait can give with CI at 17% of stage time
  ([2026-11-28-parallel-tickets-within-a-repository-reopened](2026-11-28-parallel-tickets-within-a-repository-reopened.md)),
  while ticket mix, orch builds, and builder models all differed between the views
  ([What is not comparable](../ci-overlap-report.md#what-is-not-comparable)). The report marks
  every difference provisional, on 25 to 27 jobs.
- **The rule let one to three events decide.** It compares whole-group rates, so differences of
  one to three events on such samples made the result negative.
- **Waiting does not meet the reopening conditions.** They ask for at least 20 merged setting-2
  jobs finished after the cut-off. Read on 2026-12-10 for ticket 0453, only 5 had finished since
  (`orch metrics --max-in-flight 2 --since 2026-12-05T18:00:00Z`).
