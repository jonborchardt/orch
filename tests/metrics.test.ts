/** `orch metrics`: every metric asserted by exact value on a store seeded with known rows. */
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import type { TicketType } from '../src/core/tickets.ts';
import { type Dist, type Metrics, metrics } from '../src/ops/metrics.ts';
import { p70, p90 } from '../src/ops/stats.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import {
  events,
  integrations,
  jobs,
  ticketEvents,
  verificationRuns,
} from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const MIN = 60_000;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const R = 'orch-runner';
const PERSON = 'dashboard';

type Ev = [min: number, type: string, payload?: Record<string, unknown>, actor?: string];
/** One closed stage visit. */
const visit = (stage: string, from: number, to: number, end = 'stage.completed'): Ev[] => [
  [from, 'stage.started', { stage }],
  [to, end, { stage }],
];
const session: Ev = [1, 'runner.session', { seconds: 60 }, R];
const merged = (min: number, actor = R): Ev => [
  min,
  'pr.merged',
  { ok: true, mergeCommit: 'c0ffee' },
  actor,
];

let store: TempStore;
let n = 0;
function job(
  over: Partial<typeof jobs.$inferInsert>,
  evs: Ev[],
  finished: number | null = null,
): string {
  n += 1;
  const { id } = createJob(store, {
    title: `Job ${String(n)}`,
    description: 'Seeded',
    repo: 'github.com/acme/alpha',
    repoPath: '/repos/alpha',
    baseBranch: 'main',
  });
  const done = finished === null ? {} : { status: 'completed' as const, completedAt: at(finished) };
  store.db
    .update(jobs)
    .set({ createdAt: at(0), ...done, ...over })
    .where(eq(jobs.id, id))
    .run();
  for (const [min, type, payload, actor] of [...evs].sort((a, b) => a[0] - b[0])) {
    appendEvent(store.db, id, type, payload ?? {}, actor ?? 'claude-session', at(min));
  }
  return id;
}
const ticket = (type: TicketType = 'chore') =>
  createTicket(store, { title: 'T', type, body: 'b', repo: 'r', repoPath: '/r' }).id;
const ticketEvent = (ticketId: number, min: number, type: string, payload = {}) =>
  store.db
    .insert(ticketEvents)
    .values({ ticketId, type, payload, actor: null, createdAt: at(min) })
    .run();
const integration = (jobId: string, status: string, from: number, to: number | null) =>
  store.db
    .insert(integrations)
    .values({
      jobId,
      status: status as 'merged',
      fromHead: 'a',
      baseRef: 'main',
      baseSha: 'b',
      startedAt: at(from),
      completedAt: to === null ? null : at(to),
    })
    .run();
const run = (jobId: string, status: string, from: number, to: number | null): number =>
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
      completedAt: to === null ? null : at(to),
    })
    .returning({ id: verificationRuns.id })
    .get().id;

const dist = (median: number | null, p: number | null, n: number, of: number): Dist => ({
  medianMs: median === null ? null : median * MIN,
  p90Ms: p === null ? null : p * MIN,
  n,
  of,
});
const NONE = dist(null, null, 0, 0);
const stage = (m: Metrics, name: string) => m.stages.find((s) => s.stage === name);

