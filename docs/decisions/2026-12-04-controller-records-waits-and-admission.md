# The controller records its waits, takes, and admission refusals on the session log

**Decision.** A slot's `sessions.jsonl` (decision
[2026-11-29-controller-session-log](2026-11-29-controller-session-log.md)) gains three line kinds
beside the run boundaries (`start`, `resume`, `end`), each with `session` (`RunnerSession.id`)
and `at` (ticket 0368, for the evaluation of ticket 0291):

- `wait`: one line when a wait starts (`phase: "start"`) and one when it ends (`phase: "end"`),
  with `wait` (`limit`, `rate`, `outage`, `probe`, `checkout`, `queue`), `reason`, the planned
  `until`, and `ticket` and `job` when the wait holds one up. The end line adds `startedAt`,
  `elapsedSeconds` (by the clock), and `outcome`: `elapsed` or `stopped`, and for the queue wait
  `taken`, `bound`, `nothing-to-wait-for`, or `halted` (a rebuilt `orch` or a bad `factory.json`
  ended the run). A limit, outage, or checkout wait is one `waitOut` call. A queue wait is the
  whole empty-queue wait in a row, from its first tick: never one line per tick.
- `admission`: in a run whose `maxJobsInFlight` is 2, one line per `ci` visit of an entry,
  written when the visit ends (`endVisit`): `ticket`, `job`, `reads`, `admitted` (a second ticket
  was taken during the visit), and `refusedBy`, the distinct reasons none was, in the order first
  seen. Never one line per CI read or per loop pass.
- `take`: one line per ticket the loop takes: `ticket`, `how` (`first`, `again`, `next`), `pick`,
  `admitted` (beside a job waiting for CI), the retake `reason`, and the `outOfOrder` note when
  the area preference reordered the queue (also in `runner.json`, which the next session replaces).

**Refusal names.** Fixed, persisted strings: the `AdmissionFacts` field path of the first
condition of `admits` that failed (`admissionRefusal` in `src/core/admission.ts`), in its order:
`setting`, `repoQueue`, `inFlight`, `job`, `job.stage`, `job.status`, `job.prUrl`, `lastCi`,
`childAlive`, `waiting`, `stop.next`, `stop.now`, `environmentOk`. One more, `no-ticket`: the rule
held and the queue had nothing to take. A name is never renamed; a new condition adds one.

**Reading an `admission` line.** Reasons are kept on the visit of the first entry in flight, the
one `admits` is evaluated for. `refusedBy: []` with `admitted: false` means admission was never
evaluated during that visit: the entry was not first, or the visit ended before the loop got
there. `lastCi` is expected on most lines: the loop passes once before a visit's first read.
`inFlight` follows `admitted: true` on the first entry's visit: with two in flight the rule
refuses a third.

**What is not written.** A visit a killed controller left open writes no `admission` line, and a
wait it left open has no end line: the run's `end` (`interrupted`) closes both for a reader. A
wait an error ended (a lost lock) has no end line either. A run with `maxJobsInFlight` at 1
writes no `admission` lines.

**Evidence only, same file.** `appendSessionEvidence` appends only while the lock is owned and
never throws; a log that cannot be written is said once per run and changes no outcome. Nothing
in the controller reads these lines. `readSessionEvidence` is for tests and reports, under the
same import rule as `readSessionLog`, which still returns run boundaries only, so the
interrupted-run closer and `orch metrics` are unchanged. No table, no job event: a queue wait and
a refusal belong to no job the controller holds.

**Why at the end of the visit.** Writing the refusal when it first happens would survive a kill,
but it would record the routine refusal before the first read and miss later reasons.
