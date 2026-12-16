# Positioning: autonomy with code-enforced assurance, and what orch will not do

Superseded in part: "until such a step lands, a controller works one ticket at a time" by `2026-12-12-n-children-reachable-opt-in.md` (built: `maxJobsInFlight` and `maxChildren` 1 to 4 per repository, opt-in, default 1).

**Decision.** `orch` is autonomy with code-enforced assurance: it drains a ticket backlog to merged
without supervision, and every step that decides whether work is right is enforced in TypeScript
(stage gates, evidence `orch` executed and pinned to a commit, an exact-head merge), not delegated
to branch protection, human review, or an agent's word. Tagline: "Unattended, not unchecked."

A new feature fits if it does at least one of these, with no daemon, server, or team:

1. **Proves more**: more of what a merge rests on is executed or checked by code.
2. **Interrupts less**: the human is needed for fewer decisions, or for the same ones less often.
3. **Shows the receipt**: the evidence behind a step or a merge is easier to see.
4. **Lowers intake friction**: getting work into the queue, or a repository onboarded, is easier.
5. **Delivers more**: more useful, verified work per unit of elapsed time, measured, and never by
   running a gate less
   ([2026-11-28-fifth-fit-criterion-throughput](2026-11-28-fifth-fit-criterion-throughput.md)).

Non-goals, which a ticket or reviewer can cite to decline a feature:

- **Unmeasured or uncoordinated parallelism**: one controller per repository
  ([2026-11-25-one-controller-per-repository](2026-11-25-one-controller-per-repository.md)), and
  evidence stays pinned to one head. More than one job of a repository in flight is no longer a
  non-goal, but it is built only in measured steps that keep every gate
  ([2026-11-28-parallel-tickets-within-a-repository-reopened](2026-11-28-parallel-tickets-within-a-repository-reopened.md));
  until such a step lands, a controller works one ticket at a time. `/factory dispatch`'s
  parallel session launch stays retired
  ([2026-11-25-retire-dispatch-launch](2026-11-25-retire-dispatch-launch.md)).
- **Live steering**: `orch` never messages a running session.
- **Cloud or daemon**: nothing runs after the command exits, nothing is hosted. The opt-in
  exceptions, never required for jobs to run, are `orch ui` (serves the dashboard until
  interrupted), the recovery worker (`orch recover run`, or `orch recover start`, which detaches
  it), and the foreground factory controller (`orch start`, `orch do`, `orch resume`), which
  exists only while its command runs.
- **Team sync**: the queue is one person's, local and single-user. Other solo developers and
  small teams may adopt `orch` one person at a time; nothing is shared between them.
- **More LLM-judged reviewers**: another opinion is not evidence; prove it in code instead.
- **Gate-skipping flags**: no option bypasses a gate, for speed or otherwise.

**Why.** Per [landscape.md](../landscape.md), other tools are already stronger at breadth (more
agents, hosts, or people), so a feature that adds breadth without proof competes where `orch` is
weak, and one that weakens a gate gives up the position itself.

**Note, 2026-12-03.** Where this record says one ticket at a time, a repository whose user setting `maxJobsInFlight` is 2 now has up to two in flight in its `orch start --repo`, still with one Claude child: [2026-12-03-ci-overlap-mode](2026-12-03-ci-overlap-mode.md) (ticket 0289).
