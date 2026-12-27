# The verify lock serves waiters in the order they asked

Ticket 0732. With three controllers running, a job waited 40 minutes for the verify lock while
runs requested after it went first: a waiter got the lock by winning a poll race, and a new
arrival that found the lock free took it past everyone queued. `verify-queue/` also kept entries
of processes that had ended weeks before.

**Decision.** In `src/ops/verify-lock.ts`:

- **Order.** A process creates the lock file only when no other live queue entry sorts before its
  own: by `since` (when it joined the queue), ties by `pid` (`before`, the one comparison, also
  used for `ahead`). A process with no entry yet that finds any live entry writes its own and
  waits, even when the lock file is free at that instant. Any waiter may delete a dead holder's
  lock; only the first in order creates the new one.
- **Liveness.** An entry is live when its `pid` is running and its file was modified within
  `WAITER_GRACE_MS` (60 s; the default poll is 1 s). A waiter touches its entry on every poll
  (`utimes`, so a reader never sees it half written) and writes it again with the same `since` if
  it is gone. The PID alone is not enough: a dead waiter's PID may belong to another process.
- **Removal.** `acquireVerifyLock` deletes every entry that is not live, on every call and every
  poll. A fresh file that does not parse is being written and is left alone. Read paths
  (`verifyQueueState`: `orch verify show`, the plan, the dashboard) ignore such entries and delete
  nothing.
- **Place.** `VerifyQueueState.ahead` is the number of live entries before the job's own, and the
  waiter's stderr notice says it (`..., 2 queued ahead of this one; ...`). `onWait` is also called
  when the lock is free and an earlier waiter goes first; it then names no holder.

**Why files and a heartbeat.** The queue was already files next to the lock; ordering by them
needs no schema, daemon, command, or flag. A process start-time identity per entry was the
alternative to the heartbeat; the touch is one call per poll and also restores a deleted entry.

**Older builds.** An older `orch` sharing the lock still races, takes a free lock without
queueing, and does not touch its entries: after the grace this build neither orders them nor
shows them as queued, and deletes their files. They did not keep the order anyway. Jobs run the
installed build, so this lasts until the next rebuild from `main`.

**Limits.**

- A live waiter that does not poll for longer than the grace (the machine slept, the process was
  suspended, a lease renewal blocked) is not ordered until its next poll, when it takes its place
  again with its original `since`. In that window a later asker may go first: one run out of
  order, never a block.
- `since` is one machine's clock in milliseconds. A step backwards can sort a later asker first;
  a step larger than the grace makes entries look stale or fresh until the next poll.
- Two processes that both find the lock free and the queue empty still race for it; neither had
  waited.
- The next in line takes the lock on its own next poll, so up to one poll (1 s) passes idle per
  hand-over.
- No other priority (ticket rank, repository, job age) is considered.
