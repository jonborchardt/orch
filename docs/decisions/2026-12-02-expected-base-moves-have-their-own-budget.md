# Expected base moves have their own budget

Ticket 0287. A step of
[2026-12-02-ci-overlap-first-concurrent-mode](2026-12-02-ci-overlap-first-concurrent-mode.md),
as designed in [ci-overlap.md](../ci-overlap.md#base-movement).

**Decision.** `mergeDecision` counts a job's reopens for a moved base in two kinds, and checks
only the bound of the current move's kind:

- **expected**: every commit on the base's first-parent chain since `ciHead` is the
  `mergeCommit` of a `pr.merged` event with `ok` and `verified` true, on a job of the same
  repository. Bound: `MAX_EXPECTED_BASE_REOPENS` = 6.
- **external**: anything else, including an unread or truncated compare. Bound:
  `MAX_BASE_REOPENS` = 2, as before.

`job.reopened` carries `kind`; an event without it counts as external. The `base-moving` reason
names the kind whose budget ran out. The reopened job still integrates the base and passes CI on
its new head before it merges.

**Why six.** With CI overlap, a few jobs can each merge once while this one is verified again, and
each such merge reopens it. Six covers a handful of concurrent merges with room to spare; it stays
finite, so a loop of merges that keeps beating this job to the base still reaches a person.

**Why the first-parent chain.** `gh pr merge --merge` brings the merged PR's own commits into the
base as second parents, and no `pr.merged` event names them. Reading every commit the base gained
would make every orch merge external. A looser reading (any orch merge among the commits) would
hide a person's push. A commit that enters only as a second parent was reviewed and checked in its
own PR. A squash, a rebase, or a direct push on the chain is external.

**Fails closed.** The kind comes from GitHub's compare of `ciHead...base` (never the local clone),
read only when the base moved. No answer, a list shorter than `ahead_by` (GitHub caps it at 250),
or no single tip is external.

**Known race.** The base can move between the compare and `integrateBase`'s fetch, so the kind
describes the move GitHub reported, not exactly the commit merged in. Both bounds are finite, so
this cannot loop forever.
