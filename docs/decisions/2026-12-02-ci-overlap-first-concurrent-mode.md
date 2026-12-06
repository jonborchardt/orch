# The first concurrent mode: a second job while the first waits for CI

Ticket 0286. The first step taken under
[2026-11-28-parallel-tickets-within-a-repository-reopened](2026-11-28-parallel-tickets-within-a-repository-reopened.md).
The design is [ci-overlap.md](../ci-overlap.md).

**Decision.** The mode is built as designed in [ci-overlap.md](../ci-overlap.md), to be measured:
opt-in per repository, with 1 job in flight as the default. While a job waits for its delivery CI
verdict with no Claude child, the controller may take the next ticket and run its child; it keeps
reading the first job's CI, merges it when CI passes, and gives the one child slot to whichever
job needs it next, one session at a time. It is built as the six tickets of steps 1 to 5 in
[ci-overlap.md](../ci-overlap.md#tickets), and only the last of them (0289) makes the mode
reachable.

**This record changes no behaviour.** `orch` still works one ticket at a time per repository, as
`README.md` and `CLAUDE.md` say. That changes only when ticket 0289 lands, with its own decision
record and documentation, and single-job operation stays the default after it.

## What is kept

Nothing here relaxes a gate, an evidence rule, or a bound: evidence stays pinned to one head,
merges stay serial through `mergeJob`, and there is one controller per repository, one Claude
child, and a bound on every wait and budget. See
[ci-overlap.md](../ci-overlap.md#what-does-not-change).

## Baseline

Read on 2026-12-02 Pacific time (UTC-8) from the live store, read-only; the period's end below is
19:00 that day local. Period: from the first controller session log
entry (2026-11-29T17:51:18Z, where coverage of active hours starts) to 2026-12-03T03:00:00Z. Two
repositories have controller-run jobs in the period. Every finished job of the period in both was
controller-run (20 of 20, 24 of 24).

```sh
orch metrics --repo github.com/jonborchardt/orch --since 2026-11-29T17:51:18Z --until 2026-12-03T03:00:00Z
orch metrics --repo github.com/jonborchardt/mortal-doctrine --since 2026-11-29T17:51:18Z --until 2026-12-03T03:00:00Z
```

| value                                      | orch                               | mortal-doctrine                     | definition ([metrics.md](../metrics.md))    |
| ------------------------------------------ | ---------------------------------- | ----------------------------------- | ------------------------------------------- |
| Verified tickets delivered per active hour | 0.47 (20 covered, 42.48 h)         | 0.64 (24 covered, 37.62 h)          | Delivered per active hour; Active hours     |
| Time to merge                              | median 1.8 h, P90 5.7 h (20 of 20) | median 1.2 h, P90 11.7 h (24 of 24) | Creation to merge                           |
| Controller time with no child running      | 8.89 h of 42.48 h (20.9%), 4 runs  | 8.16 h of 37.62 h (21.7%), 4 runs   | derived, below; not an `orch metrics` value |
| `ci` visits, repeats                       | 48, 8                              | 25, 1                               | Stage visits; Repeat visits                 |

Time to merge is over every completed job of the cohort, not only tickets, and is derived from
wall-clock gaps: it includes time a job waited for a person or for a dependency. No run of the
period was a whole-queue run, so the per-repository rates are not understated by shared hours
here; they would be in a period that has one.

**Controller time with no child running** is active time minus child time. `orch metrics` does
not report it, so it is derived from the same records, and nothing is estimated:

- Active time is `sessions.rows[].activeMs` of the commands above with `--json`: closed runs
  only.
- Child time is the sum of `seconds` over the `runner.session` events that carry the run's
  session id in `controllerSession`, read with this query on `orch.sqlite`, opened read-only:

  ```sql
  select j.repo, json_extract(e.payload, '$.controllerSession') as session,
         count(*) as children, sum(json_extract(e.payload, '$.seconds')) as seconds
  from events e join jobs j on j.id = e.jobId
  where e.type = 'runner.session'
    and e.createdAt >= '2026-11-29T17:51:18' and e.createdAt < '2026-12-03T03:00:00'
  group by 1, 2;
  ```

  The bounds are the same UTC instants as the flags above, written without the `Z`: `createdAt` is
  text with milliseconds (`...18.123Z`) and is compared as text, where a bound ending in `Z` would
  sort after the events of its own second.

Summed over the closed runs: orch 152,933 s active, 120,939 s with a child, 31,994 s without
(8.89 h); mortal-doctrine 135,436 s active, 106,072 s with a child, 29,364 s without (8.16 h).

Coverage and limits of the derived value:

- Covered: the closed runs of the period, all of which have a session id, and every
  `runner.session` event of those sessions. Not covered: the open run of orch (session
  `6af6e445`, 3 children, 3,448 s so far), which has no active time yet.
- `seconds` is rounded per child, and a child that died with a killed controller would have no
  event. No run of the period ended `interrupted`.
- No-child time is everything the controller did without a child: CI reads, merges, dispatch,
  limit and outage waits, the slow-checkout wait, and the empty-queue wait of up to 60 minutes
  before a session ends. The records do not say how it divides among these, so the share that is
  CI wait is **not recorded**. It is not the time the mode can use, and it is not estimated here.

Ticket 0351 makes child time and no-child time values of `orch metrics`, so the evaluation does
not need the query.

**The earlier figures.** On 2026-11-28, over the history up to then, a controller-run job spent a
median of 9.5 of its 59 minutes in `ci`, and CI was 17% of all stage time
([2026-11-28-parallel-tickets-within-a-repository-reopened](2026-11-28-parallel-tickets-within-a-repository-reopened.md)).
Those figures and this baseline cover different periods and different populations, and they
measure different things (a job's stage time against a controller's time without a child). They
are reported side by side and not reconciled.

## How a gain is judged

Ticket 0291 compares runs with 1 job in flight against runs with 2, per repository, over
comparable periods of real backlog work. The measure is **verified tickets delivered per
controller-active hour**. Counted against it, from the same `orch metrics` output:

| measure                   | `orch metrics` value                                        | orch, this period             | mortal-doctrine, this period  |
| ------------------------- | ----------------------------------------------------------- | ----------------------------- | ----------------------------- |
| Added base integration    | Cost: base integration; Integrations by outcome             | 20 (19 merged, 1 conflict)    | 26 (25 merged, 1 conflict)    |
| Re-verification           | Cost: re-verification                                       | 19, 58.4 min                  | 25, 3.5 h                     |
| Repeated work             | Cost: repeat visits                                         | 40 visits, 4.6 h              | 39 visits, 36.1 h             |
| Discarded work            | Cost: discarded work                                        | 0 jobs                        | 0 jobs                        |
| Interventions             | Unattended completion; Interventions by cause and by source | 18 of 20 unattended; 5 events | 19 of 24 unattended; 1 event  |
| Verification failure rate | Verification runs, failed; Flaky by rule; Failure by load   | 2 of 57 failed, 1 flaky       | 33 of 92 failed, 32 flaky     |
| Corrective-ticket rate    | Corrective tickets per 100 merged jobs                      | 0 of 20 confirmed or inferred | 0 of 24 confirmed or inferred |

Also reported, because the mode can move them: time to merge (median and P90), base reopens by
kind (ticket 0287), the time a job waited for the child slot (tickets 0351 and 0352), and the
overlap record of ticket 0290.

Rules for the comparison:

- **A gain that costs assurance or code quality is not a gain.** More tickets per hour with a
  worse verification failure rate, more interventions, or more corrective tickets is a negative
  result, and the report says so.
- **The 17% CI share is not a bound, in either direction.** It says where idle time is. The gain
  can be smaller: the mode uses only delivery CI waits, a job may wait for the child slot, and
  overlap adds base integrations, reopens, and repeated CI. It can be larger than the share
  suggests only if measured so. The 21% of controller time without a child is not a bound
  either, for the reason given above.
- **No gain is predicted here.** This record states a baseline and a method. Whether the mode
  delivers more is not known until ticket 0291 measures it; the corrective-ticket rate reads 0
  partly because few causes are recorded yet, so it is a weak signal until more are.

## Choices the measurements led to

Only delivery CI waits are used at first: under `verification.authority: "ci"` a job visits `ci`
twice (orch: 48 visits for 20 jobs) and needs a child again after the first
([ci-overlap.md](../ci-overlap.md#admission)). The base budget is split before the mode lands
([ci-overlap.md](../ci-overlap.md#base-movement), ticket 0287).

## What stays out

Two Claude children at once, and any prediction of which files a ticket will touch. Overlap in a
whole-queue session or under `orch do`. A default of 2. Each is decided later, from recorded
data, by ticket 0291 or a ticket it files.

**Note, 2026-12-03.** Where this record says one ticket at a time, a repository whose user setting `maxJobsInFlight` is 2 now has up to two in flight in its `orch start --repo`, still with one Claude child: [2026-12-03-ci-overlap-mode](2026-12-03-ci-overlap-mode.md) (ticket 0289).

**Note, 2026-12-05.** Ticket 0291 made the comparison: the gain is not accepted (provisional), the mode stays opt-in, the default stays 1, and no second child is built: [2026-12-05-ci-overlap-stays-opt-in](2026-12-05-ci-overlap-stays-opt-in.md).
