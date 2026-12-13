# CI-overlap mode: a second ticket while the first waits for CI

Superseded in part: "1 or 2" and "one Claude child" by `2026-12-12-n-children-reachable-opt-in.md` (built: `maxJobsInFlight` and `maxChildren` 1 to 4, opt-in, default 1).

Ticket 0289, step 5 of [ci-overlap.md](../ci-overlap.md), the design of
[2026-12-02-ci-overlap-first-concurrent-mode](2026-12-02-ci-overlap-first-concurrent-mode.md).
This is the step that makes the mode reachable. It is opt-in, and 1 stays the default.

**The setting.** `maxJobsInFlight` in the user's `<config>/factory.json` maps a repository
identity to 1 or 2, for example `"maxJobsInFlight": { "github.com/o/r": 2 }`. A missing identity
means 1. Any other value fails validation when the file is loaded. A repository's own
`factory.json` is never read for it, as with `mergeRepos`. There is no CLI setter; a person edits
the file. A map, not one number, because the choice is per repository, the same as
`repoAllowedTools`. The controller reads it once per run, in `drive`, at start and at resume, and
keeps it on the run. It is looked up by the session's scope, which is the remote identity of the
repository's checkout.

**Admission.** `admits` in `src/core/admission.ts` is a pure rule over facts that `runLoop` reads.
It admits only when all of these hold:

- the setting is 2;
- the session is a repository-scoped queue session;
- exactly one entry is in flight;
- its job is `ci`/`running` with a PR;
- the last CI read of its visit said `wait`, which excludes a `base-failing` answer, a GitHub read
  failure, and a visit with no read yet;
- no child is alive and no wait is under way;
- there is no `orch stop next` or `orch stop`;
- the job is not in its pre-review pass (`isPreReview`, read from the job's worktree; a failure to
  read it refuses);
- the environment check passes. This check does not stop the run. It leaves `run.halted` as it
  was, because the next launch makes its own check.

The rule is asked where the loop would otherwise wait: after the due entries were stepped and the
child slot was not given. The ticket comes from the queue's existing selection (`takeNext`: a
retake, then a stranded in-progress ticket, then the best ready one). A dependent of the ticket in
flight is not ready, so it is never admitted. When the selection is empty, nothing is admitted,
and the empty-queue wait does not run, because it runs only with nothing in flight. A whole-queue
session and `orch do` run at 1 whatever the setting, so they never admit.

**The lease at admission.** `take` releases the first job's visit-long `ci` lease when a second
entry joins it. The rest of that visit claims and releases per read, so the job is unheld between
steps. A crash then leaves only the child's job held, which is what the crash recovery of
[2026-12-03-two-in-flight-lease-and-switching](2026-12-03-two-in-flight-lease-and-switching.md)
assumes.

**The record.** Each session log entry carries the run's effective value as `maxJobsInFlight`:
the setting for a repository-scoped queue session, 1 for every other session. A `runner.session`
or `runner.stopped` payload carries `maxJobsInFlight: 2` only from a run at 2. A payload or log
entry without the field counts as 1, the same as a record written before this change. This keeps
every one-job payload exactly as it was. `orch metrics --max-in-flight 1|2` narrows controller
runs by the entry that opened them, and jobs by their `runner.session` payloads.

**Unchanged.** There is one Claude child, one controller per repository, and at most two jobs in
flight. No gate, stage, `mergeJob`, or `mergeDecision` rule changed, and no wait or budget was
added. The first use on a repository is a watched run, the go or no-go test in
[ci-overlap.md](../ci-overlap.md#go-or-no-go). Whether 2 becomes the default is ticket 0291.

**Note, 2026-12-05.** Ticket 0291 kept the default at 1 and the mode opt-in:
[2026-12-05-ci-overlap-stays-opt-in](2026-12-05-ci-overlap-stays-opt-in.md).
