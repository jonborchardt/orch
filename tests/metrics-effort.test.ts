/**
 * `orch metrics` effort against actual (ticket 0358): one sample per merged ticket job, its
 * `startedAt` to `completedAt` against its ticket's current effort.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { type Metrics, metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const MIN = 60_000;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();

let store: TempStore;
const ticket = (effort?: number) =>
  createTicket(store, { title: 'T', body: 'b', repo: 'r', repoPath: '/r', effort }).id;

/** A job finished at minute 1000 that started `minutes` earlier (null: never recorded). */
function job(
  ticketId: number | null,
  minutes: number | null,
  o: { merged?: boolean; cancelled?: boolean; finished?: number } = {},
): void {
  const { id } = createJob(store, {
    title: 'Seeded',
    description: 'Seeded',
    repo: 'github.com/acme/alpha',
    repoPath: '/repos/alpha',
    baseBranch: 'main',
  });
  const end = o.finished ?? 1000;
  store.db
    .update(jobs)
    .set({
      // Not through createJob's ticketId: that claims the ticket, one unfinished job at a time.
      ticketId,
      createdAt: at(0),
      startedAt: minutes === null ? null : at(end - minutes),
      status: o.cancelled ? 'cancelled' : 'completed',
      completedAt: at(end),
    })
    .where(eq(jobs.id, id))
    .run();
  if (o.merged ?? true) {
    const merge = { ok: true, verified: true, mergeCommit: 'c'.repeat(40), ticketId };
    appendEvent(store.db, id, 'pr.merged', merge, 'orch-runner', at(end));
  }
}

beforeAll(() => {
  store = tempStore();
  // 0.05 d = 72 min: 30, 60, 72 (at the estimate), 100, and one with no start time.
  for (const minutes of [100, 30, 72, 60, null]) job(ticket(0.05), minutes);
  // The default (0.075 d = 108 min): two jobs of one ticket are two samples, never summed.
  const twice = ticket();
  job(twice, 200);
  job(twice, 50);
  // 1 d: its only merged job has no start time.
  job(ticket(1), null);
  // Not merged ticket jobs: no verified ticket merge, cancelled, and no ticket.
  job(ticket(0.5), 10, { merged: false });
  job(ticket(0.5), 10, { cancelled: true });
  job(null, 10);
});
afterAll(() => {
  store.cleanup();
});

const ROWS = [
  {
    effort: 0.05,
    estimateHours: 0.05 * 24,
    m: 5,
    n: 4,
    medianMs: 66 * MIN,
    p70Ms: 72 * MIN,
    within: 3,
  },
  {
    effort: 0.075,
    estimateHours: 0.075 * 24,
    m: 2,
    n: 2,
    medianMs: 125 * MIN,
    p70Ms: 200 * MIN,
    within: 1,
  },
  { effort: 1, estimateHours: 24, m: 1, n: 0, medianMs: null, p70Ms: null, within: 0 },
];

describe('orch metrics effort against actual (ticket 0358)', () => {
  it('has one row per effort with merged ticket jobs: m, n, median, nearest-rank P70, within', () => {
    expect(metrics(store).effort).toEqual(ROWS);
  });

  it('respects the cohort filters', () => {
    job(ticket(2), 30, { finished: 5000 });
    expect(metrics(store, { until: at(4000) }).effort).toEqual(ROWS);
    expect(metrics(store, { since: at(4000) }).effort).toEqual([
      { effort: 2, estimateHours: 48, m: 1, n: 1, medianMs: 30 * MIN, p70Ms: 30 * MIN, within: 1 },
    ]);
    expect(formatMetrics(metrics(store, { since: at(9000) }))).toContain(
      'Effort against actual (merged ticket jobs, start to completion): none',
    );
  });

  it('prints one line per row, n of m, n/a without a sample, and the same numbers in JSON', () => {
    const args = ['metrics', '--until', at(4000)];
    const text = orch(store.home, tempDir(), args).out;
    expect(text).toContain(
      [
        'Effort against actual (merged ticket jobs, start to completion):',
        '  0.05 (1.2h): median 1.1h, P70 1.2h (4 of 5), 3 within the estimate',
        '  0.075 (1.8h): median 2.1h, P70 3.3h (2 of 2), 1 within the estimate',
        '  1 (24h): median n/a, P70 n/a (0 of 1), 0 within the estimate',
      ].join('\n'),
    );
    const data = json<Metrics>(orch(store.home, tempDir(), [...args, '--json']));
    expect(data.effort).toEqual(ROWS);
  });
});
