# orch does not support GitHub's merge queue

Ticket 0277. Refers to `2026-11-20-orch-job-merge.md` ("no queue, no lock, no daemon"),
`2026-11-25-readiness-grade-is-advice.md`, and `2026-11-29-merged-tree-is-compared.md`; none of
them is changed.

**Decision.** No support. orch does not merge through GitHub's merge queue, and its advice no
longer tells anyone to enable one. The supported way to close the window between the compare read
and `gh pr merge` is GitHub's "require branches to be up to date before merging" rule. Detection
is unchanged: `branchRuleFacts` in `src/integrations/github.ts` still counts a `merge_queue`
ruleset rule as `upToDate`, and `mergedTreeVerdict` in `src/core/workflow.ts` still answers
`prevented` for it, because a queue that is already there does prevent the race. No
implementation ticket is filed.

**Availability (read 2026-12-03).** The merge queue is not available for either repository.

- Source: GitHub Docs, "Managing a merge queue",
  <https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue>,
  read 2026-12-03. Its "Who can use this feature?" box says: "Pull request merge queues are
  available in any public repository owned by an organization, or in private repositories owned by
  organizations using GitHub Enterprise Cloud."
- `jonborchardt/orch`: **not available**, because the owner is a user account, not an
  organization. Commands run 2026-12-03:
  - `gh api repos/jonborchardt/orch --jq '{owner: .owner.type, private: .private, visibility: .visibility}'`
    gave `{"owner":"User","private":false,"visibility":"public"}`
  - `gh api repos/jonborchardt/orch/rules/branches/main` gave `[]`
  - `gh api repos/jonborchardt/orch/rulesets` gave `[]`
  - `gh api repos/jonborchardt/orch/branches/main/protection` failed with
    `gh: Branch not protected (HTTP 404)`
- `jonborchardt/mortal-doctrine`: **not available**, for the same reason. Commands run
  2026-12-03:
  - `gh api repos/jonborchardt/mortal-doctrine --jq '{owner: .owner.type, private: .private, visibility: .visibility}'`
    gave `{"owner":"User","private":false,"visibility":"public"}`
  - `gh api repos/jonborchardt/mortal-doctrine/rules/branches/main` gave `[]`
  - `gh api repos/jonborchardt/mortal-doctrine/rulesets` gave `[]`
  - `gh api repos/jonborchardt/mortal-doctrine/branches/main/protection --jq '{strict: .required_status_checks.strict, contexts: .required_status_checks.contexts}'`
    gave `{"contexts":["verify (ubuntu-latest)","verify (windows-latest)"],"strict":true}`

So neither repository has a merge queue rule, neither can have one while a user account owns it,
and `mortal-doctrine` already has the strict up-to-date rule. `orch`'s `main` has no branch
protection or ruleset at all on this date, so its merges record `detected`, not `prevented`;
turning the strict rule on there is a settings change for its owner, not part of this decision.

**What support would change.** Three things, none of them small:

- `mergePr` in `src/integrations/github.ts` runs `gh pr merge --merge --match-head-commit <head>`.
  On a branch with a queue that command enqueues the PR instead of merging it, and the queue, not
  the caller, chooses the merge method.
- `mergeJob` in `src/ops/merge.ts` reads the PR again straight after the command and records only
  `MERGED` with a merge commit. Behind a queue that second read says `OPEN` for as long as the
  queue builds and tests the merge group, so today the call ends in
  `gh pr merge reported success, but GitHub still reports <url> OPEN; run the command again`.
  Support means turning that read into a wait, plus handling a PR the queue removes. That is the
  polling `2026-11-20-orch-job-merge.md` and CLAUDE.md rule out ("No merge queue, lock, or
  polling"), and it would be a fifth bounded wait in the controller.
- CI has to run on the `merge_group` event as well (same GitHub page: "You must use the
  `merge_group` event to trigger your GitHub Actions workflow when a pull request is added to a
  merge queue"), in every repository orch works. orch's own `.github/workflows` trigger only on
  `push` and `pull_request`. The commit that lands is then one the queue built, so the
  merged-tree comparison in `mergeJob` would need to be checked against it.

**Why.** The queue is unavailable where orch runs, so support could not be exercised against a
real repository, only against the `gh` shim. And it buys nothing the strict rule does not already
give here. Both make GitHub refuse to land a head that was not checked against the current base,
and orch reports either as `prevented`. What a queue adds is throughput: it tests several PRs
stacked on each other so that none has to be brought up to date and re-checked after the one
before it lands. orch's controller works one ticket at a time, two with the CI overlap, and it
already integrates a moved base and re-verifies (`integrateBase`, the `base-moved` step of
`mergeJob`), so that cost is one extra CI run now and then, not a pile-up. Against that, support
costs a new wait, a new failure mode, and a CI change in every target repository.

**The wording was imprecise.** The readiness advice said "Require branches to be up to date
before merging, or enable a merge queue, on the base branch", and the `orch init --check` help
and README repeated the alternative. That sent people to a feature orch's merge cannot complete
and that these repositories cannot turn on. `ADVICE.upToDate` in `src/core/readiness.ts`, the
`--check` help in `src/cli/init.ts`, and the two README paragraphs now recommend only the
up-to-date rule; the README still says an existing queue rule counts as up to date.

**Revisit when** a repository orch works moves to an organization and its merges start to queue
up behind one another's base updates. The work is the three changes above.

**Limits.** What `gh pr merge` does on a queued branch is taken from GitHub's documentation and
from reading `mergeJob`; it was not run, since no repository here can enable a queue.
