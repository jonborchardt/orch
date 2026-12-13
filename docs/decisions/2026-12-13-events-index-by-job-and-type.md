# Events are indexed by job and type, so the board reads only the newest event per type

Ticket 0491, after ticket 0488 (decision [2026-12-13-dashboard-read-caches](2026-12-13-dashboard-read-caches.md), which caches the board's reads by `Store.dataVersion`).

**Decision.** `events` gets a second index, `events_job_type_idx (jobId, type, id)`, beside
`events_job_idx (jobId, id)`, which stays. `latestEventsByJob` in `src/storage/events.ts` reads
only the row with the highest id per (job, type) (`id IN (SELECT max(id) ... GROUP BY jobId,
type)`), which the new index answers without touching the table, instead of loading every event of
the listed types and keeping the last in JavaScript. The other per-type reads by `jobId IN (...)`
(`eventsByJob` with types, `mergeRecordedFor`) use the same index unchanged. Every caller gets the
same map as before; `GET /api/jobs` answers the same bytes (`tests/server-board-golden.test.ts`).

**Why.** `GET /api/jobs` (`board`) is polled by every dashboard tab, and `orch ui` is one thread:
while it runs, `GET /api/session` and the rest wait. Its three `events` reads by `jobId IN (...)`
walked `events_job_idx` over every event of every listed job and read each row to test its type:
70 to 250 ms each under load whatever types they asked for. The blocker read loaded 6,783 rows,
mostly `ci.observed` with large payloads, to keep 1,011. Measured on a copy of the real database
(452 jobs, 45.9k events) while the full test suite ran, the same burst of five dashboard requests
against the old and the new build side by side: the blocker read went from 237 to 33 ms median,
`pr.merged` from 112 to 17 ms, the acceptance read from 117 to 7 ms, and the handler from 751 to
233 ms. A query rewrite without the index was measured first and left the two other reads at
about 65 ms each idle and the blocker read at about 87 ms, short of the target.

**Cost.** One more B-tree insert per event written, and the index's size: 1.7 MB at 45.9k events
(the table is 13.7 MB, `events_job_idx` 1.3 MB). The migration builds it once, on the first open
by the new build, after `openStoreWithBackup` has backed the database up. `eventsOfType` still
scans the table (the index leads with `jobId`); its note stands.
