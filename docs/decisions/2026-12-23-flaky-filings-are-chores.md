# Flaky-test filings are chores; two named escalation causes

Ticket 0594.

**What.** The ticket orch files for a recurring unreliable test (`Unreliable test: <file> >
<name>`, `fileFlakyTickets` in `src/ops/flaky-tickets.ts`) is a `chore`, no longer a `bug`
(amending 2026-12-03-orch-files-recurring-flaky-tests). Two cause codes join `CAUSE_CLASSES` in
`src/core/intervention.ts`, both class `recoverable`, each with a `question` template in
`src/core/corrective-tickets.ts`:

- `regression-not-deterministic`: the bug-fix regression gate cannot be met because the failure is
  not deterministic (flaky, load-dependent); a person retypes the ticket.
- `already-delivered`: another ticket already merged the ticket's work.

The factory skill and the builder agents name them where those stops happen, so `job.blocked`
carries them and attribution stops reporting them as `unknown`. The job page's Events row of a
`job.blocked` event shows `cause <code>` when one was recorded.

**Why a chore.** The regression gate (`regressionRefusal` in `src/ops/verify.ts`) asks a `bug`
ticket's job for a test red at the merge base and green at HEAD. A load-dependent timeout cannot
give that, and no agent may retype a ticket (decision 2026-12-01 stays), so every such filing
stopped at build for a person to run `orch ticket edit <id> --type chore`. Filing it as a chore
removes that stop. Cost: a flaky test that does have a deterministic cause loses the red-then-green
proof, and `inferCauses` (which reads only `bug` tickets) no longer proposes causes for it.

**Why `recoverable`.** Both stops are ones orch could avoid without a person (a ticket type chosen
at filing, a delivered ticket recognised before a job runs), so a recurrence should file a
corrective question after three jobs in a week. Rejected: `inherently-human` for
`regression-not-deterministic` (it would never file, hiding the pattern this ticket is about) and
`unnecessary` for `already-delivered` (no code has that class yet; the rule for it stays open).

**Limits.** A cause is recorded only when a session passes `--cause`; no cause is inferred from
reason text (decision 2026-12-06-intervention-causes), old events are not re-attributed, and open
`bug` filings are not retyped.
