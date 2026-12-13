# Rework report (ticket 0459)

**Period.** Every job that finished before the cut-off **2026-12-12T15:00:00Z** (UTC), in three
views:

- **All:** every repository. 436 finished jobs (416 completed, 20 cancelled), the first finished
  2026-11-13T21:55Z, the last 2026-12-12T14:23Z.
- **orch:** `github.com/jonborchardt/orch`. 328 finished jobs, the first finished
  2026-11-13T21:55Z, the last 2026-12-12T14:23Z.
- **Second repository:** `github.com/<owner>/<second-repository>`. 92 finished jobs, the first
  finished 2026-11-27T08:22Z, the last 2026-12-10T07:16Z.

These two are the only repositories with at least 20 finished jobs (`jobs.finished`); the other
16 finished jobs belong to eight repositories with 1 to 7 each and appear only in All.

A one-time snapshot, not a living page, in the form of
[ci-overlap-report.md](ci-overlap-report.md). It answers, from recorded data only, where the
hours of repeat visits go by cause, whether the two causes with the most hours sent jobs back for
real defects, and what would remove or shorten them without relaxing a gate.

This job (job-1db36662, ticket 0459) was created at 2026-12-12T15:12Z, after the cut-off, and is
unfinished; it is in no figure. One other job was unfinished at the cut-off (`unfinished`: ci 1).

## Sources and commands

All read-only. The figures come from the orch source at commit `d37d51d`, run from a checkout of
it (`$S`): the installed build (`75ef908`) predates ticket 0456 and does not print
`costs.repeatsByCause`. `git diff --stat 75ef908 d37d51d -- drizzle src/storage/schema.ts` is
empty, so the source build opened the database without a migration.
`U=2026-12-12T15:00:00Z`, `O=github.com/jonborchardt/orch`,
`M=github.com/<owner>/<second-repository>`, `$D` is the database file (`orch.sqlite` in the orch
data directory).

```sh
cd $S && npm ci
node src/cli/main.ts metrics --until $U --json > all.json               # All
node src/cli/main.ts metrics --repo $O --until $U --json > orch.json    # orch
node src/cli/main.ts metrics --repo $M --until $U --json > md.json      # second repository
# Figures orch metrics does not print: the appendix script, kept outside the repository.
node reworkreport.mjs $S $D $U all.json $O orch.json $M md.json
# Per sampled job: its events, and its artifacts under <orch data directory>/jobs/<job>/artifacts.
orch job events <job> --limit 100000 --json
```

A value without a command is from the `orch metrics` line of the same name in that view's
output; "script" is the appendix script. Hours are milliseconds divided by 3,600,000, to two
places.

## Definitions

