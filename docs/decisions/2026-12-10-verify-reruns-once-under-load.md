# orch verify reruns a failed run once when it ran on a busy machine

Ticket 0455. A verification run fails more often on a busy machine, and mostly not for a defect in
the job's code. The failed run sent the job back to an agent, which spent a session and a repeat
visit to find nothing wrong and call `orch verify` again.

**Decision.** When a run fails through a required check and its recorded load is busy,
`verifyJob` (`src/ops/verify.ts`) runs the policy a second time itself, in the same hold of the
verify lock, and returns the second run's result. At most one rerun per `orch verify` call. A
failure on a quiet machine, and a second failure, return as before.

**The rule.** `busyReason` in `src/core/verification.ts` is pure. It reads the first run's `load`
as recorded on `verification.completed` and the status of its first failed required check, and
returns a one-line reason or null. A run is busy when any of these holds:

| Rule                                                                                                                      | Figure behind it                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) `load.start.busy >= 0.8`                                                                                              | `orch metrics` on 2026-12-10, all repositories, failure by load: `>=0.8` 11 of 30 (36.7%) against `<0.5` 46 of 430 (10.7%)                                                                          |
| (b) another Claude child was alive at the start or the end: `start.otherChildRepos` or `end.otherChildRepos` has an entry | [verification-lock-report.md](../verification-lock-report.md) (ticket 0283): runs overlapped by another child failed 31 of 102 (30.4%) against 5 of 74 (6.8%)                                       |
| (c) the failed required check is `timed-out` and `load.start.busy >= 0.5`                                                 | Ticket 0272: `test-e2e` was killed twice at its 600 s timeout with no test failed while another job built; the suite needs 485 s idle. A timeout at a lower reading is treated as a hang, not rerun |

What the rule leaves out, and why:

- The `0.5-0.8` band alone (6 of 33, 18.2%): too small a sample and too close to the baseline.
- `end.busy`: it spans the run's own checks, so a CPU-heavy suite on an idle machine would read
  as busy.
- `claudeChildren`: it counts the job's own child, so every failure of a controller-run job would
  be busy. `otherChildRepos` is the same count without that child
  ([2026-12-10-company-of-other-children-is-evidence](2026-12-10-company-of-other-children-is-evidence.md)).
- `otherControllers`: a controller between children adds no load, and the child it launches is
  counted by (b).
- No recorded load, a malformed one, or no failed required check: null, nothing is rerun. A
  failure of the bug-regression gate is never rerun, since that run passed its checks
  (decision 2026-11-25-bug-regression-evidence).

**No wait for the load to drop.** The rerun starts at once. Children run for minutes to hours, so
a bounded wait would rarely see the load drop, and it would hold the machine-wide lock longer for
every other job. The rerun takes its own load sample like any run. No wait is added to the
controller or the CLI.

**The rerun is skipped, never an error.** After the first run, the worktree is read again. The
rerun starts only if it is clean, at the first run's HEAD and tree, under the first run's policy
fingerprint. Otherwise (a check left a file behind, HEAD moved, the policy moved, the worktree
cannot be read) the first run's result is returned unchanged: `failed`, its hint, its run id,
`rerun: null`. This test never goes through `requireClean` or the "policy changed while waiting"
refusal, which throw: a recorded failure must not turn into "Commit first". orch does not clean a
worktree a check dirtied; a suite that always leaves files behind never gets a rerun.

**Recording.** No schema change. Both runs are ordinary `verification_runs` rows. The first keeps
`failed`, its failure rows, its load, and its flags. The rerun's `verification.started` adds
`rerunOf` (the first run's id) and `rerunReason`; its `waitedMs` is 0 and its `requestedAt` its own
start, because it already held the lock. `VerifyResult.rerun` is `{ runId, reason }` of the first
run, or null. `orch metrics` counts the reruns and how many passed
(`verification.rerunUnderLoad`), and leaves them out of `verificationWait`. The owner's lease is
renewed before the rerun, as it is while waiting for the lock.

**Nothing a pass proves changes.** The rerun is the same code path as a second `orch verify` on a
failed head today: `startRun`, every check of the effective policy in order, `finishRun`, the
flake labels, the bug regression after a pass, the unreliable-test filing. A `passed` result still
means every required check of the effective policy passed on this exact clean HEAD and tree. No
gate, policy, validity rule (`runInvalidReason`), required check, timeout, or flake rule is
relaxed or added. A first run that passes on the rerun is flagged `passed-on-rerun` (or was
already flagged `unchanged-file`) by the existing rules, so the failure history
([2026-12-01-verification-failure-history](2026-12-01-verification-failure-history.md)) and the
unreliable-test filing
([2026-12-03-orch-files-recurring-flaky-tests](2026-12-03-orch-files-recurring-flaky-tests.md))
count it as before. Reuse
([2026-11-18-verify-reuses-a-valid-run](2026-11-18-verify-reuses-a-valid-run.md)) returns the
passed rerun on the next call.

**The load now decides one thing.**
[2026-11-29-verification-wait-and-load](2026-11-29-verification-wait-and-load.md) and
[2026-12-10-company-of-other-children-is-evidence](2026-12-10-company-of-other-children-is-evidence.md)
said nothing may decide from the load. This rerun is the one reader that does, and all it decides
is whether orch runs the same checks once more. No gate, hint, flake rule, admission rule, or
controller decision may read the load.

**The lock.** Runs still never overlap
([2026-11-16-verify-runs-one-at-a-time](2026-11-16-verify-runs-one-at-a-time.md),
[2026-12-03-verification-lock-stays-strict](2026-12-03-verification-lock-stays-strict.md)). One
hold of the lock may now span two runs, so a job queued behind it waits for both; that time is in
the waiter's `waitedMs`. Releasing between the runs was rejected: another job's suite would run
in between and the rerun would queue behind it.

**Cost and what would tighten the rule.** Under parallel work most failures qualify through (b),
so a real defect costs one more run inside the lock. A failed run stops at its first failed
required check, so that run is usually shorter than a full suite. `verification.rerunUnderLoad`
(`runs` and `passed`) is the signal: a low share of reruns that pass says the rule is too wide.
