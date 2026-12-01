# A corrective ticket records which job it corrects

**Decision.** `ticket_causes` holds one row per (corrective ticket, job) with a status
(`suspected`, `inferred`, `confirmed`, `rejected`), a basis, an optional category, and who
recorded it. A cause may only name a job whose PR merged before the corrective ticket was created
(first successful `pr.merged` evidence, else `completedAt`); the job's ticket is read at view time,
never stored. `rejected` is a status, not a deletion. The text match (`namesJob`) only proposes
causes in `orch ticket cause list`; the Agents section's `bug` and `revert` escapes come from
recorded causes that are not rejected.

**Why.** A ticket that mentions a job id or PR URL in passing is not evidence that the job was
wrong, and counting it misattributes escapes to reviewers. A recorded cause with a confidence lets a
person or agent confirm or reject the link, and keeps the rejection so the same proposal is not
made again. Causes are evidence only: nothing orders, gates, merges, or runs from them. On an
existing database the two escape counts read 0 until causes are recorded; rejected alternative:
counting only `inferred` and `confirmed`, which would make recording a proposal as `suspected`
change nothing.
