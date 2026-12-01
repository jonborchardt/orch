/** `orch metrics` corrective rates: recorded causes over merged cohort jobs (ticket 0275). */
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import type { TicketType } from '../src/core/tickets.ts';
import { type Metrics, metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs, ticketCauses } from '../src/storage/schema.ts';
import { addTicketCause, createTicket, setTicketCauseStatus } from '../src/storage/tickets.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
beforeAll(() => {
  store = tempStore();
});
afterAll(() => {
  store.cleanup();
});

const ticket = (type: TicketType = 'bug') =>
  createTicket(store, { title: 'T', type, body: 'b', repo: 'r', repoPath: '/r' }).id;

/** A completed job of a ticket of `type` (none when null); merged at `mergedAt` unless null. */
function job(type: TicketType | null, mergedAt: string | null): string {
  const { id } = createJob(store, {
    title: 'J',
    description: 'Seeded',
    repo: 'github.com/acme/alpha',
    repoPath: '/repos/alpha',
    baseBranch: 'main',
  });
  const at = mergedAt ?? '2026-01-01T00:00:00.000Z';
  store.db
    .update(jobs)
    .set({
      status: 'completed',
      completedAt: at,
      ticketId: type === null ? null : ticket(type),
      prState: mergedAt === null ? null : 'merged',
    })
    .where(eq(jobs.id, id))
    .run();
  appendEvent(store.db, id, 'job.completed', {}, null, at);
  if (mergedAt !== null) appendEvent(store.db, id, 'pr.merged', { ok: true }, null, mergedAt);
  return id;
}

const rate = (n: number, of: number) => ({ n, of, per100: of === 0 ? null : (100 * n) / of });
const rates = (c: [number, number], ci: [number, number]) => ({
  confirmed: rate(...c),
  confirmedOrInferred: rate(...ci),
});

describe('corrective tickets per 100 merged jobs', () => {
  beforeAll(() => {
    // Thursday 2026-01-01 is in the week of Monday 2025-12-29; Tuesday 2026-01-06 in 2026-01-05's.
    const j1 = job('feature', '2026-01-01T10:00:00.000Z');
    const j2 = job('feature', '2026-01-01T11:00:00.000Z');
    const j3 = job('bug', '2026-01-06T10:00:00.000Z');
    const j4 = job(null, '2026-01-06T11:00:00.000Z');
    job('feature', null); // completed, never merged: in no denominator
    const confirmed = ticket();
    addTicketCause(store, confirmed, {
      job: { id: j1 },
      status: 'confirmed',
      category: 'stranded-state',
    });
    addTicketCause(store, confirmed, { job: { id: j2 }, status: 'confirmed' });
    addTicketCause(store, ticket(), { job: { id: j3 }, status: 'inferred' });
    addTicketCause(store, ticket(), { job: { id: j4 }, category: 'security' });
    const rejected = ticket();
    addTicketCause(store, rejected, {
      job: { id: j3 },
      status: 'confirmed',
      category: 'presentation',
    });
    setTicketCauseStatus(store, rejected, j3, 'rejected');
  });

  it('counts distinct confirmed and inferred tickets over merged jobs, by group (AC7, AC8)', () => {
    expect(metrics(store).correctives).toEqual({
      mergedJobs: 4,
      // One ticket with causes on two jobs is one corrective; the rejected cause is in no figure.
      ...rates([1, 4], [2, 4]),
      suspected: 1,
      byCategory: {
        'stranded-state': rates([1, 4], [1, 4]),
        uncategorized: rates([1, 4], [2, 4]),
      },
      byType: {
        bug: rates([0, 1], [1, 1]),
        feature: rates([1, 2], [1, 2]),
        none: rates([0, 1], [0, 1]),
      },
      byPeriod: {
        '2025-12-29': rates([1, 2], [1, 2]),
        '2026-01-05': rates([0, 2], [1, 2]),
      },
    });
    // Filters apply through the corrected job.
    const bug = metrics(store, { type: 'bug' }).correctives;
    expect([bug.mergedJobs, bug.confirmedOrInferred]).toEqual([1, rate(1, 1)]);
  });

  it('is n/a with 0 of 0 when no cohort job merged (AC9)', () => {
    const m = metrics(store, { until: '2025-01-01T00:00:00.000Z' });
    expect(m.correctives).toEqual({
      mergedJobs: 0,
      ...rates([0, 0], [0, 0]),
      suspected: 0,
      byCategory: {},
      byType: {},
      byPeriod: {},
    });
    expect(formatMetrics(m)).toContain(
      'Corrective tickets per 100 merged jobs (0 merged): confirmed 0 of 0 (n/a), confirmed or inferred 0 of 0 (n/a)',
    );
  });

  it('prints each figure as n of m beside the rate, as --json says, and writes nothing (AC10)', () => {
    const cwd = tempDir();
    const rows = () =>
      [jobs, ticketCauses].map((t) => store.db.select({ n: count() }).from(t).get()?.n);
    const before = rows();
    const text = orch(store.home, cwd, ['metrics']);
    const data = json<Metrics>(orch(store.home, cwd, ['metrics', '--json']));
    expect(text.code).toBe(0);
    expect(data.correctives).toEqual(metrics(store).correctives);
    expect(text.out.trimEnd()).toBe(formatMetrics(data));
    for (const line of [
      'Corrective tickets per 100 merged jobs (4 merged): confirmed 1 of 4 (25.0), confirmed or inferred 2 of 4 (50.0)',
      '  suspected: 1 (not counted)',
      '    uncategorized: confirmed 1 of 4 (25.0), confirmed or inferred 2 of 4 (50.0)',
      '    bug: confirmed 0 of 1 (0.0), confirmed or inferred 1 of 1 (100.0)',
      '    2026-01-05: confirmed 0 of 2 (0.0), confirmed or inferred 1 of 2 (50.0)',
    ]) {
      expect(text.out).toContain(line);
    }
    expect(rows()).toEqual(before);
  });
});