As in [metrics.md](metrics.md#repeat-visits-by-cause): a repeat visit, its one cause, send-backs
(which open a chain that later repeats inherit) and restarts (which claim one visit). Hours are
derived from wall-clock gaps: a visit lasts from its `stage.started` to the next end event,
whatever happened in between. This report adds:

- **Opener:** the send-back event that gave a repeat its cause. For a sampled job, the latest one
  of the cause (script).
- **Review send-back:** a `review` `stage.completed` that names a reviewer in
  `changesRequestedBy` and did not proceed at the round limit (script).
- **Merged under:** the two groups of
  [Shared-base cost](metrics.md#shared-base-cost), formed by the script as `sharedBaseCost` forms
  them.

## Measured

### Repeat visits by cause

Each cell is `count / hours (n of m timed)` from `costs.repeatsByCause`; the share is of All's
repeat hours. Rows are in order of All's hours.

| cause                  | All                         | share | orch                       | second repository          |
| ---------------------- | --------------------------- | ----- | -------------------------- | -------------------------- |
| `review:accessibility` | 80 / 27.88 h (80 of 80)     | 18.4% | 65 / 8.18 h (65 of 65)     | 15 / 19.71 h (15 of 15)    |
| `review:several`       | 203 / 27.10 h (203 of 203)  | 17.8% | 161 / 20.96 h (161 of 161) | 42 / 6.14 h (42 of 42)     |
| `person`               | 104 / 15.34 h (104 of 104)  | 10.1% | 87 / 12.33 h (87 of 87)    | 6 / 2.42 h (6 of 6)        |
| `interruption:stop`    | 6 / 14.14 h (6 of 6)        | 9.3%  | 0                          | 5 / 13.99 h (5 of 5)       |
| `review:ux`            | 100 / 13.69 h (100 of 100)  | 9.0%  | 70 / 9.08 h (70 of 70)     | 30 / 4.61 h (30 of 30)     |
| `review:code-quality`  | 110 / 11.61 h (110 of 110)  | 7.6%  | 95 / 9.85 h (95 of 95)     | 6 / 0.80 h (6 of 6)        |
| `interruption:other`   | 11 / 8.64 h (11 of 11)      | 5.7%  | 11 / 8.64 h (11 of 11)     | 0                          |
| `ci-repair`            | 69 / 8.27 h (69 of 69)      | 5.4%  | 59 / 7.35 h (59 of 59)     | 7 / 0.55 h (7 of 7)        |
| `unknown`              | 24 / 3.93 h (24 of 24)      | 2.6%  | 24 / 3.93 h (24 of 24)     | 0                          |
| `review:correctness`   | 21 / 3.21 h (21 of 21)      | 2.1%  | 18 / 3.00 h (18 of 18)     | 3 / 0.21 h (3 of 3)        |
| `verification:failed`  | 3 / 2.84 h (3 of 3)         | 1.9%  | 1 / 2.55 h (1 of 1)        | 2 / 0.29 h (2 of 2)        |
| `review:ui-design`     | 26 / 2.73 h (26 of 26)      | 1.8%  | 14 / 1.89 h (14 of 14)     | 12 / 0.84 h (12 of 12)     |
| `base:expected`        | 10 / 2.07 h (10 of 10)      | 1.4%  | 10 / 2.07 h (10 of 10)     | 0                          |
| `review:security`      | 10 / 2.05 h (10 of 10)      | 1.3%  | 10 / 2.05 h (10 of 10)     | 0                          |
| `review:consolidated`  | 13 / 1.81 h (13 of 13)      | 1.2%  | 7 / 1.15 h (7 of 7)        | 6 / 0.66 h (6 of 6)        |
| `approve:scope-gap`    | 11 / 1.55 h (11 of 11)      | 1.0%  | 11 / 1.55 h (11 of 11)     | 0                          |
| `base:external`        | 6 / 1.18 h (6 of 6)         | 0.8%  | 4 / 0.77 h (4 of 4)        | 2 / 0.41 h (2 of 2)        |
| `base:move`            | 10 / 1.18 h (10 of 10)      | 0.8%  | 2 / 0.22 h (2 of 2)        | 8 / 0.96 h (8 of 8)        |
| `verification:flaky`   | 1 / 0.79 h (1 of 1)         | 0.5%  | 1 / 0.79 h (1 of 1)        | 0                          |
| `base:material`        | 9 / 0.72 h (9 of 9)         | 0.5%  | 5 / 0.39 h (5 of 5)        | 4 / 0.34 h (4 of 4)        |
| `base:conflict`        | 9 / 0.56 h (9 of 9)         | 0.4%  | 4 / 0.34 h (4 of 4)        | 5 / 0.22 h (5 of 5)        |
| `base:merge`           | 4 / 0.55 h (4 of 4)         | 0.4%  | 4 / 0.55 h (4 of 4)        | 0                          |
| **`costs.repeats`**    | 840 / 151.86 h (840 of 840) | 100%  | 663 / 97.64 h (663 of 663) | 153 / 52.14 h (153 of 153) |
| `sessions.activeMs`    | 266.92 h                    |       | 189.50 h                   | 71.57 h                    |
| repeats per finished   | 1.93 (840 / 436)            |       | 2.02 (663 / 328)           | 1.66 (153 / 92)            |

Each view's causes sum to its `costs.repeats`, count and milliseconds; the script asserts it
(self-check (a) in the appendix). All's 840 is 24 more than orch's and the second repository's together:
the eight small repositories.

Repeat hours are not a share of active hours. Active hours exist only from `sessions.coverageFrom`
(2026-11-29T17:51Z) and count controller time; repeat hours cover every job since 2026-11-13 and
are wall-clock time per visit.

**Hours are dominated by a few long visits.** The longest visit of each cause (script):
`review:accessibility` 11.95 h, `interruption:stop` 13.37 h, `verification:failed` 2.55 h,
`interruption:other` 2.23 h, `person` 2.14 h; no other cause has a visit over 2 hours. One job,
job-9bd40207 (second repository), holds 17.94 h of `review:accessibility`'s 27.88 h in three
visits: after the send-back its build visit lasted 5.96 h, in which 18 controller sessions
each exited with code 1, and its simplify visit 11.95 h, of which 11.4 h the job waited on ticket
0313 (`job.waiting`) after two verification runs failed. That is waiting, not work. Without that
job the cause has 77 visits and 9.94 h and would rank sixth by hours, behind `review:several`,
`person`, `interruption:stop`, `review:ux`, and `review:code-quality`. By count it is fifth as
printed.

**By family.** Ranking by the prefix before the colon would change the top two: `review` 90.09 h
(59.3%), `interruption` 22.78 h, `person` 15.34 h, `ci-repair` 8.27 h, `base` 6.27 h, `unknown`
3.93 h, `verification` 3.62 h, `approve` 1.55 h. The two families would be `review` and
`interruption`; the samples below are of the two causes as printed.

**Review send-backs (script).** 141 in All's cohort. Reviewers named: ux 57, accessibility 50,
code-quality 45, ui-design 32, correctness 12, security 8. 83 name only the three reviewers of
rendered UI (ui-design, ux, accessibility) and 101 at least one of them. 96 came from a round
with a blocking finding, 45 from a round with `blocking: 0` (a reviewer asked for changes over a
MAJOR finding). 101 ended review round 1, 27 round 2, 13 round 3 or later.

### Deliveries another job merged under

From the script. Coverage starts at `sharedBaseCost.coverageFrom`, 2026-12-04T03:25:02Z; a
delivery merged before it is uncovered and in neither group.

| view              | group          | jobs | uncovered | repeat visits | per job | hours   | hours per job |
| ----------------- | -------------- | ---- | --------- | ------------- | ------- | ------- | ------------- |
| All               | mergedUnder    | 32   | 255       | 177           | 5.53    | 26.51 h | 0.83          |
| All               | notMergedUnder | 92   |           | 198           | 2.15    | 25.87 h | 0.28          |
| orch              | mergedUnder    | 29   | 183       | 160           | 5.52    | 22.97 h | 0.79          |
| orch              | notMergedUnder | 65   |           | 171           | 2.63    | 20.77 h | 0.32          |
| second repository | mergedUnder    | 1    | 72        | 7             | 7.00    | 2.74 h  | 2.74          |
| second repository | notMergedUnder | 16   |           | 23            | 1.44    | 4.40 h  | 0.28          |

The job counts equal `sharedBaseCost.mergedUnder.jobs` and `.notMergedUnder.jobs`, and repeat
visits per job equal each group's `repeatedStages` (self-check (b)). All mixes repositories:
`job.overlap` is per repository, and 29 of its 32 `mergedUnder` jobs are orch's.

By cause, All (count, hours, visits per job; every timed, `n` equals the count). The same lists
for orch and the second repository are in the appendix output.

| cause                  | mergedUnder (32 jobs) | per job | notMergedUnder (92 jobs) | per job |
| ---------------------- | --------------------- | ------- | ------------------------ | ------- |
| `person`               | 27 / 5.98 h           | 0.844   | 1 / 0.00 h               | 0.011   |
| `review:several`       | 35 / 5.93 h           | 1.094   | 56 / 7.12 h              | 0.609   |
| `review:code-quality`  | 41 / 4.08 h           | 1.281   | 41 / 4.76 h              | 0.446   |
| `review:accessibility` | 15 / 2.17 h           | 0.469   | 21 / 3.07 h              | 0.228   |
| `base:expected`        | 10 / 2.07 h           | 0.313   | 0                        | 0       |
| `ci-repair`            | 15 / 1.37 h           | 0.469   | 4 / 0.47 h               | 0.043   |
| `approve:scope-gap`    | 7 / 1.08 h            | 0.219   | 0                        | 0       |
| `review:ux`            | 5 / 0.85 h            | 0.156   | 56 / 7.56 h              | 0.609   |
| `base:material`        | 9 / 0.72 h            | 0.281   | 0                        | 0       |
| `review:ui-design`     | 4 / 0.67 h            | 0.125   | 5 / 0.51 h               | 0.054   |
| `base:merge`           | 4 / 0.55 h            | 0.125   | 0                        | 0       |
| `base:external`        | 2 / 0.44 h            | 0.063   | 4 / 0.74 h               | 0.043   |
| `interruption:other`   | 1 / 0.43 h            | 0.031   | 0                        | 0       |
| `interruption:stop`    | 2 / 0.15 h            | 0.063   | 0                        | 0       |
| `review:correctness`   | 0                     | 0       | 10 / 1.63 h              | 0.109   |

**Does overlap add rework, and of which kind?** A delivery another job merged under has 2.6
times the repeat visits of one it did not in All (5.53 against 2.15 per job) and 2.1 times in
orch (5.52 against 2.63), and the base causes that overlap produces directly (`base:expected`,
`base:material`, `base:merge`) are only 23 of its 177 repeat visits and 3.34 of its 26.51 hours;
most of the difference is `person`, `review:code-quality`, `review:several`, and `ci-repair`.
That does not show overlap causing them: a job that is sent back stays open longer, so another
job is more likely to merge under it. The orch comparison rests on a group of 29 and the
second repository's on a group of 1, so both are _provisional_; All's is mostly orch's and is
_provisional_ with it.

## Sample

The two causes with the most hours in All:

- **`review:accessibility`**: 27.88 h, 18.4% of repeat hours, 80 visits in 19 jobs.
- **`review:several`**: 27.10 h, 17.8% of repeat hours, 203 visits in 42 jobs.

For each, the ten most recently finished jobs before the cut-off (finish time descending, then
id) among All's jobs with a repeat of that cause, and in each job the latest opener of that
cause (script). Every opener here is a review round; the row reads that round's
`round-N/consolidated.md` and, for what the next build did, the job's `build.md` ("Findings
addressed") or the next round's `consolidated.md`. The verdict is about that send-back, not the
job: **real defect** when the finding names a concrete wrong result and the next build changed
the code for it; **changed nothing** when the next build changed nothing for the finding that
sent the job back. "Repeats" is the job's repeat visits of the cause and their hours.

### `review:accessibility`

| job (ticket, repository)               | round, `BLOCKING` | the finding that sent it back                                                                                                   | what the next build did                                                                                | repeats    | verdict         |
| -------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------- | --------------- |
| job-d4598b5c (0468, orch)              | 1, 0              | MAJOR: Markdown headings in the Request render as `h6` under an `h2`                                                            | Nothing for it: ruled out of scope, filed as ticket 0476. Two one-line minors of other reviewers taken | 5, 0.62 h  | changed nothing |
| job-7875ff4b (0447, orch)              | 2, 0              | MAJOR: the row's Pause/Resume button is disabled during the request, so keyboard focus is lost                                  | Fixed in `9b9749e`, with a test that the button keeps focus                                            | 5, 0.59 h  | real defect     |
| job-3395fe83 (0327, second repository) | 1, 0              | MAJOR: the projectile disc has about 1.5:1 contrast against the arena                                                           | Fixed: dark rim, pinned by a test, screenshots retaken                                                 | 3, 0.82 h  | real defect     |
| job-5482fa40 (0323, second repository) | 2, 0              | MAJOR: the throw box outline measures 2.35:1, under the 3:1 of WCAG 1.4.11                                                      | Fixed: new colour at 3.40:1, test and legends updated                                                  | 3, 0.51 h  | real defect     |
| job-db67a986 (0397, orch)              | 2, 1              | BLOCKING: the card's Accept and Reject buttons still have no accessible name naming their item (round 1's fix covered half)     | Fixed (2.1), test queries updated                                                                      | 5, 0.53 h  | real defect     |
| job-54e78437 (0395, orch)              | 3, 0              | MAJOR: chart and diagram text renders near 7px at a 390px viewport                                                              | Fixed in round 4 through ticket 0403's shared frame, which the job waited for; an e2e test holds 12px  | 10, 1.48 h | real defect     |
| job-7eb51e13 (0394, orch)              | 1, 1              | BLOCKING: the new table loses table, row, and header semantics below `md`                                                       | Fixed (1.1)                                                                                            | 5, 0.69 h  | real defect     |
| job-9bd40207 (0319, second repository) | 1, 1              | BLOCKING: the new limb colour measures 1.66:1 and 1.36:1 against the arena                                                      | Fixed in `316d00a`: outline on four sources, images regenerated                                        | 3, 17.94 h | real defect     |
| job-c23841d4 (0218, orch)              | 1, 1              | BLOCKING: buttons and links on the warning Alert are about 4.1:1, under 4.5:1                                                   | Fixed (1.1): `color="inherit"`                                                                         | 5, 0.50 h  | real defect     |
| job-0ea93601 (0186, second repository) | 1, 1              | BLOCKING: the trace lines measure about 2.4:1 and 2.6:1, under 3:1; two MAJOR (identity by colour only, readouts without names) | Fixed (1.1) and both MAJOR, asserted in e2e                                                            | 3, 0.21 h  | real defect     |

Tally: **real defect 9, changed nothing 1** of 10, _provisional_ (ten of 19 jobs, read by one
reader from the artifacts' own statements). Five of the ten findings are a measured colour
contrast, three an accessible name or lost semantics, one lost focus, one text size. In five of
the ten the round counted no blocking finding and the job went back for a MAJOR one; four of
those five were fixed.

### `review:several`

| job (ticket, repository)               | round, `BLOCKING` | reviewers                       | the findings that sent it back                                                                                                          | what the next build did                                                                                       | repeats    | verdict     |
| -------------------------------------- | ----------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------- | ----------- |
| job-f54eef41 (0475, orch)              | 1, 0              | ui-design, ux                   | MAJOR: a `docs/tour.md` row omits the case of no recorded answer, which the code and the slide state                                    | Fixed: the row names the missing answer                                                                       | 5, 0.53 h  | real defect |
| job-f7a455b1 (0457, orch)              | 1, 0              | ui-design, ux, accessibility    | Four MAJOR: literal backticks in an Alert, the skip not shown when the plan is unavailable or before the push, a refusal reason dropped | Round 2: every reviewer confirmed its finding fixed                                                           | 5, 1.21 h  | real defect |
| job-e5c8d444 (0452, orch)              | 2, 1              | ux, accessibility               | BLOCKING: with two requests pending, one row's status text overwrites the other's                                                       | Fixed (2.1); round 3: all six reviewers confirmed                                                             | 10, 1.41 h | real defect |
| job-7875ff4b (0447, orch)              | 1, 0              | code-quality, ux                | Two MAJOR: a block reason ends in a literal `<repo>` that cannot be copied; a new import cycle                                          | Round 2: all eleven findings confirmed fixed                                                                  | 5, 0.63 h  | real defect |
| job-937a7d76 (0326, second repository) | 1, 3              | ux, accessibility               | BLOCKING: resource track at 1.07:1; bars unlabelled; a control the spec asks for is missing                                             | Round 2: all three confirmed fixed                                                                            | 3, 0.68 h  | real defect |
| job-5482fa40 (0323, second repository) | 1, 1              | code-quality, ux, accessibility | BLOCKING: a spec criterion not shown; three MAJOR (a tech not readable, the colour key omits the new box, a stun reads 0)               | The blocking one declined with a reason round 2 accepted (the spec contradicts itself); the MAJOR ones fixed  | 3, 0.66 h  | real defect |
| job-4c223904 (0401, orch)              | 1, 2              | ui-design, ux                   | BLOCKING: a cell drops a qualifier its source has; new cells far longer than the spec's "short restatement"                             | Round 2: both confirmed fixed                                                                                 | 5, 0.53 h  | real defect |
| job-4735dafd (0396, orch)              | 3, 3              | ui-design, accessibility        | BLOCKING: the axe scan can race a transition; two slides unreadable at presentation size                                                | Round 4: the matrix cut from 8 dimensions to 4, the scan not raised again; four more blocking findings on fit | 10, 2.35 h | real defect |
| job-db67a986 (0397, orch)              | 1, 3              | ui-design, ux, accessibility    | BLOCKING: buttons share one accessible name; the instruction is squeezed at phone width; result and focus land out of view              | Two fixed; the first only for half the buttons (raised again in round 2)                                      | 5, 0.56 h  | real defect |
| job-450ec523 (0385, orch)              | 1, 2              | ui-design, ux                   | BLOCKING: a table's cells read `2 / 0` with nothing saying which number is which; a ticket link shows a bare id                         | Fixed in `f2db8c2` (1.1, 1.2)                                                                                 | 5, 0.53 h  | real defect |

Tally: **real defect 10, changed nothing 0** of 10, _provisional_ (ten of 42 jobs, same reader).
Eight of the ten name only reviewers of rendered UI, and six name accessibility. The findings
have no common kind: wording against the code, states not shown, layout at one width, unlabelled
numbers, an unmet spec criterion. Two of the ten openers are a second or later round.

## Tickets

**`review:accessibility`: ticket 0480**, "Builder runs the accessibility reviewer's measurable
checks before the first review". Nine of ten sampled send-backs were real defects of kinds the
reviewer measures or runs (contrast, accessible names, focus, an axe scan), and
`agents/factory-builder.md` asks the builder for none of them, so each is first measured in
review and costs a whole chain. The ticket asks the builder to make those checks inside the build
visit on jobs whose plan runs the accessibility reviewer; the reviewer, its verdict, and the gate
are unchanged. Figure to move: `costs.repeatsByCause["review:accessibility"].count` per
`jobs.finished`, 0.183 at this cut-off (80 over 436), read with
`orch metrics --since <the day it merged> --json` against `orch metrics --until $U --json`. The
count, not the hours, because 17.94 of the 27.88 hours are one job's waiting. Filed by this job
as a `feature`, which orch holds as a question until a person accepts it.

**`review:several`: no ticket, because the sample shows nothing to remove and no single thing to
shorten.** All ten sampled send-backs found real defects that the next build fixed, raised by two
or three reviewers at once, and the findings share no kind that one earlier check would catch.
Sending fewer of them back would relax the review gate. Two existing changes already act on this
cause: ticket 0480 above, for the share that names accessibility (six of the ten), and ticket
0463 (round two reviews the response, and a MAJOR finding must name what happens if it is
ignored), which merged at 2026-12-11T21:45Z. Only 11 jobs finished between that merge and the
cut-off, too few to read its effect. The figure to read once 30 or more have:
`costs.repeatsByCause["review:several"].count` per `jobs.finished`, 0.466 at this cut-off (203
over 436), with `orch metrics --since 2026-12-12 --json`.

Tickets 0408 and 0409 (the review-round limit) are done and concern the stop at the limit, not
these send-backs.

## Not measured

Of metrics.md "Not told by today's events":

- **Simplify findings the builder applied.** No event sends a job back from simplify, so the 65
  simplify repeats of the two sampled causes follow their review send-back; rework that simplify
  alone caused is not separable.
- **Why a stage failed without a failed run, and a rework from `pr` without `integration`.**
  Both are inside `unknown`: 24 visits, 3.93 h (2.6% of repeat hours), in 6 jobs, all orch's.
- **Who resumed a job.** `person` (104 visits, 15.34 h) includes a resume by a `/factory`
  session, not only a person's.

Also:

- **Working time inside a visit.** Hours are wall-clock from start to end event; a limit wait, a
  wait on another ticket, or a machine that was off is inside them (job-9bd40207 above).
- **Whether a defect would have been caught without the send-back.** The sample says the next
  build fixed it, not what CI or a person would have found later.
- **The effect of ticket 0463.** 11 jobs finished after it.
- **Overlap before 2026-12-04T03:25Z.** 255 of All's 379 merged deliveries are uncovered.
- **Repeat hours as a share of active hours.** Active hours start 2026-11-29T17:51Z; repeat
  visits are counted from 2026-11-13.

## Limits

- The two "largest" causes are largest by hours as printed. One job's waiting carries
  `review:accessibility` to first place; by count the order is `review:several` 203,
  `review:code-quality` 110, `person` 104, `review:ux` 100, `review:accessibility` 80.
- Each sample is ten jobs, the most recent, not drawn at random: 10 of 19 and 10 of 42. Every
  tally and every "n of ten" above is _provisional_.
- A verdict is one reading of `consolidated.md`, `build.md`, and the next round, and takes their
  statements as written; no fix was run again. `build.md` is overwritten each round, so for an
  opener that was not the job's last send-back the fix is read from the next round's
  `consolidated.md`.
- Only the latest opener of the cause in each job was read; a job with several send-backs of one
  cause has one row.
- The script copies four rules orch does not export (the repeat flag, the event types `metrics()`
  reads, the cohort, the groups); its self-checks against `costs.repeatsByCause`, `costs.repeats`,
  and `sharedBaseCost` are what hold them to orch's.
- The second repository's last job finished 2026-12-10; its figures do not include the two days before
  the cut-off, in which nothing of it finished.

## Appendix: script

`reworkreport.mjs`, run as shown above, kept outside the repository. It opens the database with
`readOnly: true` and never through orch's store; it imports `repeatCauses`, `visits`, and `ENDS`
from the checkout and asserts its own figures against the three saved `orch metrics` outputs.

```js
// node reworkreport.mjs <orch source checkout> <orch.sqlite> <U> <all.json> [<repo identity> <repo.json>]...
// Read-only: the database is opened with `readOnly: true`; nothing is written anywhere.
// `repeatCauses`, `visits`, and `ENDS` are orch's own (imported from the checkout). Copied here,
// because orch does not export them: the repeat flag (`repeatFlags`), the event types `metrics()`
// reads (`JOB_EVENTS`), the cohort rule, and the group rule of `sharedBaseCost`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
const [src, dbFile, U, allJson, ...repoArgs] = process.argv.slice(2);
const load = (f) => import(pathToFileURL(path.join(src, 'src', 'ops', f)).href);
const { repeatCauses } = await load('repeat-causes.ts');
const { visits, ENDS } = await load('usage.ts');
const until = Date.parse(U);
const db = new DatabaseSync(dbFile, { readOnly: true });
const JOB_EVENTS = new Set([
  'job.overlap',
  'stage.started',
  ...ENDS,
  'job.completed',
  'job.resumed',
  'job.reopened',
  'job.waiting',
  'pr.merged',
  'policy.authorized',
  'runner.session',
  'runner.stopped',
  'runner.handoff',
  'verification.started',
  'verification.completed',
  'verification.skipped',
  'verification.flaky',
]);
const at = (e) => Date.parse(e.createdAt);
const events = new Map();
const flagged = new Set();
let overlapFrom = Infinity;
for (const row of db.prepare('select * from events order by id').all()) {
  if (!JOB_EVENTS.has(row.type)) continue;
  const e = { ...row, payload: JSON.parse(row.payload) };
  if (e.type === 'verification.flaky') flagged.add(Number(e.payload.runId));
  if (e.type === 'job.overlap') overlapFrom = Math.min(overlapFrom, at(e));
  events.set(e.jobId, [...(events.get(e.jobId) ?? []), e]);
}
const integrations = Map.groupBy(
  db
    .prepare('select * from integrations order by id')
    .all()
    .map((r) => ({ ...r, material: r.material === null ? null : JSON.parse(r.material) })),
  (r) => r.jobId,
);
// metrics.ts `repeatFlags`: not the stage's first visit and not a delivery pass.
function repeatFlags(vs) {
  const review = vs.findIndex((v) => v.stage === 'review');
  const ciFirst = vs.slice(0, Math.max(review, 0)).some((v) => v.stage === 'ci');
  const delivery = new Set();
  vs.forEach((v, i) => {
    if (!ciFirst || v.stage !== 'approve' || v.endedBy !== 'stage.completed') return;
    for (const stage of ['pr', 'ci']) {
      const next = vs.findIndex((x, j) => j > i && x.stage === stage);
      if (next !== -1) delivery.add(next);
    }
  });
  const seen = new Set();
  return vs.map((v, i) => {
    const first = !seen.has(v.stage);
    seen.add(v.stage);
    return !first && !delivery.has(i);
  });
}
// The cohort: finished jobs whose finish time (completedAt, else the newest job.completed or
// job.cancelled event) is before U. Each carries its repeat visits with their causes.
const cohort = [];
for (const j of db.prepare('select * from jobs order by id').all()) {
  if (j.status !== 'completed' && j.status !== 'cancelled') continue;
  const ev = events.get(j.id) ?? [];
  const fin =
    j.completedAt ??
    ev
      .filter((e) => e.type === 'job.completed' || e.type === 'job.cancelled')
      .map((e) => e.createdAt)
      .sort()
      .at(-1);
  if (!(Date.parse(fin) < until)) continue;
  const vs = visits(ev);
  const flags = repeatFlags(vs);
  const causes = repeatCauses(ev, integrations.get(j.id) ?? [], flagged);
  const starts = ev.flatMap((e, i) => (e.type === 'stage.started' ? [i] : []));
  const repeats = vs.flatMap((v, i) =>
    flags[i] ? [{ i, cause: causes[i], ms: v.durationMs, stage: v.stage }] : [],
  );
  const merge = ev.find(
    (e) =>
      e.type === 'pr.merged' &&
      e.payload.ok === true &&
      typeof e.payload.mergeCommit === 'string' &&
      e.payload.verified === true,
  );
  let group = null; // as sharedBaseCost: a completed job's verified merge at or after overlapFrom
  if (j.status === 'completed' && merge !== undefined) {
    if (at(merge) < overlapFrom) group = 'uncovered';
    else group = ev.some((e) => e.type === 'job.overlap') ? 'mergedUnder' : 'notMergedUnder';
  }
  cohort.push({ id: j.id, repo: j.repo, ticketId: j.ticketId, fin, ev, starts, repeats, group });
}
const hours = (ms) => (ms / 3_600_000).toFixed(2);
function byCause(jobs) {
  const out = new Map();
  for (const j of jobs)
    for (const r of j.repeats) {
      const c = out.get(r.cause) ?? { count: 0, ms: 0, n: 0, jobs: new Set(), maxMs: 0 };
      c.count += 1;
      if (r.ms !== null) {
        c.ms += r.ms;
        c.n += 1;
        c.maxMs = Math.max(c.maxMs, r.ms);
      }
      c.jobs.add(j.id);
      out.set(r.cause, c);
    }
  return new Map([...out].sort((a, b) => b[1].ms - a[1].ms || a[0].localeCompare(b[0])));
}
function printCauses(jobs, indent = '  ') {
  for (const [cause, c] of byCause(jobs))
    console.log(
      `${indent}${cause}: ${c.count} visits, ${hours(c.ms)} h (${c.n} of ${c.count} timed), ` +
        `${c.jobs.size} jobs, ${(c.count / jobs.length).toFixed(3)} visits and ` +
        `${hours(c.ms / jobs.length)} h per job, longest visit ${hours(c.maxMs)} h`,
    );
}
const views = [['all repositories', null, allJson]];
for (let i = 0; i < repoArgs.length; i += 2)
  views.push([repoArgs[i], repoArgs[i], repoArgs[i + 1]]);
for (const [label, repo, file] of views) {
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(m.filters.until, new Date(until).toISOString(), 'the JSON is of the same cut-off');
  const jobs = cohort.filter((j) => repo === null || j.repo === repo);
  const fins = jobs.map((j) => j.fin).sort();
  console.log(`== ${label}: ${jobs.length} finished jobs, first ${fins[0]}, last ${fins.at(-1)}`);
  assert.equal(jobs.length, m.jobs.finished);
  // Self-check (a): per-cause count and ms equal costs.repeatsByCause exactly.
  const mine = byCause(jobs);
  for (const [cause, c] of Object.entries(m.costs.repeatsByCause)) {
    assert.equal(mine.get(cause)?.count ?? 0, c.count, `${label} ${cause} count`);
    assert.equal(mine.get(cause)?.ms ?? 0, c.ms ?? 0, `${label} ${cause} ms`);
    assert.equal(mine.get(cause)?.n ?? 0, c.n, `${label} ${cause} timed`);
  }
  for (const cause of mine.keys()) assert.ok(cause in m.costs.repeatsByCause, `${label} ${cause}`);
  const total = [...mine.values()].reduce(
    (a, c) => ({ count: a.count + c.count, ms: a.ms + c.ms }),
    { count: 0, ms: 0 },
  );
  assert.deepEqual(total, { count: m.costs.repeats.count, ms: m.costs.repeats.ms });
  console.log(
    `  self-check (a) ok: ${mine.size} causes, ${total.count} repeat visits, ${total.ms} ms equal costs.repeatsByCause and costs.repeats`,
  );
  if (repo === null) printCauses(jobs);
  // Self-check (b): the two groups equal sharedBaseCost's jobs and repeatedStages.
  const s = m.sharedBaseCost;
  assert.equal(new Date(overlapFrom).toISOString(), s.coverageFrom);
  console.log(
    `  coverageFrom ${s.coverageFrom}; uncovered deliveries ${jobs.filter((j) => j.group === 'uncovered').length}`,
  );
  assert.equal(jobs.filter((j) => j.group === 'uncovered').length, s.of - s.n);
  for (const g of ['mergedUnder', 'notMergedUnder']) {
    const inGroup = jobs.filter((j) => j.group === g);
    const count = inGroup.reduce((a, j) => a + j.repeats.length, 0);
    const ms = inGroup.reduce((a, j) => a + j.repeats.reduce((b, r) => b + (r.ms ?? 0), 0), 0);
    assert.equal(inGroup.length, s[g].jobs, `${label} ${g} jobs`);
    if (inGroup.length > 0)
      assert.equal(count / inGroup.length, s[g].repeatedStages, `${label} ${g} repeatedStages`);
    console.log(
      `  ${g}: ${inGroup.length} jobs, ${count} repeat visits (${(count / (inGroup.length || 1)).toFixed(2)} per job, ` +
        `sharedBaseCost.repeatedStages ${s[g].repeatedStages}), ${hours(ms)} h (${hours(ms / (inGroup.length || 1))} per job), ` +
        `jobs with any repeat ${inGroup.filter((j) => j.repeats.length > 0).length}`,
    );
    printCauses(inGroup, '    ');
  }
  console.log('  self-check (b) ok: group jobs and repeats per job equal sharedBaseCost');
}
// The samples: for each of the two causes with the most hours (all repositories), the ten most
// recently finished jobs with a repeat of that cause, and the job's latest opener of that cause:
// the last send-back event before the nearest visit at or before the job's last repeat of the
// cause that has one, else the visit that repeat restarts.
const OPENERS = (e) =>
  (e.type === 'stage.completed' && e.payload.stage === 'review') ||
  e.type === 'job.reworked' ||
  e.type === 'job.reopened' ||
  (e.type === 'job.resumed' && e.payload.to !== undefined);
const ranked = [...byCause(cohort)];
const totalMs = ranked.reduce((a, [, c]) => a + c.ms, 0);
for (const [cause, c] of ranked.slice(0, 2)) {
  const withCause = cohort
    .filter((j) => j.repeats.some((r) => r.cause === cause))
    .sort((a, b) => Date.parse(b.fin) - Date.parse(a.fin) || a.id.localeCompare(b.id));
  console.log(
    `== sample ${cause}: ${hours(c.ms)} h, ${((100 * c.ms) / totalMs).toFixed(1)}% of repeat hours; ${withCause.length} jobs, the 10 most recently finished:`,
  );
  const stages = {};
  for (const r of withCause.flatMap((j) => j.repeats).filter((r) => r.cause === cause)) {
    const t = (stages[r.stage] ??= { count: 0, ms: 0 });
    t.count += 1;
    t.ms += r.ms ?? 0;
  }
  console.log(
    '  by stage: ' +
      Object.entries(stages)
        .map(([stage, t]) => `${stage} ${t.count} visits ${hours(t.ms)} h`)
        .join(', '),
  );
  for (const j of withCause.slice(0, 10)) {
    const mine = j.repeats.filter((r) => r.cause === cause);
    let opener = null;
    for (let k = mine.at(-1).i; k > 0 && opener === null; k--)
      opener = j.ev.slice(j.starts[k - 1] + 1, j.starts[k]).findLast(OPENERS) ?? null;
    const shown =
      opener === null
        ? `restart of the visit started ${j.ev[j.starts[mine.at(-1).i - 1]].createdAt}`
        : `${opener.type} ${opener.createdAt} ${JSON.stringify(opener.payload)}`;
    console.log(
      `  ${j.id} ticket ${j.ticketId ?? 'none'} ${j.repo.split('/').at(-1)} finished ${j.fin}: ` +
        `${mine.length} repeats, ${hours(mine.reduce((a, r) => a + (r.ms ?? 0), 0))} h; opener ${shown}`,
    );
  }
}
// Every review send-back of the cohort (a review stage.completed that names a reviewer and did not
// proceed at the round limit): the roles named, and whether the round counted a blocking finding.
const sendBacks = cohort.flatMap((j) =>
  j.ev.filter(
    (e) =>
      e.type === 'stage.completed' &&
      e.payload.stage === 'review' &&
      e.payload.proceededAtLimit !== true &&
      Array.isArray(e.payload.changesRequestedBy) &&
      e.payload.changesRequestedBy.length > 0,
  ),
);
const roles = {};
for (const e of sendBacks)
  for (const r of e.payload.changesRequestedBy) roles[r] = (roles[r] ?? 0) + 1;
const UI = new Set(['ui-design', 'ux', 'accessibility']);
console.log(`== review send-backs naming a reviewer: ${sendBacks.length}`);
console.log('  roles named', roles);
console.log(
  `  naming only ui-design, ux, or accessibility: ${sendBacks.filter((e) => e.payload.changesRequestedBy.every((r) => UI.has(r))).length}; ` +
    `naming at least one of them: ${sendBacks.filter((e) => e.payload.changesRequestedBy.some((r) => UI.has(r))).length}`,
);
console.log(
  `  blocking 0: ${sendBacks.filter((e) => e.payload.blocking === 0).length}, blocking > 0: ${sendBacks.filter((e) => e.payload.blocking > 0).length}, ` +
    `not recorded: ${sendBacks.filter((e) => typeof e.payload.blocking !== 'number').length}`,
);
console.log(
  `  in review round 1: ${sendBacks.filter((e) => e.payload.round === 1).length}, round 2: ${sendBacks.filter((e) => e.payload.round === 2).length}, ` +
    `round 3 or later: ${sendBacks.filter((e) => e.payload.round >= 3).length}, round not recorded: ${sendBacks.filter((e) => typeof e.payload.round !== 'number').length}`,
);
```

Its output at the cut-off:

```text
== all repositories: 436 finished jobs, first 2026-11-13T21:55:47.078Z, last 2026-12-12T14:23:15.751Z
  self-check (a) ok: 22 causes, 840 repeat visits, 546695043 ms equal costs.repeatsByCause and costs.repeats
  review:accessibility: 80 visits, 27.88 h (80 of 80 timed), 19 jobs, 0.183 visits and 0.06 h per job, longest visit 11.95 h
  review:several: 203 visits, 27.10 h (203 of 203 timed), 42 jobs, 0.466 visits and 0.06 h per job, longest visit 1.15 h
  person: 104 visits, 15.34 h (104 of 104 timed), 28 jobs, 0.239 visits and 0.04 h per job, longest visit 2.14 h
  interruption:stop: 6 visits, 14.14 h (6 of 6 timed), 5 jobs, 0.014 visits and 0.03 h per job, longest visit 13.37 h
  review:ux: 100 visits, 13.69 h (100 of 100 timed), 21 jobs, 0.229 visits and 0.03 h per job, longest visit 0.59 h
  review:code-quality: 110 visits, 11.61 h (110 of 110 timed), 22 jobs, 0.252 visits and 0.03 h per job, longest visit 0.54 h
  interruption:other: 11 visits, 8.64 h (11 of 11 timed), 9 jobs, 0.025 visits and 0.02 h per job, longest visit 2.23 h
  ci-repair: 69 visits, 8.27 h (69 of 69 timed), 14 jobs, 0.158 visits and 0.02 h per job, longest visit 1.10 h
  unknown: 24 visits, 3.93 h (24 of 24 timed), 6 jobs, 0.055 visits and 0.01 h per job, longest visit 1.88 h
  review:correctness: 21 visits, 3.21 h (21 of 21 timed), 5 jobs, 0.048 visits and 0.01 h per job, longest visit 0.74 h
  verification:failed: 3 visits, 2.84 h (3 of 3 timed), 3 jobs, 0.007 visits and 0.01 h per job, longest visit 2.55 h
  review:ui-design: 26 visits, 2.73 h (26 of 26 timed), 7 jobs, 0.060 visits and 0.01 h per job, longest visit 0.34 h
  base:expected: 10 visits, 2.07 h (10 of 10 timed), 5 jobs, 0.023 visits and 0.00 h per job, longest visit 0.64 h
  review:security: 10 visits, 2.05 h (10 of 10 timed), 3 jobs, 0.023 visits and 0.00 h per job, longest visit 1.09 h
  review:consolidated: 13 visits, 1.81 h (13 of 13 timed), 4 jobs, 0.030 visits and 0.00 h per job, longest visit 0.42 h
  approve:scope-gap: 11 visits, 1.55 h (11 of 11 timed), 2 jobs, 0.025 visits and 0.00 h per job, longest visit 0.43 h
  base:external: 6 visits, 1.18 h (6 of 6 timed), 3 jobs, 0.014 visits and 0.00 h per job, longest visit 0.29 h
  base:move: 10 visits, 1.18 h (10 of 10 timed), 4 jobs, 0.023 visits and 0.00 h per job, longest visit 0.17 h
  verification:flaky: 1 visits, 0.79 h (1 of 1 timed), 1 jobs, 0.002 visits and 0.00 h per job, longest visit 0.79 h
  base:material: 9 visits, 0.72 h (9 of 9 timed), 2 jobs, 0.021 visits and 0.00 h per job, longest visit 0.27 h
  base:conflict: 9 visits, 0.56 h (9 of 9 timed), 2 jobs, 0.021 visits and 0.00 h per job, longest visit 0.17 h
  base:merge: 4 visits, 0.55 h (4 of 4 timed), 1 jobs, 0.009 visits and 0.00 h per job, longest visit 0.39 h
  coverageFrom 2026-12-04T03:25:02.298Z; uncovered deliveries 255
  mergedUnder: 32 jobs, 177 repeat visits (5.53 per job, sharedBaseCost.repeatedStages 5.53125), 26.51 h (0.83 per job), jobs with any repeat 25
    person: 27 visits, 5.98 h (27 of 27 timed), 7 jobs, 0.844 visits and 0.19 h per job, longest visit 2.14 h
    review:several: 35 visits, 5.93 h (35 of 35 timed), 5 jobs, 1.094 visits and 0.19 h per job, longest visit 0.85 h
    review:code-quality: 41 visits, 4.08 h (41 of 41 timed), 8 jobs, 1.281 visits and 0.13 h per job, longest visit 0.31 h
    review:accessibility: 15 visits, 2.17 h (15 of 15 timed), 2 jobs, 0.469 visits and 0.07 h per job, longest visit 0.68 h
    base:expected: 10 visits, 2.07 h (10 of 10 timed), 5 jobs, 0.313 visits and 0.06 h per job, longest visit 0.64 h
    ci-repair: 15 visits, 1.37 h (15 of 15 timed), 3 jobs, 0.469 visits and 0.04 h per job, longest visit 0.33 h
    approve:scope-gap: 7 visits, 1.08 h (7 of 7 timed), 1 jobs, 0.219 visits and 0.03 h per job, longest visit 0.43 h
    review:ux: 5 visits, 0.85 h (5 of 5 timed), 1 jobs, 0.156 visits and 0.03 h per job, longest visit 0.44 h
    base:material: 9 visits, 0.72 h (9 of 9 timed), 2 jobs, 0.281 visits and 0.02 h per job, longest visit 0.27 h
    review:ui-design: 4 visits, 0.67 h (4 of 4 timed), 1 jobs, 0.125 visits and 0.02 h per job, longest visit 0.34 h
    base:merge: 4 visits, 0.55 h (4 of 4 timed), 1 jobs, 0.125 visits and 0.02 h per job, longest visit 0.39 h
    base:external: 2 visits, 0.44 h (2 of 2 timed), 1 jobs, 0.063 visits and 0.01 h per job, longest visit 0.29 h
    interruption:other: 1 visits, 0.43 h (1 of 1 timed), 1 jobs, 0.031 visits and 0.01 h per job, longest visit 0.43 h
    interruption:stop: 2 visits, 0.15 h (2 of 2 timed), 2 jobs, 0.063 visits and 0.00 h per job, longest visit 0.15 h
  notMergedUnder: 92 jobs, 198 repeat visits (2.15 per job, sharedBaseCost.repeatedStages 2.152173913043478), 25.87 h (0.28 per job), jobs with any repeat 32
    review:ux: 56 visits, 7.56 h (56 of 56 timed), 9 jobs, 0.609 visits and 0.08 h per job, longest visit 0.59 h
    review:several: 56 visits, 7.12 h (56 of 56 timed), 11 jobs, 0.609 visits and 0.08 h per job, longest visit 0.54 h
    review:code-quality: 41 visits, 4.76 h (41 of 41 timed), 8 jobs, 0.446 visits and 0.05 h per job, longest visit 0.54 h
    review:accessibility: 21 visits, 3.07 h (21 of 21 timed), 5 jobs, 0.228 visits and 0.03 h per job, longest visit 0.77 h
    review:correctness: 10 visits, 1.63 h (10 of 10 timed), 2 jobs, 0.109 visits and 0.02 h per job, longest visit 0.41 h
    base:external: 4 visits, 0.74 h (4 of 4 timed), 2 jobs, 0.043 visits and 0.01 h per job, longest visit 0.26 h
    review:ui-design: 5 visits, 0.51 h (5 of 5 timed), 1 jobs, 0.054 visits and 0.01 h per job, longest visit 0.22 h
    ci-repair: 4 visits, 0.47 h (4 of 4 timed), 1 jobs, 0.043 visits and 0.01 h per job, longest visit 0.26 h
    person: 1 visits, 0.00 h (1 of 1 timed), 1 jobs, 0.011 visits and 0.00 h per job, longest visit 0.00 h
  self-check (b) ok: group jobs and repeats per job equal sharedBaseCost
== github.com/jonborchardt/orch: 328 finished jobs, first 2026-11-13T21:55:47.078Z, last 2026-12-12T14:23:15.751Z
  self-check (a) ok: 21 causes, 663 repeat visits, 351503507 ms equal costs.repeatsByCause and costs.repeats
  coverageFrom 2026-12-04T03:25:02.298Z; uncovered deliveries 183
  mergedUnder: 29 jobs, 160 repeat visits (5.52 per job, sharedBaseCost.repeatedStages 5.517241379310345), 22.97 h (0.79 per job), jobs with any repeat 22
    review:several: 35 visits, 5.93 h (35 of 35 timed), 5 jobs, 1.207 visits and 0.20 h per job, longest visit 0.85 h
    review:code-quality: 35 visits, 3.80 h (35 of 35 timed), 7 jobs, 1.207 visits and 0.13 h per job, longest visit 0.31 h
    person: 25 visits, 3.59 h (25 of 25 timed), 6 jobs, 0.862 visits and 0.12 h per job, longest visit 1.26 h
    review:accessibility: 15 visits, 2.17 h (15 of 15 timed), 2 jobs, 0.517 visits and 0.07 h per job, longest visit 0.68 h
    base:expected: 10 visits, 2.07 h (10 of 10 timed), 5 jobs, 0.345 visits and 0.07 h per job, longest visit 0.64 h
    approve:scope-gap: 7 visits, 1.08 h (7 of 7 timed), 1 jobs, 0.241 visits and 0.04 h per job, longest visit 0.43 h
    ci-repair: 12 visits, 1.00 h (12 of 12 timed), 2 jobs, 0.414 visits and 0.03 h per job, longest visit 0.33 h
    review:ux: 5 visits, 0.85 h (5 of 5 timed), 1 jobs, 0.172 visits and 0.03 h per job, longest visit 0.44 h
    review:ui-design: 4 visits, 0.67 h (4 of 4 timed), 1 jobs, 0.138 visits and 0.02 h per job, longest visit 0.34 h
    base:merge: 4 visits, 0.55 h (4 of 4 timed), 1 jobs, 0.138 visits and 0.02 h per job, longest visit 0.39 h
    base:external: 2 visits, 0.44 h (2 of 2 timed), 1 jobs, 0.069 visits and 0.02 h per job, longest visit 0.29 h
    interruption:other: 1 visits, 0.43 h (1 of 1 timed), 1 jobs, 0.034 visits and 0.01 h per job, longest visit 0.43 h
    base:material: 5 visits, 0.39 h (5 of 5 timed), 1 jobs, 0.172 visits and 0.01 h per job, longest visit 0.13 h
  notMergedUnder: 65 jobs, 171 repeat visits (2.63 per job, sharedBaseCost.repeatedStages 2.6307692307692307), 20.77 h (0.32 per job), jobs with any repeat 24
    review:ux: 50 visits, 6.82 h (50 of 50 timed), 7 jobs, 0.769 visits and 0.10 h per job, longest visit 0.59 h
    review:several: 50 visits, 5.79 h (50 of 50 timed), 9 jobs, 0.769 visits and 0.09 h per job, longest visit 0.52 h
    review:code-quality: 35 visits, 3.48 h (35 of 35 timed), 6 jobs, 0.538 visits and 0.05 h per job, longest visit 0.41 h
    review:accessibility: 15 visits, 1.74 h (15 of 15 timed), 3 jobs, 0.231 visits and 0.03 h per job, longest visit 0.26 h
    review:correctness: 10 visits, 1.63 h (10 of 10 timed), 2 jobs, 0.154 visits and 0.03 h per job, longest visit 0.41 h
    review:ui-design: 5 visits, 0.51 h (5 of 5 timed), 1 jobs, 0.077 visits and 0.01 h per job, longest visit 0.22 h
    ci-repair: 4 visits, 0.47 h (4 of 4 timed), 1 jobs, 0.062 visits and 0.01 h per job, longest visit 0.26 h
    base:external: 2 visits, 0.33 h (2 of 2 timed), 1 jobs, 0.031 visits and 0.01 h per job, longest visit 0.26 h
  self-check (b) ok: group jobs and repeats per job equal sharedBaseCost
== github.com/<owner>/<second-repository>: 92 finished jobs, first 2026-11-27T08:22:22.187Z, last 2026-12-10T07:16:40.985Z
  self-check (a) ok: 15 causes, 153 repeat visits, 187714913 ms equal costs.repeatsByCause and costs.repeats
  coverageFrom 2026-12-04T03:25:02.298Z; uncovered deliveries 72
  mergedUnder: 1 jobs, 7 repeat visits (7.00 per job, sharedBaseCost.repeatedStages 7), 2.74 h (2.74 per job), jobs with any repeat 1
    person: 2 visits, 2.40 h (2 of 2 timed), 1 jobs, 2.000 visits and 2.40 h per job, longest visit 2.14 h
    base:material: 4 visits, 0.34 h (4 of 4 timed), 1 jobs, 4.000 visits and 0.34 h per job, longest visit 0.27 h
    interruption:stop: 1 visits, 0.00 h (1 of 1 timed), 1 jobs, 1.000 visits and 0.00 h per job, longest visit 0.00 h
  notMergedUnder: 16 jobs, 23 repeat visits (1.44 per job, sharedBaseCost.repeatedStages 1.4375), 4.40 h (0.28 per job), jobs with any repeat 6
    review:several: 6 visits, 1.34 h (6 of 6 timed), 2 jobs, 0.375 visits and 0.08 h per job, longest visit 0.54 h
    review:accessibility: 6 visits, 1.33 h (6 of 6 timed), 2 jobs, 0.375 visits and 0.08 h per job, longest visit 0.77 h
    review:ux: 6 visits, 0.74 h (6 of 6 timed), 2 jobs, 0.375 visits and 0.05 h per job, longest visit 0.22 h
    review:code-quality: 3 visits, 0.59 h (3 of 3 timed), 1 jobs, 0.188 visits and 0.04 h per job, longest visit 0.54 h
    base:external: 2 visits, 0.41 h (2 of 2 timed), 1 jobs, 0.125 visits and 0.03 h per job, longest visit 0.21 h
  self-check (b) ok: group jobs and repeats per job equal sharedBaseCost
== sample review:accessibility: 27.88 h, 18.4% of repeat hours; 19 jobs, the 10 most recently finished:
  by stage: build 20 visits 11.13 h, simplify 18 visits 12.54 h, pr 11 visits 0.09 h, ci 11 visits 2.73 h, review 20 visits 1.40 h
  job-d4598b5c ticket 468 orch finished 2026-12-12T05:06:50.444Z: 5 repeats, 0.62 h; opener stage.completed 2026-12-12T04:26:38.089Z {"stage":"review","round":1,"changesRequestedBy":["accessibility"],"blocking":0}
  job-7875ff4b ticket 447 orch finished 2026-12-10T08:28:29.220Z: 5 repeats, 0.59 h; opener stage.completed 2026-12-10T07:49:11.483Z {"stage":"review","round":2,"changesRequestedBy":["accessibility"],"blocking":0}
  job-3395fe83 ticket 327 <second-repository> finished 2026-12-09T17:36:00.530Z: 3 repeats, 0.82 h; opener stage.completed 2026-12-09T16:30:15.618Z {"stage":"review","round":1,"changesRequestedBy":["accessibility"],"blocking":0}
  job-5482fa40 ticket 323 <second-repository> finished 2026-12-09T07:35:37.917Z: 3 repeats, 0.51 h; opener stage.completed 2026-12-09T06:46:59.284Z {"stage":"review","round":2,"changesRequestedBy":["accessibility"],"blocking":0}
  job-db67a986 ticket 397 orch finished 2026-12-08T02:54:46.757Z: 5 repeats, 0.53 h; opener stage.completed 2026-12-08T02:18:49.014Z {"stage":"review","round":2,"changesRequestedBy":["accessibility"],"blocking":1}
  job-54e78437 ticket 395 orch finished 2026-12-07T22:24:07.937Z: 10 repeats, 1.48 h; opener stage.completed 2026-12-07T17:36:57.409Z {"stage":"review","round":3,"changesRequestedBy":["accessibility"],"blocking":0}
  job-7eb51e13 ticket 394 orch finished 2026-12-07T17:16:56.408Z: 5 repeats, 0.69 h; opener stage.completed 2026-12-07T16:07:04.788Z {"stage":"review","round":1,"changesRequestedBy":["accessibility"],"blocking":1}
  job-9bd40207 ticket 319 <second-repository> finished 2026-12-01T04:05:12.956Z: 3 repeats, 17.94 h; opener stage.completed 2026-11-30T09:52:15.642Z {"stage":"review","round":1,"changesRequestedBy":["accessibility"],"blocking":1}
  job-c23841d4 ticket 218 orch finished 2026-11-28T08:44:07.390Z: 5 repeats, 0.50 h; opener stage.completed 2026-11-28T08:05:28.365Z {"stage":"review","round":1,"changesRequestedBy":["accessibility"],"blocking":1}
  job-0ea93601 ticket 186 <second-repository> finished 2026-11-27T17:30:54.504Z: 3 repeats, 0.21 h; opener stage.completed 2026-11-27T17:03:15.125Z {"stage":"review","round":1,"changesRequestedBy":["accessibility"],"blocking":1}
== sample review:several: 27.10 h, 17.8% of repeat hours; 42 jobs, the 10 most recently finished:
  by stage: build 48 visits 12.91 h, simplify 47 visits 2.77 h, pr 30 visits 0.17 h, ci 30 visits 7.56 h, review 48 visits 3.69 h
  job-f54eef41 ticket 475 orch finished 2026-12-12T11:57:35.658Z: 5 repeats, 0.53 h; opener stage.completed 2026-12-12T11:21:25.530Z {"stage":"review","round":1,"changesRequestedBy":["ui-design","ux"],"blocking":0}
  job-f7a455b1 ticket 457 orch finished 2026-12-11T10:51:33.691Z: 5 repeats, 1.21 h; opener stage.completed 2026-12-11T08:41:30.006Z {"stage":"review","round":1,"changesRequestedBy":["ui-design","ux","accessibility"],"blocking":0}
  job-e5c8d444 ticket 452 orch finished 2026-12-10T15:47:02.709Z: 10 repeats, 1.41 h; opener stage.completed 2026-12-10T14:51:49.717Z {"stage":"review","round":2,"changesRequestedBy":["ux","accessibility"],"blocking":1}
  job-7875ff4b ticket 447 orch finished 2026-12-10T08:28:29.220Z: 5 repeats, 0.63 h; opener stage.completed 2026-12-10T07:09:40.459Z {"stage":"review","round":1,"changesRequestedBy":["code-quality","ux"],"blocking":0}
  job-937a7d76 ticket 326 <second-repository> finished 2026-12-09T12:27:50.877Z: 3 repeats, 0.68 h; opener stage.completed 2026-12-09T11:04:35.590Z {"stage":"review","round":1,"changesRequestedBy":["ux","accessibility"],"blocking":3}
  job-5482fa40 ticket 323 <second-repository> finished 2026-12-09T07:35:37.917Z: 3 repeats, 0.66 h; opener stage.completed 2026-12-09T06:06:24.215Z {"stage":"review","round":1,"changesRequestedBy":["code-quality","ux","accessibility"],"blocking":1}
  job-4c223904 ticket 401 orch finished 2026-12-08T07:49:47.071Z: 5 repeats, 0.53 h; opener stage.completed 2026-12-08T04:44:58.372Z {"stage":"review","round":1,"changesRequestedBy":["ui-design","ux"],"blocking":2}
  job-4735dafd ticket 396 orch finished 2026-12-08T05:46:37.055Z: 10 repeats, 2.35 h; opener stage.completed 2026-12-08T01:24:38.674Z {"stage":"review","round":3,"changesRequestedBy":["ui-design","accessibility"],"blocking":3}
  job-db67a986 ticket 397 orch finished 2026-12-08T02:54:46.757Z: 5 repeats, 0.56 h; opener stage.completed 2026-12-08T01:43:55.748Z {"stage":"review","round":1,"changesRequestedBy":["ui-design","ux","accessibility"],"blocking":3}
  job-450ec523 ticket 385 orch finished 2026-12-07T21:48:08.275Z: 5 repeats, 0.53 h; opener stage.completed 2026-12-07T21:12:26.952Z {"stage":"review","round":1,"changesRequestedBy":["ui-design","ux"],"blocking":2}
== review send-backs naming a reviewer: 141
  roles named {
  ux: 57,
  'ui-design': 32,
  'code-quality': 45,
  accessibility: 50,
  correctness: 12,
  security: 8
}
  naming only ui-design, ux, or accessibility: 83; naming at least one of them: 101
  blocking 0: 45, blocking > 0: 96, not recorded: 0
  in review round 1: 101, round 2: 27, round 3 or later: 13, round not recorded: 0
```
