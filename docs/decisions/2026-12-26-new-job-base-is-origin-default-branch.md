# A new job's base is origin's default branch, not the checked-out branch

Ticket 0726.

**Decision.** A job created without an explicit base gets the default branch of `origin`. The one
rule is `defaultBase` in `src/ops/repo.ts`, read through `jobRepository(path).base` and
`newJobBase(path)`, so every creator that passes no base agrees (`orch start`, `orch do`,
`orch factory dispatch`, `orch factory start`, `orch job create`), and so do the two readers of
"the base a job for this repository gets" (`adoptTicket`, `baseMergeCiOptIn`). In order:

1. The explicit base (`--base`, `DispatchInput.base`, a re-land's recorded base), unchanged.
2. Else the branch `origin`'s `HEAD` names, asked from origin (`git ls-remote --symref origin
HEAD`, bounded and prompt-free like `remoteHead`; `originDefaultBranch` in `src/git/repo.ts`).
3. Else, when origin did not answer or names no branch, the local `refs/remotes/origin/HEAD`.
4. Else the primary checkout's current branch, as before.

Origin is not asked at all when it was never fetched (no `refs/remotes/origin/*`, which covers no
`origin`): the guard `requireBaseOnOrigin` uses. `jobRepository` resolves the base lazily, so a
caller that wants only the identity (`repositoryAt`, `repoCheckout`, `requireIdentityAt`,
`identityAt`) never causes the query.

**Readiness follows the base.** This extends decision
[2026-12-21-behind-origin-checkout-is-ready](2026-12-21-behind-origin-checkout-is-ready.md). When
`checkReadiness` in `src/ops/init.ts` is given a `branch` that is not the branch checked out (a
detached HEAD counts as "not"), it does not consult the working-tree `factory.json` at all: no
`missing`, `invalid`, `ignored`, `uncommitted`, or `unpushed` from it. It judges only the policy
committed at `baseRef(root, branch)`: `no-base-branch`, `invalid`, `unconfigured` (no file or no
commands there), `missing-tools`, else `ready` with that policy's `checks`. The ready `detail`
adds "`<checked-out>` is checked out; jobs start from `<ref>`", and `next` stays null. With no
`branch`, or the checked-out one, nothing changes, including the behind-only rule. Dispatch
passes the job's base, so a side-branch checkout whose `factory.json` is absent, edited, or
different no longer refuses a job that never reads it.

**Shown before the first job.** A controller logs `base: new jobs get <branch>, ...` once per
repository, before it dispatches there, saying where the base came from and which branch is
checked out when the two differ. `orch status` prints the same as a `base` line for a controller
of one repository, from `ControllerStatus.base` (also in `--json`). The field is null for a
whole-queue controller and whenever no reader is passed in `StatusReads.base`: only `orch status`
passes one, so `GET /api/runner` never asks origin.

**Why.** A job's base was the branch the checkout happened to be on. A checkout left on a
short-lived branch made every job the controller created target it: on 2026-12-24 a job blocked
at pr on a local-only base and 20 pull requests merged into a side branch, and on 2026-12-26
three jobs took `chore/*` bases that were merged and deleted, closing a draft PR with its base.
No orch command changes a job's base, so each was cancelled and redone. A job's worktree starts
at `origin/<base>` and reads its policy at the merge base; nothing it uses comes from the
checkout's branch.

**Rejected: refuse dispatch off the default branch**, naming the branch to switch to. It stops
the controller and needs a person for a state the job never reads, the false alarm decision
2026-12-21 removed for a checkout that is only behind. Also rejected: applying the rule only in
`dispatchJob`. The manual path and `orch ticket adopt` would then disagree with the controller
about one repository's base.

**Limits.**

- Wider than the controller: an interactive `orch factory start` or `orch job create` from a
  side branch now targets the default branch unless `--base` is given.
- A repository that deliberately merges into a non-default branch has no setting for it
  (`orch start` takes no `--base`); it makes that branch origin's default.
- A default branch with no `factory.json` yet refuses dispatch as `unconfigured`, also when the
  checked-out branch commits one: no trusted policy exists until it is merged there.
- A person on a side branch with a new or edited `factory.json` is no longer told at dispatch
  that it is unpushed; jobs run under the base's policy. `orch doctor`, `orch init --check`, and
  the dashboard's Repos tab still judge the checkout and can disagree with dispatch.
- One more bounded `ls-remote` per dispatch and per repository controller in `orch status`; an
  origin that hangs costs up to the timeout, then the fallbacks apply. An existing job's base is
  never changed.
