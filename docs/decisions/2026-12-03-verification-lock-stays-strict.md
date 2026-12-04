# The verification lock stays strict one-at-a-time

Ticket 0283. Evidence: [verification-lock-report.md](../verification-lock-report.md), 244
verification runs (177 with wait, 176 with load) of the jobs that finished between 2026-11-29 and
the cut-off 2026-12-04T00:00Z. Refers to
[2026-11-16-verify-runs-one-at-a-time](2026-11-16-verify-runs-one-at-a-time.md) and
[2026-11-18-verify-reuses-a-valid-run](2026-11-18-verify-reuses-a-valid-run.md), which stand
unchanged.

**Decision.** Option 1 of the three: keep strict serialisation. One `orch verify` runs at a time
per installation, as now. No exclusive window (option 2) and no class of checks that may overlap
(option 3).

**Why not option 3 (let a class of checks overlap).** The lock costs almost nothing: median wait
0 s, P90 63.5 s (177 of 244), 0.50% of build time (81 of 116 build visits). Overlap could buy
back at most 28.9 minutes, at a cost the data cannot show (see the report's Inference).

**Why not option 2 (no Claude child during a heavy check).** Runs that overlapped another live
Claude child failed 31 of 102 against 5 of 74, an association that sits almost entirely in
mortal-doctrine's `test-e2e`. A controller cannot pause or signal a running child, so the
buildable form is "do not launch a child while a heavy check runs". All 102 overlapping runs
already had the other child alive at the start, beyond that form's reach; a second child started
mid-run in only 6 other runs (6 of the 74 that started without one; 2 of the 6 failed). See the
report's Inference and Limits.

**No follow-up ticket.** Option 1 changes nothing, so nothing is to be built. The mortal-doctrine
failures are a property of that repository's `test-e2e` under load; its CI workflow already runs
the same three commands as its local policy. Whether to change that repository's policy or tests
is its owner's choice under the existing `accept-policy` path, outside this record.

**No verification requirement is weakened.** No gate, policy, required check, validity rule,
flake rule, or lock behaviour changes. Every run that counts today counts in the same way, and no
run counts that would not.

## What would reopen this

Any one of these, over a window of at least 100 verification runs with wait and load recorded:

- `orch metrics` "Verification wait" P90 above 5 minutes, or the build split's waiting for
  verification above 5% of execution + wait + agent: the lock then costs enough to weigh option 3.
- `orch metrics --repo <r>` "Failure by load" with at least 30 runs at `>=0.8` in each of two
  repositories, and in both a `>=0.8` failure rate at least twice the `<0.5` rate: the load
  association is then not one repository's.
- From the report's appendix script: at least 30 runs whose Claude children rose during the run
  (start `<= 1`, end `>= 2`), making up at least 20% of the runs with start `claudeChildren <= 1`,
  and failing at least twice as often as the runs with no other child at start or end (start and
  end `<= 1`): the buildable form of option 2 would then reach the runs that fail. In this report
  the figures are 6 runs, 6 of 74 (8.1%), failing 2 of 6 against 3 of 68.
- Reused runs become recorded, or two in-flight tickets per repository (`--max-in-flight 2`)
  become common, and either moves the wait figures above past the first threshold.
