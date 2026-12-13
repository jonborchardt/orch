# Verification records its lock wait and the machine load it ran under

**Decision.** `verification.started` gains `requestedAt`, `waitedMs`, and `waiters` (other
processes' live queue entries when the lock was taken); `verification.completed` gains
`load: { cpus, start, end }` with `busy`, `freeMem`, `claudeChildren`, and `otherControllers` at
each point. `orch job usage` reports `verification.waitMs` next to `verification.totalMs`. The
lock file's `startedAt` is now the acquisition time, with `requestedAt` beside it.

**Why.** Whether a second worker is worth it depends on how long runs already queue, and whether
load goes with failed runs can only be answered from figures recorded at the time. Both are
payload additions: no schema change, and older events read as no wait and no load.

**One sample, about one second.** `start.busy` is one `os.cpus()` sample of `loadSampleMs`
(default 1000 ms) taken under the lock before the first check, so it is not part of `waitedMs`.
`end.busy` spans the end of that sample to the end of the run from two snapshots, with no second
sleep. Two half-second samples were the alternative; a single sample keeps the added delay at one
second per run. `os.loadavg()` is not used: it reads 0 on Windows.

**Evidence only.** No gate, hint, or flake rule reads these figures. Since 2026-12-10 two
things do (notes below): `orch metrics` reports them, and `busyReason` decides the one verify
rerun. Counting children and
controllers reads PIDs from runner files for liveness only (`alive`), never to signal anything.

_Note of 2026-12-10:_ each point also carries `otherChildRepos`, and `orch metrics` reads the
load figures for `failureByLoad` and `failureByCompany`; both stay evidence
([2026-12-10-company-of-other-children-is-evidence](2026-12-10-company-of-other-children-is-evidence.md)).

_Note of 2026-12-10 (ticket 0455):_ one thing now decides from the load: `orch verify` reruns a
failed run once when the pure rule `busyReason` calls its recorded load busy
([2026-12-10-verify-reruns-once-under-load](2026-12-10-verify-reruns-once-under-load.md)). No
gate, hint, or flake rule reads it, and the rerun's `verification.started` carries
`waitedMs: 0` with `rerunOf` and `rerunReason`.

**Compatibility.** Older and newer builds share one `verify.lock`. `verifyQueueState` still reads
`startedAt`, so an older lock (only `pid` and `startedAt`, its request time) still parses and
blocks. Because the lock text now differs per write attempt, release compares against the text
the winning attempt wrote.
