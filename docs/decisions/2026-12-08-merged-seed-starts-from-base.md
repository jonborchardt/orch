# A seeded ticket with a recorded merge starts later jobs from the base

**Decision.** Amends [2026-12-08-adopt-seeds-a-ticket](2026-12-08-adopt-seeds-a-ticket.md). Once any job of a
seeded ticket has a recorded merge (`pr.merged` with `ok: true`, as `recordMerge` writes it, verified or not), a
later job on that ticket starts from the base, whether or not the seed branch still exists. `startPoint` in
`src/ops/worktree.ts` decides it from that record, before it fetches or checks the seed, and never from whether
the branch is missing. A ticket with no recorded merge is unchanged: a seed that cannot be found is still a
ValidationError, never a start from the base. A re-land still starts at its predecessor's branch.

**Why.** The merge put the seed's work in the base and usually deleted the seed branch, so `orch ticket reopen`
left a ticket no job could start; a seed that survived (an unticked box kept the ticket open, or the deletion
failed and recorded `seed.kept`) would start a job at a stale commit, which after a squash merge is not even on
the base. A merge later reverted on the base means the next job starts without the seed's work; the person
re-adopts or reverts the revert.

**Rejected.** Reopen clears the seed: it erases where the ticket's code came from and misses the
merged-but-still-open case. A command that clears a seed: a manual step for something orch can decide from its
own records. Documenting "refile instead of reopen": it leaves a ticket that can be reopened but never run.
