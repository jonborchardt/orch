# Refresh PR records a merge a person made on GitHub and closes the job's ticket

Ticket 0357. Amends the Refresh PR clause of `2026-11-15-humans-merge-from-the-dashboard.md`
("records only `prState` ... a merge is never inferred"). Everything else there stands.

**Decision.** A refresh re-reads the job's PR and records what GitHub says. It is one operation,
`refreshPr` in `src/ops/merge.ts`, behind the dashboard's Refresh PR and
`orch gh pr status <id> --record`; its rule is the pure `refreshDecision` in
`src/core/workflow.ts`. When GitHub reports the PR `MERGED`, the job is finished (`completed` or
`cancelled`), and the PR is the job's own (repository, base, head branch, not a fork), the merge
is recorded through `recordMerge`, the path `mergeJob` uses, and the ticket is settled there by
`settleTicketForMerge`. There is no second way to close a ticket. Anything else is observed as
before (`pr.observed`). The merge is marked `source: refresh-pr` on the job's `pr.merged` event and
on the ticket's `ticket.completed` or `ticket.job-merged` event; a merge `mergeJob` made carries no
such field.

- **A merge at another head than the verified one closes the ticket.** A person chose to merge and
  the commits are on the base either way. The record says so: `verified: false` with the merged
  and the verified head on `pr.merged` and `ticket.completed`. The waiver is one condition in
  `settleTicketForMerge` and applies only to a merge a refresh found; `orch job merge`, `orch do`,
  and `orch start` keep refusing to close a ticket on an unverified merge. Unticked checklist
  boxes, another unfinished job on the ticket, and a ticket already closed, dropped, or duplicate
  keep their existing rules.
- **A cancelled job's merged PR closes the ticket** under the same waiver, since a cancelled job
  has no completion verdict, unless another unfinished job holds the ticket. **A superseded job's
  merge is recorded and does not close it**: its replacement owns the ticket.
- **A job in `needs-human` stays a human decision.** The job is unfinished, and a ticket is never
  closed under a live job, so a refresh there writes `prState` only. Accept delivery finishes the
  job, and Refresh PR on the then completed job records the merge and closes the ticket: two
  clicks, no `orch ticket done`. Accept delivery itself is unchanged.
- **"Already merged" means recorded evidence.** `cannotRefreshPr` refuses once the job has a
  successful `pr.merged` event, not on `prState: merged` alone. A finished job left with
  `prState: merged` and no evidence (by the old Refresh PR, by Accept delivery, or by a merge
  during `ci`) is refreshable and gets the full record; after that a refresh is refused and writes
  nothing.
- **The CLI is `orch gh pr status <id> --record [--session <name>] [--force]`**, the existing
  command that re-reads a PR. It runs under a short lease of its own, as `orch job merge` does, so
  nobody claims and releases a job by hand; with `--token` it is a usage error. The command's
  existing `--token` form on a completed job runs the same recording step under that token, so no
  path writes `prState: merged` on a finished job without evidence. `orch job merge` was not
  chosen: it merges an open PR where the repository is opted in.

**Why.** In a repository without the merge opt-in every job ends with an open PR that a person
merges on GitHub. orch never learned of it: the ticket stayed `in-progress`, every ticket that
depended on it stayed blocked, and a person ran `orch ticket done` per ticket by hand.

**What it does not do.** It never calls `gh pr merge` or `gh pr ready` (the operation has no merge
step at all), so it needs no merge opt-in and does not weaken it. Nothing polls GitHub: it runs on
a click or a command. No box is ticked for anyone.

**The cost.** "By a person" is inferred: orch did not make the merge in this call, and `gh` is not
asked who merged. A merge orch made in a call that died before recording, found later by a
refresh, is labelled as found on GitHub; its evidence still says `verified: true`. A verified
merge found by a refresh removes the job's clean worktree, as Merge does. Finished jobs with
`prState: merged` and no evidence show the board's PR chip as a button again; one click heals
them. While GitHub names no merge commit, nothing is recorded and the refresh is repeated.
