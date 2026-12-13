# N children report (ticket 0486)

**Period.** Every job, of every repository, that finished (completed or cancelled) before the
cut-off **2026-12-13T10:20:00Z** (UTC). The values that compare work by its company start later
than the jobs do:

- **By company** (`failureByCompany`, `deliveredByCompany`): from the first recorded
  `otherChildRepos`, on a `verification.completed` at 2026-12-12T16:23:47Z and on a
  `runner.session` at 2026-12-12T16:32:29Z (script). Earlier runs and jobs are in `of` and in no
  group.
- **Shared-base cost** (`sharedBaseCost`): from its `coverageFrom`, 2026-12-04T03:25:02Z.
- **N children reachable:** the first controller session with `maxChildren` above 1 started
  2026-12-13T07:29:38Z (the slot's `sessions.jsonl`); every one so far is at 2 and 2 on
  `github.com/jonborchardt/orch`.

A one-time snapshot, not a living page, in the form of [ci-overlap-report.md](ci-overlap-report.md).
It answers, from recorded data only, what the records show at each number of live Claude
children when work of one repository is set against work of separate repositories, and whether
that comparison can be judged yet. The design is [parallel-children.md](parallel-children.md)
(step 6 of its [Tickets](parallel-children.md#10-tickets)); the decision it supports is
[2026-12-13-n-children-evaluation](decisions/2026-12-13-n-children-evaluation.md).

This job (job-97112551, ticket 0486) is itself work of this repository at `maxJobsInFlight` 2 and
`maxChildren` 2, in controller session `5407e29e` beside job-7f1bb569 (ticket 0488). Both were
unfinished at the cut-off, so neither is in any figure.

## Sources and commands

All read-only, installed `orch` 0.1.0, run from any directory on **2026-12-13** between 10:23Z
and 10:45Z. `R=github.com/jonborchardt/orch`, `U=2026-12-13T10:20:00Z`.

```sh
orch metrics --until $U --json                                   # every repository ("all")
orch metrics --repo $R --until $U --json                         # this repository ("orch")
for n in 1 2 3 4; do                                             # per maxJobsInFlight
  orch metrics --repo $R --max-in-flight $n --until $U --json
done
for r in <second-repository> video-knowledge resumebuilder drive-backup strudel-pack strudel-bench \
         kai-portfolio blog retire-sim; do                       # every other repository with runs
  orch metrics --repo github.com/jonborchardt/$r --until $U --json
done
# Figures orch metrics does not print: every job's events, then the appendix script over them
# and every controller slot's sessions.jsonl.
mkdir -p events
for id in $(orch factory list --json | node -e "for (const j of JSON.parse(require('fs').readFileSync(0))) console.log(j.id)"); do
  orch job events "$id" --limit 100000 --json > "events/$id.json"
done
node nchildren.mjs events "<orch data directory>"
```

`orch factory list --json` listed 451 jobs over 10 repositories. The script drops every event
recorded at or after the cut-off. Below, **all** is the first command's output and **orch** the
second's; a value without a command is the JSON value of that name in that output, and "script"
is the appendix script. A `null` is printed n/a, never 0.

## The judging rule

From [2026-12-10-same-repository-parallel-is-a-goal](decisions/2026-12-10-same-repository-parallel-is-a-goal.md#how-a-result-is-judged),
quoted:

> Same-repository parallel work is compared with cross-repository parallel work **at the same
> number of live Claude children**, on the costs the shared base causes, and verification failure
> is compared **at equal load**: a run that ran alone, one beside a child of another repository,
> and one beside a child of the same repository. It is not compared with serial work, and the
> whole-group rule of
> [2026-12-02-ci-overlap-first-concurrent-mode](decisions/2026-12-02-ci-overlap-first-concurrent-mode.md#how-a-gain-is-judged)
> ("a gain that costs assurance or code quality is not a gain", read from the rates of two whole
> groups) does not decide it.

> **Minimum sample.** A judgement needs at least 20 merged deliveries in each compared group at
> the same number of live children, and at least 20 verification runs in each load group. Inside
> such a sample, a difference of 3 events or fewer reads **"not shown"**, never "worse". Below the
> minimum nothing is judged.

So `same-repo` is set against `other-repo` only at the same `byChildren` number (2, 3, or 4). For
verification failure, `alone` is the equal-load reference at every number: `orch metrics` does not
split it, and its runs had no other live child. No figure below is set against serial work or
against `maxJobsInFlight` 1, and no delivery or per-child-hour figure of `alone` is a result. The
design ([parallel-children.md, Go or no-go](parallel-children.md#go-or-no-go)) and decision
[2026-12-12-n-children-on-one-repository](decisions/2026-12-12-n-children-on-one-repository.md)
keep the 20 and the 3 unchanged.

## Measured

### Verification failure by company

`failureByCompany`: all `n` 25 of `of` 1,148; orch 25 of 829. The two outputs give the same
groups: every covered run is of this repository.

| group        | `byChildren` | `runs` | `failed` | `changed` | `flaky.n` of `flaky.covered` |
| ------------ | ------------ | ------ | -------- | --------- | ---------------------------- |
| `alone`      | (not split)  | 23     | 1        | 0         | 1 of 23                      |
| `other-repo` | (group)      | n/a    | n/a      | n/a       | n/a                          |
| `other-repo` | 1            | n/a    | n/a      | n/a       | n/a                          |
| `other-repo` | 2            | n/a    | n/a      | n/a       | n/a                          |
| `other-repo` | 3            | n/a    | n/a      | n/a       | n/a                          |
| `other-repo` | 4            | n/a    | n/a      | n/a       | n/a                          |
| `same-repo`  | (group)      | 2      | 0        | 0         | 0 of 2                       |
| `same-repo`  | 1            | n/a    | n/a      | n/a       | n/a                          |
| `same-repo`  | 2            | 2      | 0        | 0         | 0 of 2                       |
| `same-repo`  | 3            | n/a    | n/a      | n/a       | n/a                          |
| `same-repo`  | 4            | n/a    | n/a      | n/a       | n/a                          |

### Delivered per child hour by company

`deliveredByCompany`: all `n` 11 of `of` 377; orch 11 of 270, the same groups.

| group        | `byChildren` | `jobs` | `delivered` | `childHours` | `perChildHour` |
| ------------ | ------------ | ------ | ----------- | ------------ | -------------- |
| `alone`      | (not split)  | 9      | 9           | 11.51        | 0.78           |
| `other-repo` | (group)      | n/a    | n/a         | n/a          | n/a            |
| `other-repo` | 1            | n/a    | n/a         | n/a          | n/a            |
| `other-repo` | 2            | n/a    | n/a         | n/a          | n/a            |
| `other-repo` | 3            | n/a    | n/a         | n/a          | n/a            |
| `other-repo` | 4            | n/a    | n/a         | n/a          | n/a            |
| `same-repo`  | (group)      | 2      | 2           | 3.99         | 0.50           |
| `same-repo`  | 1            | n/a    | n/a         | n/a          | n/a            |
| `same-repo`  | 2            | 2      | 2           | 3.99         | 0.50           |
| `same-repo`  | 3            | n/a    | n/a         | n/a          | n/a            |
| `same-repo`  | 4            | n/a    | n/a         | n/a          | n/a            |

The `alone` and `same-repo` rows stand side by side only because the command prints them so; the
judging rule sets neither against the other, and no conclusion is drawn from them.

### Shared-base cost

**`sharedBaseCost` is not split by the number of live children.** `orch metrics` gives it per
`maxJobsInFlight` group (`byMaxInFlight`, ticket 0484), and that is the split reported here. A
split by the number of live children is **not available**: no `orch metrics` value gives it, and
this report adds none. A `maxJobsInFlight` group is not a number of children: at
`maxJobsInFlight` 2 a run may have had one child (CI overlap) or two.

Each value is a mean per job of the group (`expectedReopens`, `reverifications`,
`reverificationMs`, `conflicts`, `materialMerges`, `repeatedStages`, `correctives`);
`reverificationTimed` is `n of of`. All: `n` 138 of `of` 393, `coverageFrom`
2026-12-04T03:25:02.298Z. Orch: `n` 108 of 291, the same `coverageFrom`.

| view | group         | side             | `jobs` | `expectedReopens` | `reverifications` | `reverificationMs` | timed    | `conflicts` | `materialMerges` | `repeatedStages` | `correctives` |
| ---- | ------------- | ---------------- | ------ | ----------------- | ----------------- | ------------------ | -------- | ----------- | ---------------- | ---------------- | ------------- |
| all  | (total)       | `mergedUnder`    | 34     | 0.18              | 1.59              | 395477             | 54 of 54 | 0.12        | 0.06             | 5.26             | 0.03          |
| all  | (total)       | `notMergedUnder` | 104    | 0.00              | 0.79              | 198692             | 82 of 82 | 0.00        | 0.00             | 2.00             | 0.07          |
| all  | `1`           | `mergedUnder`    | 18     | 0.11              | 1.72              | 470946             | 31 of 31 | 0.11        | 0.11             | 6.33             | 0.06          |
| all  | `1`           | `notMergedUnder` | 86     | 0.00              | 0.80              | 213732             | 69 of 69 | 0.00        | 0.00             | 1.90             | 0.06          |
| all  | `2`           | `mergedUnder`    | 14     | 0.29              | 1.36              | 277658             | 19 of 19 | 0.07        | 0.00             | 2.36             | 0.00          |
| all  | `2`           | `notMergedUnder` | 18     | 0.00              | 0.72              | 126834             | 13 of 13 | 0.00        | 0.00             | 2.50             | 0.11          |
| all  | `3`           | both             | n/a    | n/a               | n/a               | n/a                | n/a      | n/a         | n/a              | n/a              | n/a           |
| all  | `4`           | both             | n/a    | n/a               | n/a               | n/a                | n/a      | n/a         | n/a              | n/a              | n/a           |
| all  | `manual`      | `mergedUnder`    | 2      | 0.00              | 2.00              | 540986             | 4 of 4   | 0.50        | 0.00             | 16.00            | 0.00          |
| all  | `manual`      | `notMergedUnder` | n/a    | n/a               | n/a               | n/a                | n/a      | n/a         | n/a              | n/a              | n/a           |
| orch | (total)       | `mergedUnder`    | 31     | 0.19              | 1.58              | 347215             | 49 of 49 | 0.13        | 0.03             | 5.23             | 0.03          |
| orch | (total)       | `notMergedUnder` | 77     | 0.00              | 0.87              | 171458             | 67 of 67 | 0.00        | 0.00             | 2.35             | 0.09          |
| orch | `1`           | `mergedUnder`    | 15     | 0.13              | 1.73              | 386299             | 26 of 26 | 0.13        | 0.07             | 6.47             | 0.07          |
| orch | `1`           | `notMergedUnder` | 59     | 0.00              | 0.92              | 185072             | 54 of 54 | 0.00        | 0.00             | 2.31             | 0.08          |
| orch | `2`, `manual` | both             | as all | as all            | as all            | as all             | as all   | as all      | as all           | as all           | as all        |
| orch | `3`, `4`      | both             | n/a    | n/a               | n/a               | n/a                | n/a      | n/a         | n/a              | n/a              | n/a           |

No `sharedBaseCost` group compares `same-repo` with `other-repo`, so none of these rows is a
result under the judging rule; they are printed because the ticket names them.

### Overlap, waits, and reruns

`overlap` per concurrency group (`merged`, `recorded`, `shared.n` of `shared.of` with `per100`,
`unreadable`, `conflicts`, `material`, `repeated`):

| view | group    | `merged` | `recorded` | `shared`       | `unreadable` | `conflicts` | `material` | `repeated` |
| ---- | -------- | -------- | ---------- | -------------- | ------------ | ----------- | ---------- | ---------- |
| all  | `1`      | 336      | 18         | 9 of 18 (50.0) | 0            | 2           | 2          | 4          |
| all  | `2`      | 32       | 14         | 7 of 14 (50.0) | 0            | 1           | 0          | 4          |
| all  | `3`      | 0        | 0          | 0 of 0 (n/a)   | 0            | 0           | 0          | 0          |
| all  | `4`      | 0        | 0          | 0 of 0 (n/a)   | 0            | 0           | 0          | 0          |
| all  | `manual` | 25       | 2          | 1 of 2 (50.0)  | 0            | 1           | 0          | 0          |
| orch | `1`      | 234      | 15         | 8 of 15 (53.3) | 0            | 2           | 1          | 3          |
| orch | `2`      | 32       | 14         | 7 of 14 (50.0) | 0            | 1           | 0          | 4          |
| orch | `3`, `4` | 0        | 0          | 0 of 0 (n/a)   | 0            | 0           | 0          | 0          |
| orch | `manual` | 25       | 2          | 1 of 2 (50.0)  | 0            | 1           | 0          | 0          |

| value                                                       | all                                           | orch                                        |
| ----------------------------------------------------------- | --------------------------------------------- | ------------------------------------------- |
| `verificationWait` `medianMs` / `p90Ms` (`n` of `of`)       | 0 / 40287 (585 of 1,148)                      | 0 / 0 (409 of 829)                          |
| `buildSplit` `executionMs` / `waitMs` / `agentMs` (n of of) | 104207810 / 18174444 / 676646981 (315 of 633) | 46297492 / 1692802 / 457316170 (235 of 478) |
| `buildSplit.waitMs` share of the three                      | 2.27%                                         | 0.34%                                       |
| `verification.rerunUnderLoad` `runs` / `passed`             | 0 / 0                                         | 0 / 0                                       |
| `childWait` `medianMs` / `p90Ms` (`n` of `of`)              | 0 / 0 (342 of 793)                            | 0 / 0 (298 of 638)                          |

### This repository per `maxJobsInFlight`

`orch metrics --repo $R --max-in-flight <n> --until $U --json`:

| `--max-in-flight` | `jobs.finished` | verification runs | `failureByCompany` `n` of `of`          | `deliveredByCompany` `n` of `of` | `childWait` `medianMs` / `p90Ms` (n of of) |
| ----------------- | --------------- | ----------------- | --------------------------------------- | -------------------------------- | ------------------------------------------ |
| 1                 | 239             | 585               | 21 of 585 (all `alone`)                 | 9 of 239 (all `alone`)           | 0 / 0 (220 of 557)                         |
| 2                 | 33              | 92                | 4 of 92 (`alone` 2, `same-repo` 2 at 2) | 2 of 33 (`same-repo` 2 at 2)     | 0 / 1422933 (78 of 81)                     |
| 3                 | 0               | 0                 | 0 of 0                                  | 0 of 0                           | n/a / n/a (0 of 0)                         |
| 4                 | 0               | 0                 | 0 of 0                                  | 0 of 0                           | n/a / n/a (0 of 0)                         |

## Minimum sample

One row per compared cell: its count, the 20 the rule asks, and the shortfall. A cell whose value
is `null` has no covered member and is counted as none.

| cell                                         | count     | required | shortfall   |
| -------------------------------------------- | --------- | -------- | ----------- |
| deliveries `same-repo` at 2 (`delivered`)    | 2         | 20       | short by 18 |
| deliveries `other-repo` at 2 (`delivered`)   | n/a, none | 20       | short by 20 |
| deliveries `same-repo` at 3                  | n/a, none | 20       | short by 20 |
| deliveries `other-repo` at 3                 | n/a, none | 20       | short by 20 |
| deliveries `same-repo` at 4                  | n/a, none | 20       | short by 20 |
| deliveries `other-repo` at 4                 | n/a, none | 20       | short by 20 |
| verification runs `same-repo` at 2 (`runs`)  | 2         | 20       | short by 18 |
| verification runs `other-repo` at 2 (`runs`) | n/a, none | 20       | short by 20 |
| verification runs `same-repo` at 3           | n/a, none | 20       | short by 20 |
| verification runs `other-repo` at 3          | n/a, none | 20       | short by 20 |
| verification runs `same-repo` at 4           | n/a, none | 20       | short by 20 |
| verification runs `other-repo` at 4          | n/a, none | 20       | short by 20 |
| verification runs `alone` (whole group)      | 23        | 20       | met         |

Pooled group totals, beside the table and judging nothing: `same-repo` 2 deliveries and 2 runs,
`other-repo` none of either.

## Result

| number of live children | deliveries compared              | verification failure compared                | result         |
| ----------------------- | -------------------------------- | -------------------------------------------- | -------------- |
| 2                       | `same-repo` 2, `other-repo` none | `same-repo` 2, `other-repo` none, `alone` 23 | **not judged** |
| 3                       | none, none                       | none, none, `alone` 23                       | **not judged** |
| 4                       | none, none                       | none, none, `alone` 23                       | **not judged** |

Below the minimum nothing is judged, so no comparison here has a direction. The short cells are
every `same-repo` and `other-repo` cell, by 18 or 20; only `alone` reaches 20. `other-repo` is
empty at every number: in the covered period no two controllers of different repositories had a
child alive at the same time.

## Reopening conditions of the verification lock

The three conditions of
[2026-12-03-verification-lock-stays-strict](decisions/2026-12-03-verification-lock-stays-strict.md#what-would-reopen-this),
as [parallel-children.md, "8. Verification"](parallel-children.md#8-verification) words them.
Each asks for a window of at least 100 verification runs with wait and load recorded.

1. **The lock's cost**, every repository (all). `verificationWait.p90Ms` 40287 against 300000;
   `buildSplit.waitMs` 2.27% of `executionMs + waitMs + agentMs` against 5%. Window: 585 runs
   with a wait (`verificationWait` `n`), against 100 asked. **Not met.**
2. **Failure by load**, per repository (`failureByLoad`, each repository's own command). At least
   30 runs at `>=0.8` in each of two repositories, and in both a `>=0.8` rate at least twice the
   `<0.5` rate:

   | repository        | runs with a load (`n` of `of`) | `>=0.8` failed of runs | `<0.5` failed of runs |
   | ----------------- | ------------------------------ | ---------------------- | --------------------- |
   | orch              | 409 of 829                     | 1 of 10 (0.10)         | 15 of 380 (0.04)      |
   | second repository | 139 of 281                     | 10 of 19 (0.53)        | 29 of 112 (0.26)      |
   | video-knowledge   | 11 of 14                       | 0 of 0 (n/a)           | 2 of 8 (0.25)         |
   | drive-backup      | 6 of 6                         | 0 of 0 (n/a)           | 2 of 6 (0.33)         |
   | strudel-bench     | 5 of 5                         | 0 of 0 (n/a)           | 1 of 5 (0.20)         |
   | retire-sim        | 4 of 4                         | 0 of 0 (n/a)           | 0 of 2 (0.00)         |
   | resumebuilder     | 3 of 3                         | 0 of 0 (n/a)           | 0 of 3 (0.00)         |
   | blog              | 2 of 2                         | 0 of 0 (n/a)           | 0 of 1 (0.00)         |
   | kai-portfolio     | 2 of 2                         | 0 of 1 (0.00)          | 0 of 1 (0.00)         |
   | strudel-pack      | 2 of 2                         | 0 of 0 (n/a)           | 0 of 2 (0.00)         |

   No repository has 30 runs at `>=0.8` (the most is 19). Window: 409 and 139 runs in the two
   largest, against 100 asked; every other repository under 100. **Not met.**

3. **Runs that fail beside another child.**
   - _As written_ (script, every `verification.completed` with `claudeChildren` at start and
     end): 12 runs rose from `<= 1` to `>= 2`, which is 12 of 414 runs with start `<= 1` (2.9%),
     against at least 30 runs and 20%; they failed 5 of 12, against 17 of 402 for runs with start
     and end `<= 1`. Window: 583 runs with load at both points, against 100 asked. **Not met**
     (too few runs rose, and too small a share).
   - _As the design reads it:_ `failureByCompany` `same-repo` 2 covered runs (0 failed) and
     `alone` 23 (1 failed), against 30 each; `verification.rerunUnderLoad` 0 runs, so "fewer than
     half passing" has no value. Window: 25 covered runs (`failureByCompany` `n`), against 100
     asked. **Not met.**

## Base movement

`orch metrics` has no value for either figure; both are the appendix script over `orch job
events` of every job, before the cut-off.

- **Jobs that reached `base-moving` for expected reopens:** **0**. Source: `runner.stopped` events
  with `code: base-moving` whose reason names orch's own merges ("(expected)"). There is no
  `runner.stopped` with `code: base-moving` of either kind.
- **Largest number of `job.reopened` events of kind `expected` on one job:** **1**, on each of
  six jobs (job-0ad403b9, job-13de52a4, job-21fb8173, job-2c31a12e, job-7d698c1e, job-d32356c7;
  6 such events in all). Source: `job.reopened` with `kind: expected`.

Against the bounds of [parallel-children.md, "7. Base movement"](parallel-children.md#7-base-movement):
L minus 1 per time in flight is 1 at L 2 and 3 at L 4, and the budget over a job's life is
`MAX_EXPECTED_BASE_REOPENS` 6. The largest recorded count, 1, is within both. No job has run at
L 3 or 4.

## No-go events

Each event of [parallel-children.md, "Go or no-go"](parallel-children.md#go-or-no-go), read over
the three controller sessions with `maxChildren` above 1 (all at 2 and 2 on this repository):
`fdd25a21` (07:29:38Z, ended at once, no ready ticket), `800f7a21` (07:34:34Z to 10:13:14Z, with
one `orch stop` and one `orch resume`), and `5407e29e` (from 10:13:26Z, still running at the
cut-off). The children are the `runner.session` events whose `controllerSession` is one of them,
each spanning its `seconds` before its `createdAt` (script).

| no-go event                                                  | what was read                                                                                                                                       | what it shows                                                                                                                                                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| More children alive than the limit                           | the spans of the 8 children of the sessions; `children` on each `runner.session`                                                                    | none: at most 2 at once in `800f7a21` and in `5407e29e`, limit 2; `children` never above 2                                                                                                                             |
| Two children on one job                                      | overlapping spans of one job                                                                                                                        | none                                                                                                                                                                                                                   |
| An unverified merge                                          | `pr.merged` of the sessions' jobs                                                                                                                   | none: 2 merges (job-e9f43552 09:31:27Z, job-ad18021b 10:12:58Z), both `verified: true`                                                                                                                                 |
| Two merges at once                                           | the same `pr.merged` instants; a merge call's start is not recorded                                                                                 | none recorded: the two merges are 41 minutes apart                                                                                                                                                                     |
| A child alive after its controller's stop                    | the `runner.session` events at the `orch stop` of `800f7a21` (08:02:11Z) and the `resume` line 11 s later                                           | both children recorded `outcome: stopped`, `signal: SIGTERM`, before the session's `end`; `orch resume` ran its orphan check and relaunched both. Whether a process outlived that is **not readable from the records** |
| A job or session repaired by hand                            | the actors of every event of the sessions' jobs                                                                                                     | every event is `orch-runner` except two `mail.sent` with no actor; a repair outside `orch` (a file edit, a killed process) is **not readable from the records**                                                        |
| An entry lost                                                | the `take` and `end` lines of `800f7a21`; the jobs' ends                                                                                            | none: tickets 490 and 489 were taken, the `end` line says `attempted 2, done 2`, and both jobs carry `job.completed` and a verified merge                                                                              |
| A child failing on a lock of the shared Git common directory | every event of the sessions' jobs searched for a Git lock message (`index.lock`, a `.lock` under `.git`, "Unable to create", "another git process") | none found. A failure whose text was not kept in `stderrTail` or the result is **not readable from the records**                                                                                                       |

**No no-go event is found** in the records; three of the eight can be read only in part, as
marked.

**The watched run at 2 and 2 is not recorded as done.** No document, decision, or ticket records
it. What the records of session `800f7a21` show against its description:

- a ticket delivered while another ticket's child ran: yes, job-e9f43552 (ticket 0490) merged at
  09:31:27Z while job-ad18021b's child ran (08:02:24Z to 09:49:38Z);
- one job reopened by the other's merge or integrating it at delivery: yes, job-ad18021b
  integrated a base at 09:41:11Z whose head was job-e9f43552's merge commit `56f4cb2`
  (`integration.started`, `pr.merged`, `job.overlap`); no job was reopened;
- `orch stop` with two children alive: yes, 08:02:11Z, both children `stopped`;
- `orch resume` with two children: the resume at 08:02:22Z continued both entries, and both had a
  child again within 2 s;
- `orch stop next` with two children alive: **not shown**. The request is first read at 10:04:30Z
  (an `admission` line refused by `stop.next`); job-e9f43552 had merged at 09:31Z, so at most one
  child was alive from then on;
- a person present: **not readable from the records**.

Whether the run took place as the design describes is a person's call.

## Not measured

- **`sharedBaseCost` by number of live children.** Not available; see
  [Shared-base cost](#shared-base-cost).
- **Any cross-repository work at the same number of children.** `other-repo` is `null` at every
  number in both outputs.
- **Work at 3 or 4 children.** No session has run with `maxChildren` above 2.
- **Verification under load reruns.** `verification.rerunUnderLoad` has 0 runs.
- **Company before 2026-12-12T16:23Z.** Runs and jobs recorded before `otherChildRepos` existed
  are in `of` and in no group (1,123 of 1,148 runs, 366 of 377 jobs).

## Limits

- Every figure is one instant's; a later reading gives later numbers.
- `alone` can be overstated: a child that lived only between the two recorded points is missed
  ([metrics.md, Company](metrics.md#company)).
- Every same-repository figure is from one repository, `github.com/jonborchardt/orch`, on one
  machine, on one orch build (`d9abb70`).
- The spans of children in the no-go reads come from whole seconds (`seconds`), so two spans that
  touch within a second may read as overlapping or not.

## Appendix: script

`nchildren.mjs`, run as shown above. It reads only the saved event files and every controller
slot's `sessions.jsonl`. It is printed here and not committed.

```js
// node nchildren.mjs <events dir> <orch data directory>
// Read-only: the saved `orch job events --json` files and every controller slot's sessions.jsonl.
import fs from 'node:fs';
import path from 'node:path';
const [dir, data] = process.argv.slice(2);
const UNTIL = '2026-12-13T10:20:00.000Z';
const ms = (t) => Date.parse(t);
const events = fs
  .readdirSync(dir)
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
  .filter((e) => e.createdAt < UNTIL);
const of = (type) => events.filter((e) => e.type === type);

// Base movement: base-moving stops for expected moves, and expected reopens per job.
const stops = of('runner.stopped').filter((e) => e.payload.code === 'base-moving');
const expectedStops = stops.filter((e) => /\(expected\)/.test(e.payload.reason ?? ''));
console.log(
  `== base-moving: ${stops.length} runner.stopped events on ${new Set(stops.map((e) => e.jobId)).size} jobs;` +
    ` for expected moves ${expectedStops.length} events on ${new Set(expectedStops.map((e) => e.jobId)).size} jobs`,
);
const reopens = {};
for (const e of of('job.reopened').filter((e) => e.payload.kind === 'expected'))
  reopens[e.jobId] = (reopens[e.jobId] ?? 0) + 1;
const most = Math.max(0, ...Object.values(reopens));
console.log(
  `== job.reopened kind expected: ${Object.values(reopens).reduce((a, n) => a + n, 0)} events on ${Object.keys(reopens).length} jobs;` +
    ` largest on one job ${most} (${Object.keys(reopens)
      .filter((j) => reopens[j] === most)
      .join(', ')})`,
);

// Where company evidence starts: the first recorded otherChildRepos.
const firstAt = (xs) => xs.map((e) => e.createdAt).sort()[0] ?? 'none';
console.log(
  `== otherChildRepos first on verification.completed ${firstAt(of('verification.completed').filter((e) => e.payload.load?.start?.otherChildRepos))}, on runner.session ${firstAt(of('runner.session').filter((e) => e.payload.otherChildRepos))}`,
);

// Condition 3 of 2026-12-03-verification-lock-stays-strict as written.
const runs = of('verification.completed').filter(
  (e) =>
    e.payload.load?.start?.claudeChildren != null && e.payload.load?.end?.claudeChildren != null,
);
const rose = runs.filter(
  (e) => e.payload.load.start.claudeChildren <= 1 && e.payload.load.end.claudeChildren >= 2,
);
const startLow = runs.filter((e) => e.payload.load.start.claudeChildren <= 1);
const none = runs.filter(
  (e) => e.payload.load.start.claudeChildren <= 1 && e.payload.load.end.claudeChildren <= 1,
);
const failed = (xs) => xs.filter((e) => e.payload.status === 'failed').length;
console.log(
  `== condition 3 as written: ${runs.length} runs with claudeChildren at start and end; rose ${rose.length}` +
    ` of ${startLow.length} with start <= 1, failing ${failed(rose)} of ${rose.length};` +
    ` start and end <= 1 failing ${failed(none)} of ${none.length}`,
);

// The controller sessions run with maxChildren above 1, from the session logs.
const logs = [path.join(data, 'sessions.jsonl')];
for (const k of fs.readdirSync(path.join(data, 'runners')))
  logs.push(path.join(data, 'runners', k, 'sessions.jsonl'));
const lines = logs
  .filter((f) => fs.existsSync(f))
  .flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse))
  .filter((l) => l.at < UNTIL);
const limit = {};
for (const l of lines) if ((l.maxChildren ?? 1) > 1) limit[l.session] = l.maxChildren;
console.log('== sessions with maxChildren above 1', limit);
for (const l of lines.filter((l) => limit[l.session]))
  console.log(
    ' ',
    l.at,
    l.kind,
    l.ticket ?? '',
    l.admitted ?? '',
    l.refusedBy ?? '',
    l.code ?? '',
    l.reason ?? '',
    l.build?.slice(0, 7) ?? '',
  );

// No-go reads over the children of those sessions (a runner.session event closes a child's span).
const kids = of('runner.session')
  .filter((e) => limit[e.payload.controllerSession])
  .map((e) => ({
    e,
    from: ms(e.createdAt) - e.payload.seconds * 1000,
    to: ms(e.createdAt),
  }));
for (const k of kids)
  console.log(
    '  child',
    k.e.jobId,
    new Date(k.from).toISOString(),
    k.e.createdAt,
    k.e.payload.outcome,
    k.e.payload.signal ?? '',
    'children at start',
    k.e.payload.children,
  );
for (const s of Object.keys(limit)) {
  const mine = kids.filter((k) => k.e.payload.controllerSession === s);
  const peak = Math.max(
    0,
    ...mine.map((k) => mine.filter((o) => o.from <= k.from && k.from < o.to).length),
  );
  console.log(
    `  session ${s}: ${mine.length} children, most alive at once ${peak} (limit ${limit[s]})`,
  );
}
const twoOnOneJob = kids.filter((k) =>
  kids.some((o) => o !== k && o.e.jobId === k.e.jobId && o.from < k.to && k.from < o.to),
);
console.log(`  two children on one job at once: ${twoOnOneJob.length}`);
const jobs = new Set(kids.map((k) => k.e.jobId));
const merges = of('pr.merged').filter((e) => jobs.has(e.jobId) && e.payload.ok);
for (const m of merges)
  console.log(
    '  merge',
    m.jobId,
    m.createdAt,
    'verified',
    m.payload.verified,
    'commit',
    m.payload.mergeCommit.slice(0, 7),
  );
const lockText = /index\.lock|\.git[\\/].*\.lock|Unable to create .*lock|another git process/i;
const lockHits = events.filter(
  (e) => jobs.has(e.jobId) && lockText.test(JSON.stringify(e.payload)),
);
console.log(`  events of these jobs naming a Git lock: ${lockHits.length}`);
const actors = {};
for (const e of events.filter((e) => jobs.has(e.jobId)))
  actors[e.actor] = (actors[e.actor] ?? 0) + 1;
console.log('  actors on these jobs', actors);
for (const e of events.filter((e) => jobs.has(e.jobId) && e.actor !== 'orch-runner'))
  console.log('  not by orch-runner:', e.jobId, e.createdAt, e.type, e.actor);
for (const j of jobs)
  console.log(
    '  job',
    j,
    'reopened',
    events.filter((e) => e.jobId === j && e.type === 'job.reopened').map((e) => e.payload.kind),
    'overlap',
    events
      .filter((e) => e.jobId === j && e.type === 'job.overlap')
      .map((e) => e.payload.merges.map((m) => m.jobId)),
    'integrated base',
    events
      .filter((e) => e.jobId === j && e.type === 'integration.started')
      .map((e) => `${e.payload.baseSha.slice(0, 7)} at ${e.createdAt}`),
    'ended',
    events
      .filter((e) => e.jobId === j && /^job\.(completed|cancelled)$/.test(e.type))
      .map((e) => e.type),
  );
```

Its output at the cut-off:

```text
== base-moving: 0 runner.stopped events on 0 jobs; for expected moves 0 events on 0 jobs
== job.reopened kind expected: 6 events on 6 jobs; largest on one job 1 (job-0ad403b9, job-13de52a4, job-21fb8173, job-2c31a12e, job-7d698c1e, job-d32356c7)
== otherChildRepos first on verification.completed 2026-12-12T16:23:47.420Z, on runner.session 2026-12-12T16:32:29.125Z
== condition 3 as written: 583 runs with claudeChildren at start and end; rose 12 of 414 with start <= 1, failing 5 of 12; start and end <= 1 failing 17 of 402
== sessions with maxChildren above 1 {
  'fdd25a21-46df-4996-81b9-22e424ac55a0': 2,
  '800f7a21-5d09-4d91-a3f0-bc38b96a2d86': 2,
  '5407e29e-9d0d-4699-b490-a7368af98d87': 2
}
  2026-12-13T07:29:38.878Z start      d9abb70
  2026-12-13T07:29:41.401Z end    finished no ready ticket is left d9abb70
  2026-12-13T07:34:34.388Z start      d9abb70
  2026-12-13T07:34:35.901Z take 490 false
  2026-12-13T07:34:46.076Z take 489 true
  2026-12-13T08:02:11.808Z end    stopped stopped on request; orch resume continues the session d9abb70
  2026-12-13T08:02:22.886Z resume      d9abb70
  2026-12-13T08:02:22.898Z take 490 false
  2026-12-13T08:02:22.950Z take 489 false
  2026-12-13T09:25:25.654Z admission 490 false [ 'inFlight' ]
  2026-12-13T10:04:30.358Z admission 489 false [ 'stop.next' ]
  2026-12-13T10:13:14.239Z end    finished stopped after the current ticket (orch stop next) d9abb70
  2026-12-13T10:13:26.190Z start      d9abb70
  2026-12-13T10:13:27.036Z take 488 false
  2026-12-13T10:13:55.019Z take 486 true
  child job-7f1bb569 2026-12-13T10:13:28.219Z 2026-12-13T10:17:54.219Z exited  children at start 1
  child job-97112551 2026-12-13T10:13:56.440Z 2026-12-13T10:16:31.440Z exited  children at start 2
  child job-ad18021b 2026-12-13T07:34:48.303Z 2026-12-13T08:02:11.303Z stopped SIGTERM children at start 2
  child job-ad18021b 2026-12-13T08:02:24.724Z 2026-12-13T09:49:38.724Z exited  children at start 2
  child job-ad18021b 2026-12-13T10:04:30.408Z 2026-12-13T10:12:46.408Z exited  children at start 1
  child job-e9f43552 2026-12-13T07:34:37.784Z 2026-12-13T08:02:10.784Z stopped SIGTERM children at start 1
  child job-e9f43552 2026-12-13T08:02:23.210Z 2026-12-13T09:05:17.210Z exited  children at start 1
  child job-e9f43552 2026-12-13T09:25:27.471Z 2026-12-13T09:31:15.471Z exited  children at start 2
  session fdd25a21-46df-4996-81b9-22e424ac55a0: 0 children, most alive at once 0 (limit 2)
  session 800f7a21-5d09-4d91-a3f0-bc38b96a2d86: 6 children, most alive at once 2 (limit 2)
  session 5407e29e-9d0d-4699-b490-a7368af98d87: 2 children, most alive at once 2 (limit 2)
  two children on one job at once: 0
  merge job-ad18021b 2026-12-13T10:12:58.139Z verified true commit 164db34
  merge job-e9f43552 2026-12-13T09:31:27.336Z verified true commit 56f4cb2
  events of these jobs naming a Git lock: 0
  actors on these jobs { 'orch-runner': 245, null: 2 }
  not by orch-runner: job-ad18021b 2026-12-13T10:13:14.225Z mail.sent null
  not by orch-runner: job-e9f43552 2026-12-13T09:31:43.119Z mail.sent null
  job job-7f1bb569 reopened [] overlap [] integrated base [ '164db34 at 2026-12-13T10:16:24.948Z' ] ended []
  job job-97112551 reopened [] overlap [] integrated base [ '164db34 at 2026-12-13T10:16:53.368Z' ] ended []
  job job-ad18021b reopened [] overlap [ [ 'job-e9f43552' ] ] integrated base [ '56f4cb2 at 2026-12-13T09:41:11.980Z' ] ended [ 'job.completed' ]
  job job-e9f43552 reopened [] overlap [] integrated base [] ended [ 'job.completed' ]
```
