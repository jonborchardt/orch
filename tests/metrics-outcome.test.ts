/** `orch metrics` corrective outcome and the raw and adjusted unattended trend (ticket 0385). */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { INTERVENTION_CLASSES } from '../src/core/intervention.ts';
import { MAX_ROUNDS_REASON } from '../src/core/workflow.ts';
import { type Metrics, metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs, ticketCauses } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

// Monday 2026-01-05 00:00 UTC.
const T0 = Date.parse('2026-01-05T00:00:00.000Z');
const MIN = 60_000;
const DAY = 1440;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const R = 'orch-runner';
const ALPHA = 'github.com/acme/alpha';

type Ev = [min: number, type: string, payload?: Record<string, unknown>, actor?: string];

/** A finished job created 30 minutes before `finished`; controller-run unless `runner` is false. */
function job(
  store: TempStore,
  finished: number,
  evs: Ev[],
  o: { runner?: boolean; ticketId?: number; merged?: boolean } = {},
): string {
  const { id } = createJob(store, {
    title: 'J',
    description: 'Seeded',
    repo: ALPHA,
    repoPath: '/repos/x',
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({
      createdAt: at(finished - 30),
      status: 'completed',
      completedAt: at(finished),
      ticketId: o.ticketId ?? null,
      ...(o.merged === true ? { prState: 'merged' } : {}),
    })
    .where(eq(jobs.id, id))
    .run();
  const all: Ev[] = [
    ...(o.runner === false ? [] : [[finished - 29, 'runner.session', { seconds: 60 }, R] as Ev]),
    ...evs,
  ];
  for (const [min, type, payload, actor] of all) {
    appendEvent(store.db, id, type, payload ?? {}, actor ?? 'claude-session', at(min));
  }
  return id;
}
const merged = (min: number): Ev => [min, 'pr.merged', { ok: true, mergeCommit: 'c0ffee' }, R];
const blocked = (min: number): Ev => [
  min,
  'job.blocked',
  { reason: MAX_ROUNDS_REASON, from: 'review' },
];
const newTicket = (store: TempStore) =>
  createTicket(store, { title: 'T', type: 'bug', body: 'b', repo: 'r', repoPath: '/r' }).id;
const cause = (store: TempStore, ticketId: number, jobId: string, status: string) =>
  store.db
    .insert(ticketCauses)
    .values({
      ticketId,
      jobId,
      status: status as 'confirmed',
      basis: 'seeded',
      createdAt: at(0),
      updatedAt: at(0),
    })
    .run();

describe('corrective outcome', () => {
  let store: TempStore;
  const t: Record<string, number> = {};
  const FIX = 2 * DAY;

  beforeAll(() => {
    store = tempStore();
    t['fix'] = newTicket(store);
    t['suspected'] = newTicket(store);
    t['rejected'] = newTicket(store);
    // Day 1: four review-budget escalations; the rule filed the fix ticket from the third.
    const before = [0, 1, 2, 3].map((k) => DAY + k * 60);
    const b = before.map((f) => job(store, f, [blocked(f - 5)]));
    appendEvent(
      store.db,
      b[2] ?? '',
      'corrective.decision',
      {
        kind: 'file',
        reason: null,
        cause: 'review-budget',
        class: 'recoverable',
        jobs: 3,
        ticket: t['fix'],
      },
      R,
      at(DAY + 121),
    );
    cause(store, t['suspected'], b[3] ?? '', 'suspected');
    cause(store, t['rejected'], b[0] ?? '', 'rejected');
    // The fix merges at day 2, on a job no controller ran.
    job(store, FIX, [merged(FIX)], { runner: false, ticketId: t['fix'], merged: true });
    // Day 3: ten jobs after the fix; the first stops for an orch defect, the rest merge.
    for (let k = 0; k < 10; k++) {
      const f = 3 * DAY + k * 60;
      job(
        store,
        f,
        k === 0
          ? [[f - 5, 'runner.stopped', { code: 'error', stage: 'review' }, R]]
          : [merged(f - 5)],
      );
    }
  });
  afterAll(() => {
    store.cleanup();
  });

  it('splits at the fix, says stopped, and names the cause that rose beside it (AC1, AC4)', () => {
    const m = metrics(store);
    expect(m.attribution.outcomes).toEqual([
      {
        cause: 'review-budget',
        class: 'recoverable',
        ticket: t['fix'],
        fixedAt: at(FIX),
        before: { jobs: 4, incidents: 4, rate: 1 },
        after: { jobs: 10, incidents: 0, rate: 0 },
        verdict: 'stopped',
        alongside: ['orch-defect'],
      },
      {
        cause: 'review-budget',
        class: 'recoverable',
        ticket: t['suspected'],
        fixedAt: null,
        before: { jobs: 14, incidents: 4, rate: 4 / 14 },
        after: { jobs: 0, incidents: 0, rate: null },
        verdict: 'too early',
        alongside: [],
      },
    ]);
    const text = formatMetrics(m);
    expect(text).toContain('Corrective outcome');
    const line = text.split('\n').find((l) => l.includes(`ticket ${String(t['fix'])},`));
    expect(line).toContain('review-budget');
    expect(line).toContain('stopped, alongside orch-defect');
  });

  it('links both kinds, never a rejected cause row (AC2)', () => {
    const tickets = metrics(store).attribution.outcomes.map((o) => o.ticket);
    expect(tickets).toEqual([t['fix'], t['suspected']]);
    expect(tickets).not.toContain(t['rejected']);
  });

  it('puts every job after a fix merged before --since, linked from outside the period (AC5)', () => {
    const [o] = metrics(store, { since: at(FIX + 60) }).attribution.outcomes;
    expect(o).toMatchObject({
      ticket: t['fix'],
      before: { jobs: 0, incidents: 0, rate: null },
      after: { jobs: 10, incidents: 0, rate: 0 },
      verdict: 'stopped',
      alongside: [],
    });
  });

  it('puts every job before a fix merged at --until: too early (AC5)', () => {
    const [o] = metrics(store, { until: at(FIX) }).attribution.outcomes;
    expect(o).toMatchObject({
      ticket: t['fix'],
      before: { jobs: 4, incidents: 4 },
      after: { jobs: 0, incidents: 0, rate: null },
      verdict: 'too early',
    });
  });

  it('orch metrics --json and text carry the outcome (AC1, AC7)', () => {
    const cwd = tempDir();
    const data = json<Metrics>(orch(store.home, cwd, ['metrics', '--json']));
    expect(data.attribution.outcomes).toEqual(metrics(store).attribution.outcomes);
    expect(data.attribution.unattendedTrend).toEqual(metrics(store).attribution.unattendedTrend);
    const text = orch(store.home, cwd, ['metrics']).out;
    expect(text).toContain('Corrective outcome (');
    expect(text).toContain('Unattended trend (');
  });
});

describe('unattended trend, raw and adjusted', () => {
  let store: TempStore;
  let attendedOnly = '';

  beforeAll(() => {
    store = tempStore();
    // Week 1: unattended; stopped for an acceptance item (inherently human, excluded); review budget.
    job(store, 60, [merged(55)]);
    job(store, DAY, [[DAY - 5, 'runner.stopped', { code: 'awaiting-acceptance', stage: 'pr' }, R]]);
    job(store, 2 * DAY, [blocked(2 * DAY - 5)]);
    // Week 2: attended only because the controller did not merge it; no incident.
    attendedOnly = job(store, 8 * DAY, []);
  });
  afterAll(() => {
    store.cleanup();
  });

  const total = (m: Metrics) => {
    const weeks = Object.values(m.attribution.unattendedTrend);
    const add = (f: (w: (typeof weeks)[number]) => number) => weeks.reduce((a, w) => a + f(w), 0);
    return {
      raw: Object.fromEntries(INTERVENTION_CLASSES.map((k) => [k, add((w) => w.byClass[k].raw)])),
      adjusted: Object.fromEntries(
        INTERVENTION_CLASSES.map((k) => [k, add((w) => w.byClass[k].adjusted)]),
      ),
      n: add((w) => w.unattended.n),
      of: add((w) => w.unattended.of),
      adjustedOf: add((w) => w.adjusted.of),
      excluded: add((w) => w.adjusted.excluded),
    };
  };

  it('sums to the raw readings; adjusted differs only by the excluded jobs (AC6)', () => {
    const m = metrics(store);
    expect(Object.keys(m.attribution.unattendedTrend)).toEqual(['2026-01-05', '2026-01-12']);
    const s = total(m);
    expect(s.raw).toEqual(
      Object.fromEntries(INTERVENTION_CLASSES.map((k) => [k, m.attribution.byClass[k].incidents])),
    );
    expect([s.n, s.of]).toEqual([m.unattended.n, m.unattended.of]);
    expect([s.adjustedOf, s.excluded]).toEqual([
      m.unattended.adjusted.of,
      m.unattended.adjusted.excluded,
    ]);
    expect(s.adjusted).toEqual({ ...s.raw, 'inherently-human': 0 });
    expect(m.attribution.unattendedTrend['2026-01-05']).toMatchObject({
      unattended: { n: 1, of: 3 },
      adjusted: { n: 1, of: 2, excluded: 1 },
    });
  });

  it('an inherently-human incident on an attended job changes adjusted only (AC6)', () => {
    const was = metrics(store);
    appendEvent(
      store.db,
      attendedOnly,
      'runner.stopped',
      { code: 'awaiting-acceptance', stage: 'pr' },
      R,
      at(8 * DAY - 5),
    );
    const now = metrics(store);
    const [a, b] = [total(was), total(now)];
    expect(b.raw['inherently-human']).toBe((a.raw['inherently-human'] ?? 0) + 1);
    expect(b.adjusted['inherently-human']).toBe(a.adjusted['inherently-human']);
    expect(now.unattended.adjusted.of).toBe(was.unattended.adjusted.of - 1);
    expect(now.attribution.unattendedTrend['2026-01-12']?.adjusted).toEqual({
      n: 0,
      of: 0,
      excluded: 1,
    });
    const { n, of, rate } = now.unattended;
    expect({ n, of, rate }).toEqual({
      n: was.unattended.n,
      of: was.unattended.of,
      rate: was.unattended.rate,
    });
  });

  it('prints none for an empty outcome and an empty trend (AC7)', () => {
    const text = formatMetrics(metrics(store, { since: at(100 * DAY) }));
    expect(text).toContain(
      "Corrective outcome (incidents before and after each linked ticket's first merge): none",
    );
    expect(text).toContain(
      'Unattended trend (by finish week, UTC Monday; incidents raw/adjusted): none',
    );
  });
});
