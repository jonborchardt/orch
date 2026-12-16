# The dashboard's read paths cache their Git reads for seconds

**Decision.** A `GET /api/*` route of `orch ui` may answer a Git (or `gh`) question from a value
an earlier request computed, for a stated lifetime, and nothing else reads that value. The caches
are one set per server (`readCaches` in `src/server/read-cache.ts`, over `ttlMemo` in
`src/core/memo.ts`): filled by a request, never by a timer, at most `READ_CACHE_MAX` keys each
(the oldest dropped first), and gone when the server stops. A value that throws is not kept.

- The header's build line (`installBuild`, behind `GET /api/runner`): `INSTALL_BUILD_TTL_MS`,
  60 s, keyed by the install root and its `buildStamp` (a file read, no Git), so a rebuild is a
  miss at once.
- A ticket's checkout lookup (`checkoutLookupCache` in `src/ops/tickets.ts`, passed as `lookup`
  to `listTickets`, `openQuestions`, and `showTicket`): `CHECKOUT_LOOKUP_TTL_MS`, 30 s. Only a
  found checkout is remembered; a missing or timed-out one is asked again on the next read,
  `existsSync` still runs first, and the timeout memo (`REPO_TIMEOUT_TTL_MS`) is unchanged.
- A job's Git reads: `JOB_READ_TTL_MS`, 10 s. The job page's plan, base conflicts, review status,
  and merge history, the policy drift of Home's jobs and of the runner's waiting jobs, and a
  ticket page's receipt are keyed by the job row's id, revision, and update time, so a
  transition or any other write to the row is a miss at once; an acceptance document's diff is
  keyed by job, item, and the head its copy was registered at, so a copy registered again is a
  miss at once.
- A repository's reads: `REPO_READ_TTL_MS`, 30 s. The Repos tab's checkout and readiness per
  identity, the Merge dialog's readiness grade per checkout and base branch (a transient `gh`
  failure in it lasts at most that long), and the controller slots the Runs and metrics read
  models resolve per set of identities.

Every cache sits at a call site in `src/server/` or behind an optional argument only
`src/server/` passes (`lookup` and `receipt` on the ticket reads, `installBuild`, `lookup`, and
`drift` on `runnerStatus`, `slotsFor` on `metrics`, `drift` on `needsHuman`, `caches` on `detail`,
`readiness`, `runs`, `home`, and `reposOverview`). Without it every function asks Git as before,
so the controller's dispatch and session reads, `orch status` and every other CLI command, every
POST route, `act`, `mergeJob`, and the gates never see a cached value.

**Why.** While a job ran the test suite, dashboard requests took 7 to 26 s (ticket 0488). `orch
ui` is one thread and every subprocess is `spawnSync`, so a poll's Git calls (four for the build
line and the questions, one per checkout for the ticket list, three to nine for a job page, two to
four per active job for Home), each 150 to 300 ms on a loaded machine, held every other request
behind them, down to the 59-byte `/api/session`. What those calls answer changes on a commit, a
pull, or a rebuild, not every four seconds, and a person reading the page cannot tell a value a
few seconds old from a fresh one. A decision is different: an action can be refused or misdirected
by a stale head, so the caches never reach a code path that decides.

**Limits.** A page may show a head, conflict list, readiness grade, build line, or checkout up to
one lifetime old (10 s per job, 30 s per repository and checkout, 60 s for the build line); a POST
answers from fresh reads, and the next poll reads its changed job row as a miss. A one-shot CLI
command has no cache and prints what it did before.

**The board's database reads.** `/api/jobs` runs no subprocess, but its whole-table reads were the
largest cost left under load (about 570 ms of SQLite per poll). `board` reuses them, with the
server's caches, while the database is unchanged: the key is `Store.dataVersion` (SQLite's
`data_version`, which moves on another connection's commit, with this connection's
`total_changes()`), so there is no lifetime and no staleness; `BOARD_READ_MAX` bounds the
filters kept. Rows are still built per request, since liveness, leases, and elapsed times depend
on the clock, so the body is what a fresh read returns.
