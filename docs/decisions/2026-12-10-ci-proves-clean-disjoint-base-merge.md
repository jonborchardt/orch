# Opt-in: CI on the integrated head replaces the repeated local run after a clean, disjoint, expected base merge

Ticket 0457. With several jobs of one repository in flight, every merge moves the base under the
others. Each of them merges the base in and, before this decision, ran the whole local policy
again on the merge commit before it could push, although GitHub CI must pass on that exact commit
before the merge anyway. In a repository whose authority is `ci` that local run repeats the fast
checks for a head whose only new content is another job's already verified merge.

**Decision.** Per repository, off by default: when the conditions below all hold for HEAD, the
delivery gate no longer asks for a local verification run at HEAD. The job goes on to push, the
PR, and CI on the integrated head. Nothing else changes, and when any condition fails, or the
setting is off, the local run is required exactly as before.

**What the gate no longer asks for.** `requireDeliverable` in `src/ops/gates.ts` (push,
`orch gh pr create`, completing `pr`, completing `ci` and `deliverableRefusal`) accepts
`verificationStatus(...).skip` in place of a run that is `valid` for HEAD. That is the whole gate
change. Completing `build`, `simplify`, and `approve` call the same `requireVerified` without that
allowance and still need a run valid for HEAD, also after a qualifying integration.

**The conditions**, one pure rule, `baseMergeSkip` in `src/core/verification.ts`, evaluated for the
current HEAD every time a gate asks; `baseMergeDecision` in `src/ops/verify.ts` reads its facts:

1. The repository's identity is in the user's `baseMergeCiRepos`
   (`orch factory config base-merge-ci enable|disable|status`). It lives in the user's config, like
   `mergeRepos`, never in the repository: the repository's `factory.json` is a verification policy,
   and changing it needs a person's acceptance.
2. The effective policy's `authority` is `ci`, and GitHub requires checks on the base branch
   (`requiredChecksFor` returns a non-empty list). GitHub is read last, only when every other
   condition holds, and an answer that cannot be read requires the run.
3. HEAD is the `resultHead` of the job's latest integration that is not `up-to-date`, that row is
   `merged`, and its `material` is empty (`latestCleanMerge`). A conflict, an interrupted attempt,
   an edit inside the merge commit, a later merge, or a merge `integrateBase` did not record fails
   this.
4. Every first-parent commit in `fromHead..baseSha` is a verified orch merge of this repository
   (`baseMoveKind` over local Git and `verifiedMergeCommits`, the rule of
   [2026-12-02-expected-base-moves-have-their-own-budget](2026-12-02-expected-base-moves-have-their-own-budget.md)).
   A commit orch did not merge, or a range Git cannot list, is `external` and needs the run.
5. The files the base brought in (`mergeBase..baseSha`) and the job's files
   (`mergeBase..fromHead`) are disjoint (`sharedFiles`, renames counted under both names). A list
   Git cannot produce is not disjoint.
6. The integration row's `verificationRunId` names a run of this job that was valid for
   `fromHead`: passed, head and tree equal to `fromHead`, and its policy fingerprint equal to the
   effective fingerprint now (`runInvalidReason`, unchanged). A base that changed `factory.json`
   changes the fingerprint and fails this, whether or not the job touched the file.

**Why head-pinned evidence still holds.**

- No run is reused for a different tree. `runInvalidReason` is unchanged, `valid` keeps its
  meaning, and the run for `fromHead` is never presented as a run for HEAD: the status says
  `valid: false` with `skip` naming the run, `fromHead`, HEAD, the integration, and the base tip.
- CI must still pass on the exact integrated head. Under `ci` authority `reconcileCi` refuses any
  verdict without required checks (`requiredChecksGate`), completes `ci` only for a verdict read
  for HEAD, and `mergeDecision` merges only that head
  ([2026-11-24-merge-requires-current-base](2026-11-24-merge-requires-current-base.md)). This
  decision carries no CI verdict anywhere; the direction is one way, CI on the integrated head
  replaces the local run, never the reverse.
- The merged tree is still compared with the verified one
  ([2026-11-29-merged-tree-is-compared](2026-11-29-merged-tree-is-compared.md)).
- Approval still binds: the delivered head follows the approved one by clean base merges only
  (`requireApproved`), which is what a qualifying integration is.

**The limits.**

- Disjoint files are not semantic independence. Another job's merge can break this job's code
  without touching its files (a renamed export, a changed contract). Nothing local catches that
  here any more; CI on the integrated head is what catches it, and a failure there takes the
  ordinary CI repair path.
- CI may run a different set of checks from the local policy. Under `ci` authority the local
  policy is the fast checks (typecheck, lint, format, build) and CI is the test gate; a check that
  exists only in the local policy is not run on the integrated head at all. A repository that
  relies on such a check should leave the setting off.
- No chaining. A second base move on top of a head that had no local run of its own finds no
  `verificationRunId` on its integration row and needs a run.
- A bug job's regression record is part of the run that was valid for `fromHead`; the skip covers
  it with the rest of that run.

**What turns it off.** `orch factory config base-merge-ci disable`; a policy whose authority is
`local`; required checks removed from the base branch, or unreadable; or any condition failing for
the head in question. `enable` is refused (exit 1, naming the fact) unless the policy at the
checkout's base branch tip has authority `ci` and GitHub requires checks there, but that check is
a courtesy: the rule rechecks everything at the gate, so a hand-edited key changes nothing on its
own.

**What a session sees.** `orch verify` in `pr` or `ci` on such a head starts no run and returns
`skipped` with the run that stands (in `build`, `simplify`, and `approve` it runs the checks, since
those gates need them). The `pr` plan lists no `orch verify` and says why; the `approve` plan
lists it unless a run is `valid`.

**Evidence.** `orch gh push` records one `verification.skipped` event per head it delivers this
way (integration id, run id, `fromHead`, `head`, `baseSha`). Nothing decides from it. `orch
metrics` counts those events beside "re-verification after a base move" (`skippedRuns`); the merge
receipt and the job page name the local run with its id and head and what CI said on the
integrated head, and the receipt lists that run's checks. Both show that line only while no passed
run is recorded at that head; a later one makes it false. No schema change.

**Rejected.** Reusing the run for the merged tree (it never ran there). Trusting the check made at
enable time instead of reading required checks at the gate (cheaper, but a removed protection
would go unnoticed until `reconcileCi`). Putting the switch in the repository's `factory.json` (a
job could then propose its own exemption).
