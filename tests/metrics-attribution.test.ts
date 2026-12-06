/** `orch metrics` attribution readings: incidents by class, cause, and week; the adjusted rate (ticket 0383). */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { MAX_ROUNDS_REASON } from '../src/core/workflow.ts';
import { type Metrics, metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs, ticketCauses, tickets } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

// Monday 2026-01-05 00:00 UTC; the next week starts at day 7.
const T0 = Date.parse('2026-01-05T00:00:00.000Z');
const MIN = 60_000;
const DAY = 1440;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const R = 'orch-runner';
const PERSON = 'dashboard';
const ALPHA = 'github.com/acme/alpha';
const BETA = 'github.com/acme/beta';

type Ev = [min: number, type: string, payload?: Record<string, unknown>, actor?: string];

let store: TempStore;
/** A completed controller-run job finished at `finished`, with `evs` after its session event. */
function job(finished: number, evs: Ev[], repo = ALPHA): string {
  const { id } = createJob(store, {
    title: 'J',
    description: 'Seeded',
    repo,
    repoPath: '/repos/x',
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(finished - 30), status: 'completed', completedAt: at(finished) })
    .where(eq(jobs.id, id))
    .run();
  const all: Ev[] = [[finished - 29, 'runner.session', { seconds: 60 }, R], ...evs];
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
const ticket = () =>
  createTicket(store, { title: 'T', type: 'bug', body: 'b', repo: 'r', repoPath: '/r' }).id;
const cause = (ticketId: number, jobId: string, status: string) =>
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

const ids: Record<string, string> = {};
const t: Record<string, number> = {};
const WEEK1 = { since: at(0), until: at(7 * DAY) };

beforeAll(() => {
  store = tempStore();
  // Week 1: one unattended job, one stopped for an acceptance item, one at the review budget.
  ids['unattended'] = job(60, [merged(55)]);
  ids['acceptance'] = job(DAY, [
    [DAY - 5, 'runner.stopped', { code: 'awaiting-acceptance', stage: 'pr' }, R],
  ]);
  // Blocked, stopped, resumed: one incident. The head is recorded only by `ci.observed`, which
  // the other readings never load, and is the same when the build completes after the resume.
  const sunday = 7 * DAY - 60; // Sunday 2026-01-11 23:00
  ids['review'] = job(sunday, [
    [sunday - 20, 'ci.observed', { head: 'h1', outcome: 'success' }, R],
    blocked(sunday - 19),
    [sunday - 18, 'runner.stopped', { code: 'needs-human', stage: 'review' }, R],
    [
      sunday - 17,
      'job.resumed',
      { to: 'build', choice: { kind: 'resume', label: 'Resume build' } },
      PERSON,
    ],
    [sunday - 16, 'stage.completed', { stage: 'build' }],
    merged(sunday - 10),
  ]);
  // Week 2: five more unanswered review-budget escalations, one a day; one orch defect.
  for (let d = 0; d < 5; d++)
    ids[`r${String(d)}`] = job((8 + d) * DAY, [blocked((8 + d) * DAY - 5)]);
  ids['defect'] = job(8 * DAY, [[8 * DAY - 5, 'runner.stopped', { code: 'error' }, R]]);
  // Another repository, in week 2.
  ids['beta'] = job(9 * DAY, [blocked(9 * DAY - 5)], BETA);

  // Corrective tickets: a cause on r0, a rejected cause on r1, a ticket whose origin is r2.
  t['caused'] = ticket();
  t['rejected'] = ticket();
  t['origin'] = ticket();
  cause(t['caused'], ids['r0'] ?? '', 'suspected');
  cause(t['rejected'], ids['r1'] ?? '', 'rejected');
  store.db
    .update(tickets)
    .set({ originJob: ids['r2'] ?? '' })
    .where(eq(tickets.id, t['origin']))
    .run();
});
afterAll(() => {
  store.cleanup();
});

describe('attribution readings', () => {
  it('counts blocked, stopped, and resumed as one incident, by class (AC1)', () => {
    const m = metrics(store, WEEK1);
    expect(m.jobs.controllerRun).toBe(3);
    expect(m.attribution.byClass).toEqual({
      'inherently-human': { incidents: 1, perJob: 1 / 3 },
      recoverable: { incidents: 1, perJob: 1 / 3 },
      unnecessary: { incidents: 0, perJob: 0 },
      'system-defect': { incidents: 0, perJob: 0 },
      external: { incidents: 0, perJob: 0 },
      unknown: { incidents: 0, perJob: 0 },
    });
    expect(metrics(store, { since: at(100 * DAY) }).attribution.byClass.unknown).toEqual({
      incidents: 0,
      perJob: null,
    });
  });

  it('leaves the raw rate as it is and excludes the inherently-human-only job (AC4)', () => {
    const m = metrics(store, WEEK1);
    expect(m.unattended).toMatchObject({ n: 1, of: 3, rate: 1 / 3 });
    expect(m.unattended.adjusted).toEqual({ n: 1, of: 2, rate: 0.5, excluded: 1 });
    const lines = formatMetrics(m).split('\n');
    const raw = lines.indexOf('Unattended completion: 1 of 3 (33.3%)');
    expect(raw).toBeGreaterThan(0);
    expect(lines[raw + 1]).toMatch(/^Adjusted unattended completion: 1 of 2 \(50\.0%\)/);
  });

  it('sorts causes, links corrective tickets, caps the jobs, and counts unchanged heads (AC2)', () => {
    const m = metrics(store, { repo: ALPHA });
    expect(m.attribution.byCause.map((c) => [c.cause, c.incidents])).toEqual([
      ['review-budget', 6],
      ['acceptance-item', 1],
      ['orch-defect', 1],
    ]);
    const [review] = m.attribution.byCause;
    expect(review).toEqual({
      cause: 'review-budget',
      class: 'recoverable',
      incidents: 6,
      repos: [ALPHA],
      stages: ['review'],
      resolution: { choices: { 'Resume build': 1 }, unchanged: 1, unresolved: 5 },
      correctiveTickets: [t['caused'], t['origin']],
      // Most recent finish first: r4 (day 12) to r0 (day 8); the week-1 job is past the cap.
      jobs: ['r4', 'r3', 'r2', 'r1', 'r0'].map((k) => ids[k]),
    });
    expect(m.attribution.byCause[1]).toMatchObject({
      repos: [ALPHA],
      stages: ['pr'],
      resolution: { choices: {}, unchanged: 0, unresolved: 1 },
      correctiveTickets: [],
      jobs: [ids['acceptance']],
    });
  });

  it('buckets incidents by the UTC week of the finish; Sunday is in its Monday week (AC5)', () => {
    const zero = {
      'inherently-human': 0,
      recoverable: 0,
      unnecessary: 0,
      'system-defect': 0,
      external: 0,
      unknown: 0,
    };
    const { trend } = metrics(store, { repo: ALPHA }).attribution;
    expect(Object.keys(trend)).toEqual(['2026-01-05', '2026-01-12']);
    expect(trend['2026-01-05']).toEqual({ ...zero, 'inherently-human': 1, recoverable: 1 });
    expect(trend['2026-01-12']).toEqual({ ...zero, recoverable: 5, 'system-defect': 1 });
  });

  it('narrows every new field by the window and the repository (AC6)', () => {
    const week1 = metrics(store, WEEK1).attribution;
    expect(week1.byCause.flatMap((c) => c.jobs).sort()).toEqual(
      [ids['acceptance'], ids['review']].sort(),
    );
    expect(Object.keys(week1.trend)).toEqual(['2026-01-05']);
    const alpha = metrics(store, { repo: ALPHA, since: at(7 * DAY) });
    expect(alpha.attribution.byCause.flatMap((c) => c.repos)).not.toContain(BETA);
    expect(alpha.attribution.byCause.flatMap((c) => c.jobs)).not.toContain(ids['beta']);
    expect(alpha.attribution.byClass.recoverable.incidents).toBe(5);
    expect(alpha.unattended.adjusted).toEqual({ n: 0, of: 6, rate: 0, excluded: 0 });
    const beta = metrics(store, { repo: BETA }).attribution;
    expect(beta.byCause).toMatchObject([{ cause: 'review-budget', jobs: [ids['beta']] }]);
    expect(Object.keys(beta.trend)).toEqual(['2026-01-12']);
    expect(beta.trend['2026-01-12']?.recoverable).toBe(1);
  });

  it('orch metrics --json carries each cause with real cohort job ids, as the text prints (AC3)', () => {
    const cwd = tempDir();
    const r = orch(store.home, cwd, ['metrics', '--json']);
    expect(r.code).toBe(0);
    const data = json<Metrics>(r);
    expect(data.attribution).toEqual(metrics(store).attribution);
    const known = new Set(Object.values(ids));
    const listed = data.attribution.byCause.flatMap((c) => c.jobs);
    expect(listed.length).toBeGreaterThan(0);
    for (const id of listed) expect(known).toContain(id);
    const text = orch(store.home, cwd, ['metrics']).out;
    expect(text).toContain('Incidents by cause:');
    expect(text).toContain(
      `  review-budget (recoverable): 7; repos ${ALPHA}, ${BETA}; stages review`,
    );
    expect(text).toContain('Incident trend (by finish week, UTC Monday):');
    expect(text).toContain('  2026-01-05: ');
  });
});
