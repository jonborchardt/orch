# A fifth fit criterion: more verified work per unit of elapsed time

**Decision.** The feature test in
[2026-11-24-positioning-and-non-goals](2026-11-24-positioning-and-non-goals.md) gains a fifth
criterion, decided by the user on 2026-11-28:

5. **Delivers more**: more useful, verified work reaches the base branch per unit of elapsed time.

It is about throughput and latency. It is not about tokens or model cost: spending more agent
effort for better code or a shorter time to merge is acceptable. A feature still has to meet at
least one criterion without disproportionately weakening the others, and the other limits stand:
no daemon, no server, no gate-skipping flag.

The same decision widens who `orch` is for. It is built for one developer first, and should be a
credible choice for other solo developers and small teams where its approach fits. That is not
team sync: the queue stays local and single-user.

**Why.** The first four criteria say nothing about how long delivery takes, so a change whose only
benefit was elapsed time had no criterion to pass. Measured on 2026-11-28 over 142 controller-run
jobs that merged without a person, the median time from job creation to merge was 59 minutes and
the 90th percentile 131 minutes, with one ticket at a time per repository. Whether that can be
shortened without weakening a gate is now a legitimate question to ask of a feature.

**How to apply.** A throughput claim needs a measurement, before and after, from recorded events
(`orch`'s own metrics once they exist), not an expectation. A feature that is faster only because a
gate runs less often, or on weaker evidence, fails the test.
