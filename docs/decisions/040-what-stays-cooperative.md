# 40. What stays cooperative

The CLI cannot stop a process from writing into any directory or the database file. It can only
decline to treat such writes as progress. Things that rest on agent behaviour, listed so nobody
mistakes them for enforced: subagents staying in the worktree (the plan now reports dirty files in
the initiating checkout so a stray write is visible), reviewers rerunning tests rather than trusting
`build.md`, builders not weakening tests (a full job's disabled, removed, or deleted tests must
each be named with a reason in `consolidated.md` and `decision.md`, which proves the reviewing
agents saw and accepted them, not that the reason is good), `orch doctor` being run so stale
managed agent copies are noticed, and the coordinator running `check-readonly` and `fail` when it
trips.

A session runs as the user in a worktree of the user's repository, so it can also write a Git hook
or a Git config entry (for example a `core.fsmonitor` command) that the user's own Git later runs;
orch claims no boundary there and neither detects nor prevents such writes.
