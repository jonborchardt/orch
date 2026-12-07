# The queue takes a ticket whose acceptance items were all accepted

Ticket 0398. Changes decision
[2026-11-24-queue-resumes-stranded-tickets](2026-11-24-queue-resumes-stranded-tickets.md), which
left every completed job alone.

**Decision.** Between tickets, `queueNext` in `src/ops/run.ts` continues a second kind of
in-progress ticket beside a stranded one. With no unfinished job on the ticket, its last job (the
one `begin` finds) is taken when all four hold (`acceptedUnmerged` in `src/core/retake.ts`):

1. the job is completed (stage and status `completed`, not superseded, and unowned or past its
   lease);
2. its PR is not merged on record (`prState` is not `merged`);
3. it has at least one acceptance item;
4. every item is `accepted` for its CI-verified head (`ciHead`), the read the same session's
   retake rule already uses.

Such a ticket is ranked with the stranded ones by `orderTickets`, taken as pick `resume`, counted
as an attempt, and handed by `begin` straight to `mergeJob`: no Claude session, no new merge
condition. The facts come from the job row, its acceptance events, and its artifact rows; never
from GitHub, Git, or `runner.*` events. The passed-over set, a suspended repository, the tickets
in flight, and the session's scope filter it as they filter a stranded ticket, so within one
session a ticket that ended `awaiting-acceptance` is still taken again only by `retake`.

**Why.** The controller stops such a ticket `needs-human` / `awaiting-acceptance` and goes on. If
its session ended before the person accepted, the retake rule, which lives in the session record,
was gone, and a new `orch start` resumed only stranded jobs: the ticket sat as "awaiting
integration" until someone clicked Merge or ran `orch do`. On a merge-authorized repository,
accepting is the last thing a person does; the merge that follows needs nobody, so the next
session does it.

**What stays excluded.** A completed job without acceptance items (merged with boxes left open,
or a ready PR on a repository without the merge opt-in); a job with an item that is pending,
missing, stale, or rejected; a held, cancelled, or superseded job; a job whose PR is merged on
record. Each still needs a person or is someone else's.

**Cost.** The merge opt-in is not one of the conditions, as it is not for the retake. On a
repository outside `mergeRepos`, each new session takes such a ticket once and ends it
`needs-human` / `not-authorized`, which is true; a merge refused for another reason
(`head-changed`, `pr-closed`, `github-refused`) is likewise tried once per new session. The
passed-over set bounds both within a session.

**Evidence.** A job merged this way has no Claude child, so it gets no `runner.session` event;
the pick is on the session log's `take` line (`pick: resume`) and in the controller's log line,
which names the job.
