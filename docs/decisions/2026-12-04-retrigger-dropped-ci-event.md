# orch closes and reopens a PR whose CI event GitHub dropped

Ticket 0355.

**Decision.** When the PR head has no checks at all after the grace polls, `orch gh ci` reads two
more commits: the base tip GitHub reports and, only if that has no checks, the head of the newest
PR merged into the base. If either has a check, the repository runs CI on pull requests and
GitHub lost this head's event (`missingRuns` in `src/core/ci.ts`: `dropped`); otherwise it has no
CI (`no-ci`) and the escalation is what it always was. For `dropped`, `reconcileCi` closes and
reopens the job's own PR once per head (`gh pr close`, `gh pr reopen`, never `--delete-branch`),
re-reads it, records `ci.retriggered` (`head`, `ok`, `error`, `source`), and waits with a fresh
grace window. A second miss, or a re-trigger that failed or came back at another head, escalates
with outcome `dropped` and the choices `retrigger-ci` and `cancel`. The dashboard's
`retrigger-ci` action runs the same close and reopen through `retriggerCi` in
`src/ops/github.ts`, then resumes at `ci`; it never makes orch re-trigger by itself again.

**Why.** On 2026-12-04 GitHub Actions dropped the `pull_request` event for PR #271
(job-7dbd59f9). The job escalated with "a human adds CI ... or accepts delivery without CI",
which was wrong for a repository whose every earlier PR had checks, and "Retry ci" could not
help because nothing re-triggered the workflow. A person closed and reopened the PR by hand.

**Why close and reopen.** It is the one re-trigger that leaves the head unchanged: no empty
commit, no push, no `workflow_dispatch` (which would run on another ref and report elsewhere).
The verification run, the approval, and every `ci.observed` stay bound to the same commit.
`pull_request` workflows with the default activity types run on `reopened`.

**The cost.** Closing notifies the PR's subscribers. A workflow that lists `types` without
`reopened` is not re-triggered: the one attempt is wasted and the job escalates `dropped`. A
reopen that fails leaves the PR closed: that escalation records `prState` `closed`, tells the
person to reopen it on GitHub and resume at ci, and offers no `retrigger-ci` choice, which
`retriggerCi` would refuse. A repository whose only checks come from a push workflow on the base is
classified `dropped`: one useless re-trigger and a different reason, nothing else. The dashboard's
Re-trigger CI control stays offered on any ci escalation with no checks, even in a repository
without CI: the job row cannot tell the two apart (`ciStatus` `none`, open PR, either way), and a
reference lookup GitHub did not answer records a dropped event as `none`, where the control is the
only one-click recovery. Without CI it costs one close and reopen and the same escalation again.

**Bounds.** One automatic re-trigger per head, counted from every `ci.retriggered` event for it
whatever its source or result (`mayRetrigger`). No polling of GitHub's status page, no wait
beyond the existing grace window. `ciStatus` stays `none`, so Accept delivery remains available
to a person. `src/ops/run.ts` is unchanged: the controller sees `pending`/`wait` and a ci
escalation as before.
