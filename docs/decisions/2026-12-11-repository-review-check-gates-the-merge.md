# A repository's review check that asks for a person is merged only by a human

**Decision.** `mergeDecision` (`core/workflow.ts`) blocks with `human-review-required` when the
answer recorded for the verified head by the repository's `humanReview` command says a person is
required and the merge is not a human's dashboard click
(`MergeFacts.humanReview?.required && !byHuman`). It is checked directly after `workflow-changed`
and before `not-authorized`, so the user's `mergeRepos` opt-in does not lift it and the
dashboard's Merge does; every earlier gate (head match, acceptance items, CI evidence) still
applies to that click. The controller reports the ticket as `needs-human` with the reason and
goes on to the next one, as for `workflow-changed`
([2026-11-22-workflow-changes-need-a-human-merge](2026-11-22-workflow-changes-need-a-human-merge.md),
[2026-11-23-queue-passes-over-person-merge-blocks](2026-11-23-queue-passes-over-person-merge-blocks.md)).
The stop is attributed to the existing cause `merge-authorization`; there is no new cause.

**The fact is read, never computed at merge time.** `look()` in `ops/merge.ts` (`humanReviewFor`)
reads job rows and events only; the command is never run there, and there is no new wait, poll,
or queue.

- The policy in force is the one the job's verification was judged by: `job.policy` when a person
  accepted one, else `factory.json` at the `policyHead` of the job's latest verification run.
- The command counts as declared when that policy has `humanReview`, or when the job has any
  `verification.human-review` event carrying that run's policy fingerprint. The second condition
  is there because a failed `git show` reads as an empty policy, and that must not open the gate.
- Not declared: the fact is null and nothing changes for the repository.
- Declared: the newest `verification.human-review` event for `ciHead` under that fingerprint is
  the answer. An answer recorded for another head or another policy never counts.
- Declared with no such event: `required`, with the reason
  `the review check has not run for this head`. Missing evidence fails closed. This includes a
  head delivered without a run under `base-merge-ci`
  ([2026-12-10-ci-proves-clean-disjoint-base-merge](2026-12-10-ci-proves-clean-disjoint-base-merge.md)),
  and a run recorded before orch ran the command: a person merges those.

**Why this does not contradict decision 42.** Decision 42 keeps sensitive paths labelled, not
blocked, and rejected a generalized policy language inside `orch`. Both stand. `core/sensitive.ts`
still only labels, and `orch` gained no rule language: which changes need a person is decided by
the repository's own script, in whatever language it likes, reviewed and versioned like the rest
of the repository's policy. `orch` runs it as it runs a check and reads one thing, its exit code
(plus the first lines of stdout to show the person). The integrity rules around it (a change
cannot answer for itself, a policy change needs a person's acceptance) are the ones checks
already have.

**Why this does not contradict the "more LLM-judged reviewers" non-goal**
([2026-11-24-positioning-and-non-goals](2026-11-24-positioning-and-non-goals.md)). That non-goal
refuses another opinion as evidence that work is right. This answer is never such evidence: it
can only add a person. A repository may start a model in its script, but a wrong "unsafe" costs
one click on the dashboard, and a wrong "safe" leaves the merge exactly as guarded as it is
today, by every gate that existed before. Nothing is proven by the answer, so nothing rests on
it. `orch` itself starts no agent for it.

**A GitHub approval does not lift the gate in this version.** Only the dashboard's Merge does.
Reading a review from GitHub would need a rule for who counts as a person and for approvals
given to an older head; that is left out until someone needs it. No flag, option, or config
skips the gate.

**Limit.** The gate is only as good as the repository's command. A script that exits 0 for a
change it should have caught lets `orch` merge as before; a repository without the key is not
gated at all.

**Left out.** Adding the key to this repository's own `factory.json`. Showing the answer and the
block (ticket 0472) has since shipped: see
[Human-review command](../workflow.md#human-review-command).
