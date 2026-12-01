# A fix for an intermittent or environmental defect is reclassified by a person, not evidenced statistically

Ticket 0271. The regression gate of decision
[2026-11-25-bug-regression-evidence](2026-11-25-bug-regression-evidence.md) (tickets 0156, 0162;
on for orch itself since ticket 0270) needs a test that fails at the merge base and passes at
HEAD. A fix for a flaky test, a load-dependent timeout, or a timing defect cannot show that red
reliably. Three options were on the table:

1. keep today's rule: the job escalates and a person reclassifies the ticket
   (`orch ticket edit <key> --type chore`);
2. a distinct `statistical` evidence kind: the chosen tests run N times at the base with at least
   one failure and N times at HEAD with none, recorded and shown as statistical, never as a
   regression pass;
3. a ticket type or marker for test-reliability work that the gate treats by rule 2.

**Decision.** Option 1. It is now the decided rule, not an interim one. A bug job whose defect
cannot fail deterministically escalates through `needs-human` with the reason that names the
command; a person, never an agent, decides and runs `orch ticket edit <key> --type chore`; the gate
reads the ticket's type live, so it lifts at once. No `statistical` status, no new ticket type or
marker, and no code change follow from this record.

**The no-waiver rule is kept.** There is still no flag, command, or record that lets a bug job
complete without a `passed` or `exempt` regression record. A red obtained by chance, by rerunning
until the test happens to fail, is never shown as a regression pass and is never evidence. Agents
never reclassify or mark a ticket.

## The cases

The observed failure is what the ticket's title and body record. "Deterministic red possible" is a
judgement from that text, not a rerun. The last column is one of: today's gate (deterministic
test), 1, 2, or 3.

| Ticket | Repository      | Observed failure                                                                                                                                                                                                                                    | Deterministic red possible?                                                                                                                                    | Option that would have fitted                                                 |
| ------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 0065   | orch            | One test in `tests/server.test.ts` died with `fetch failed` / `ECONNRESET` on the Windows CI runner; the other 450 passed and the five runs before were green. Fixed by closing each dashboard test request's connection.                           | Not recorded. One failure in six runs, never rerun to confirm.                                                                                                 | 1                                                                             |
| 0070   | orch            | `tests/jobs.test.ts` "lists newest first" failed an assertion in 25 ms on `main`; the next run passed. Suspected cause: two jobs created in the same millisecond with no tie-break in the newest-first order.                                       | Yes. Two rows with the same timestamp fail without a tie-break every time.                                                                                     | today's gate (deterministic test)                                             |
| 0075   | orch            | Two tests in `tests/verify-lock.test.ts` failed in at least four verification runs (123, 125, 129, 134) on jobs that never touched the file, and passed on rerun or alone. They probably depend on timing or on a process being dead by a deadline. | Not as written: the file passes alone. Only by a new test that forces the timing.                                                                              | 1                                                                             |
| 0093   | orch            | Under a full parallel `npm run check` on Windows, `tests/exec.test.ts` (timed-out shell ended with `ETIMEDOUT`) and `tests/runner-lock.test.ts` (competing starters) each failed once, then passed alone and in a complete rerun.                   | Lock takeover: yes, the ticket asks for a test that fails against a non-atomic implementation with the interleaving forced. The exec timeout: only under load. | today's gate (deterministic test) for the lock takeover; 1 for the exec flake |
| 0205   | mortal-doctrine | e2e studio-replay "changed input frame" test times out waiting for replay-mode on lab load.                                                                                                                                                         | Not recorded.                                                                                                                                                  | 1                                                                             |
| 0208   | mortal-doctrine | e2e studio-animation first test times out waiting for the "Animation Lab" heading on lab load.                                                                                                                                                      | Not recorded.                                                                                                                                                  | 1                                                                             |
| 0209   | mortal-doctrine | e2e studio-skeleton canvas test times out (5000 ms predicate at `e2e/canvas.ts:72`) under full-suite load. Failed once in `orch verify` run 394, passed in runs 393 and 396, and passed 3/3 in isolation.                                           | No. It passes in isolation.                                                                                                                                    | 1                                                                             |
| 0212   | mortal-doctrine | Click-heavy Studio e2e specs time out at 30 s when the machine is loaded.                                                                                                                                                                           | No. Load only.                                                                                                                                                 | 1                                                                             |
| 0215   | mortal-doctrine | e2e `studio-audio.spec.ts:21`: the Audio Lab heading is not visible within 5 s.                                                                                                                                                                     | Not recorded.                                                                                                                                                  | 1                                                                             |
| 0227   | mortal-doctrine | Windows CI: `pnpm test:e2e` stalls machine-wide for about 75 s on slow runners; camera, arena, and effects specs time out.                                                                                                                          | No. It depends on the runner.                                                                                                                                  | 1                                                                             |
| 0229   | mortal-doctrine | `scripts/dev.test.ts` "leaves no process behind" times out when the full unit suite runs under load on Windows.                                                                                                                                     | No. Load only.                                                                                                                                                 | 1                                                                             |
| 0232   | mortal-doctrine | e2e `game.spec.ts:78` times out (colour poll at `e2e/canvas.ts:72`) under full-suite load. Failed in `orch verify` run 467, passed in run 468 on the same HEAD, and passed 15/15 with `--repeat-each=3`.                                            | No. 15 isolated runs showed no failure.                                                                                                                        | 1                                                                             |
| 0255   | mortal-doctrine | `scripts/dev.test.ts`: the exit-code test's 5 s timeout and the 10 s `afterEach` hook fail under extreme load on Windows.                                                                                                                           | No. Load only.                                                                                                                                                 | 1                                                                             |

