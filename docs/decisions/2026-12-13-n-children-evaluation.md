# N children on one repository: not judged yet, and the default of `maxChildren` stays 1

Ticket 0486, step 6 of [parallel-children.md](../parallel-children.md#10-tickets). Evidence:
[parallel-children-report.md](../parallel-children-report.md) (cut-off 2026-12-13T10:20:00Z,
commands and dates there). The judging rule and minimum sample are those of
[2026-12-10-same-repository-parallel-is-a-goal](2026-12-10-same-repository-parallel-is-a-goal.md),
unchanged; the mode is
[2026-12-12-n-children-reachable-opt-in](2026-12-12-n-children-reachable-opt-in.md); the
verification lock's reopening conditions are
[2026-12-03-verification-lock-stays-strict](2026-12-03-verification-lock-stays-strict.md).

**This record changes no behaviour, no setting, and no rule.**

## Result

Same-repository work against cross-repository work, at the same number of live Claude children:

| live children | result         | why                                                                                                       |
| ------------- | -------------- | --------------------------------------------------------------------------------------------------------- |
| 2             | **not judged** | `same-repo` 2 deliveries and 2 verification runs (short by 18 each); `other-repo` none (short by 20 each) |
| 3             | **not judged** | no work recorded at 3 in either group (short by 20 in every cell)                                         |
| 4             | **not judged** | no work recorded at 4 in either group (short by 20 in every cell)                                         |

`alone`, the equal-load reference for verification failure, has 23 covered runs and meets the
minimum. No difference is given a direction: below the minimum nothing is judged. The
reopening conditions of the verification lock are none of them met (report,
[Reopening conditions](../parallel-children-report.md#reopening-conditions-of-the-verification-lock)),
no job reached `base-moving`, and no no-go event of the design's "Go or no-go" is found in the
records, three of them readable only in part. The watched run at 2 and 2 is not recorded as done
(report, [No-go events](../parallel-children-report.md#no-go-events)).

## Decision

- **The default of `maxChildren` is 1**, and the default of `maxJobsInFlight` stays 1.
- **Every accepted value stays:** `maxChildren` 1, 2, 3, and 4, never above the repository's
  `maxJobsInFlight`, which accepts 1 to 4. A repository still goes to 3 or 4 only after a watched
  run at 2.
- **Any change of default is a recommendation for a person, and none is made here.** No result
  supports one either way.

## What would let the comparison be judged

At a number of live children (2, 3, or 4), every cell it uses reaching 20, as `orch metrics`
counts it:

- `deliveredByCompany.groups` `same-repo` and `other-repo`, `byChildren` at that number:
  `delivered` at least 20 in each;
- `failureByCompany.groups` `same-repo` and `other-repo`, `byChildren` at that number: `runs` at
  least 20 in each, with `alone` at least 20 (met today).

`same-repo` fills while a repository runs at `maxChildren` 2 or more. `other-repo` fills only
while controllers of different repositories each have a child alive at the same time, which no
covered run has had. A second reading with the same commands and a later `--until`, under the
same rule, the same 20, and the same "not shown" threshold of 3, is what decides; this record
does not schedule one.
