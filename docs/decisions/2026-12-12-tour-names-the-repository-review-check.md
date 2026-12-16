# The Tour names the repository's review check

Ticket 0475.

A repository's `humanReview` command in `factory.json` can hold a change for a person's Merge on
the dashboard (decision
[2026-12-11-repository-review-check-gates-the-merge](2026-12-11-repository-review-check-gates-the-merge.md)).
The Tour said orch merges eligible changes unattended without naming that exception. Three slides
now name it, each with one changed claim; no slide's id, title, primary question, or order
changes, and the registry in [docs/tour.md](../tour.md) is unchanged.

1. **`guarantees-end`**, "Before merge": a third item says that where the repository sets a review
   check, orch reads its answer for the verified commit, and when it asks for a person (or no
   answer is recorded) orch merges the change only through Merge on the dashboard.
2. **`alternatives`**, the design-choice line: the exception to "merge eligible changes
   unattended" is said once, here. The AO and Gas City rows ("so the merge can run without a
   person", "orch merges itself") stay: they are true by default and restate
   `docs/landscape.md`, which changes only under its own refresh rule.
3. **`more-than-a-prompt`**, the People panel: people also merge a change the repository's review
   check holds for a person. The three rules stay three.

**Checked and left.** `how-it-works` (its "Human decision" box and "Verified merge" still hold,
and it must fit 1280x720), `what-it-records` ("a receipt on the pull request" is true of the example pull
request's older receipt and the collapsed one), `using-orch`, `what-you-can-do`, `what-orch-is`,
`landscape`, `beyond-coding`, `already-operating`, `delivery-data`, and `what-changes`.

**Not on `what-you-can-do` or `using-orch`.** `what-you-can-do` lists commands and skills, one
sentence each, and says nothing of merging outside `orch ui`; a `factory.json` key is neither.
`using-orch` walks one ticket's delivery, where the review check is a repository's setup, not a
step.
