# GitHub CI in two tiers: a fast run before review, the full suite before merge

**Decision.** Under `verification.authority: "ci"` a repository may declare
`verification.preReviewChecks`, a non-empty list of unique GitHub check names (rejected under
`local`). `canonicalPolicy` includes it only when set, so every existing fingerprint is unchanged,
and `diffPolicy` reports a change to it, so adding, removing, or editing the list needs a human's
accept-policy.

- **The pre-review ci pass** (`isPreReview`: a full job, no approval holding for HEAD) evaluates
  the head against `preReviewChecks` instead of the base branch's required checks. Every other ci
  pass (after approval, and a fast job's) evaluates against GitHub's required checks as before;
  `requiredChecksGate` still reads them in every pass.
- **The draft flag is the approval signal.** orch creates every PR as a draft. In an approved pass
  (`deliveryGate(...).approved`, which includes every fast job) of such a repository,
  `orch gh pr create` marks a draft ready through `markPrReady` and `recordPrReady`, and completing `pr` is
  refused while `prState` is not `ready`; running `orch gh pr create` again retries the write. The
  repository gates its full-suite workflow on `push` to `main` and on non-draft PRs
  (`ready_for_review` as a trigger), so it starts once the job is approved; the fast workflow runs
  on every PR event.
- **Counting starts at the latest `pr` completion.** In the final pass (not pre-review) of such a
  repository, the head's grace polls, accepted re-runs, re-triggers, and base-failing parking count
  only the job's events after its latest `stage.completed` for `pr`: the fast tier's observations
  of the same head neither spend the full suite's grace window nor its re-run budget. That event
  is the approved pass's completion whether the PR was a draft or already ready, so no `pr.ready`
  marker is needed.
- **A skipped required check is absent in the final pass.** Right after the PR turns ready the
  head still carries the draft run's `skipped` full-suite jobs. In the final pass of such a
  repository those runs are dropped before `evaluateChecks`, so the name waits within the grace
  window as a missing check does, and the later real run alone decides. (Counting them as pending
  would not work: the worst run per name wins, so the skipped run would outrank the success
  forever.) The pre-review pass and repositories without the key treat skipped checks as before.

**Two-step rollout for orch's own repository.** This change (ticket 0523) adds the mechanism and
`.github/workflows/fast.yml` (check `fast`: typecheck, lint, format, build, and `vitest run
--changed` against the PR's base, on Linux), and leaves orch's own `factory.json` and `ci.yml`
as they were: the full suite still runs on every PR, drafts included, and the pre-review pass
still waits for it. Ticket 0527 switches it on once this merges and the installed orch is
rebuilt, adding `"preReviewChecks": ["fast"]` to `factory.json` and the draft gating to `ci.yml`
together. Done: ticket 0527 added both, so orch's own repository now names `fast` in
`preReviewChecks` and `ci.yml` runs `check` and `windows (n/6)` only on non-draft PRs and on push
to `main`. One step was not possible: the installed orch that gated ticket 0523 parsed
`factory.json` strictly and refused the unknown key, and shipping the draft gating without the
key would have left every pre-review pass seeing only skipped required checks.

**Why.** Under `ci` every job waited for the full suite (about 13 minutes, Linux plus six Windows
shards) before review, and again after every rework round: 2.4 CI runs per job, a median of 18.9
minutes of CI per job. The fast tier turns a rework round around in minutes on GitHub's runners,
and the full suite still gates the merge: the ruleset's required checks are unchanged, and
`mergeDecision` still needs a recorded passing verdict. A label or a `workflow_dispatch` from orch
would leave the draft semantics untouched, but each is a new `gh` mutation; `gh pr ready` already
exists.

**Costs.**

- The full suite is skipped before review: reviewers judge a commit only the fast tier tested.
- The fast tier covers Linux only, and `--changed` follows imports only; a Windows-only failure
  surfaces in the final ci and costs a rework round after approval.
- `main` does not run the fast workflow, so `baseVerdict` never matches a `fast` failure: a `fast`
  failure caused by a broken `main` reads as `clear` and spends a CI repair.
- After a rework past approval the PR is no longer a draft (orch never converts it back), so the
  full suite runs again on every push before re-approval; orch waits only on `fast`, but the
  runners are spent. This departs from "the full suite only once the job is approved" for that
  case.

**Left out.** Converting a PR back to draft, labels, `workflow_dispatch`, merge queues, local
authority, `mergeDecision`, `baseMergeSkip`, the regression gate, and the dashboard's CI view.
