# The verification lock stays strict one-at-a-time

Superseded in part: the note's "until that design's build lands" by `2026-12-12-n-children-reachable-opt-in.md` (built; `maxChildren` and `maxJobsInFlight` 1 to 4, default 1).

Ticket 0283. Evidence: [verification-lock-report.md](../verification-lock-report.md) (period,
population, and counts there). Refers to
[2026-11-16-verify-runs-one-at-a-time](2026-11-16-verify-runs-one-at-a-time.md) and
[2026-11-18-verify-reuses-a-valid-run](2026-11-18-verify-reuses-a-valid-run.md), which stand
unchanged.

**Decision.** Option 1 of the three: keep strict serialisation. One `orch verify` runs at a time
per installation, as now. No exclusive window (option 2) and no class of checks that may overlap
(option 3).

**Why not option 3 (let a class of checks overlap).** The lock costs almost nothing: wait P90
63.5 s (177 of 244) and 0.50% of build time (81 of 116 build visits); overlap would trade that
for a cost the data cannot show ([Inference](../verification-lock-report.md#inference)).

**Why not option 2 (no Claude child during a heavy check).** Runs that overlapped another live
Claude child failed 31 of 102 against 5 of 74, almost all in one end-to-end check of a second repository, but
the buildable form ("do not launch a child while a heavy check runs") could not have reached
them ([Inference](../verification-lock-report.md#inference)).

**No follow-up ticket.** Option 1 changes nothing, so nothing is to be built. Whether to change that repository's policy or tests
is its owner's choice under the existing `accept-policy` path, outside this record.

**No verification requirement is weakened.** No gate, policy, required check, validity rule,
flake rule, or lock behaviour changes. Every run that counts today counts in the same way, and no
run counts that would not.

## What would reopen this

Any one of these, over a window of at least 100 verification runs with wait and load recorded:

- Over all repositories (`orch metrics --json` with no `--repo`, since the lock is one per
  installation): `verificationWait.p90Ms` above 300000 (5 minutes), or `buildSplit.waitMs` above
  5% of `executionMs + waitMs + agentMs`: the lock then costs enough to weigh option 3. A single
  repository's row does not count ([Lock wait](../verification-lock-report.md#lock-wait) says
  why).
- `orch metrics --repo <r>` "Failure by load" with at least 30 runs at `>=0.8` in each of two
  repositories, and in both a `>=0.8` failure rate at least twice the `<0.5` rate: the load
  association is then not one repository's.
- From the report's appendix script: at least 30 runs whose Claude children rose during the run
  (start `<= 1`, end `>= 2`), making up at least 20% of the runs with start `claudeChildren <= 1`,
  and failing at least twice as often as the runs with no other child at start or end (start and
  end `<= 1`): the buildable form of option 2 would then reach the runs that fail. In this report
  the figures are 6 runs, 6 of 74 (8.1%), failing 2 of 6 against 3 of 68.

**Note, 2026-12-12.** The design of N Claude children on one repository restates how these
conditions read with N children ([parallel-children.md](../parallel-children.md#8-verification),
ticket 0458). Nothing here is changed by it: the lock stays one run at a time, the conditions
stand as written, and behaviour is unchanged until that design's build lands.