beforeAll(() => {
  store = tempStore();
  // Tickets: t1..t4 belong to jobs, d1..d6 are dependencies.
  const [t1, t2, t3, t4] = [ticket('feature'), ticket('bug'), ticket('bug'), ticket('chore')];
  const [d1, d2, d3, d4, d5, d6] = [ticket(), ticket(), ticket(), ticket(), ticket(), ticket()];
  store.db.delete(ticketEvents).run();
  // t1: one dependency at creation, one added later; the wait is capped at ticket.started.
  ticketEvent(t1, -300, 'ticket.created', { dependsOn: [d1] });
  ticketEvent(d1, -250, 'ticket.completed');
  ticketEvent(t1, -200, 'ticket.dependency-added', { ticket: d2 });
  ticketEvent(t1, -100, 'ticket.started');
  ticketEvent(d2, -50, 'ticket.completed');
  // Added while a job waits (after ticket.started): the job value, not the ticket value.
  ticketEvent(t1, 41, 'ticket.dependency-added', { ticket: d6 });
  ticketEvent(d6, 51, 'ticket.completed');
  // t2: its dependency was never done, it was removed; d5 was done before it was added.
  ticketEvent(d5, -400, 'ticket.completed');
  ticketEvent(t2, -300, 'ticket.created', { dependsOn: [d3] });
  ticketEvent(t2, -280, 'ticket.dependency-added', { ticket: d5 });
  ticketEvent(t2, -240, 'ticket.dependency-removed', { ticket: d3 });
  ticketEvent(t2, -100, 'ticket.started');
  // t3: a dependency neither done nor removed is not covered. t4: never had one, no sample.
  ticketEvent(t3, -300, 'ticket.created', { dependsOn: [d4] });
  ticketEvent(t3, -100, 'ticket.started');
  ticketEvent(t4, -300, 'ticket.created', { dependsOn: [] });

  // j1: CI-authoritative, clean; the second pr and ci pass is delivery, not repeat work.
  const j1 = job(
    { ticketId: t1 },
    [
      session,
      [2, 'job.resumed', {}, R], // the controller's own resume is no intervention
      ...visit('pr', 10, 12),
      ...visit('ci', 12, 22),
      ...visit('review', 22, 26),
      ...visit('approve', 26, 28),
      ...visit('pr', 28, 30),
      ...visit('ci', 30, 40),
      [41, 'job.waiting', { on: [d6] }],
      merged(60),
    ],
    60,
  );
  // j2: CI-authoritative with one rework: build, pr, ci, review each repeat once.
  const j2 = job(
    { ticketId: t2 },
    [
      session,
      ...visit('build', 0, 20),
      ...visit('pr', 20, 21),
      ...visit('ci', 21, 31),
      ...visit('review', 31, 35, 'job.reworked'),
      ...visit('build', 35, 45),
      ...visit('pr', 45, 46),
      ...visit('ci', 46, 66),
      ...visit('review', 66, 70),
      ...visit('approve', 70, 72),
      ...visit('pr', 72, 73),
      ...visit('ci', 73, 83),
      merged(100),
    ],
    100,
  );
  // j3: not CI-authoritative, not controller-run, merged by a person.
  const j3 = job(
    { ticketId: t3 },
    [
      ...visit('review', 0, 5),
      ...visit('approve', 5, 7),
      ...visit('pr', 7, 8),
      ...visit('ci', 8, 18),
      merged(20, PERSON),
    ],
    20,
  );
  // One job per intervention cause.
  job({ ticketId: t4 }, [session, ...visit('build', 0, 30, 'job.blocked'), merged(40)], 40);
  job(
    { mode: 'fast' },
    [session, [9, 'runner.stopped', { code: 'no-progress' }, R], merged(50)],
    50,
  );
  job(
    { repo: 'github.com/acme/beta', repoPath: '/repos/beta' },
    [session, [9, 'job.resumed', {}, PERSON], merged(70)],
    70,
  );
  job({ status: 'cancelled' }, [session, [80, 'job.cancelled', {}, PERSON]]); // no completedAt
  job({}, [session, merged(90, PERSON)], 90);
  job({}, [session, [9, 'policy.authorized', {}, PERSON], merged(110)], 110);
  job({}, [session, [9, 'job.reopened', {}, PERSON], merged(120)], 120);
  // j11: completed with no pr.merged event, an open ci visit, an unfinished wait.
  const j11 = job(
    {},
    [session, [125, 'stage.started', { stage: 'ci' }], [126, 'job.waiting', { on: [d4] }]],
    130,
  );
  // Unfinished jobs.
  job({ stage: 'build', status: 'running' }, [
    ...visit('spec', 1, 5),
    [6, 'stage.started', { stage: 'build' }],
  ]);
  job({ stage: 'needs-human', status: 'blocked' }, [
    [2, 'stage.started', { stage: 'build' }],
    [50, 'job.blocked', {}],
  ]);
  job({ createdAt: at(200) }, []);

  integration(j1, 'merged', 10, 11);
  integration(j2, 'conflict', 10, 13);
  integration(j3, 'up-to-date', 10, 12);
  integration(j11, 'started', 10, null);

  run(j1, 'passed', 0, 5);
  const flagged = run(j2, 'failed', 0, 10);
  run(j2, 'passed', 0, 20);
  run(j11, 'running', 0, null);
  appendEvent(
    store.db,
    j2,
    'verification.flaky',
    { runId: flagged, rule: 'passed-on-rerun' },
    R,
    at(30),
  );
});
afterAll(() => {
  store.cleanup();
});

