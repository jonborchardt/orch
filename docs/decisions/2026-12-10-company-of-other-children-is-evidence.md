# The repositories of other live Claude children are recorded as evidence, read by metrics and the one verify rerun

Ticket 0454. Decision
[2026-12-10-same-repository-parallel-is-a-goal](2026-12-10-same-repository-parallel-is-a-goal.md)
judges tickets of one repository in parallel against the same number of children spread over
separate repositories. That needs to know, for a verification run and for a Claude child, whether
it ran alone, beside a child of another repository, or beside one of the same repository. Nothing
recorded that.

**Decision.** `otherChildRepos` lists the `repo` of the job of each controller child alive in any
runner slot, other than a child of the job itself; `null` stands for a child whose job row could
not be read. One helper (`otherChildRepos` in `src/ops/load.ts`) writes it in two places:
`verification.completed` gains `load.start.otherChildRepos` and `load.end.otherChildRepos`, and
`runner.session` gains `otherChildRepos: { start, end }`, taken when the child is launched and
when it exits. Payload only: no schema change, nothing back-filled.

**Evidence only.** Two things read the field: `orch metrics` (`src/ops/metrics.ts`:
`failureByCompany`, `deliveredByCompany`), and `busyReason` in `src/core/verification.ts`, which
`orch verify` (`src/ops/verify.ts`) calls to decide its one rerun of a failed run on a busy machine
([2026-12-10-verify-reruns-once-under-load](2026-12-10-verify-reruns-once-under-load.md)).
`src/ops/run.ts` and `src/ops/load.ts` only write it. No gate, hint, flake rule, admission rule,
or controller decision may read it, as with the load figures of
[2026-11-29-verification-wait-and-load](2026-11-29-verification-wait-and-load.md). A failure to
read a child's job is recorded as `null`, never raised: evidence must not stop a run or a
controller.

**Not recorded is not zero.** An event from an older build has no list. A run, child, or job
without it, or with a `null` entry, is counted in the metric's `of` and placed in no group
(`docs/metrics.md`, "Company"). An empty list is the only thing that reads as "alone".

**Snapshots, not intervals.** The alternative was to derive company from the overlap of
`runner.session` spans, which needs no new payload. It misses a child that died with its
controller (no event) and cannot see a child while it is still running, which is when a
verification run needs it. Two snapshots miss a child that lived only between them; the metric
states that limit.

**Shared-base cost needs no new recording.** Its grouping, sources, and coverage start are in
`docs/metrics.md`, "Shared-base cost".
