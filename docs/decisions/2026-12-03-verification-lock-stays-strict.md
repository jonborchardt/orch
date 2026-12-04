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

**Why not option 3 (let a class of checks overlap).** The lock costs almost nothing: the median
wait is 0 s and the P90 63.5 s (177 of 244), the wait is 0.50% of build time (28.9 min against
11.40 h of execution and 85.33 h of agent time, 81 of 116 build visits), the longest wait was
8.3 min, and no run ever had a second waiter. Overlap could buy back at most those 28.9 minutes,
and the cost of run-over-run overlap is exactly what the lock keeps the data from showing.

**Why not option 2 (no Claude child during a heavy check).** Runs that overlapped another live
Claude child failed 31 of 102 against 5 of 74, and runs at `busy >= 0.8` failed 10 of 20 against
23 of 148 below 0.5. That is an association, not a cause, and it sits almost entirely in one
repository and one check: mortal-doctrine's `test-e2e` (33 of the 42 failed runs; 19 of the 20
`>= 0.8` runs are mortal-doctrine's; orch failed 1 of 29 with another child and 0 of 4 under
load). A controller cannot pause or signal a running child, so the buildable form of the window is
"do not launch a child while a heavy check runs", and only 6 of the 102 overlapping runs had the
other child start during the run. The other form, verification waiting until no other child is
alive, would trade flaky failures for lock wait behind agent work (a build visit's median is
26.3 min), which the data cannot price. Four days of data with two repositories is too little to
justify either.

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
- From the report's appendix script: runs whose Claude children rose during the run are at least
  20% of the runs with `claudeChildren >= 2`, with at least 30 such runs failing at least twice
  as often as runs with `claudeChildren <= 1`: the buildable form of option 2 would then reach the
  runs that fail.
- Reused runs become recorded, or two in-flight tickets per repository (`--max-in-flight 2`)
  become common, and either moves the wait figures above past the first threshold.