describe('metrics over the whole history', () => {
  it('counts the cohort and the unattended rate with one job per intervention cause', () => {
    const m = metrics(store);
    expect(m.jobs).toEqual({ finished: 11, completed: 10, cancelled: 1, controllerRun: 10 });
    expect(m.unattended).toEqual({
      n: 2,
      of: 10,
      rate: 0.2,
      interventions: {
        'needs-human': 1,
        'runner-stopped:no-progress': 1,
        resume: 1,
        cancel: 1,
        merge: 1,
        'policy-acceptance': 1,
        reopen: 1,
        'not-merged-by-controller': 3,
      },
      // The person's merge and the policy acceptance are inherently-human incidents only.
      adjusted: { n: 2, of: 8, rate: 0.25, excluded: 2 },
    });
  });

  it('measures creation to merge with a nearest-rank P90 and leaves out what has no event', () => {
    // 20 40 50 60 70 90 100 110 120: the completed job without pr.merged lowers n, not of; the
    // cancelled job is in neither. Interpolation would give 112 for the P90.
    expect(metrics(store).timeToMerge).toEqual(dist(70, 120, 9, 10));
    expect(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(9);
    expect(p90([5])).toBe(5);
    expect(p90([])).toBeNull();
    // P70 is nearest rank too: the 7th of 10, the 3rd of 3, never interpolated.
    expect(p70([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])).toBe(7);
    expect(p70([1, 2, 3])).toBe(3);
    expect(p70([5])).toBe(5);
    expect(p70([])).toBeNull();
  });

  it('counts stage visits, repeats without the delivery pass, and times per visit and job', () => {
    const m = metrics(store);
    expect(stage(m, 'spec')).toEqual({
      stage: 'spec',
      visits: 0,
      repeats: 0,
      totalMs: null,
      perVisit: NONE,
      perJob: NONE,
    });
    expect(stage(m, 'build')).toMatchObject({
      visits: 3,
      repeats: 1,
      totalMs: (20 + 10 + 30) * MIN, // the sum of the three per-visit samples
      perVisit: dist(20, 30, 3, 3),
      perJob: dist(30, 30, 2, 2),
    });
    expect(stage(m, 'review')).toMatchObject({
      visits: 4,
      repeats: 1,
      perVisit: dist(4, 5, 4, 4),
      perJob: dist(5, 8, 3, 3),
    });
    expect(stage(m, 'approve')).toMatchObject({
      visits: 3,
      repeats: 0,
      perVisit: dist(2, 2, 3, 3),
    });
    // j1 (pr, ci, review, approve, pr, ci) and j3 (review, approve, pr, ci) add no repeat.
    expect(stage(m, 'pr')).toMatchObject({
      visits: 6,
      repeats: 1,
      perVisit: dist(1, 2, 6, 6),
      perJob: dist(3, 4, 3, 3),
    });
    // The open ci visit of j11 is counted and not measured.
    expect(stage(m, 'ci')).toMatchObject({
      visits: 7,
      repeats: 1,
      totalMs: (10 + 10 + 10 + 20 + 10 + 10) * MIN, // closed visits only
      perVisit: dist(10, 20, 6, 7),
      perJob: dist(20, 40, 3, 4),
    });
    expect(m.ciWait).toEqual(dist(10, 20, 6, 7));
  });

  it('reports integrations, verification runs, and flags; reused is not recorded', () => {
    const m = metrics(store);
    expect(m.integration).toEqual({
      time: dist(2, 3, 3, 4),
      byStatus: { merged: 1, conflict: 1, 'up-to-date': 1, started: 1 },
    });
    expect(m.verification).toEqual({
      runs: 4,
      duration: dist(10, 20, 3, 4),
      failed: 1,
      flaky: { byRule: { 'passed-on-rerun': 1 }, covered: 3, of: 4 },
      reused: { count: null, covered: 0 },
      rerunUnderLoad: { runs: 0, passed: 0 },
    });
  });

  it('measures dependency waits per ticket and per job, covered only when they ended', () => {
    const m = metrics(store);
    // t1: -300 to ticket.started at -100 (d2 was done later). t2: -300 to the removal at -240.
    expect(m.dependencyWait.ticket).toEqual(dist(130, 200, 2, 3));
    expect(m.dependencyWait.job).toEqual(dist(10, 10, 1, 2));
  });

  it('counts unfinished jobs by their current stage', () => {
    expect(metrics(store).unfinished).toEqual({
      total: 3,
      byStage: { build: 1, 'needs-human': 1, spec: 1 },
    });
  });
});

describe('metrics filters', () => {
  it('--since selects by finish time and leaves the unfinished count unchanged', () => {
    const m = metrics(store, { since: at(100) });
    expect(m.jobs.finished).toBe(4);
    expect(m.unattended).toMatchObject({ n: 1, of: 4 });
    expect(m.unfinished).toEqual(metrics(store).unfinished);
  });

  it('--until excludes later finishes and derives the unfinished count for that instant', () => {
    const m = metrics(store, { until: at(44) });
    expect(m.jobs).toMatchObject({ finished: 2, controllerRun: 1 });
    // j1 finished at 60 and stood in ci; j2 and two unfinished jobs stood in build.
    expect(m.unfinished).toEqual({
      total: 11,
      byStage: { ci: 1, build: 3, 'not-started': 7 },
    });
    expect(metrics(store, { until: at(55) }).unfinished.byStage['needs-human']).toBe(1);
  });

  it('--type, --mode, and --repo narrow the jobs', () => {
    expect(metrics(store, { type: 'bug' })).toMatchObject({
      jobs: { finished: 2, controllerRun: 1 },
      unattended: { n: 1, of: 1, rate: 1 },
      unfinished: { total: 0 },
    });
    expect(metrics(store, { mode: 'fast' })).toMatchObject({
      jobs: { finished: 1 },
      unattended: { n: 0, of: 1, interventions: { 'runner-stopped:no-progress': 1 } },
    });
    expect(metrics(store, { repo: 'beta' })).toMatchObject({
      jobs: { finished: 1 },
      unattended: { interventions: { resume: 1 } },
    });
    expect(metrics(store, { repo: 'github.com/acme/alpha' }).jobs.finished).toBe(10);
  });

  it('an empty cohort yields null values and 0 of 0, never zero', () => {
    const m = metrics(store, { since: at(10_000) });
    expect(m.unattended).toEqual({
      n: 0,
      of: 0,
      rate: null,
      interventions: {},
      adjusted: { n: 0, of: 0, rate: null, excluded: 0 },
    });
    for (const d of [m.timeToMerge, m.ciWait, m.integration.time, m.verification.duration]) {
      expect(d).toEqual(NONE);
    }
    expect(m.dependencyWait).toEqual({ ticket: NONE, job: NONE });
    const text = formatMetrics(m);
    expect(text).toContain('Unattended completion: 0 of 0 (n/a)');
    expect(text).toContain('Creation to merge: median n/a, P90 n/a (0 of 0)');
    // Queue liveness is not a cohort value: a ticket still ready in the window is a real sample.
    const cohort = text.replace(/^Queue liveness[\s\S]*?\n\n/m, '');
    expect(cohort).not.toBe(text);
    expect(cohort).not.toMatch(/\d(ms|s|m|h|%)\b/);
  });
});

describe('orch metrics', () => {
  const rows = () =>
    [jobs, events, ticketEvents].map((t) => store.db.select({ n: count() }).from(t).get()?.n);

  it('prints the same numbers as --json and writes nothing', () => {
    const cwd = tempDir();
    const before = rows();
    const args = ['metrics', '--until', '2026-01-01T02:00:00Z', '--repo', 'alpha'];
    const text = orch(store.home, cwd, args);
    const data = json<Metrics>(orch(store.home, cwd, [...args, '--json']));
    expect(text.code).toBe(0);
    // The alias resolves before the handler: to the identity, as no recorded checkout exists.
    expect(data).toEqual(metrics(store, { until: at(120), repo: 'github.com/acme/alpha' }));
    expect(text.out.trimEnd()).toBe(formatMetrics(data));
    expect(text.out).toContain('Unattended completion: 2 of 7 (28.6%)');
    expect(text.out).toContain('Creation to merge: median 1.0h, P90 1.8h (7 of 7)');
    expect(text.out).toContain('reused: not recorded (0 covered)');
    expect(text.out).toContain('rerun under load: 0, 0 passed on the rerun');
    expect(text.out).toContain(`Unfinished jobs at ${at(120)} (derived): 4`);
    expect(rows()).toEqual(before);
  });

  it('refuses a bad date, an inverted range, and an unknown type or mode with exit 2', () => {
    const cwd = tempDir();
    for (const args of [
      ['--since', 'yesterday'],
      ['--until', '2026-13-45'],
      ['--since', '2026-02-01', '--until', '2026-02-01'],
      ['--type', 'epic'],
      ['--mode', 'slow'],
    ]) {
      const r = orch(store.home, cwd, ['metrics', ...args]);
      expect([args, r.code]).toEqual([args, 2]);
      expect(r.err).toContain('UsageError');
    }
  });

  it('is listed in the top-level help and has its own', () => {
    const cwd = tempDir();
    expect(orch(store.home, cwd, ['--help']).out).toContain('metrics  ');
    expect(orch(store.home, cwd, ['metrics', '--help']).out).toContain('Usage: orch metrics');
  });
});
