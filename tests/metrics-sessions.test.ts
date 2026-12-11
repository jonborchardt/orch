/**
 * `orch metrics` sessions, delivered tickets per active hour, costs, interventions by source,
 * build split, verification wait, and failure by load (ticket 0298), each by exact value on one
 * seeded store; and the numbers `/api/runs` and `/api/health` share with it.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { runnerPaths } from '../src/core/paths.ts';
import type { TicketType } from '../src/core/tickets.ts';
import { type Metrics, metrics, type RunRow } from '../src/ops/metrics.ts';
import { repoScope } from '../src/ops/repo.ts';
import { median } from '../src/ops/stats.ts';
import { runs } from '../src/server/api.ts';
import { health } from '../src/server/health.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { integrations, jobs, verificationRuns } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

const HOUR = 3_600_000;
const MIN = 60_000;
// Inside the last 720 hours, so `health(store, '720')` sees every row (AC5).
const T0 = Math.floor((Date.now() - 200 * HOUR) / HOUR) * HOUR;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const R = 'orch-runner';
const ALPHA = 'github.com/acme/alpha';
const BETA = 'github.com/acme/beta';

type Ev = [min: number, type: string, payload?: Record<string, unknown>, actor?: string];
const visit = (stage: string, from: number, to: number, end = 'stage.completed'): Ev[] => [
  [from, 'stage.started', { stage }],
  [to, end, { stage }],
];
const session = (buildCommit: string): Ev => [
  5,
  'runner.session',
  { seconds: 60, controllerSession: 's1', buildCommit },
  R,
];
const delivered = (min: number, ticketId: number): Ev => [
  min,
  'pr.merged',
  { ok: true, mergeCommit: 'c0ffee', verified: true, ticketId },
  R,
];
const point = (busy: number) => ({ busy, freeMem: 1, claudeChildren: 0, otherControllers: 0 });
const started = (min: number, runId: number, waitedMs?: number): Ev => [
  min,
  'verification.started',
  waitedMs === undefined ? { runId } : { runId, waitedMs, requestedAt: at(min), waiters: 1 },
];
const completed = (min: number, runId: number, status: string, busy?: number): Ev => [
  min,
  'verification.completed',
  busy === undefined
    ? { runId, status }
    : { runId, status, load: { cpus: 8, start: point(busy), end: point(busy) } },
];

let store: TempStore;
let n = 0;
function job(over: Partial<typeof jobs.$inferInsert>, evs: Ev[]): string {
  n += 1;
  const repo = over.repo ?? ALPHA;
  const { id } = createJob(store, {
    title: `Job ${String(n)}`,
    description: 'Seeded',
    repo,
    repoPath: `/repos/${repo.split('/').at(-1) ?? ''}`,
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(0), ...over })
    .where(eq(jobs.id, id))
    .run();
  for (const [min, type, payload, actor] of [...evs].sort((a, b) => a[0] - b[0])) {
    appendEvent(store.db, id, type, payload ?? {}, actor ?? 'claude-session', at(min));
  }
  return id;
}
const ticket = (type: TicketType) =>
  createTicket(store, { title: 'T', type, body: 'b', repo: 'r', repoPath: '/r' }).id;
const run = (jobId: string, status: string, from: number, to: number): number =>
  store.db
    .insert(verificationRuns)
    .values({
      jobId,
      head: 'a',
      tree: 't',
      dirty: [],
      configFingerprint: 'f',
      policySource: 'baseline',
      status: status as 'passed',
      startedAt: at(from),
      completedAt: at(to),
    })
    .returning({ id: verificationRuns.id })
    .get().id;
const integration = (jobId: string, status: string, from: number, to: number) =>
  store.db
    .insert(integrations)
    .values({
      jobId,
      status: status as 'merged',
      fromHead: 'a',
      baseRef: 'main',
      baseSha: 'b',
      startedAt: at(from),
      completedAt: at(to),
    })
    .run();

type Entry = [kind: string, session: string | null, min: number, build: string, end?: string];
function sessionLog(identity: string, entries: Entry[]): string {
  const key = repoScope(identity, null)?.key ?? '';
  const file = runnerPaths(store.paths, key).log;
  mkdirSync(dirname(file), { recursive: true });
  const line = ([kind, s, min, build, code]: Entry) =>
    JSON.stringify({
      kind,
      session: s,
      at: at(min),
      pid: 1,
      build,
      mode: 'queue',
      scope: identity,
      ticket: null,
      ...(code === undefined ? {} : { code, reason: `${code} reason` }),
    });
  writeFileSync(file, entries.map(line).join('\n') + '\n');
  return key;
}

let alpha = '';
let beta = '';
const row = (over: Partial<RunRow> & Pick<RunRow, 'startedAt'>): RunRow => ({
  slot: alpha,
  session: 's1',
  scope: ALPHA,
  mode: 'queue',
  build: 'aaa111',
  endedAt: null,
  activeMs: null,
  childMs: null,
  noChildMs: null,
  code: null,
  ...over,
});
const byStart = (rows: RunRow[] | null) =>
  [...(rows ?? [])].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
const ROWS: RunRow[] = [];

beforeAll(() => {
  store = tempStore();
  const [t1, t2, t3] = [ticket('feature'), ticket('bug'), ticket('bug')];

  // jA: controller build aaa111; three verification runs inside its build visit, one base move.
  const jA = job({ ticketId: t1, status: 'completed', completedAt: at(100) }, [
    session('aaa111'),
    ...visit('build', 10, 70),
    [60, 'job.resumed', { source: 'dashboard', choice: { kind: 'resume', label: 'Go on' } }],
    ...visit('ci', 70, 90),
    delivered(100, t1),
  ]);
  const r1 = run(jA, 'failed', 20, 30);
  const r2 = run(jA, 'passed', 40, 50);
  const r4 = run(jA, 'failed', 55, 58); // a failed row with no verification.completed event
  for (const e of [
    started(20, r1, 5 * MIN),
    completed(30, r1, 'failed', 0.3),
    started(40, r2, 0),
    completed(50, r2, 'passed', 0.9),
    started(55, r4, 2 * MIN),
  ]) {
    appendEvent(store.db, jA, e[1], e[2] ?? {}, 'claude-session', at(e[0]));
  }
  integration(jA, 'merged', 15, 16);

  // jB: fast, build bbb222, merged before the first session log entry; a pre-instrumentation run.
  const jB = job({ ticketId: t2, mode: 'fast', status: 'completed', completedAt: at(60) }, [
    session('bbb222'),
    ...visit('build', 10, 30),
    [20, 'policy.authorized', {}],
    ...visit('build', 30, 40),
    ...visit('ci', 40, 50),
    delivered(60, t2),
  ]);
  const r3 = run(jB, 'passed', 20, 25);
  appendEvent(store.db, jB, 'verification.started', { runId: r3 }, null, at(20));
  appendEvent(
    store.db,
    jB,
    'verification.completed',
    { runId: r3, status: 'passed' },
    null,
    at(25),
  );
  integration(jB, 'up-to-date', 5, 8);

  // jC: beta, cancelled by the CLI: discarded work.
  job({ ticketId: t3, repo: BETA, status: 'cancelled' }, [
    session('aaa111'),
    [10, 'stage.started', { stage: 'build' }],
    [30, 'job.cancelled', { source: 'cli' }],
  ]);
  // jD: unfinished, with one closed ci visit. jE: a repository no controller slot resolves for.
  job({ status: 'running', stage: 'build' }, [
    ...visit('ci', 10, 25),
    [25, 'stage.started', { stage: 'build' }],
  ]);
  job({ repo: 'gamma', status: 'completed', completedAt: at(50) }, []);

  // Alpha: one session, two runs on two builds, a discard after the interrupted one.
  alpha = sessionLog(ALPHA, [
    ['start', 's1', 80, 'aaa111'],
    ['end', 's1', 140, 'aaa111', 'interrupted'],
    ['end', 's1', 145, 'aaa111', 'discarded'],
    ['resume', 's1', 150, 'bbb222'],
    ['end', 's1', 210, 'bbb222', 'finished'],
  ]);
  // Beta: a run written before session ids, then an open run of its own session.
  beta = sessionLog(BETA, [
    ['start', null, 90, 'aaa111'],
    ['end', null, 120, 'aaa111', 'done'],
    ['start', 's2', 130, 'ccc333'],
  ]);
  ROWS.push(
    // The s1 children (min 4 to 5) lie before both s1 runs: no child time.
    row({
      startedAt: at(80),
      endedAt: at(140),
      activeMs: 60 * MIN,
      childMs: 0,
      noChildMs: 60 * MIN,
      code: 'interrupted',
    }),
    row({
      slot: beta,
      session: null,
      scope: BETA,
      startedAt: at(90),
      endedAt: at(120),
      activeMs: 30 * MIN,
      code: 'done',
    }),
    row({ slot: beta, session: 's2', scope: BETA, build: 'ccc333', startedAt: at(130) }),
    row({
      build: 'bbb222',
      startedAt: at(150),
      endedAt: at(210),
      activeMs: 60 * MIN,
      childMs: 0,
      noChildMs: 60 * MIN,
      code: 'finished',
    }),
  );
});
afterAll(() => {
  store.cleanup();
});

const sessionValues = (m: Metrics) => ({ ...m.sessions, filtersIgnored: [] });

describe('controller sessions (AC4)', () => {
  it('counts sessions, runs, ends, and active hours of closed runs only, one row per run', () => {
    const s = metrics(store).sessions;
    expect({ ...s, rows: byStart(s.rows) }).toEqual({
      filtersIgnored: [],
      unresolved: [],
      coverageFrom: at(80),
      count: 3,
      runs: { count: 4, open: 1 },
      activeMs: 150 * MIN,
      ends: {
        count: 4,
        byCode: { interrupted: 1, discarded: 1, finished: 1, done: 1 },
        byReason: {
          'interrupted reason': 1,
          'discarded reason': 1,
          'finished reason': 1,
          'done reason': 1,
        },
      },
      rows: ROWS,
      child: {
        ms: 0,
        noChildMs: 120 * MIN,
        activeMs: 120 * MIN,
        runs: { n: 2, of: 3 },
        events: { n: 3, of: 3 },
      },
    });
  });

  it('--build selects one run of the two-run session, with the end that closed no run', () => {
    const m = metrics(store, { build: 'aaa' });
    expect(m.filters.build).toBe('aaa');
    expect(byStart(m.sessions.rows)).toEqual([ROWS[0], ROWS[1]]);
    expect(m.sessions).toMatchObject({
      count: 2,
      runs: { count: 2, open: 0 },
      activeMs: 90 * MIN,
      ends: { count: 3, byCode: { interrupted: 1, discarded: 1, done: 1 } },
    });
    // Jobs a controller of that build ran: jA and jC.
    expect(m.jobs).toMatchObject({ finished: 2, completed: 1, cancelled: 1 });
    expect(m.delivered).toEqual({
      tickets: 1,
      covered: 1,
      activeHours: 1.5,
      perActiveHour: 1 / 1.5,
    });
  });
});

describe('delivered tickets, costs, interventions, build split, wait, and load (AC3, AC4)', () => {
  const m = () => metrics(store);

  it('leaves merges from before the first session log entry out of the rate (AC3)', () => {
    expect(m().delivered).toEqual({ tickets: 2, covered: 1, activeHours: 2.5, perActiveHour: 0.4 });
  });

  it('counts the six costs', () => {
    expect(m().costs).toEqual({
      integration: { count: 2, ms: 4 * MIN, n: 2, of: 2 },
      reverification: { count: 1, ms: 10 * MIN, n: 1, of: 1 },
      repeats: { count: 1, ms: 10 * MIN, n: 1, of: 1 },
      // A second build with no send-back before it.
      repeatsByCause: { unknown: { count: 1, ms: 10 * MIN, n: 1, of: 1 } },
      discarded: { count: 1, ms: 20 * MIN, n: 1, of: 1 },
      failedRuns: { failed: 2, flaky: 0, of: 4 },
      interventions: { count: 3, covered: 2 },
    });
  });

  it('counts interventions per finished job by recorded source and by choice kind', () => {
    expect(m().interventions).toEqual({
      events: 3,
      covered: 2,
      finishedJobs: 4,
      perFinishedJob: 0.75,
      bySource: {
        dashboard: { events: 1, perFinishedJob: 0.25 },
        unrecorded: { events: 1, perFinishedJob: 0.25 },
        cli: { events: 1, perFinishedJob: 0.25 },
      },
      byChoice: { resume: 1 },
    });
  });

  it('splits build time, measures the wait, and buckets failures by load; absent is null', () => {
    const x = m();
    // jA's build: 60 min, 23 executing, 7 waiting; jB's second build and jC's: agent only. jB's
    // first build holds a run without `waitedMs`, so it is not covered.
    expect(x.buildSplit).toEqual({
      executionMs: 23 * MIN,
      waitMs: 7 * MIN,
      agentMs: 60 * MIN,
      n: 3,
      of: 4,
    });
    expect(x.verificationWait).toEqual({ medianMs: 2 * MIN, p90Ms: 5 * MIN, n: 3, of: 4 });
    expect(x.failureByLoad).toEqual({
      buckets: {
        '<0.5': { runs: 1, failed: 1, rate: 1 },
        '0.5-0.8': { runs: 0, failed: 0, rate: null },
        '>=0.8': { runs: 1, failed: 0, rate: 0 },
      },
      n: 2,
      of: 4,
    });
    const none = metrics(store, { since: at(10_000) });
    expect(none.buildSplit).toEqual({
      executionMs: null,
      waitMs: null,
      agentMs: null,
      n: 0,
      of: 0,
    });
    expect(none.delivered.perActiveHour).toBeNull();
  });
});

describe('filters (AC2)', () => {
  it('--repo narrows sessions to its slot and the unscoped one, and the cohort', () => {
    const m = metrics(store, { repo: 'alpha' });
    expect(byStart(m.sessions.rows)).toEqual([ROWS[0], ROWS[3]]);
    expect(m.sessions).toMatchObject({ count: 1, activeMs: 120 * MIN, ends: { count: 3 } });
    expect(m.jobs.finished).toBe(2);
    expect(m.delivered).toEqual({ tickets: 2, covered: 1, activeHours: 2, perActiveHour: 0.5 });
  });

  it('--since and --until clip runs and select ends and the cohort', () => {
    const m = metrics(store, { since: at(55), until: at(145) });
    expect(m.sessions).toMatchObject({
      count: 3,
      runs: { count: 3, open: 1 },
      activeMs: 90 * MIN,
      ends: { count: 2, byCode: { interrupted: 1, done: 1 } },
    });
    const clipped = metrics(store, { since: at(125), until: at(200) }).sessions;
    expect(byStart(clipped.rows).map((r) => r.activeMs)).toEqual([15 * MIN, null, 50 * MIN]);
    expect(m.jobs.finished).toBe(2);
    expect(m.delivered).toMatchObject({ tickets: 2, covered: 1, activeHours: 1.5 });
  });

  it('--type and --mode narrow the cohort only, and say so', () => {
    const all = metrics(store);
    for (const [filter, ignored] of [
      [{ type: 'bug' as const }, ['type']],
      [{ mode: 'fast' as const }, ['mode']],
      [{ type: 'bug' as const, mode: 'fast' as const }, ['type', 'mode']],
    ] as const) {
      const m = metrics(store, filter);
      expect(m.sessions.filtersIgnored).toEqual(ignored);
      expect(sessionValues(m)).toEqual(sessionValues(all));
      expect(m.jobs.finished).toBeLessThan(all.jobs.finished);
      expect(formatMetrics(m)).toContain('not applied');
    }
    expect(metrics(store, { type: 'bug' }).delivered).toEqual({
      tickets: 1,
      covered: 0,
      activeHours: 2.5,
      perActiveHour: 0,
    });
  });

  it('a repository with no resolvable slot gives null session values, marked unresolved', () => {
    const m = metrics(store, { repo: 'gamma' });
    expect(m.sessions).toEqual({
      filtersIgnored: [],
      unresolved: ['gamma'],
      coverageFrom: null,
      count: null,
      runs: null,
      activeMs: null,
      ends: null,
      rows: null,
      child: null,
    });
    expect(m.delivered).toEqual({
      tickets: 0,
      covered: null,
      activeHours: null,
      perActiveHour: null,
    });
    expect(m.jobs.finished).toBe(1);
    expect(formatMetrics(m)).toContain('no controller slot resolves for gamma');
  });

  it('orch metrics --build with no value exits 2', () => {
    for (const args of [['--build'], ['--build=']]) {
      const r = orch(store.home, tempDir(), ['metrics', ...args]);
      expect([args, r.code]).toEqual([args, 2]);
    }
  });
});

describe('orch metrics and the dashboard share one read model (AC1, AC5)', () => {
  it('prints every new section, and --json holds the same values', () => {
    const cwd = tempDir();
    const text = orch(store.home, cwd, ['metrics']);
    const data = json<Metrics>(orch(store.home, cwd, ['metrics', '--json']));
    expect(text.code).toBe(0);
    expect(data).toEqual(metrics(store));
    expect(text.out.trimEnd()).toBe(formatMetrics(data));
    for (const line of [
      'Controller sessions: 3 (4 runs, 1 open), active 2.5h',
      `  covered from: ${at(80)}`,
      '  ends: 4; by code: discarded 1, done 1, finished 1, interrupted 1',
      `  run ${at(130)} to open: session s2, build ccc333, queue, ${BETA}, active n/a, child n/a, no child n/a, ended n/a`,
      '  child time: 0.0s, no child 2.0h, of active 2.0h (2 of 3 runs, 3 of 3 events)',
      'Child wait: median n/a, P90 n/a (0 of 3)',
      'Delivered tickets: 2 (1 covered), 0.40 per active hour over 2.50 active hours',
      '  base integration: 2, 4.0m (2 of 2 timed)',
      '  re-verification after a base move: 1, 10.0m (1 of 1 timed)',
      '  repeat visits: 1, 10.0m (1 of 1 timed)',
      '  discarded work (jobs): 1, 20.0m (1 of 1 timed)',
      '  failed verification runs: 2 of 4, flaky 0',
      '  intervention events: 3 (2 with a source)',
      'Interventions: 3 events over 4 finished jobs, 0.75 per job (2 of 3 with a source)',
      '  by source: cli 1 (0.25 per job), dashboard 1 (0.25 per job), unrecorded 1 (0.25 per job)',
      '  by choice: resume 1',
      'Build split (3 of 4 build visits): agent 1.0h, verification 23.0m, waiting for verification 7.0m',
      'Verification wait: median 2.0m, P90 5.0m (3 of 4)',
      'Failure by load (2 of 4 runs with a load): <0.5 1 of 1 (100.0%), 0.5-0.8 0 of 0 (n/a), >=0.8 0 of 1 (0.0%)',
    ]) {
      expect(text.out).toContain(line);
    }
  });

  it('/api/runs and /api/health take their shared numbers from it (AC5)', () => {
    const data = json<Metrics>(orch(store.home, tempDir(), ['metrics', '--json']));
    const view = runs(store);
    expect({
      total: view.total,
      completed: view.completed,
      cancelled: view.cancelled,
      active: view.active,
      completionRate: view.completionRate,
    }).toEqual({
      total: data.jobs.finished + data.unfinished.total,
      completed: data.jobs.completed,
      cancelled: data.jobs.cancelled,
      active: data.unfinished.total,
      completionRate: data.jobs.completed / data.jobs.finished,
    });
    expect(view).toMatchObject({ total: 5, completed: 3, cancelled: 1, active: 1 });
    expect(runs(store, ALPHA)).toMatchObject({ total: 3, completed: 2, active: 1 });

    const h = health(store, '720').total;
    expect(h['jobs.completed']).toBe(data.jobs.completed);
    expect(h['tickets.merged']).toBe(data.delivered.tickets);
    // Both failed rows, also the one with no verification.completed event.
    expect(h['verification.failed']).toBe(data.verification.failed);
    expect(data.verification.failed).toBe(2);
    expect(h['ci.visits']).toBe(data.ciWait.of + 1);
    // The cohort's closed ci visits (20 and 10 minutes) plus the unfinished job's (15).
    expect(h['ci.wait']).toBe(median([20 * MIN, 10 * MIN, 15 * MIN]));
  });
});
