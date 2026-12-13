# Pausing a repository stops only new work

**Decision.** A repository can be paused and resumed in one action: `orch repo pause|resume [<repo>]`, or Pause
and Resume on the dashboard's Repos tab (`POST /api/repos/pause`, through `setRepositoryPause` in
`src/ops/actions.ts`). The pause is one row per repository identity in `repo_pauses`, written only by
`setRepoPaused` in `src/storage/tickets.ts`. The only rule that reads it is the block rule: `blockFacts` (the
claim transaction and `orch ticket start`) and `views` in `src/ops/tickets.ts` (every list) pass a `pausedRepo`
fact, the ticket's identity, to `blockReasons` in `src/core/tickets.ts`, which adds one reason of the existing
kind `repository`, without a `checkout`, whose detail starts with `repository paused` and ends with the resume
command for that identity. `reposOverview` reads it too, only to show the row and its state.

- Pause stops only new work from starting. Only `open` tickets are blocked: no controller dispatches one, and
  `orch do` and `orch ticket start` refuse it, as for any blocked ticket.
- Jobs already in progress, and a live controller's current ticket, run to their outcome (PR, CI, merge). An
  `in-progress` ticket is never blocked by the pause, so a later job for it (a re-land) is still claimed.
- Nothing is stopped, cancelled, or signalled. Pausing writes no job row, no event, no runner-state file, and
  no stop request. Stopping a controller stays `orch stop`.
- Tickets filed while the repository is paused are held with no extra step, because the flag is read by the
  rule, not copied onto tickets.
- The pause is keyed by identity, the value a ticket carries in `repo`, and matched exactly. A path (or the
  cwd) inside a Git repository resolves to the identity `orch ticket add` records there (`repositoryAt` in
  `src/ops/repo.ts`), whether or not a ticket or a job exists. Any other argument, and every dashboard request,
  must be a known identity in full (a ticket's or a job's `repo`, an entry of `mergeRepos`, or a paused one);
  a last segment is refused, since a pause is a write. An unknown one is exit 3 or HTTP 404 and writes nothing.

**Why.** Shelving a project took a question ticket plus one dependency edge per open ticket (ticket 0444 for
a second repository), and tickets filed afterwards slipped through. A person decided on 2026-12-09 that pause must
not interrupt work: a half-built job is worth more finished than stranded, and `orch stop` already exists for
stopping. Putting the flag in the readiness rule, rather than in the controller or the UI, makes every surface
agree and needs no new block kind, ticket status, controller outcome, or ending code. It is a table rather than
a key of the user's `factory.json` so the claim transaction can read it and a malformed config file cannot
break ticket lists.

**Limits.** A ticket still recorded under a stale identity (its remote was added or re-pointed after it was
filed) is not held until its identity is refreshed (`orch ticket edit <id> --repo <path>`): matching by checkout
would put a Git lookup per ticket into the block rule and the claim. An open ticket whose job was cancelled is
new work and is held. A ticketless job (`orch job create`) and a `/factory <job>` session on an existing job are
not held. There is no pause reason, timer, or history. The 0444 workaround for that repository is not migrated:
its question ticket and dependency edges stay until a person removes them.
