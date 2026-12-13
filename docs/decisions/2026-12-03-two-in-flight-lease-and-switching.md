# Two tickets in flight: the `ci` lease, the child slot, and a run that ends

Superseded in part: "`nextChild` ... is the one rule" by `2026-12-12-n-children-on-one-repository.md` (`childSlots` in `src/core/child-slot.ts` is the rule; `nextChild` remains as `childSlots` with one slot).

Ticket 0352, step 3 of `docs/ci-overlap.md`. Nothing admits a second ticket yet (ticket 0289); a
session holds two entries only in a record a test writes.

**The `ci` lease.** While the session record holds two entries, every CI read of an entry claims
the job, makes one `reconcileCi` read, and releases, as `observeCi` does for passed-over jobs. A
job with no child is then unheld between steps, which is what stop, resume, and crash recovery
with two jobs assume. A session with one entry keeps the visit-long lease (claimed in `place`,
released in `endVisit`), so its `job.claimed` and `job.released` events and their order are what
they always were. A visit that began per read stays per read when the session drops to one entry;
the next visit is visit-long. Per read for every session was rejected: it would change the events
of every one-job run, against "with one entry nothing changes". The price is that a person or
another session may claim the unheld job between two reads; the next read then ends the entry as
`ownership`, as a foreign lease always did, and never takes the job over.

**The child slot.** `nextChild` in `src/core/child-slot.ts` is the one rule: among the entries
whose job needs a session, the other job first when a child just exited, else admission order. It
is asked in one place, `runLoop`, after every due entry was stepped, and only for the entries a
step found needing a session in that pass; the loop awaits the child to its exit before it asks
again, and `runChild` refuses to start while `session.child` is set. `stepOthers` (the polls of a
running child and of `waitOut`) never launches. "Just exited" holds for the one decision after
the exit, so a later tie goes by admission order.

**A run that ends.** A resumable run-ending result (`RESUMABLE_CODES`) keeps every entry. Any
other ends the session: `settle` records each other entry `blocked` with the same code through
`out` (a `runner.stopped` event, the job released and otherwise untouched) and removes them all
in the one write that adds the results, so no entry is ever on neither list. The other ticket
stays in progress and stranded; the next `orch start` continues it.

**Evidence.** `runner.session` carries `inFlight` (entries when the child started) and
`childWaitMs` (from the first step that found the job needing a session to the pass of the loop
that gave it the slot, so 0 when nothing held the slot; absent when `orch resume` continued an
entry that needed one from its first step, since this process did not see the need arise).
Nothing reads either to decide.

**Note, 2026-12-03.** Where this record says one ticket at a time, a repository whose user setting `maxJobsInFlight` is 2 now has up to two in flight in its `orch start --repo`, still with one Claude child: [2026-12-03-ci-overlap-mode](2026-12-03-ci-overlap-mode.md) (ticket 0289).
