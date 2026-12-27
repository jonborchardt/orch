# A repository can name the checkout its jobs are created from

Ticket 0731. A ticket records the checkout it was filed from (`repoPath`), and a ticket's job was
created from that path. A person who wanted unattended runs on a dedicated clone that stays on
`main` (video-knowledge, after jobs took a setup branch of the working checkout as their base,
ticket 0726) had to run `orch ticket edit <id> --repo <clone>` on every open ticket, and the next
ticket filed from the working copy pointed back at it.

**Decision.** The user's `<config>/factory.json` takes `jobCheckouts`: an object of repository
identity (`github.com/owner/name`) to the absolute path of a checkout.

```json
{ "jobCheckouts": { "github.com/acme/my-app": "D:/clones/my-app" } }
```

- **What it changes.** `ticketJobRequest` in `src/ops/tickets.ts`, the one point the controller
  (`orch start`, `orch do`) and `orch factory dispatch --ticket` go through, creates the job from
  that checkout instead of the ticket's recorded one. An explicit `--repo` still wins.
  `orch factory start --ticket` works where the session stands, as before. Tickets keep their
  `repoPath`; existing jobs, non-ticket dispatch, controller scope, and seeds are untouched.
- **One rule.** `jobCheckoutRefusal` in `src/ops/repo.ts` says why an entry cannot be used: the
  path does not exist, is not a Git repository, or its `origin` is not that repository (by remote
  identity, so a repository without a remote cannot be named). A linked worktree shares its
  primary checkout's `origin` and resolves to that checkout when the job is created.
- **Readiness follows the checkout used.** The ticket list's checkout check (`repoProblemOf`)
  runs on the named checkout, inside the same budget and timeout memo, so a ticket whose recorded
  checkout is gone is ready when the named one is usable, and a refused entry blocks the
  repository's open tickets with the reason. Dispatch judges the policy and base branch of the
  named checkout.
- **Shown.** `orch status` prints one `jobs from` line per entry (and `jobCheckouts` in
  `--json`); the Repos tab row says "Jobs are created from ...", or why the entry is refused, and
  its readiness is the named checkout's.

**Why the user's file.** Where jobs run on this machine is the person's choice, like `mergeRepos`
and `maxJobsInFlight`; a path in a repository's `factory.json` would mean something different on
every machine and could be changed by a job.

**Why resolved at use, not at parse.** `parseConfig` is pure (`core/`) and checks the shape only.
A clone can be moved, deleted, or re-pointed after the file was written, so the check that
matters is the one made when a job is about to be created or a ticket is listed.

**Why no fallback.** A refused entry never falls back to the ticket's recorded checkout: the
person named a clone precisely so that jobs do not run in the working copy, and a silent fallback
would put them there again. The ticket is blocked with the reason instead, which also keeps the
controller from retrying the refusal ticket after ticket.

**Why no command writes it.** The request is to say it once; the file is edited by hand like
`maxJobsInFlight`. An `orch factory config job-checkout` command that validates at write time can
be added if hand-editing proves error-prone. On Windows write the path with forward slashes
(`D:/clones/my-app`), or double the backslashes.

**Accepted limits.** An invalid `factory.json` leaves the ticket list on the recorded checkouts
(dispatch reports `bad-config`, as before). `orch do`'s controller slot is still found from the
ticket's recorded checkout; both clones share one remote identity, so the slot is the same.
