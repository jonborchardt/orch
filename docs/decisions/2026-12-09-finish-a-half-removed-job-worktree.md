# orch finishes deleting its own job worktree directory once Git has removed its `.git`

**Decision.** `removeWorktree` in `src/git/worktree.ts` runs `git -c core.longpaths=true worktree remove`, for
that one command only. `dropWorktree` in `src/ops/worktree.ts` (behind the cleanup after a verified merge,
`orch worktree remove`, and the dashboard's Remove worktree) deletes a directory itself, with `rmSync`, in exactly
one state: the job's recorded worktree path is orch's own `jobWorktreeDir(id, repo)` (compared with
`canonicalPath`), the directory exists, and it has no `.git` entry directly inside it. It does so in the call whose
`git worktree remove` failed and left that state, and in a later call that finds it; then it prunes the worktree
registrations and records `worktree.removed` as for any removal. Everything else is as before: a path outside
`jobWorktreeDir` (an adopted worktree), a directory that still has a `.git` (a live worktree, another repository),
and a dirty worktree are refused or keep Git's error, and nothing is removed with `--force`.

**Why.** On Windows a deep `node_modules` path exceeds MAX_PATH. Git deleted the worktree's `.git`, dropped the
registration, then failed with "Filename too long"; orch recorded `worktree.kept`, and from then on every removal
refused the directory as "not a worktree", so no orch command could clean it up (91 `worktree.kept` against 262
`worktree.removed`; 76 leftover directories deleted by hand on 2026-12-09, ticket 0445). A directory without a
`.git` is not a working tree: Git can report no uncommitted work in it, and orch reaches that state only through
its own `git worktree remove` without `--force`, after its clean check and Git's own passed. The branch and its
commits stay in the repository.

**Accepted.** A person who deletes `.git` by hand inside a job worktree loses the untracked files there on the
next removal. The directory is orch's runtime data, never a user's checkout or a project repository. A file lock
that makes the deletion fail propagates; the worktree is kept and a later removal finishes it.

**Rejected.** Only the long-path flag: directories already left behind, or left by any other partial failure, stay
unremovable. `git worktree remove --force`: it would delete uncommitted work. Setting `core.longpaths` in the
user's or the repository's Git config: orch does not change configuration it does not own. A sweep of leftover
directories of jobs whose worktree is no longer recorded: a separate cleanup, not part of removing one job's
worktree.
