# The dashboard files controller stop requests; Start and Resume stay copied commands

Ticket 0258 adds Home and a Repos tab to `orch ui`. On the Repos tab, **Stop next** and **Stop**
are real buttons. Each posts to `POST /api/controllers/stop`, which `stopController` in
`src/ops/actions.ts` handles. It files the same runner-state stop request `orch stop [next] --repo`
files (`requestStop` in `src/ops/runner-state.ts`), and only for a slot that has a live controller
now. The slot key must be one that `runnerSlots` lists; it is never joined into a path from the
request. The route returns at once. It never waits for the controller to exit, never discards an
interrupted session (only `orch stop` in a terminal does that), and never signals a PID. The
controller honours the request itself, at the ticket boundary or now, and keeps the job as it is
for `orch resume`.

**Start** and **Resume** stay copied commands. The button copies `orch start --repo <checkout>` or
`orch resume --repo <checkout>` (the whole-queue slot: `orch resume`) and asks the person to run it
in a terminal. No route starts, resumes, or spawns anything. Decisions
2026-11-21-foreground-factory-runner and 2026-11-25-one-controller-per-repository are unchanged:
the controller is still a foreground process that exists only while its command runs, started from
a terminal.

This amends one line of 2026-11-25-one-controller-per-repository, "The dashboard still starts,
stops, and resumes nothing": the dashboard now files stop requests, and still starts and resumes
nothing. That file is not edited.

**Why.** A stop request is a file the controller already polls for. Writing it from the browser
adds no process, no signal, and no state the CLI does not already write. Starting a controller
from the dashboard would make `orch ui` the parent of work that outlives a click, which is close
to the "cloud or daemon" non-goal of
[2026-11-24-positioning-and-non-goals](2026-11-24-positioning-and-non-goals.md). Copying the
command keeps the controller in its own terminal. No non-goal changes.
