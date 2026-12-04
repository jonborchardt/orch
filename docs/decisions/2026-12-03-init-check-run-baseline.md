# `orch init --check --run` runs the trusted policy once as a baseline

Ticket 0292. Extends `046-orch-init-writes-a-policy-it-never-makes-one.md`, which says `orch init`
never runs a check; that stays true for writing and for plain `--check`. `--check --run` is the
one opt-in exception.

**Decision.** `--run` (valid only with `--check`, else a usage error) runs the trusted policy, the
`factory.json` at `baseRef` read with `policyAt`, and only when the repository is otherwise
`ready`; a not-ready repository is reported as before and nothing runs, because a baseline for a
policy no job would trust says nothing. Each check goes through `runCheck` in `src/ops/verify.ts`
(the per-check runner `orch verify` uses, so `spawnCommand`, the check's `cwd` and `timeoutMs`),
in policy order, in a detached temporary worktree at the base commit under `runtimePaths().tmp`,
removed and pruned in `finally` on pass or fail. Logs go under `runtimePaths().logs`. A failing
required check makes the status `baseline-failed` (exit 1) naming the check and its log; a failing
optional check is reported only.

**What it is not.** It takes no verify lock (one-shot, opt-in, human-run; an overlap with a job's
`orch verify` is accepted), writes nothing to the database, never makes a policy trusted, and never
counts as verification evidence for any job. The repository's working tree, index, refs, and
branches are untouched; `git worktree add` writes admin metadata under `.git/worktrees`, which the
removal clears (a crash leaves a stale entry the next prune clears).

**Assurance limits.** Every `--check` also prints three facts. `regression`: `on` when the trusted
policy has a `verification.regression` command. `assurance`: from `mergeAssurance` in
`src/core/workflow.ts`, the one rule `mergedTreeVerdict` (the merge receipt) also uses, fed the
existing `branchRuleFacts` read; `prevented` only when GitHub says the base requires up-to-date
branches. `ci-only`: derived from the trusted policy's `authority`: under `ci` the full test suite
runs only in CI, under `local` nothing does. Listing GitHub's required status contexts not
matched by policy ids was rejected: the names are unrelated and it needs a new GitHub read.
