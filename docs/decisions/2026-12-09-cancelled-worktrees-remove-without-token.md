# A cancelled job's worktree can be removed without its token

**Decision.** `cannotRemoveWorktree` in `src/ops/actions.ts`, the one rule behind the dashboard's Remove worktree
and `orch worktree remove` without a token, allows a finished job that records a worktree when the job is
`cancelled`, whatever its PR state, or when its PR is `merged` (as since
[2026-11-19-merged-pr-completes-ci](2026-11-19-merged-pr-completes-ci.md)). A `completed` job whose PR is not
merged (`draft`, `ready`, `closed`, or none) is still refused with "the PR is <state>, not merged". The other
guards are unchanged: a running job is refused, `dropWorktree` refuses uncommitted changes, the branch and its
commits are kept, and a live lease held by another session is exit 4.

**Why.** A job cancelled before it recorded a PR was refused ("the PR is not recorded, not merged"), and nothing
else removes a worktree after a cancel, so it stayed registered and on disk forever. On 2026-12-09 three of four
stale worktrees across two repositories belonged to such jobs and were removed with plain `git worktree remove`,
bypassing orch (ticket 0446). Nothing in orch acts on a cancelled job's worktree: `cannotMerge` requires stage
`completed`, `fixConflictsRoute` returns null for a finished job that is not `completed`, Refresh PR falls back to
the repository path when the worktree is gone, and a later job on the ticket starts from a predecessor's branch
(`startPoint`), never its worktree. Committed work stays reachable through the kept branch.

**Limits.** Not every finished job. A `completed` job with an open PR still uses its worktree: when the base has
moved, `mergeJob` integrates it there (`integrateBase`) before reopening the job, and `baseConflicts` reads it for
Fix merge conflicts. A `completed` job with a `closed` PR is also left out: the PR can be reopened on GitHub, and
no reported worktree needed it. Nothing is removed automatically on cancel and nothing sweeps stale worktrees; the
removal stays one explicit command or click.
