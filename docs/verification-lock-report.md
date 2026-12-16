# Verification lock report (ticket 0283)

**Period.** From the first recorded wait and load figures (decision
[2026-11-29-verification-wait-and-load](decisions/2026-11-29-verification-wait-and-load.md)): the
first `verification.started` with `waitedMs` at 2026-11-29T17:59:00Z and the first
`verification.completed` with `load` at 2026-11-29T18:05:45Z, to the cut-off
**2026-12-04T00:00:00Z** (UTC). The last run in the population completed at 2026-12-03T23:11:52Z.
That is about four days and six hours of instrumented data.

A one-time snapshot, not a living page. It answers, from recorded data only, whether the
machine-wide verification lock (decision
[2026-11-16-verify-runs-one-at-a-time](decisions/2026-11-16-verify-runs-one-at-a-time.md)) should
stay strict one-at-a-time and whether agent work can safely overlap a verification run. The
decision it supports is
[2026-12-03-verification-lock-stays-strict](decisions/2026-12-03-verification-lock-stays-strict.md).

## Sources and counts

**Threshold.** The ticket asks for "at least two weeks or 100 verification runs". The 100-run
threshold is met (177 runs with `waitedMs`, 176 with `load`); two weeks is not (four days).

**Population.** "Verification run" means a `verification_runs` row, as in
[metrics.md](metrics.md#units). The population is the runs of the jobs that `orch metrics` puts
in its cohort for `--since 2026-11-29 --until 2026-12-04`: jobs that finished (completed or
cancelled) in `[2026-11-29T00:00Z, 2026-12-04T00:00Z)`, with all their runs, also runs made
before the period. Runs of jobs still unfinished at the cut-off are not in it. Runs from before
2026-11-29T17:59Z carry no wait or load and are counted in `m` but not in `n`.

**Commands** (all read-only; run from any directory):

```sh
orch metrics --since 2026-11-29 --until 2026-12-04 --json
orch metrics --since 2026-11-29 --until 2026-12-04 --repo orch --json
orch metrics --since 2026-11-29 --until 2026-12-04 --repo <second-repository> --json
# Per-run figures: every job's events (the default --limit is 100, which truncates), then the
# script in the appendix over them and the saved check logs under the orch data directory.
mkdir -p events
for id in $(orch factory list --json | node -e "for (const j of JSON.parse(require('fs').readFileSync(0))) console.log(j.id)"); do
  orch job events "$id" --limit 100000 --json > "events/$id.json"
done
node lockreport.mjs events "<orch data directory>/jobs"
```

Each repository's policy was read from its `factory.json` and `.github/workflows/ci.yml` on
`origin/main` (`git show origin/main:factory.json`).

| repository        | finished jobs | verification runs | failed | with `waitedMs` | with `load` | runs with no `verification.completed` |
| ----------------- | ------------- | ----------------- | ------ | --------------- | ----------- | ------------------------------------- |
| orch              | 42            | 114               | 4      | 85              | 85          | 0                                     |
| second repository | 38            | 130               | 38     | 92              | 91          | 2 (runs 541, 662)                     |
| all               | 80            | 244               | 42     | 177             | 176         | 2                                     |

Finished jobs, runs, failed, `waitedMs` (`verificationWait.n`), and `load` (`failureByLoad.n`)
are from `orch metrics --json`. The two runs without a completion event are counted by
`orch metrics` as rows but have no outcome event; the per-run script sees 242 completed runs.
The second repository has no run after 2026-12-01T09:12Z; orch has runs through the whole period.

## Definitions

- **Verification run:** as in [metrics.md](metrics.md#units), of a cohort job.
- **Wait:** `waitedMs` on `verification.started`, the time from `requestedAt` to taking the lock
  (decision 2026-11-29-verification-wait-and-load). **Waiters:** `waiters` on the same event,
  other processes' live queue entries when the lock was taken.
- **Median, P90:** as in [metrics.md](metrics.md#rules-that-apply-to-every-metric) (P90 nearest
  rank), with `n of m` coverage.
- **Build-time share of wait:** from the build split ([metrics.md](metrics.md#table)) over closed
  `build` visits: wait / (execution + wait + agent).
- **Failed:** a run with status `failed`. Both repositories mark every check required, so a
  failed run stops at its first failed check. **Failed check:** the last check of the run's
  `checks` list (on `verification.started`) that has a saved log in
  `jobs/<id>/artifacts/verification/<run>/`. A check **ran** in a run when the run passed, or
  when it is at or before the failed check. Per-check results are not listed by any command, so
  they are derived from the saved logs, assuming every check that ran left a log (orch writes a
  check's log as it runs it). Every failed run in the population had a log directory, so no
  failed check is unknown.
- **Flaky:** a run with a `verification.flaky` event, by either of its two rules,
  `unchanged-file` and `passed-on-rerun`, defined in [workflow.md](workflow.md). A flag is a
  label; it never changes a run's status. **Flagged count:** the flagged runs in a row,
  given in parentheses next to the row's failed count; the row's flake rate is that count over
  the row's runs (for example 20 of 148, 13.5%, at `busy < 0.5`).
- **Load at start:** `load.start` on `verification.completed`, sampled under the lock before the
  first check: `busy` (fraction of all 12 logical CPUs busy over one ~1 s sample), `claudeChildren`
  (controller-launched Claude children alive, over every controller slot), `otherControllers`
  (live controllers whose session is not working on this job). `load.end` is the same at the end.
- **Overlapped a live Claude child:** `load.start.claudeChildren >= 2`. Every cohort job was
  controller-run, so the child that is running the job's own `orch verify` is one of the counted
  children; 1 means only that one, and no run recorded 0. **Child rose during the run:**
  `load.start.claudeChildren <= 1` and `load.end.claudeChildren >= 2`, so these runs are a subset
  of the `<= 1` runs, never of the overlapped ones. **No other child at start or end:**
  `load.start.claudeChildren <= 1` and `load.end.claudeChildren <= 1`, the rest of the `<= 1`
  runs. Start and end counts cannot show a child that started and ended inside a run, or one
  replaced by another.
- **Bucket edges:** Failure by load in [metrics.md](metrics.md#table) (`0.5-0.8` includes 0.5,
  excludes 0.8). "Under load" below means `busy >= 0.5` unless a row says otherwise.

## Measured

### Lock wait

| scope             | median | P90      | coverage   | longest wait | runs that waited | most waiters |
| ----------------- | ------ | -------- | ---------- | ------------ | ---------------- | ------------ |
| all               | 0 s    | 63.5 s   | 177 of 244 | 8.3 min      | 26 of 176        | 0            |
| orch              | 0 s    | 5.06 min | 85 of 114  | 8.3 min      | 13 of 85         | 0            |
| second repository | 0 s    | 39.3 s   | 92 of 130  | 2.4 min      | 13 of 91         | 0            |

Median, P90, and coverage: `verificationWait` (`medianMs` 0; `p90Ms` 63474, 303395, 39290).
Longest wait (496577 ms and 145078 ms), runs that waited, and waiters: the appendix script, over
the 176 completed runs with `waitedMs`. No run waited behind more than the one holder, so no
waiter starved.

Against the decision's first reopen threshold (P90 above 300000 ms): the `all` row (63474) and
The second repository (39290) are below it; orch (303395) is above it. The threshold is set on the
`all` row only, because there is one lock per installation and a run waits behind whichever
repository holds it. orch's P90 falls inside the 13 of its 85 runs that waited at all, and its
wait is still 0.84% of its build time (below). That does not reopen the decision.

| scope             | execution | wait     | agent   | wait share | execution share | coverage         |
| ----------------- | --------- | -------- | ------- | ---------- | --------------- | ---------------- |
| all               | 11.40 h   | 28.9 min | 85.33 h | 0.50%      | 11.73%          | 81 of 116 visits |
| orch              | 2.18 h    | 19.1 min | 35.51 h | 0.84%      | 5.73%           | 44 of 58 visits  |
| second repository | 9.23 h    | 9.8 min  | 49.81 h | 0.28%      | 15.59%          | 37 of 58 visits  |

From `buildSplit` (`executionMs` 41052481 / 7835828 / 33216653; `waitMs` 1735093 / 1147715 /
587378; `agentMs` 307175669 / 127852136 / 179323533); the shares are derived as defined above.

### Failure and flake rate by load at start

All rows are over runs with `load`. The `all` CPU row is `orch metrics` `failureByLoad`; the
flaky counts and every per-repository row are the appendix script.

| load at start             | all: failed (flaky) | orch: failed (flaky) | second repository: failed (flaky) |
| ------------------------- | ------------------- | -------------------- | --------------------------------- |
| `busy < 0.5`              | 23 of 148 (20)      | 3 of 81 (1)          | 20 of 67 (19)                     |
| `busy 0.5-0.8`            | 3 of 8 (3)          | 0 of 3 (0)           | 3 of 5 (3)                        |
| `busy >= 0.8`             | 10 of 20 (10)       | 0 of 1 (0)           | 10 of 19 (10)                     |
| `claudeChildren <= 1`     | 5 of 74 (4)         | 2 of 56 (1)          | 3 of 18 (3)                       |
| `claudeChildren >= 2`     | 31 of 102 (29)      | 1 of 29 (0)          | 30 of 73 (29)                     |
| child rose during the run | 2 of 6 (2)          | 0 of 1 (0)           | 2 of 5 (2)                        |
| no other child, start/end | 3 of 68 (2)         | 2 of 55 (1)          | 1 of 13 (1)                       |
| `otherControllers 0`      | 3 of 64 (2)         | 2 of 52 (1)          | 1 of 12 (1)                       |
| `otherControllers >= 1`   | 33 of 112 (31)      | 1 of 33 (0)          | 32 of 79 (31)                     |

No run recorded more than 2 Claude children or more than 1 other controller. Runs that overlapped
another live Claude child failed **31 of 102** (30.4%); runs that did not failed **5 of 74**
(6.8%). This is an association over these sample sizes, not a cause.

### By check

`ran` is the runs in which the check ran; each cell is failed at that check of the runs in which
it ran, restricted to runs with that load. `(flagged)` here is the flagged runs that failed at
that check, not all flagged runs. From the appendix script.

| repository        | check       | failed (flagged) | `busy < 0.5` | `busy >= 0.5` | `busy >= 0.8` | `claudeChildren >= 2` |
| ----------------- | ----------- | ---------------- | ------------ | ------------- | ------------- | --------------------- |
| orch              | `typecheck` | 2 of 114 (2)     | 1 of 81      | 0 of 4        | 0 of 1        | 0 of 29               |
| orch              | `lint`      | 1 of 112 (0)     | 1 of 80      | 0 of 4        | 0 of 1        | 1 of 29               |
| orch              | `format`    | 0 of 111 (0)     | 0 of 79      | 0 of 4        | 0 of 1        | 0 of 28               |
| orch              | `build`     | 1 of 111 (0)     | 1 of 79      | 0 of 4        | 0 of 1        | 0 of 28               |
| second repository | `install`   | 0 of 128 (0)     | 0 of 67      | 0 of 24       | 0 of 19       | 0 of 73               |
| second repository | `check`     | 5 of 128 (4)     | 2 of 67      | 1 of 24       | 1 of 19       | 3 of 73               |
| second repository | `test-e2e`  | 33 of 123 (29)   | 18 of 65     | 12 of 23      | 9 of 18       | 27 of 70              |

`test-e2e` holds 33 of the 42 failed runs and 29 of the 35 flagged failed runs (the `(flagged)`
column's total; a failed run has one failed check, so these are distinct runs). Flag events by
rule over all runs (`verification.flaky.byRule`, a sum over rules, not a count of distinct runs):
`unchanged-file` 23, `passed-on-rerun` 12.

**Checks that never failed under load.** At `busy >= 0.5`: the second repository's `install` (0 of 24;
0 of 19 at `>= 0.8`; 0 of 73 with another child), and orch `typecheck`, `lint`, `format`,
`build` (0 of 4 each; 0 of 1 at `>= 0.8`). With another child alive: orch `typecheck` (0 of 29),
`format` (0 of 28), `build` (0 of 28), and the second repository's `install` (0 of 73). orch's high-load
counts (4 and 1 runs) are too small to mean anything.

### Remote CI per repository

| repository        | `verification.authority`      | local checks                   | local runs, median, P90 | CI visits, median, P90, total    |
| ----------------- | ----------------------------- | ------------------------------ | ----------------------- | -------------------------------- |
| orch              | `ci`                          | typecheck, lint, format, build | 114, 2.6 min, 3.0 min   | 100, 11.2 min, 15.3 min, 13.39 h |
| second repository | `local` (no key; the default) | install, check, test-e2e       | 130, 8.0 min, 12.7 min  | 43, 9.2 min, 13.5 min, 6.55 h    |

Runs and durations: `verification.runs` and `verification.duration`; CI: the `ci` row of
`stages` (`visits`, `perVisit`, `totalMs` 48200535 and 23587608) of each `--repo` output. Under
`ci`, orch's test suite runs in GitHub CI; locally it runs the four fast checks, plus the bug-regression test for bug jobs (decision
[2026-11-22-ci-authoritative-verification](decisions/2026-11-22-ci-authoritative-verification.md)).
The second repository's CI workflow runs the same three commands as its local policy
(`pnpm install --frozen-lockfile`, `pnpm check`, `pnpm test:e2e`), so its full suite runs twice
per delivery, once on this machine. **Not measured:** the machine time CI spends (a CI visit is
wall-clock from the push to the read, including GitHub's queue), and so any like-for-like
comparison of local and remote work.

### Not measured

- **Reused runs.** A reused run writes no row and no event (`verification.reused` is `null`,
  0 covered), so how often the lock was skipped entirely is unknown.
- **Run-over-run overlap.** The lock prevents two runs from overlapping, so the data cannot show
  what that would cost.
- **Load from outside the controllers.** `claudeChildren` counts only controller-launched
  children; an interactive Claude Code session, a person's own builds, or another program show
  only in `busy`.
- **CPU over a whole check.** `busy` at the start is one ~1 s sample; `load.end.busy` spans the
  whole run, not one check.
- **Per-check rows.** Taken from the saved logs as defined above, not from `verification_checks`.

## Inference

Labelled inference, drawn from the measured values above.

- **The lock costs almost nothing today.** Wait was 0.50% of build time (0.84% in orch), the
  median wait was 0, and no run ever had a second waiter. Letting any class of checks overlap
  (option 3) could buy back at most the 28.9 minutes of wait in 81 build visits, while opening
  run-over-run overlap whose cost the data cannot show.
- **Load goes with failure in one repository and one check.** In the second repository, `test-e2e`
  failed 12 of 23 under load against 18 of 65 without, and 27 of 70 with another child. orch shows
  no such pattern (3 failures in 85 loaded runs). Most `test-e2e` failures are flagged flaky. A
  Playwright suite that is timing-sensitive under CPU contention would fit this, but nothing here
  shows it.
- **An exclusive window would rarely apply as it could be built.** A controller cannot pause or
  signal a running child, so the buildable form of option 2 is "do not launch a child while a
  heavy check runs". All 102 overlapping runs already had the other child alive at the start, so
  that form could not have reached them; a second child started during the run in only 6 of the
  74 runs that started without one (2 of those 6 failed, against 3 of the 68 runs with no other
  child at start or end). That is 6 of the 108 runs that met another child at all. Whether a
  child was launched mid-run inside the 102 is not measured. The stronger form, "verification
  waits until no other child is alive", would turn flaky failures into lock wait behind agent
  work (a `build` visit's median is 26.3 min: `stages[stage=build].perVisit.medianMs` 1575577 of
  `orch metrics --since 2026-11-29 --until 2026-12-04 --json`), a trade the data cannot price.
- **The confounders are large.** Two repositories, a short period (see Limits), a `>= 0.8` bucket
  of 20 runs of which 19 are the second repository's, and overlap that happened only while two
  controllers ran, which mostly means a run of the second repository (73 of its 91 loaded runs overlapped,
  against 29 of orch's 85). The
  failure rate rises with load inside the second repository, but repository, check, and period all move
  together.

## Limits

- Four days of data, not two weeks ([Period](#verification-lock-report-ticket-0283)).
- Small high-load buckets ([by load](#failure-and-flake-rate-by-load-at-start)).
- Per-repository confounding: the second repository fails more at every load
  ([by load](#failure-and-flake-rate-by-load-at-start), [Inference](#inference)).
- Reused runs are not recorded ([Not measured](#not-measured)).
- Load at start is one ~1 s CPU sample ([Not measured](#not-measured)).
- Per-check failures are derived from saved logs ([Definitions](#definitions)), and
  the second repository stopped running on 2026-12-01 ([Sources](#sources-and-counts)).

## Appendix: per-run script

`lockreport.mjs`, run as shown above. It reads only the saved event files and the names of the
saved check logs.

```js
// node lockreport.mjs <events dir> <orch jobs dir>
import fs from 'node:fs';
import path from 'node:path';
const [dir, jobsDir] = process.argv.slice(2);
const SINCE = '2026-11-29T00:00:00.000Z',
  UNTIL = '2026-12-04T00:00:00.000Z';
const runs = [];
for (const f of fs.readdirSync(dir)) {
  const ev = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const fin = ev
    .filter((e) => /^job\.(completed|cancelled)$/.test(e.type))
    .map((e) => e.createdAt)
    .sort()
    .pop();
  if (!fin || fin < SINCE || fin >= UNTIL) continue;
  const repo = ev
    .find((e) => e.type === 'job.created')
    .payload.repo.split('/')
    .pop();
  const started = new Map(
    ev.filter((e) => e.type === 'verification.started').map((e) => [e.payload.runId, e.payload]),
  );
  const flaky = new Set(
    ev.filter((e) => e.type === 'verification.flaky').map((e) => e.payload.runId),
  );
  for (const e of ev.filter((e) => e.type === 'verification.completed')) {
    const { runId, status, load } = e.payload;
    const checks = started.get(runId).checks;
    // Every check is required, so a failed run stops at its failed check: the last one with a log.
    const logs = fs.readdirSync(
      path.join(jobsDir, e.jobId, 'artifacts', 'verification', String(runId)),
    );
    const ran = status === 'passed' ? checks : checks.filter((c) => logs.includes(`${c}.log`));
    runs.push({
      repo,
      status,
      wait: started.get(runId).waitedMs,
      waiters: started.get(runId).waiters,
      load: load?.start,
      endChildren: load?.end.claudeChildren,
      ran,
      failedCheck: status === 'failed' ? ran.at(-1) : null,
      flaky: flaky.has(runId),
    });
  }
}
const count = (label, rs) =>
  console.log(
    label.padEnd(44),
    `failed ${rs.filter((r) => r.status === 'failed').length} of ${rs.length}, flagged flaky ${rs.filter((r) => r.flaky).length}`,
  );
for (const repo of [...new Set(runs.map((r) => r.repo))]) {
  const rs = runs.filter((r) => r.repo === repo && r.load);
  console.log(
    `== ${repo}: ${runs.filter((r) => r.repo === repo).length} completed runs, ${rs.length} with load`,
  );
  const w = runs.filter((r) => r.repo === repo && r.wait !== undefined);
  console.log(
    `waitedMs: ${w.length} runs, ${w.filter((r) => r.wait > 0).length} waited, max ${Math.max(...w.map((r) => r.wait))} ms, max waiters ${Math.max(...w.map((r) => r.waiters))}`,
  );
  count(
    'busy < 0.5',
    rs.filter((r) => r.load.busy < 0.5),
  );
  count(
    'busy 0.5-0.8',
    rs.filter((r) => r.load.busy >= 0.5 && r.load.busy < 0.8),
  );
  count(
    'busy >= 0.8',
    rs.filter((r) => r.load.busy >= 0.8),
  );
  count(
    'claudeChildren <= 1',
    rs.filter((r) => r.load.claudeChildren <= 1),
  );
  count(
    'claudeChildren >= 2',
    rs.filter((r) => r.load.claudeChildren >= 2),
  );
  count(
    'claudeChildren rose during the run',
    rs.filter((r) => r.load.claudeChildren <= 1 && r.endChildren >= 2),
  );
  count(
    'no other child at start or end',
    rs.filter((r) => r.load.claudeChildren <= 1 && r.endChildren <= 1),
  );
  count(
    'otherControllers 0',
    rs.filter((r) => r.load.otherControllers === 0),
  );
  count(
    'otherControllers >= 1',
    rs.filter((r) => r.load.otherControllers >= 1),
  );
  for (const c of [...new Set(runs.filter((r) => r.repo === repo).flatMap((r) => r.ran))]) {
    const ran = runs.filter((r) => r.repo === repo && r.ran.includes(c));
    const at = (rs) => `${rs.filter((r) => r.failedCheck === c).length} of ${rs.length}`;
    const withLoad = ran.filter((r) => r.load);
    console.log(
      `check ${c}`.padEnd(44),
      `failed ${at(ran)} (flagged ${ran.filter((r) => r.flaky && r.failedCheck === c).length}); busy<0.5 ${at(withLoad.filter((r) => r.load.busy < 0.5))}; busy>=0.5 ${at(withLoad.filter((r) => r.load.busy >= 0.5))}; busy>=0.8 ${at(withLoad.filter((r) => r.load.busy >= 0.8))}; claudeChildren>=2 ${at(withLoad.filter((r) => r.load.claudeChildren >= 2))}`,
    );
  }
}
```