None of the thirteen met the gate. mortal-doctrine's `factory.json` sets no
`verification.regression`, so its nine tickets were never asked for a red. orch has had the gate
only since ticket 0270, after its four were closed.

## Why option 1

- **Option 2 would not have produced a red for these cases.** Its runs happen in one worktree,
  under the verify lock, on a machine that is as idle as verification gets. 0209 passed 3/3 and
  0232 passed 15/15 in exactly that condition, and 0212, 0227, 0229, and 0255 are load-only or
  runner-only timeouts by their own titles. N idle runs at the base would record no failure, so
  the job would end where it does today: escalated. For 0065, one failure in six runs gives no N
  worth paying for. No row in the table records a failure rate that N runs would catch.
- **Where a red was possible, today's gate already fits.** 0070 and the lock half of 0093 have a
  deterministic cause, and the right evidence is the ordinary red-then-green test. A statistical
  path would let such a fix settle for weaker evidence than it can give.
- **Options 2 and 3 would not interrupt less** (positioning criterion 2, weighed against
  criterion 1). To stay inside the no-waiver rule, a person, never an agent, would have to route
  the job to the statistical path by a marker or type. That is the same one human decision per
  ticket as reclassifying, plus 2N runs of a suite that already takes minutes, plus a new status
  every gate and receipt must explain. Reclassification costs one command and is already recorded.
- **Honest labelling.** These tickets are test-reliability or environment work. `chore` says that;
  a bug ticket with a weaker kind of proof would read as more than it is.

Rejected alternative, kept for a later record: options 2 and 3 are additional, differently named
evidence, not waivers, provided `statistical` is a status of its own, never `passed`, and is
executed, Git-bound evidence (HEAD, tree, merge base, policy fingerprint, N, and the failure counts
at the base and at HEAD), accepted only for a job a person routed. Revisit with the user's recorded
sign-off when a real ticket records a failure that reproduces at a measurable rate in repeated
idle runs, or when reclassifications become a measured burden.

## What this evidence proves / does not prove

A reclassified ticket carries no regression evidence. Its job passed the repository's verification
policy at the verified commit, and nothing more: no test was shown to fail before the fix, so
nothing shows the defect is gone or that it cannot return. What is recorded is the human decision:
the ticket's history holds a `ticket.reclassified` event with the old and new type and who made
it.

## Not the flaky label

`verification.flaky` (`src/core/flake.ts`) is a hint for a person on a failed policy run that looks
like a flake. It never changes a run's status, its validity, or a gate, and it says nothing about a
fix. This decision adds no evidence kind, so nothing new shares its name; a flaky label on a run is
not a reason for an agent to reclassify, and not a substitute for the person's decision.

## Ceiling

A reclassified ticket stops counting as a bug wherever the type is read. If the ticket also had a
deterministic part (as 0093 did), split it: the deterministic part stays a bug ticket and meets
the gate.
