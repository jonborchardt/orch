# Developing orch

Stack, layout, build, validation, database migrations, install mechanics, Windows notes, and the
full CLI reference. `CLAUDE.md` has the rules for changing the code.

## Stack

| Concern       | Choice                                                             |
| ------------- | ------------------------------------------------------------------ |
| Runtime       | Node.js >= 24, ESM, TypeScript strict                              |
| Dev execution | `node src/cli/main.ts` via Node's native type stripping (no `tsx`) |
| Build         | `tsc` to `dist/`                                                   |
| Tests         | Vitest with V8 coverage                                            |
| Lint / format | ESLint (typescript-eslint, type-checked) + Prettier                |
| CLI parsing   | `node:util` `parseArgs`                                            |
| Persistence   | built-in `node:sqlite` + Drizzle ORM / Drizzle Kit (`1.0.0-rc.5`)  |
| Dashboard     | React 19 + Vite + Material UI under `web/`, served by `node:http`  |
| Browser tests | Playwright (Chromium) against a real `orch ui`                     |

Runtime dependencies: `drizzle-orm` only; the dashboard's React/MUI are build-time inputs whose
output (`web/dist`) ships prebuilt. See decision 10 under `docs/decisions/` for why the rc is pinned.

## Layout

```
src/
  cli/           main.ts (arg parsing, dispatch), args.ts (option helpers), output.ts, and one
                 file per command: doctor, init, install, job, worktree, gh, verify, factory,
                 checkout, ui, recover, ticket, backup, metrics, mail, usage, run (start, do,
                 stop, status, resume)
  core/          workflow.ts, artifact-rules.ts, roles.ts, ownership.ts, verification.ts, ci.ts,
                 sensitive.ts, session.ts, recovery.ts, errors.ts, paths.ts, exec.ts,
                 tickets.ts (ticket rules), admission.ts (CI overlap admission), retake.ts
                 (passed-over tickets), and other pure rules
  storage/       schema.ts, client.ts, jobs.ts, events.ts, artifacts.ts, verification.ts,
                 checkouts.ts, tickets.ts, usage.ts, backup.ts
  git/           run.ts (git with arg arrays), repo.ts (queries), worktree.ts (worktree ops)
  integrations/  claude.ts (skill/agent linking), claude-session.ts (launchClaude), github.ts
                 (gh CLI wrapper), mail.ts (SMTP client)
  ops/           factory.ts (the plan), dispatch.ts, gates.ts (Git-aware gates), verify.ts (runs
                 the policy), worktree.ts, github.ts, repo.ts (job <-> repository), checkout.ts,
                 init.ts, usage.ts, actions.ts (dashboard actions), tree.ts, recover.ts
                 (recovery worker passes, loop, PID file), verify-lock.ts, tickets.ts (shared by
                 the CLI and /api/tickets), merge.ts (mergeJob), run.ts and runner-state.ts (the
                 factory controller), and others
  server/        http.ts (loopback server, guards, static), api.ts (read models), status.ts
                 (derived liveness, blockers, CI view), types.ts (shared with web/), and others
web/             Vite + React + MUI dashboard: index.html, src/*.tsx, vite.config.ts -> web/dist
drizzle/         generated SQL migrations + snapshots (committed, shipped)
drizzle.config.ts
tests/           Vitest suites, mirror src/; helpers.ts (fixtures), drive.ts (stage driver),
                 fixtures/dashboard.ts (seeded dashboard state), scenario/ (generated walks)
e2e/             Playwright browser checks for the dashboard (playwright.config.ts)
scripts/         seed-dashboard.ts (demo data into a scratch ORCH_HOME), stamp-build.ts
                 (dist/build-info.json), duplicate-report.ts (ticket duplicate matching report)
docs/            guides, one file per topic (see the README's links), decisions/ (one file per
                 decision; decisions.md explains)
.github/workflows/ci.yml
```

```
skills/factory/  SKILL.md (the coordinator), reference.md (agent inputs, artifact templates)
skills/review-local/  SKILL.md (simplifier and reviewers over uncommitted changes, no orch)
agents/          factory-spec-writer, factory-spec-challenger, factory-builder,
                 factory-fast-builder, factory-simplifier,
                 factory-reviewer-{security,correctness,code-quality,ui-design,ux,accessibility},
                 factory-approver
```

## Install and develop

