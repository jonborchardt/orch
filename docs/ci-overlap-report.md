# CI overlap report (ticket 0291)

**Period.** One repository, `github.com/jonborchardt/orch`, every job that finished before the
cut-off **2026-12-05T18:00:00Z** (UTC), split by the concurrency setting of the controller runs
that gave the job a Claude session:

- **Setting 2:** from ticket 0289 landing at 2026-12-03T12:47Z (the first run at 2 started
  2026-12-04T03:34:28Z) to the cut-off. 26 finished jobs, the first finished
  2026-12-04T05:51Z, the last 2026-12-05T17:24Z.
- **Setting 1:** the same repository's jobs before that instant plus the setting-1 jobs after it
  (an older run counts as 1). 162 finished jobs, the first finished 2026-11-21T20:48Z, the last
  2026-12-04T03:24Z; 9 of them finished after 0289 landed.

A one-time snapshot, not a living page, in the form of
[verification-lock-report.md](verification-lock-report.md). It answers, from recorded data only,
whether CI overlap (decision [2026-12-03-ci-overlap-mode](decisions/2026-12-03-ci-overlap-mode.md),
design [ci-overlap.md](ci-overlap.md)) delivered more verified work without costing assurance or
quality, and whether a bounded mode with two Claude builders at once should be built next. The
decision it supports is
[2026-12-05-ci-overlap-stays-opt-in](decisions/2026-12-05-ci-overlap-stays-opt-in.md). The
method and the rule for a gain are those of
[2026-12-02-ci-overlap-first-concurrent-mode](decisions/2026-12-02-ci-overlap-first-concurrent-mode.md#how-a-gain-is-judged).

This job (job-4d97c614, ticket 0291) is itself a setting-2 job of this repository; it was
unfinished at the cut-off, so it is in no figure.

## Sources and commands

All read-only; run from any directory. `R=github.com/jonborchardt/orch`, `U=2026-12-05T18:00:00Z`,
`C=2026-11-29T17:51:18Z` (the session log's `coverageFrom`, where active hours start),
`L=2026-12-03T12:47:00Z` (0289 landed).

```sh
orch metrics --repo $R --max-in-flight 2 --until $U --json                 # setting 2
orch metrics --repo $R --max-in-flight 1 --until $U --json                 # setting 1, full
orch metrics --repo $R --max-in-flight 1 --since $C --until $L --json      # setting 1, window
orch metrics --repo $R --max-in-flight 1 --since $C --until $U --json      # setting 1, covered
for t in bug feature chore; do                                             # the --type split
  orch metrics --repo $R --max-in-flight 2 --until $U --type $t --json
  orch metrics --repo $R --max-in-flight 1 --since $C --until $L --type $t --json
  orch metrics --repo $R --max-in-flight 1 --until $U --type $t --json
done
# Figures orch metrics does not print: every job's events, then the appendix script over them,
# each job's round-*/consolidated.md, and every controller slot's sessions.jsonl.
mkdir -p events
for id in $(orch factory list --json | node -e "for (const j of JSON.parse(require('fs').readFileSync(0))) if (j.repo === 'github.com/jonborchardt/orch') console.log(j.id)"); do
  orch job events "$id" --limit 100000 --json > "events/$id.json"
done
node overlapreport.mjs events "<orch data directory>"
```

Below, **S2** is the setting-2 output, **S1** the full setting-1 output, **S1w** the window
(setting 1, `[C, L)`), and **S1c** setting 1 over `[C, U)`. A value without a command is from
the `orch metrics` line of the same name in that output; "script" is the appendix script.

## Counts and ticket mix

| view | finished | merged | bug | feature | chore | active hours     | controller runs  |
| ---- | -------- | ------ | --- | ------- | ----- | ---------------- | ---------------- |
| S2   | 26       | 25     | 8   | 9       | 8     | 33.66            | 4 closed, 1 open |
| S1   | 162      | 161    | 41  | 85      | 35    | 67.69 (from `C`) | 7 closed         |
| S1w  | 27       | 27     | 2   | 17      | 8     | 53.82            | 5 closed         |
| S1c  | 36       | 36     | n/a | n/a     | n/a   | 67.69            | 7 closed         |

Finished and merged: `jobs.finished`, `correctives.mergedJobs`. Type mix: the denominators of
`correctives.byType` (merged jobs per ticket type; S2 also has one cancelled chore). Every
finished job in every view was controller-run (`jobs.controllerRun`). S2 had 2 jobs unfinished at
the cut-off (`unfinished`: build 1, ci 1).

### What is not comparable

- **Builds.** Each view ran different orch builds (`--build`; the session log's `build`). S2's
  closed runs: `93f648c`, `5c86c10`, `6c32be5`; S1w's: `ab21b3f`, `8cdae79`, `9aaa74c`,
  `eb8da5b`. Changes that landed in between act on the measured stages, for example the
  re-triggered dropped CI event (0355) and the pre-review pass admitting (0353).
- **Ticket mix.** S1w is feature-heavy (17 of 27 merged); S2 is even (8 bugs, 9 features,
  8 chores). The full S1 baseline spans two weeks of very different work (85 features).
- **Model pool.** The builder model of each job's first `models.drawn` (script): S2 fable 18,
  opus 8; S1w opus 15, fable 12; S1 fable 40, opus 45, 77 with no draw recorded.
- **Active hours exist only from `coverageFrom` (2026-11-29T17:51Z).** S1's 161 deliveries have
  only 36 covered (`delivered.covered`), so delivered per active hour has no full-baseline value.
  S1 and S1c include one whole-queue run (`cae25ba6`, 0.88 h) whose hours are shared across
  repositories.
- **Period.** S2 is 38 hours of one week's backlog; S1w is the four days before it.

## Definitions

As in [metrics.md](metrics.md): delivered per active hour, time to merge (creation to merge,
median and P90 nearest rank), the costs, unattended completion, interventions, verification
`failed` and `flaky`, corrective tickets per 100 merged jobs (`confirmed or inferred`), the
overlap record, child time and child wait. Every rate carries `n of m`. Added here:

- **Base reopens by kind:** `job.reopened` events of cohort jobs, by `payload.kind`; an event
  without `kind` (before 2026-12-02) counts as external (script).
- **Blocking findings per job:** the sum of the `BLOCKING:` markers of a job's
  `round-*/consolidated.md`, over jobs that have at least one (script).
- **Out-of-order take:** a `take` line of the session log with `outOfOrder` set (script).
- **Comparable view.** AC2 of the ticket: S1w is the comparison base for every judgement below
  (inside session-log coverage, just before landing, the nearest builds); S1 stands beside it.
  A conclusion that the differences above could explain is marked _provisional_.

## Measured

### Part 1: setting 1 against setting 2

| measure                                  | S2                       | S1w                      | S1 (full)                  |
| ---------------------------------------- | ------------------------ | ------------------------ | -------------------------- |
| Delivered per active hour                | 0.74 (25 of 25, 33.66 h) | 0.50 (27 of 27, 53.82 h) | n/a (36 of 161 covered)    |
| Time to merge, median / P90              | 1.5 h / 3.3 h (25 of 25) | 1.7 h / 5.7 h (27 of 27) | 1.3 h / 3.4 h (161 of 161) |
| Base integration (`costs.integration`)   | 25, 19.0 s (25 of 25)    | 26, 24.8 s (26 of 26)    | 144, 2.0 min (144 of 144)  |
| Re-verification (`costs.reverification`) | 25, 1.3 h (25 of 25)     | 25, 1.2 h (25 of 25)     | 140, 8.5 h (140 of 140)    |
| Repeat visits (`costs.repeats`)          | 58, 7.5 h (58 of 58)     | 54, 6.3 h (54 of 54)     | 223, 25.1 h (223 of 223)   |
| Repeat visits per finished job           | 2.23 (58 / 26)           | 2.00 (54 / 27)           | 1.38 (223 / 162)           |
| Discarded work (`costs.discarded`)       | 1 job, 6.2 s             | 0                        | 1 job, 3.2 s               |
| Base reopens by kind (script)            | expected 4               | none                     | external (no kind) 1       |
| Unattended completion                    | 22 of 26 (84.6%)         | 25 of 27 (92.6%)         | 136 of 162 (84.0%)         |
| Intervention events per finished job     | 0.04 (1 over 26)         | 0.19 (5 over 27)         | 0.12 (19 over 162)         |
| Verification runs failed                 | 3 of 68 (4.4%)           | 2 of 73 (2.7%)           | 19 of 362 (5.2%)           |
| Flagged flaky                            | 3 of 68                  | 1 of 73                  | 15 of 362                  |
| Correctives, confirmed or inferred       | 3 of 25 (12.0)           | 0 of 27 (0.0)            | 6 of 161 (3.7)             |
| Correctives, confirmed                   | 0 of 25                  | 0 of 27                  | 0 of 161                   |
| Blocking findings per job (script)       | 0.52 (13 over 25 of 26)  | 0.59 (16 over 27 of 27)  | 0.29 (46 over 160 of 162)  |
| Jobs with any blocking finding (script)  | 7 of 25                  | 4 of 27                  | 22 of 160                  |

Per-stage repeat visits (`stages[].repeats` of `visits`):

| view | spec    | build    | simplify | review   | approve | pr       | ci       |
| ---- | ------- | -------- | -------- | -------- | ------- | -------- | -------- |
| S2   | 0 / 26  | 10 / 35  | 10 / 35  | 10 / 35  | 0 / 25  | 14 / 64  | 14 / 64  |
| S1w  | 0 / 27  | 11 / 38  | 11 / 38  | 9 / 36   | 0 / 27  | 12 / 66  | 11 / 65  |
| S1   | 4 / 165 | 46 / 207 | 45 / 205 | 39 / 199 | 2 / 162 | 44 / 354 | 43 / 353 |

Interventions by cause (`unattended.interventions`, jobs per cause):

- S2: cancel 1, needs-human 1, not-merged-by-controller 1, runner-stopped:needs-human 1,
  runner-stopped:orch-rebuilt 1, runner-stopped:ticket-open 2.
- S1w: needs-human 2, policy-acceptance 1, resume 2, runner-stopped:needs-human 2.
- S1: cancel 1, merge 2, needs-human 14, not-merged-by-controller 3, policy-acceptance 2,
  resume 13, runner-stopped:error 1, runner-stopped:github-refused 1, runner-stopped:needs-human
  14, runner-stopped:no-progress 2, runner-stopped:orch-rebuilt 3, runner-stopped:ticket-open 7,
  runner-stopped:workflow-changed 1.

The 3 failed S2 runs were all in chore jobs and all flagged `passed-on-rerun` (`--type chore`:
3 of 25 failed, 3 flaky; bug 0 of 19, feature 0 of 24). The 3 S2 correctives are tickets 0361,
0365, and 0366 (all bugs, `inferred`, blame candidates), on two S2 jobs: job-53f8c76f
(ticket 0269) for 0361, and job-16793858 (ticket 0355) for 0365 and 0366, the latter two each
shared with two setting-1 candidates (`cause.inferred` events, script). Neither S2 job carries a
`job.overlap` event.

**Coordination** (`overlap`, merged deliveries another job merged under, by setting):

| setting | merged | recorded | shared files | conflicts | material | repeated stages |
| ------- | ------ | -------- | ------------ | --------- | -------- | --------------- |
| 2 (S2)  | 25     | 9        | 2 of 9       | 0         | 0        | 4               |
| 1 (S1)  | 161    | 1        | 1 of 1       | 0         | 1        | 1               |

The setting-1 record is job-7dbd59f9 (2026-12-04T03:25Z), run by setting-1 runs, under which
job-4e656998 (ticket 0293) merged. Out
of order takes (script): 0 of 4 `take` lines before the cut-off, all from the one run that wrote
them (session-log evidence starts 2026-12-05T16:14:14Z); 2 of the 4 were admitted beside a job
waiting for CI.

### The --type split (restricted view)

Delivered per active hour under `--type` puts the narrowed count over unfiltered active hours.

| type    | S2 delivered / h      | S1w delivered / h      | S2 time to merge med / P90 | S1w time to merge med / P90 |
| ------- | --------------------- | ---------------------- | -------------------------- | --------------------------- |
| bug     | 0.24 (8 over 33.66 h) | 0.04 (2 over 53.82 h)  | 1.5 h / 4.2 h (8 of 8)     | 2.0 h / 2.4 h (2 of 2)      |
| feature | 0.27 (9 over 33.66 h) | 0.32 (17 over 53.82 h) | 1.8 h / 3.3 h (9 of 9)     | 1.7 h / 8.0 h (17 of 17)    |
| chore   | 0.24 (8 over 33.66 h) | 0.15 (8 over 53.82 h)  | 1.5 h / 4.0 h (8 of 8)     | 1.7 h / 5.7 h (8 of 8)      |

The whole rise in delivered per active hour is in bugs and chores; features per active hour fell.
Whether that is the mode or the mix is not separable here: _provisional_.

### Result of Part 1

**The throughput gain is not accepted:** delivered per active hour rose from 0.50 (S1w) to 0.74
(S2), but against the comparable window the corrective-ticket rate (0 of 27 to 3 of 25),
unattended completion (25 of 27 to 22 of 26), the verification failure rate (2 of 73 to 3 of 68,
flaky 1 to 3), and jobs with any blocking finding (4 of 27 to 7 of 25) worsened. Intervention
events per job (0.19 to 0.04), blocking findings per job (0.59 to 0.52), and time to merge
improved. Every one of these differences is a few events on samples of 25 to 27, the corrective
rate is blame inference, and the mix, builds, and models moved too, so the result is
_provisional_; against the full S1 baseline the failure rate is lower (5.2%) and unattended
completion equal (84.0%), while correctives (3.7) and blocking findings (0.29) are still worse.

### Part 2: a second Claude child

**Machine load and verification reliability.** The [0283 report](verification-lock-report.md)
is the only recorded evidence of verification beside another live Claude child: runs that
overlapped one failed 31 of 102 against 5 of 74 that did not, almost all in mortal-doctrine's
`test-e2e` (30 of 73) with two controllers running; orch's own runs failed 1 of 29 with another
child and 2 of 56 without. Current `failureByLoad`: S2 `<0.5` 3 of 65, `0.5-0.8` 0 of 3, `>=0.8`
0 of 0 (68 of 68 runs with a load); S1 `<0.5` 3 of 88, `0.5-0.8` 0 of 3, `>=0.8` 0 of 1 (92 of
362). No S2 run met another child: there is one child per controller and no other controller ran
beside it (S2 verification wait P90 0 s, 68 of 68).

**Usage limits.** `models.limit` events (script): S2 0 over 33.66 active hours (27.3 child
hours); S1w 1 over 53.82 (0.019 per active hour; 42.1 child hours); `models.fallback` 0 and 3
(0.056 per active hour), all on 2026-12-01 from one Fable limit. `wait` lines: none before the
cut-off (script), in 1.76 hours of session-log evidence. README states the effect of a second
session: both use one Claude account, so a run reaches its usage limit sooner.

**Integration churn.** S2: 9 of 25 merged deliveries had another job merge under them, 2 of those
9 shared files, 0 conflicts, 0 material merges, 4 repeated a stage; base reopens were 4, all
`expected`. Projected for two builders under [Projection](#projection).

**Tests that would have to cover a second child first.** Invariant I13
(`I13-one-claude-child-at-a-time`, `tests/scenario/invariants.ts`) and its test in `tests/scenario/two.test.ts` assert the
opposite of a second child; the walk's `COVERAGE` (`tests/scenario/walk.ts`) has no step with two
children; the crash tests (`tests/crash-merge.test.ts`, `tests/crash-delivery.test.ts`,
`tests/crash-two.test.ts`) assume only the child's job is held, the lease rule of
[2026-12-03-two-in-flight-lease-and-switching](decisions/2026-12-03-two-in-flight-lease-and-switching.md).
Each would need a two-children form (two held jobs at a crash, a limit hit by one child while the
other runs, `orch stop` with two children) before any code runs one.

**Is the child slot the limit?**

| view | no-child time of active time           | child wait median / P90           | how runs ended (`sessions.ends`)                                |
| ---- | -------------------------------------- | --------------------------------- | --------------------------------------------------------------- |
| S2   | 6.35 h of 33.66 h (18.9%), 4 of 4 runs | 0 s / 17.6 min (65 of 66)         | no ready ticket 3 (1 with a ticket passed over), orch-rebuilt 1 |
| S1w  | 11.71 h of 53.82 h (21.8%), 5 of 5     | n/a (0 of 83; recorded from 0351) | finished 4 of 4 with an end                                     |
| S1   | 14.64 h of 67.69 h (21.6%), 7 of 7     | 0 s / 0 s (2 of 333)              | finished 6, stopped 1                                           |

No-child time is `sessions.rows[].noChildMs` summed; child wait is `childWait`. At setting 2 the
child ran 81% of controller time, a job waited for the slot in some visits (P90 17.6 min), and
three of the four closed runs ended because the queue had no ready ticket left. One `admission`
line refused for `inFlight` (two jobs already in flight); none for `childAlive` (4 lines).

**The five conditions of [ci-overlap.md](ci-overlap.md#what-would-justify-a-second-claude-child-later):**

1. _The child slot is the limit_: **not shown.** The slot was busy 81% of the time and jobs
   sometimes waited for it, but the runs ended for want of ready tickets (3 of 4), so ready work,
   not the slot, bounded the period.
2. _Verification stays reliable under two sessions_: **not shown.** No orch run has met a second
   child of the same repository; the only overlap data (0283) is another repository's, with a
   30.4% failure rate when overlapped.
3. _Limit waits and fallbacks leave room for a second session_: **not measured enough.** One
   limit and three fallbacks in 53.82 hours at setting 1, none in 33.66 at setting 2; `wait`
   lines cover 1.76 hours.
4. _Work done at the same time rarely conflicts or repeats a stage_: **not met.** 0 conflicts,
   but 4 of 9 overlapped deliveries repeated a stage.
5. _The scenario harness and crash tests cover two children_: **not met.** See above.

## Not measured

- **Overlap record (`job.overlap`).** From ticket 0290 only (first event 2026-12-04T03:25Z);
  deliveries before it have none, so 9 of 25 S2 and 1 of 161 S1 deliveries have a record and the
  rest are not "no overlap".
- **`wait`, `admission`, and `take` lines.** From ticket 0368 only, first line
  2026-12-05T16:14:14Z: 8 lines before the cut-off. Limit and rate waits, admission refusals, and
  out-of-order takes over the rest of S2, and over all of setting 1, are not recorded.
- **Base reopen kind.** `job.reopened.kind` exists from 2026-12-02; the one earlier reopen counts
  as external.
- **Reused verification runs.** `verification.reused` is null (0 covered) in every view.
- **Two jobs built at the same time.** Never happened: one Claude child per controller, by
  invariant I13. Every two-builder figure below is projection.
- **Delivered per active hour for the full baseline.** Active hours start 2026-11-29T17:51Z
  (36 of 161 S1 deliveries covered).
- **What no-child time was spent on.** The empty-queue wait (up to 60 minutes before each of the
  three S2 runs that ended for an empty queue) is inside it; its `wait` lines start only at
  16:14Z on the last day.
- **Correctives found later.** S2 jobs are at most two days old at the cut-off; a corrective not
  yet filed is not counted, in either direction.

## Projection

Labelled projection, from the measured values above.

- **Integration churn with two builders.** If both jobs were built at once, each delivery's
  build-to-merge window would usually contain the other job's merge. Taking every delivery as
  overlapped (an upper bound: 25 of 25 instead of the measured 9 of 25), the measured rates give
  25 × 4/9 ≈ 11 deliveries in 25 repeating a stage (now 4), and 25 × 2/9 ≈ 5.6 sharing files
  (now 2). The measured conflict count, 0 of 9, does not show that conflicts stay at zero.
- **Speculative rework.** If each of those ≈ 5.6 shared-file deliveries needed one more build
  visit, at S2's median build visit of 18.7 min (`stages[stage=build].perVisit.medianMs`
  1121345), that is 5.6 × 18.7 ≈ 105 minutes per 25 deliveries, beside the 7.5 hours of repeat
  visits S2 already spent.
- **Usage limits.** Two busy children spend child hours at up to twice the rate of one. At the
  measured 1 limit event in 80.3 child hours (S1's 53.0 h plus S2's 27.3 h), a controller whose
  two children ran all of its active time would meet one about every 80.3 / 2 ≈ 40 active hours,
  against about every 80.3 / 0.81 ≈ 99 at S2's 81% child share. One event is too few for this to
  be more than an order of magnitude.
- **Throughput.** A second child can add work only while two tickets are ready. With 3 of 4 S2
  runs ending on an empty queue, the measured no-child share (18.9%) is the most that the first
  child left idle, and it includes the empty-queue wait; no figure here supports a projected
  gain.

## Limits

- Small samples: 25 to 27 merged jobs per comparable view, 9 overlap records, 8 session-log
  evidence lines ([Counts](#counts-and-ticket-mix)).
- Builds, ticket mix, and model pool differ between the views
  ([What is not comparable](#what-is-not-comparable)).
- The corrective rate is blame inference (`inferred`), not confirmed causes, and young S2 jobs
  have had less time to collect one.
- The verification-under-load evidence is another repository's, with two controllers, not two
  builders in one repository ([Part 2](#part-2-a-second-claude-child)).
- One repository: mortal-doctrine ran no setting-2 work.

## Appendix: script

`overlapreport.mjs`, run as shown above. It reads only the saved event files, each job's
`round-*/consolidated.md`, and the controller slots' `sessions.jsonl`.

```js
// node overlapreport.mjs <events dir> <orch data directory>
// Read-only: the saved `orch job events --json` files, each job's round-*/consolidated.md, and
// the session logs (`sessions.jsonl`) of every controller slot.
import fs from 'node:fs';
import path from 'node:path';
const [dir, data] = process.argv.slice(2);
const UNTIL = '2026-12-05T18:00:00.000Z';
const COVERAGE = '2026-11-29T17:51:18.000Z'; // session-log coverage starts
const LANDED = '2026-12-03T12:47:00.000Z'; // ticket 0289 landed: setting 2 reachable
const jobs = [];
for (const f of fs.readdirSync(dir)) {
  const ev = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const fin = ev
    .filter((e) => /^job\.(completed|cancelled)$/.test(e.type))
    .map((e) => e.createdAt)
    .sort()
    .pop();
  const sessions = ev.filter((e) => e.type === 'runner.session');
  if (!fin || fin >= UNTIL || sessions.length === 0) continue;
  const id = ev[0].jobId;
  // As orch metrics --max-in-flight: a job is in each setting one of its runner.session events names.
  const settings = new Set(sessions.map((e) => e.payload.maxJobsInFlight ?? 1));
  // Blocking findings: the BLOCKING marker of each round's consolidated.md.
  const art = path.join(data, 'jobs', id, 'artifacts');
  let blocking = 0;
  let rounds = 0;
  for (const r of fs.existsSync(art) ? fs.readdirSync(art) : []) {
    const file = path.join(art, r, 'consolidated.md');
    if (!/^round-\d+$/.test(r) || !fs.existsSync(file)) continue;
    const m = /^BLOCKING:\s*(\d+)\s*$/m.exec(fs.readFileSync(file, 'utf8'));
    if (!m) continue;
    rounds += 1;
    blocking += Number(m[1]);
  }
  jobs.push({
    id,
    fin,
    settings,
    reopens: ev
      .filter((e) => e.type === 'job.reopened')
      .map((e) => e.payload.kind ?? 'external (no kind)'),
    limits: ev.filter((e) => e.type === 'models.limit').length,
    fallbacks: ev.filter((e) => e.type === 'models.fallback').length,
    rounds,
    blocking,
    // The model pool: the builder model of the job's first draw (none before draws were recorded).
    builder: ev.find((e) => e.type === 'models.drawn')?.payload.roles.builder?.model ?? 'none',
  });
}
const tally = (xs) => xs.reduce((a, x) => ({ ...a, [x]: (a[x] ?? 0) + 1 }), {});
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.ceil(s.length / 2) - 1] : null; // lower median, nearest rank
};
const report = (label, js) => {
  const withFindings = js.filter((j) => j.rounds > 0);
  console.log(`== ${label}: ${js.length} finished jobs`);
  console.log('  builder model', tally(js.map((j) => j.builder)));
  console.log('  reopens by kind', tally(js.flatMap((j) => j.reopens)));
  console.log(
    `  models.limit ${js.reduce((a, j) => a + j.limits, 0)}, models.fallback ${js.reduce((a, j) => a + j.fallbacks, 0)}`,
  );
  console.log(
    `  blocking findings: ${withFindings.reduce((a, j) => a + j.blocking, 0)} over ${withFindings.length} of ${js.length} jobs with a consolidated review, ` +
      `per job ${(withFindings.reduce((a, j) => a + j.blocking, 0) / withFindings.length).toFixed(2)}, ` +
      `median ${median(withFindings.map((j) => j.blocking))}, jobs with any ${withFindings.filter((j) => j.blocking > 0).length}`,
  );
};
report(
  'setting 2',
  jobs.filter((j) => j.settings.has(2)),
);
report(
  'setting 1',
  jobs.filter((j) => j.settings.has(1)),
);
report(
  'setting 1, coverage to landing',
  jobs.filter((j) => j.settings.has(1) && j.fin >= COVERAGE && j.fin < LANDED),
);
report(
  'setting 1, coverage to cut-off',
  jobs.filter((j) => j.settings.has(1) && j.fin >= COVERAGE),
);
// Session-log evidence lines (ticket 0368): wait, admission, take, before the cut-off.
const logs = [path.join(data, 'sessions.jsonl')];
for (const k of fs.readdirSync(path.join(data, 'runners')))
  logs.push(path.join(data, 'runners', k, 'sessions.jsonl'));
const lines = logs
  .filter((f) => fs.existsSync(f))
  .flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse))
  .filter((l) => l.at < UNTIL);
const evidence = lines.filter((l) => ['wait', 'admission', 'take'].includes(l.kind));
console.log(`== session-log evidence before the cut-off: ${evidence.length} lines`);
console.log('  first at', evidence.map((l) => l.at).sort()[0] ?? 'none');
const takes = evidence.filter((l) => l.kind === 'take');
console.log(
  `  take: ${takes.length}, admitted ${takes.filter((l) => l.admitted).length}, out of order ${takes.filter((l) => l.outOfOrder).length}`,
);
const adm = evidence.filter((l) => l.kind === 'admission');
console.log(
  `  admission: ${adm.length}, admitted ${adm.filter((l) => l.admitted).length}, refusedBy`,
  tally(adm.flatMap((l) => l.refusedBy)),
);
const waits = evidence.filter((l) => l.kind === 'wait' && l.phase === 'end');
console.log(
  `  wait (ended): ${waits.length}`,
  tally(waits.map((l) => l.wait)),
  `seconds ${waits.reduce((a, l) => a + (l.elapsedSeconds ?? 0), 0)}`,
);
```

Its output at the cut-off:

```text
== setting 2: 26 finished jobs
  builder model { fable: 18, opus: 8 }
  reopens by kind { expected: 4 }
  models.limit 0, models.fallback 0
  blocking findings: 13 over 25 of 26 jobs with a consolidated review, per job 0.52, median 0, jobs with any 7
== setting 1: 162 finished jobs
  builder model { fable: 40, opus: 45, none: 77 }
  reopens by kind { 'external (no kind)': 1 }
  models.limit 1, models.fallback 3
  blocking findings: 46 over 160 of 162 jobs with a consolidated review, per job 0.29, median 0, jobs with any 22
== setting 1, coverage to landing: 27 finished jobs
  builder model { opus: 15, fable: 12 }
  reopens by kind {}
  models.limit 1, models.fallback 3
  blocking findings: 16 over 27 of 27 jobs with a consolidated review, per job 0.59, median 0, jobs with any 4
== setting 1, coverage to cut-off: 36 finished jobs
  builder model { opus: 19, fable: 17 }
  reopens by kind {}
  models.limit 1, models.fallback 3
  blocking findings: 24 over 36 of 36 jobs with a consolidated review, per job 0.67, median 0, jobs with any 6
== session-log evidence before the cut-off: 8 lines
  first at 2026-12-05T16:14:14.725Z
  take: 4, admitted 2, out of order 0
  admission: 4, admitted 2, refusedBy { inFlight: 1 }
  wait (ended): 0 {} seconds 0
```
