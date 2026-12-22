# A checkout that is only behind origin is ready

Ticket 0533.

**Decision.** `checkReadiness` in `src/ops/init.ts` calls a checkout `ready` when its
`factory.json` differs from the one at `origin/<branch>` only because local `<branch>` is behind:
`git rev-list --left-right --count <branch>...origin/<branch>` answers 0 ahead and more than 0
behind, and the local file already passed the `missing`, `invalid`, `ignored`, and `uncommitted`
checks. From that point the function judges the policy at `origin/<branch>`, not the local file:
`checks`, `unconfigured`, and `missing-tools` are that policy's. The ready `detail` adds "Local
`<branch>` is N commit(s) behind `origin/<branch>`; jobs start from `origin/<branch>`", and `next`
is `git pull --ff-only`, marked optional. `orch doctor` prints that detail, and the dashboard's
Repos tab shows the caption under a ready chip whenever `next` is set.

It is still `unpushed` when local `<branch>` is ahead (`git push origin <branch>`), has diverged
(rebase or merge), or Git gave no counts or equal ones (another branch is checked out:
`git switch <branch>`). `syncHint` in `src/core/readiness.ts` no longer has a pull arm.

Orch never pulls, fetches into, resets, or otherwise writes to the person's checkout; readiness
only reads.

**Why.** A job's worktree starts at `origin/<base>` (`baseRef`), its policy is read at the merge
base with that ref, and the session fetches and integrates the base in the worktree
(`integrateBase`). Nothing a job uses comes from the stale local file, so refusing was a false
alarm: on 2026-12-21 a checkout 76 commits behind made `orch start` refuse 24 tickets in a row and
exit. Ahead and diverged still refuse because there the person has a policy the job would not
read, and saying ready would hide that.

**Limits.** `origin/<branch>` is as last fetched; readiness does not fetch. A checkout that is
behind with the same policy as origin was already ready and its detail does not mention being
behind: the counts are read only when the two policies differ. No new status or field: a ready
result with a non-null `next` is the whole signal.
