# Escapes and corrective rates count causes by status

**Decision.** The Agents section's reviewer escapes and `orch metrics`' corrective tickets per 100
merged jobs read recorded causes (`ticket_causes`) by status: `confirmed` and `inferred` are
counted separately, `suspected` is shown in its own figure and counted in no total or rate, and
`rejected` is ignored. The corrective ticket's type and title no longer matter, so the `bug` and
`revert` escape columns are gone; a CI repair stays its own escape cause. A reviewer row carries
its denominator (`of`: the (job, reviewer) pairs where it passed), and every pair, with its
escapes, lands on the row of the reviewer's latest PASS in the job, so `total <= of` on every row.
The corrective rates are distinct corrective tickets over the cohort's merged jobs, overall and by
cause category, by the corrected job's ticket type, and by the UTC week of its merge.

**Why.** A "revert" title and a `bug` type are text, not evidence about the job; the cause status is
the recorded confidence. This supersedes the "rejected alternative" sentence of
[2026-11-30-recorded-ticket-causes](2026-11-30-recorded-ticket-causes.md), which kept `suspected`
counting so that recording a proposal would change something: recording one still does, in the
visible `suspected` figure, without letting an unreviewed guess move a reviewer's escape count or a
rate. `inferred` comes from `git blame` when a bug fix merges and is a candidate, so it is kept apart
from `confirmed` rather than added to it. Grouping by the corrected side gives each group its own
merged-job denominator; grouping by orch build is already `--build`.
