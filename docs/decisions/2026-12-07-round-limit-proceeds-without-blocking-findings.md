# At the round limit, a round with no blocking finding proceeds to approve

Ticket 0409.

`completeReview` in `src/core/workflow.ts` escalated to `needs-human` with
`max review rounds reached` whenever the last allowed round (`round >= maxRounds`) had a `changes`
verdict, even when that round's `consolidated.md` said `BLOCKING: 0`. A person was asked to decide
about findings nobody called blocking.

The rule:

- At `round >= maxRounds`, only a blocking count above zero stops the job. A round with a
  `changes` verdict and `BLOCKING: 0` moves to `approve`; its `stage.completed` event carries
  `proceededAtLimit: true` beside `changesRequestedBy` and `blocking: 0`, and no `job.blocked` is
  written.
- This narrows the rule live until now, from
  [2026-11-18-exempt-rework-raises-max-rounds](2026-11-18-exempt-rework-raises-max-rounds.md): at
  `round >= maxRounds` a rejected round (a `changes` verdict or `BLOCKING > 0`) escalated with
  `max review rounds reached`; exempt rework raised `maxRounds`, and `rejectedBefore` was gone.
  (It had replaced "`maxRounds` counts rejected rounds" of
  [2026-11-14-delivery-gate-binds-the-approval](2026-11-14-delivery-gate-binds-the-approval.md).)
  The narrowing is at the limit only (`atLimit` in `completeReview`, `src/core/workflow.ts`). Below the limit a `changes` verdict with `BLOCKING: 0` still returns the job
  to `build`, and a round with `BLOCKING > 0` still escalates at the limit, whatever the verdicts.
- The remaining findings go to the approver, not to a follow-up ticket orch files. The approve
  step of the plan (`planJob` in `src/ops/factory.ts`) adds one sentence when the current round's
  rows show a `changes` verdict and `blockingCount` of zero: the reviewers that asked for changes,
  the path `round-N/consolidated.md`, and that each remaining finding is listed under
  `Outstanding findings` in `decision.md`. The approver may recommend or file a follow-up and can
  still `ESCALATE`.
- The plan reads the stored rows, the timeline reads the event fact. So a job stopped at the limit
  with `BLOCKING: 0` before this change and resumed `--to approve` gets the same sentence, and a
  job stopped with `BLOCKING > 0` and resumed `--to approve` does not.

Not done: no severity parsing (`[MAJOR]` and `[MINOR]` lines are not counted; `BLOCKING:` stays the
only count), so a round with open MAJOR findings and `BLOCKING: 0` reaches the approver, who is
the remaining check. Jobs already stopped at `needs-human` for this reason are not moved.
`MAX_ROUNDS_REASON`, its choices, and its `review-budget` cause are unchanged.