```sh
git clone <this repo> && cd orch
npm install
npm run build          # dist/ and web/dist; the linked `orch` runs dist/
npm link               # puts `orch` on PATH from any directory
orch doctor
```

`npm link` creates a global shim pointing at `dist/cli/main.js`, so run `npm run build` after
changing source. During development, run from source without building:

```sh
npm run dev -- doctor
node src/cli/main.ts job list --json
```

Both work from any directory. Repository detection uses the invoking directory, never the install
location.

## Validation

```sh
npm run check          # typecheck + lint + format:check + test
npm run test:coverage  # coverage report (text + lcov in coverage/)
npm run db:check       # validate committed migrations
npm run format         # apply Prettier
npm run build
```

Every Vitest file runs behind `tests/setup.ts`: `ORCH_HOME` is pointed at a scratch directory for
the run (whatever the shell had, so a developer's or another campaign's database is never opened),
and every directory the file created through `tempDir()` is removed when the file finishes, after
failures too. Test repositories, stores, shims, and worktrees are all `mkdtemp` directories;
nothing in the suite uses a fixed path under the temp directory. Two sessions must still not run
the suite in the _same_ checkout (decision #45): the CLI tests load `src/` from it.

CI is two workflows (decision 2026-12-16-two-tier-github-ci). `.github/workflows/fast.yml` (check
`fast`) runs on every pull request event, on Linux only: typecheck, lint, format, the build, and
`vitest run --changed` against the PR's base, so only the tests the change affects.
`.github/workflows/ci.yml` holds the full suite in two jobs, `check` and `windows (n/6)`; both are
skipped on a draft PR and run once the PR is marked ready and on push to `main`. `check` runs
every check on Ubuntu (typecheck, lint, format, migrations, the Vitest suite with coverage, the
build, the Playwright dashboard checks, and a database initialized from `dist/` outside the
repository) and fails if `src/storage/schema.ts` has changes without a committed migration. The
whole Vitest suite runs on Windows too, split by Vitest's `--shard` across six runners that each
get a share of the files automatically, so a new test file needs no workflow change; one shard also
runs the built CLI smoke checks (decisions 50 and 2026-11-23-ci-windows-vitest-shards).

No test sends real mail. `tests/setup.ts` and the CLI runner in `tests/helpers.ts` delete every
`MAIL_*` variable, and the test home has no `mail.env`. Mail tests use the in-process fake SMTPS
server in `tests/mail-server.ts` (`fakeSmtp()`: `node:tls` on a free loopback port with the
test-only certificate in `tests/fixtures/mail/`; it records each message decoded and can refuse
AUTH or RCPT, stay silent, or present an untrusted certificate). In-process senders trust it
through `config().ca` or `tls.setDefaultCACertificates`; a spawned CLI through
`NODE_EXTRA_CA_CERTS`, and only via `orchAsync`, since the server cannot answer while `spawnSync`
blocks the event loop.

## Crash-consistency tests

`tests/crash-merge.test.ts` runs `mergeJob`, crashes it at one boundary after the side effect has
happened, runs it again, and asserts that nothing was done twice, no ownership was lost, and the
job continues or says what a person must do. Two techniques, no mocks:

- **The seam.** `mergeJob(store, id, input, fault?)` takes an optional `fault: (at: MergeFault) =>
void` and calls it at three named points, each after a side effect and before the next write:
  `base-integrated` (the base's merge commit exists, the job is not reopened), `reland-created`
  (the re-land job is committed), `github-merged` (GitHub confirmed the merge, nothing is
  recorded). A test passes a function that throws at one name. Nothing in `src/` passes it. It is
  a parameter and not an environment variable or a `MergeInput` field because the CLI and the
  dashboard build `MergeInput` and inherit the environment: a fourth argument no caller passes
  cannot be reached from either, and `grep "mergeJob(" src` shows it.
- **The trigger.** A crash inside a storage transaction needs no seam: the test creates a
  `BEFORE ... BEGIN SELECT RAISE(ABORT, 'crash'); END` trigger in its own temporary database
  (`abortOn` in `tests/ci-fixture.ts`), which aborts the real transaction at that statement, and drops it
  before the re-run.

| Boundary                                                 | Test in `tests/crash-merge.test.ts`                                                   | Verdict                                                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1. base merged into the branch, job not reopened         | "boundary 1: the re-run reopens the job at the merge commit (ticket 0306)"            | Safe: the re-run reopens the job into `pr` at the recorded merge commit; no second merge commit, nothing merges twice. |
| 2. re-land job committed, `mergeJob` did not return      | "boundary 2: a crash after the re-land job was created leaves one re-land, resumable" | Safe: one re-land job, resumable.                                                                                      |
| 2. inside `createJob`'s transaction                      | "boundary 2: the supersede and the new job cannot be split"                           | Safe: neither half is written.                                                                                         |
| 3. GitHub merged, record not written; either side aborts | "boundary 3: a merge GitHub made is recorded once, job and ticket together"           | Safe: both sides are written together or not at all.                                                                   |
| 3. record written, worktree not cleaned up               | not tested                                                                            | Not a merge defect: the worktree is kept.                                                                              |

What the tests do not model: a thrown fault is not a dead process. `finally` blocks run, so
`withLease` releases the job and SQLite handles close; a real crash leaves the lease with the dead
session. Every test therefore re-claims the job as the crashed session before a re-run. A re-run
that writes takes that lease over and releases it; a re-run that only refuses (boundary 2,
`superseded`) writes nothing, so the dead session's lease on the old job simply lapses. Anything
else a real crash leaves behind, such as a held Git lock, is not modelled.

`tests/crash-delivery.test.ts` does the same for delivery (ticket 0299), with no seam in `src/`:

| Boundary                                                  | Test in `tests/crash-delivery.test.ts`                                                     | Technique                         | Verdict                                                                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1. `ensureDraftPr`: PR created, `pr.recorded` not written | "boundary 1: a PR created before pr.recorded is reused and recorded once"                  | trigger                           | Safe: the re-run reuses the PR, records it once, and `pr` completes into `ci`.                                                 |
| 1. the same, as a 502 from `gh pr create`                 | "boundary 1: a 502 after GitHub created the PR is reused and recorded once"                | shim `failAfter: 'pr create'`     | Safe: the re-run reuses the PR and records it once.                                                                            |
| 2. `dispatchJob`: job row and ticket claim, no worktree   | "boundary 2: a dispatched job without a worktree is not dispatched twice and resumes once" | none needed (the state it leaves) | Safe: a second dispatch is refused, and `resumeFactoryJob` creates one worktree and reuses it after.                           |
| 3. `pushBranch`: pushed, `branch.pushed` not written      | "boundary 3: a push whose record aborted is not pushed again, and delivery continues"      | trigger                           | Safe, with a gap: no `branch.pushed` event for that head, so the dashboard's `pushedHeads` misses it until the PR is recorded. |

`pushBranch` and `ensureDraftPr` authorize with the token and take no lease, so a throw releases
nothing: the re-runs use the same token and the same session still owns the job, with no
re-claim. Not modelled: a crash inside `createWorktree` between `git worktree add` and
`setWorktree`. A throw there runs its `catch`, which removes the new worktree; a dead process would
leave it, and nothing short of killing a real process reproduces that.

`tests/crash-two.test.ts` kills a controller whose session record holds two tickets in flight
(ticket 0352, `docs/ci-overlap.md`): while the child runs, during a CI read of the job without
one, and between `mergeJob` returning merged and the session write. The kill is an error thrown
from a hook the controller calls at that point (its sleep or its log); the test that needs the
claim a dead process would have kept takes it again before `orch resume`. Each resume merges
nothing twice, creates no second job for a ticket, and loses no entry.

## Generated scenario walks

`tests/scenario/walk.ts` walks seeded random sequences of the harness's operations (`ops.ts`),
checks the invariants after every step, and reduces a failing walk by dropping steps; its header
describes the generator, the strict replay, and the reducer.

`npm run check` walks the fixed seeds (`FIXED_SEEDS` in `walk.test.ts`). To walk more:

```sh
ORCH_SCENARIO_SWEEP=40 npx vitest run tests/scenario/walk.test.ts   # also seeds 1..40
```

In PowerShell: `$env:ORCH_SCENARIO_SWEEP = 40; npx vitest run tests/scenario/walk.test.ts`. A walk
takes about ten seconds, more on a loaded machine. Unset, only the fixed seeds run.

A failing seed prints its seed, the broken invariant, and the reduced sequence. Then:

1. Read the sequence and decide what it shows. A product defect is filed, not fixed in the same
   change: `orch ticket add "<title>" --repo <path> --type bug --body-file <file>`, the body holding
   the seed, the reduced sequence, and the invariant. One ticket per defect, not per seed.
2. Add the seed to `DEFECT_SEEDS` in `walk.test.ts` under the ticket's key (an expected failure),
   and a `KNOWN_DEFECTS` entry in `walk.ts` that withholds the candidate that leads there, so other
   seeds find the next defect instead of the same one.
3. A sequence that no CLI or dashboard user could perform is the generator's mistake (`OFFERS` in
   `walk.ts`), and an invariant that misreads a sound state is the invariant's: fix those here.
4. When the defect is fixed, its seed starts passing and the expected failure fails: remove the
   `KNOWN_DEFECTS` entry and move the seed to `FIXED_SEEDS` (or, while another filed defect still
   withholds the same candidate, to a test that walks it with `{ steer: false }`).

The operations on a session with two tickets in flight (`twoEntries`, and `resumePass` and `stop`
on it; ticket 0352) are offered only to a walk asked for them (`{ two: true }`, `TWO_OFFERS`), so
the fixed seeds walk what they always did; `tests/scenario/two.test.ts` walks its own seeds with
them and takes the same `ORCH_SCENARIO_SWEEP`. The session watch (`watchSessions` in
`invariants.ts`) looks after every operation and every controller step: no ticket in flight taken
again (I11), no entry gone without its result (I12), and no Claude child launched beyond the
child limit, twice for one job, or for a job that is not in flight
(`I13-children-within-the-limit-one-per-job`). It also holds no child launched during a limit or
outage wait (`I15-no-launch-during-a-limit-wait`) and, in a test file that mocks
`src/ops/merge.ts` through `tests/scenario/merge-watch.ts`, no two merge calls overlapping and
none in a controller pass outside its step (`I14-one-merge-at-a-time`).

The limits are a harness input (ticket 0482, [parallel-children.md](parallel-children.md)):
`scenario(store, repo, limits)`, `watchSessions`, and `checkInvariants` take
`{ inFlight, children }`, today's `{ 2, 1 }` by default, and
`I10-session-holds-at-most-its-limit-in-flight` reads the first (never more than 4). A record
with three entries and two recorded children (`nEntries`) is offered only to a walk asked for it
(`{ n: true }`, `N_OFFERS`) in a world at limits of 3 and 2; `tests/scenario/n.test.ts` walks
its own seeds, takes the same `ORCH_SCENARIO_SWEEP`, and holds the injected violation of each of
I10, I13, I14, and I15. Production reads none of these limits and still starts one child.

The queue passes that meet a condition the controller ends on (`limitPass`, `rebuiltPass`,
`badConfigPass`, `refusedMergePass`; ticket 0317) are offered only to a walk asked for them
(`{ endings: true }`, `ENDING_OFFERS`), with `{ two: true }` so that `resumePass` and `stop` can
continue the session one of them halted; `tests/scenario/endings.test.ts` walks its own seeds and
takes the same `ORCH_SCENARIO_SWEEP`. Two outcomes stay outside the harness, declared in `COVERAGE`
with the reason and the test file that covers each: `claimed` (`tests/run.test.ts`) and
`checkout-timeout` (`tests/run-checkout-wait.test.ts`) need a mocked production module, which no
operation can supply.

Every code a `runner.stopped` can carry is in `STOP_CODES` in `src/ops/run.ts` (type `StopCode`,
which `out` takes, so a new literal code does not compile until it is listed).
`tests/intervention.test.ts` fails until each has a cause, is in `UNKNOWN_STOP_CODES`, or is in
`NOT_COUNTED_STOP_CODES` (`src/core/intervention.ts`). The contract test
(`tests/scenario/contract.test.ts`) does not read that list.

## Database and migrations

`src/storage/schema.ts` is the schema, in TypeScript. `npm run db:generate` turns changes into a
timestamped SQL migration under `drizzle/`, which is committed and included in the package `files`.
Whenever the CLI opens the database it enables WAL mode, foreign keys, and a 5 s busy timeout, then
applies any migrations not yet recorded in `__drizzle_migrations`. A fresh machine gets a complete
database on first use; an existing database is upgraded in place. Nothing ever deletes, resets, or
recreates a database, and `drizzle-kit push` is never used.

Before either, `openStore` refuses (exit 1, nothing written) a database that records a migration
this build does not ship. The CLI opens the database through `openStoreWithBackup` in
`src/ops/backup.ts`, which archives an existing database to
`<data>/backups/pre-migration-<UTC time>-<pid>.tar.gz` before a pending migration is applied and
fails the open, with nothing migrated, if that backup fails (decision
[2026-12-05-backup-before-migration](decisions/2026-12-05-backup-before-migration.md)). Open the
database with `openStoreWithBackup` in a new command, never `openStore` directly.

Tables:

| Table                   | Purpose                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `jobs`                  | One row per job: identity, repo, branch, worktree, stage, status, round, owner lease, PR, CI (rollup, head, repairs), rev. |
| `events`                | Append-only activity log (`type`, JSON `payload`, `actor`, timestamp) per job                                              |
| `artifacts`             | Registered artifact files: relative path, stage, round, size, sha256, parsed marker, HEAD                                  |
| `reviews`               | One row per reviewer per round: verdict (`pass`/`changes`/pending), artifact, summary, HEAD                                |
| `verification_runs`     | One `orch verify` invocation: commit, tree, policy fingerprint and source, status                                          |
| `verification_checks`   | One row per check of a run: command, cwd, status, exit code, duration, log path and hash                                   |
| `verification_failures` | One failing test of a failed run's check, parsed from its log, and whether the job changed it (`orch verify history`)      |
| `integrations`          | One base-integration attempt: inputs recorded before Git runs, outcome after                                               |
| `regression_runs`       | One bug-fix regression attempt: red at the merge base, green at HEAD (`verification.regression`)                           |
| `token_usage`           | Recorded token counts per Claude Code session and UTC hour, on its job                                                     |
| `tickets`               | The global ticket queue ([tickets.md](tickets.md)); with `ticket_links`, `ticket_events`, `ticket_areas`, `ticket_causes`  |

`jobs.worktreePath` and (`repo`, `branch`) are unique, so a managed worktree or branch belongs to
at most one job.

All writes happen in `BEGIN IMMEDIATE` transactions, so concurrent `orch` processes queue on
SQLite's write lock instead of corrupting state. Every job mutation increments `jobs.revision`.

## CLI reference

Global flags: `--json` (machine output; errors become `{"error":{...}}` on stderr), `--help`,
`--version`. Exit codes: 0 success; 1 failed check, validation error, or illegal transition;
2 usage error; 3 not found; 4 ownership (another owner, bad or stale token, stale revision).

```
orch doctor                            # also reports stale or missing installed skills/agents
orch init  [--repo <path>] --command "<id>=<exe> [args...]"... | --from-package-json [--force]
orch init  [--repo <path>]             # writes nothing: prints the proposal (npm/pnpm/yarn by lockfile, Cargo, Go, Python) and the allowed-tools setting
orch init  [--repo <path>] --check     # policy present, valid, committed, pushed, tools on PATH; exit 1 unless ready
orch install [--dry-run] [--source <dir>] [--claude-dir <dir>]

orch job create    --title <t> --description <d> [--issue <ref>] [--repo <path>] [--base <branch>]
                   [--max-rounds <n>]   # --description required and non-blank; --issue only recorded
orch job list      [--repo <path|identity>] [--status <s>] [--stage <s>]
orch job show      <id>
orch job events    <id> [--limit <n>]
orch job usage     <id>                 # measured durations per stage, reviewer, verification, CI; no token counts
orch metrics [--repo <r>] [--since <date>] [--until <date>] [--type <t>] [--mode full|fast]
             [--build <prefix>] [--max-in-flight 1|2|3|4]   # factory-level metrics (docs/metrics.md)
orch job limit     <id> --model <m> --text "<message>" --token <t>   # a subagent hit that model's limit (models.limit)
orch job claim     <id> --session <name> [--lease <minutes>] [--force]
orch job release   <id> --token <t>
orch job resume    <id> --session <name> [--to <stage>] [--force]
orch job transition <id> start|complete|fail|escalate|resume|rework|cancel --token <t>
                   [--to <stage>] [--reason <r>] [--revision <n>]
orch job artifact add <id> <relative-path> --token <t> [--replace] [--revision <n>]
orch job artifact resync <id> <relative-path> [--session <name>] [--force]   # finished job: re-register a changed file
orch job review record <id> --reviewer <name> [--verdict pass|changes] [--summary <s>] --token <t>
orch job review record <id> --reviewer <name> --carry --token <t>   # the previous round's PASS, when the carry rule holds
orch job repo      <id> [--repo <path>] --token <t>   # refresh the identity now (mutations do it anyway)
orch job supersede <id> --by <new-id> --session <name> [--force]   # record that <new-id> replaced <id>
orch job merge     <id> [--session <name>] [--force]   # merge the completed job's PR where opted in
orch job wait      <id> --on <ticket> [--on <ticket> ...] --reason <r> --token <t>
orch job notice post <id> --message <m> [--by <name>] | notice ack <id> --through <event-id> --token <t>

orch worktree create|show|adopt|remove|integrate <id> [--path <dir>] [--repo <clone>] --token <t>
orch gh repo | issue <ref> | push <id> | pr create <id> --body-file <md> | pr status <id> [--record]
orch gh ci <id> --token <t>            # reconcile CI for the PR head (ci stage only)
orch verify <id> --token <t>           # run the repository's verification policy; exit 1 on failure
orch verify show <id>                  # latest run and validity for HEAD
orch verify history [--repo <r>] [--test <text>] [--days <N>]   # failing tests across jobs, with a class
orch verify backfill                   # record failing tests of earlier failed runs from saved logs
orch mail report "<subject>" (--text "<body>" | --text-file <f>) [--reply-to <message-id>]   # to MAIL_TO; no database

orch factory start  --title <t> --description <d> | --issue <ref> [--title <t>] [--description <d>]
                    [--repo <path>] [--base <b>] [--max-rounds <n>] [--session <name>] [--ui|--no-ui]
orch factory dispatch --title <t> --description <d> | --issue <ref> [--title <t>] [--description <d>]
                    [--repo <path>] [--base <b>]
                    [--max-rounds <n>] [--session <name>]   # unclaimed job for another repo; /factory <id> or orch do <ticket> runs it
orch factory list   [--repo <path|identity>]              # one row per job: stage, status, action, PR, title
orch factory next|status <id> [--ui|--no-ui]          # where, what blocks, next step, numbered commands; --json for the full plan
orch factory resume <id> [--session <name>] [--to <stage> [--release]] [--force] [--ui|--no-ui] [--adopt <worktree>]   # --to gives the job up again (token: null); --release is redundant
orch factory cancel <id> --reason <r> [--session <name>] [--force]   # exit 4 if another session holds a live lease
orch factory check-readonly <id> --fingerprint <f>
orch factory config
orch factory config merge enable|disable|status [--repo <path>]
orch factory config base-merge-ci enable|disable|status [--repo <path>]   # opt-in: no repeated local run after a clean, disjoint, expected base merge
orch job session attach <id> --provider vscode-agents|claude-code --ref <link|uuid> [--cwd <dir>] [--token <t>]

orch ticket add|list|order|ready|blocked|next|show|history|jobs|edit|move|note|start|done|split|drop|reopen|duplicate
orch ticket dep|related add|remove <id> <other>
orch ticket area list|add, asset add <id> <file>, cause add|set|list   # docs/tickets.md
orch factory start|dispatch --ticket <id>   # a job for a ticket, claimed in one transaction

orch start [repo | --repo <path>] | do <ticket> [--fast] | resume [--force] [--repo <path>]
                                                     # the foreground factory controller, one per repository
orch stop [next] [--repo <path>] | status [--json]   # ask it to stop; what each is doing
orch ui [--port <n>] [--open]          # long-running, optional; loopback only
orch recover start|stop|status [--json] # opt-in recovery worker (detached, PID file in the data dir)
orch recover run [--once]              # the worker in the foreground, or one pass
orch backup create <file> [--force]    # one .tar.gz: SQLite snapshot, artifacts, ticket assets, manifest
orch backup restore <file> [--data-dir <dir>]   # into an empty, inactive data dir; no overwrite flag
orch usage backfill                    # record finished jobs' token usage from their transcripts
```

`job create` detects the repository from the current directory (or `--repo`), records its identity
(normalized `origin` URL, e.g. `github.com/org/repo`, or the directory name) and, without `--base`,
the default branch of `origin` as its base (the checked-out branch only when origin names none;
decision
[2026-12-26-new-job-base-is-origin-default-branch](decisions/2026-12-26-new-job-base-is-origin-default-branch.md)),
and does not need GitHub: `--issue` is an opaque reference. The identity is the remote's: it groups
jobs and is checked against GitHub at delivery. The job's binding to its local repository is the
checkout's Git common directory, so adding or re-pointing `origin` later refreshes the identity on
the next mutation (recorded as `repo.repointed`) instead of orphaning the job, provided the job's
worktree still belongs to that checkout; a checkout replaced by another repository is refused, and
a job without a worktree needs `job repo <id>` to confirm the new identity. `job list --repo
<path>` finds a repository's jobs from its checkout or any linked worktree either way.

Mutation commands return the resulting state plus what comes next:

```json
{
  "jobId": "job-3f9a1c2e",
  "stage": "build",
  "status": "pending",
  "revision": 5,
  "next": { "stage": "build", "status": "pending", "requiredArtifacts": ["build.md"] },
  "artifactDir": "C:\\Users\\me\\AppData\\Local\\orch\\jobs\\job-3f9a1c2e\\artifacts",
  "job": { "...": "full row" }
}
```

A typical session:

```sh
cd ~/code/my-app
orch job create --title "Add rate limiting" --description "Limit /api to 100 req/min per key" --json   # -> jobId
orch job claim job-3f9a1c2e --session vscode-1 --json         # -> token
export ORCH_TOKEN=...
orch job transition job-3f9a1c2e start
# ... write <artifactDir>/spec.md ...
orch job artifact add job-3f9a1c2e spec.md
orch job transition job-3f9a1c2e complete --json              # next: build, requires build.md
```

## Global Claude skills

Skills and subagent definitions are source-controlled under `skills/<name>/SKILL.md` and
`agents/<name>.md`. `orch install` links them into the user's global Claude configuration
(`~/.claude`, or `CLAUDE_CONFIG_DIR`, or `--claude-dir`):

- `~/.claude/skills/<name>` → `<install root>/skills/<name>` as a directory junction on Windows
  (`fs.symlink(..., 'junction')`, no admin or Developer Mode) and a symlink elsewhere. Live.
- `~/.claude/agents/<name>.md` → `<install root>/agents/<name>.md`, trying in order: a file symlink
  (live; needs Developer Mode or elevation on Windows), a hard link (live; same volume only), and
  finally a **managed copy** ending in `<!-- orch-managed-copy: <source> -->`. Copies are not
  live: `orch install --dry-run` reports them as `stale` when the source changed and `orch install`
  refreshes them. Only files carrying that marker for this source are ever rewritten.

The installer never overwrites anything it does not own and is safe to repeat: existing links or
fresh copies are `linked`, anything else at a target path is a `conflict` that is left alone and
makes the command exit 1. `--dry-run` shows the plan. It never touches a project's `CLAUDE.md`,
`.claude/`, or other global skills, and no plugin or marketplace is involved.

Limitations: Claude Code reads `~/.claude/skills` and `~/.claude/agents` when a session starts, so
restart the session (or VS Code window) after installing. Discovery depends on Claude Code following
links, which it does for junctions and symlinks; if a skill is not listed, check `orch install
--dry-run` output and the resolved target.

## Windows considerations

- Runtime data goes to `%LOCALAPPDATA%\orch`; config to `%APPDATA%\orch`.
- Tools are started with argument arrays. npm-installed `.cmd` shims cannot start without
  `cmd.exe`, so `src/core/exec.ts` runs only those through `cmd.exe /d /s /c` with a quoted
  absolute path and fixed arguments. Nothing user-supplied reaches a shell.
- Artifact paths are stored with forward slashes regardless of how they were typed.
- SQLite WAL leaves `orch.sqlite-wal` / `-shm` beside the database while connections are open.
- Skill links are junctions; agent links fall back to hard links, then managed copies, without
  Developer Mode (a repo on `E:` and `~/.claude` on `C:` ends up with copies).
- Worktree and repository paths are compared case-insensitively after `realpath`; paths with
  spaces work everywhere because nothing goes through a shell.
- Shells started by Claude Code do not keep environment variables between calls, so the plan's
  commands carry `--token <token>` explicitly instead of relying on `ORCH_TOKEN`.
- A verification check that exceeds its `timeoutMs` is killed, and on Windows its descendants are
  killed too: `spawnSync` only terminates the direct child, which for `npm test` is `cmd.exe`, so
  `src/core/exec.ts` then reads the process table (PowerShell `Get-CimInstance Win32_Process`),
  walks the children of the dead root (Windows keeps an orphan's parent id), and terminates every
  process created since the check started, by pid. The check log records what was killed and
  anything that could not be; a tree that was not fully stopped is written into the check's
  `error` column. No process is ever killed by name.
