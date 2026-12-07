/**
 * `orch metrics` queue liveness (ticket 0386): idle time while a ticket was eligible, runs that
 * ended with one, and ready spans nobody took, each by exact value on one seeded store.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { UNTAKEN_MS } from '../src/core/liveness.ts';
import { type Liveness, type Metrics, metrics } from '../src/ops/metrics.ts';
import { type TempStore, tempStore } from './helpers.ts';
import {
  ALPHA,
  at,
  BETA,
  end,
  GAMMA,
  HOUR,
  job,
  MIN,
  open,
  sessionLog,
  take,
  ticket,
  wait,
} from './queue-fixture.ts';

const H = 60;
/** The cut-off every reading uses, so a span still open has an exact length. */
const UNTIL = at(100 * H);

let store: TempStore;
let alpha: string | null;
let m: Metrics;
let l: Liveness;
let text = '';
const id = { a: 0, taken: 0, other: 0, long: 0, short: 0, afterDep: 0 };

beforeAll(() => {
  store = tempStore();
  // Never ready, or never eligible for alpha's slot.
  const question = ticket(store, ALPHA, 0, { type: 'question' });
  ticket(store, ALPHA, 0, { dependsOn: [question] }); // blocked
  ticket(store, ALPHA, 0, { events: [[50, 'ticket.started', { to: 'in-progress' }]] });
  const worked = ticket(store, ALPHA, 0);
  job(store, ALPHA, 0, { ticketId: worked }); // open, under an unfinished job
  id.other = ticket(store, BETA, 0); // another repository's
  id.taken = ticket(store, ALPHA, 0); // ready, and passed over by the session
  id.a = ticket(store, ALPHA, 230); // becomes ready half way through the second wait

  // Ready spans, in a repository no slot here works.
  id.long = ticket(store, GAMMA, 0, { events: [[30 * H, 'ticket.started']] });
  id.short = ticket(store, GAMMA, 0, { events: [[10 * H, 'ticket.completed']] });
  id.afterDep = ticket(store, GAMMA, 0, {
    dependsOn: [id.short],
    events: [[40 * H, 'ticket.dropped']],
  });

  alpha = sessionLog(store, ALPHA, [
    // Before the slot's first take line: what this session passed over is not recorded.
    open('start', 's0', 0),
    ...wait('s0', 2, 8),
    end('s0', 10, 'finished'),
    open('start', 's1', 100),
    take('s1', 105, id.taken),
    ...wait('s1', 120, 150),
    ...wait('s1', 200, 260),
    end('s1', 270, 'finished'),
  ]);
  m = metrics(store, { until: UNTIL });
  if (m.liveness === null) throw new Error('no liveness block');
  l = m.liveness;
  text = formatMetrics(m);
});
afterAll(() => {
  store.cleanup();
});

describe('queue liveness', () => {
  it('counts a queue wait for exactly the time a ticket was eligible, and 0 with none', () => {
    const row = { slot: alpha, session: 's1' };
    expect(l.idle.waits).toEqual([
      {
        slot: alpha,
        session: 's0',
        from: at(2),
        to: at(8),
        ms: 6 * MIN,
        eligibleMs: null,
        tickets: null,
      },
      // Only a blocked, in-progress, question, other-repository, or already-taken ticket.
      { ...row, from: at(120), to: at(150), ms: 30 * MIN, eligibleMs: 0, tickets: [] },
      { ...row, from: at(200), to: at(260), ms: 60 * MIN, eligibleMs: 30 * MIN, tickets: [id.a] },
    ]);
    expect(l.idle).toMatchObject({ ms: 96 * MIN, eligibleMs: 30 * MIN, n: 2, of: 3 });
    expect(l.coverageFrom).toBe(at(105));
  });

  it('lists a run that ended with a ready ticket, and leaves a run before the first take line out of n', () => {
    expect(l.ends).toEqual({
      count: 1,
      byCode: { finished: 1 },
      n: 1,
      of: 2,
      rows: [
        {
          slot: alpha,
          session: 's1',
          at: at(270),
          code: 'finished',
          reason: 'finished reason',
          tickets: [id.a],
        },
      ],
    });
  });

  it('lists a ready span over 24 hours with why it began and ended, and none under', () => {
    const of = (ticket: number) => l.untaken.rows.filter((r) => r.ticket === ticket);
    expect(of(id.long)).toEqual([
      {
        ticket: id.long,
        repo: GAMMA,
        from: at(0),
        to: at(30 * H),
        ms: 30 * HOUR,
        readyBecause: 'created',
        endedBy: 'taken',
      },
    ]);
    expect(of(id.afterDep)).toMatchObject([
      { from: at(10 * H), to: at(40 * H), readyBecause: 'dependency-done', endedBy: 'closed' },
    ]);
    expect(of(id.short)).toEqual([]);
    // Still ready at the cut-off: measured to it, with no end.
    expect(of(id.taken)).toMatchObject([{ to: null, ms: 100 * HOUR, endedBy: null }]);
    expect(l.untaken.rows.map((r) => r.ticket).sort((x, y) => x - y)).toEqual(
      [id.other, id.taken, id.a, id.long, id.afterDep].sort((x, y) => x - y),
    );
    expect(l.untaken).toMatchObject({
      thresholdMs: UNTAKEN_MS,
      count: 5,
      medianMs: 100 * HOUR - 230 * MIN,
    });
    expect(l.untaken.rows[0]?.ms).toBe(100 * HOUR);
  });

  it('prints the totals, the coverage, and the limits', () => {
    expect(text).toContain(`Queue liveness: covered from ${at(105)}`);
    expect(text).toContain(
      '  idle in queue waits: 1.6h, with an eligible ticket 30.0m (2 of 3 waits covered)',
    );
    expect(text).toContain('eligible unknown; tickets unknown');
    expect(text).toContain(
      '  runs ended with an eligible ticket: 1 (1 of 2 ends covered); by code: finished 1',
    );
    expect(text).toContain(
      '  ready over 24 hours and not taken: 5 spans, median 96.2h, P90 100.0h',
    );
    expect(text).toContain(
      `ticket ${String(id.long)} (${GAMMA}): ${at(0)} to ${at(30 * H)}, 30.0h`,
    );
    expect(text).toContain('  limits: readiness is replayed from ticket events and job rows');
    // Text shows the ten longest; --json has every row.
    const rows = Array.from({ length: 12 }, () => l.untaken.rows[0] ?? []).flat();
    const long = formatMetrics({
      ...m,
      liveness: { ...l, untaken: { ...l.untaken, count: 12, rows } },
    });
    expect(long.split('\n').filter((line) => line.startsWith('    ticket '))).toHaveLength(10);
    expect(long).toContain('(the 10 longest)');
  });
});
