# Effort calibration: the scale stays, the default drops to 0.075, estimates are checked by `orch metrics`

Ticket 0358. Measured on 193 completed jobs since 2026-11-25 (`effort × 24` hours against the
job's `startedAt` to `completedAt`): the median estimate was 11 times the actual time, 89% of
tickets were estimated at twice the actual or more, and 3% took longer than estimated. Actual
time was about 1 to 2 hours at every scale value:

| effort (h) | n   | actual median | actual P70 |
| ---------- | --- | ------------- | ---------- |
| 1.2        | 5   | 0.5 h         | 0.5 h      |
| 1.8        | 7   | 0.4 h         | 0.8 h      |
| 2.4        | 19  | 1.2 h         | 1.3 h      |
| 3.6        | 10  | 1.6 h         | 1.7 h      |
| 6          | 23  | 1.7 h         | 1.8 h      |
| 12         | 27  | 1.3 h         | 2.3 h      |
| 24         | 77  | 1.1 h         | 1.6 h      |
| 48         | 21  | 1.5 h         | 1.8 h      |

**Cause.** A ticket filed without `--effort` was stored as `1` (24 hours): `createTicket`, the
flaky-test tickets orch files, and the dashboard's New ticket form. Agent and `/factory`
follow-up filings never pass `--effort`, which is the 77 jobs at 24 hours. The rubric in the
`log-todo` skill rested on a 41-ticket sample and placed an ordinary ticket at 2.4 hours.

**Decisions.**

1. **The scale is unchanged.** `EFFORTS` stays `0.05 … 5`: every stored value remains valid and
   no migration is needed. The measured P70s (0.5 to 2.3 hours) already fall on or near `0.05`,
   `0.075`, and `0.1`, so recalibration moves the rubric's typical-ticket rows down the existing
   scale; `0.25` and above remain for when the user says so.
2. **The default is `0.075`** (1.8 hours, `DEFAULT_EFFORT` in `src/core/tickets.ts`), about the
   P70 of actual time across the table. `createTicket` uses it, so the CLI, `POST /api/tickets`,
   and orch's flaky-test tickets share it; the dashboard form shows the same value. The
   `log-todo` rubric's "when unsure" row is the same value, and the factory skill tells a job to
   omit `--effort` unless the work is clearly bigger.
3. **Calibration is a report, not an argument.** `orch metrics` prints "Effort against actual"
   (`effort` in `--json`, [metrics.md](../metrics.md#effort-against-actual)): per effort value,
   the merged ticket jobs, the actual median and nearest-rank P70, and how many finished within
   the estimate. One sample per merged ticket job, as the measurement above was taken; a
   ticket's earlier jobs are not summed. The cutoff is `--since`, never built in.
4. **Open tickets are re-estimated by a person or the coordinator, not by code.** An open ticket
   with `classified: auto` and an effort of `0.5` or more was filed at the old default:
   re-estimate it with `orch ticket edit <id> --effort <v>` (a `ticket.reclassified` event keeps
   the old value). A ticket with `classified: user` keeps the user's estimate. No code rewrites a
   stored effort, and a job does not edit the shared queue from its branch.

**Consequences.** Effort breaks ties after priority, so a ticket filed without an effort now
sorts before most estimated ones of its priority. That is intended: it is the measured value.

**Not done, and when to revisit.** A finer value below `0.05` (for example `0.025`, 0.6 hours;
the smallest tickets' P70 is 0.5 hours) was left out to keep the scale stable. Add it if the
report keeps showing the `0.05` row finishing well inside its estimate. The report uses the
ticket's current effort, not the effort at the job's start (`ticket.reclassified` history);
switch if re-estimates after the work start to distort it.
