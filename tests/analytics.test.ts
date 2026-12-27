/** Runs and Agents read models: aggregates over persisted jobs, events, and reviews. */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { displayPath } from '../src/core/paths.ts';
import { ROLES } from '../src/core/roles.ts';
import { ticketKey } from '../src/core/tickets.ts';
import { MAX_ROUNDS_REASON } from '../src/core/workflow.ts';
import { cancelJob } from '../src/ops/actions.ts';
import { metrics } from '../src/ops/metrics.ts';
import { jobUsage } from '../src/ops/usage.ts';
import { HEADLINE_DEFINITIONS, median, timing } from '../src/server/api.ts';
import { health } from '../src/server/health.ts';
import { type RunningServer, startServer } from '../src/server/http.ts';
import { rangeOf } from '../src/server/token-usage.ts';
import type {
  AgentsView,
  HealthView,
  Metrics,
  RunsHeadline,
  RunsView,
} from '../src/server/types.ts';
import { appendEvent } from '../src/storage/events.ts';
import { claimJob, createJob, getJob, listJobs } from '../src/storage/jobs.ts';
import { artifacts, events, jobs, reviews, verificationRuns } from '../src/storage/schema.ts';
import { addTicketCause, createTicket, setTicketCauseStatus } from '../src/storage/tickets.ts';
import { insertUsage } from '../src/storage/usage.ts';
import * as drive from './drive.ts';
import { commitFile, fixture, tempDir, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let server: RunningServer;
beforeEach(async () => {
  store = tempStore();
  server = await startServer({ store, port: 0, webRoot: tempDir('orch-web-') });
});
afterEach(async () => {
  await server.close();
  store.cleanup();
});

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (ms: number) => new Date(T0 + ms).toISOString();

const get = (path: string) =>
  fetch(new URL(path, server.url), { headers: { Connection: 'close' } });
async function json<T>(path: string): Promise<T> {
  const res = await get(path);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

let n = 0;
function seedJob(
  over: Partial<typeof jobs.$inferInsert> & { createdAt: string },
  mode: 'full' | 'fast' = 'full',
): string {
  n += 1;
  const job = createJob(store, {
    title: `Job ${String(n)}`,
    description: 'Seeded',
    repo: 'github.com/acme/alpha',
    repoPath: '/repos/alpha',
    baseBranch: 'main',
    mode,
  });
  store.db.update(jobs).set(over).where(eq(jobs.id, job.id)).run();
  return job.id;
}

const NO_TRUST: RunsView['trust']['full'] = {
  finishedJobs: 0,
  escalationRate: null,
  firstPassRate: null,
  rounds: { median: null, max: null },
  ciRepairs: { median: null, max: null },
  elapsedMs: null,
  agentSeconds: null,
  tokens: null,
};

const NO_DIST = { medianMs: null, p90Ms: null, n: 0, of: 0 };
const NO_HEADLINE: RunsHeadline = {
  unattended: { n: 0, of: 0, rate: null },
  adjustedUnattended: { n: 0, of: 0, rate: null, excluded: 0 },
  incidentsByClass: {
    'inherently-human': { incidents: 0, perJob: null },
    recoverable: { incidents: 0, perJob: null },
    unnecessary: { incidents: 0, perJob: null },
    'system-defect': { incidents: 0, perJob: null },
    external: { incidents: 0, perJob: null },
    unknown: { incidents: 0, perJob: null },
  },
  incidentsByCause: [],
  incidentTrend: {},
  incidentOutcomes: [],
  unattendedTrend: {},
  interventions: {},
  timeToMerge: NO_DIST,
  repeatBuildRate: { repeats: 0, visits: 0, rate: null },
  verificationWait: NO_DIST,
  verificationFailureRate: { failed: 0, runs: 0, rate: null },
  definitions: HEADLINE_DEFINITIONS,
};

function seedRuns() {
  seedJob({ status: 'completed', createdAt: at(0), completedAt: at(HOUR) }); // 1h
  seedJob({ status: 'completed', createdAt: at(HOUR), completedAt: at(3 * HOUR) }); // 2h
  seedJob({ status: 'completed', createdAt: at(2 * HOUR) }); // no finish known
  const byEvent = seedJob({ status: 'completed', createdAt: at(3 * HOUR) });
  appendEvent(store.db, byEvent, 'job.completed', {}, null, at(9 * HOUR)); // 6h
  // Finishes after every completed job; must not move the per-hour window's end.
  seedJob({ status: 'cancelled', createdAt: at(HOUR), completedAt: at(10 * HOUR) });
  seedJob({ status: 'failed', createdAt: at(HOUR / 2) });
  seedJob({ status: 'pending', createdAt: at(HOUR / 2) });
}

describe('pure helpers', () => {
  it('takes medians and times finished runs', () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(timing([10, 0, 30, null])).toEqual({
      unmeasured: 2,
      averageMs: 20,
      medianMs: 20,
      totalMs: 40,
    });
    expect(timing([0, null]).totalMs).toBeNull();
  });
});

describe('GET /api/runs', () => {
  it('counts jobs and measures completed durations (AC1, AC2)', async () => {
    seedRuns();
    const r = await json<RunsView>('/api/runs');
    expect(r).toEqual({
      total: 7,
      completed: 4,
      cancelled: 1,
      active: 2,
      completionRate: 4 / 5,
      durationMs: { average: 3 * HOUR, median: 2 * HOUR },
      durationUnknown: 1,
      // Earliest creation T0 to the latest completed finish T0+9h; the cancelled 10h is ignored.
      completedPerHour: 4 / 9,
      trust: { full: { ...NO_TRUST, finishedJobs: 5, escalationRate: 0 }, fast: NO_TRUST },
      tickets: [],
      jobs: expect.any(Array) as unknown,
      headline: { ...NO_HEADLINE, timeToMerge: { ...NO_DIST, of: 4 } },
    });
  });

  it("lists every repository's jobs with their finish times, whatever the repo (ticket 0746)", async () => {
    seedRuns();
    const BETA = 'github.com/acme/beta';
    seedJob({ status: 'completed', repo: BETA, createdAt: at(0), completedAt: at(2 * HOUR) });
    const ALPHA = 'github.com/acme/alpha';
    const expected = [
      { repo: ALPHA, finishedAt: at(HOUR) },
      { repo: ALPHA, finishedAt: at(3 * HOUR) },
      // Completed with no recorded finish, failed, and pending: no finish time.
      { repo: ALPHA, finishedAt: null },
      { repo: ALPHA, finishedAt: at(9 * HOUR) },
      { repo: ALPHA, finishedAt: at(10 * HOUR) },
      { repo: ALPHA, finishedAt: null },
      { repo: ALPHA, finishedAt: null },
      { repo: BETA, finishedAt: at(2 * HOUR) },
    ];
    const sorted = (xs: RunsView['jobs']) =>
      [...xs].sort((a, b) =>
        `${a.repo}${a.finishedAt ?? ''}`.localeCompare(`${b.repo}${b.finishedAt ?? ''}`),
      );
    const all = await json<RunsView>('/api/runs');
    expect(sorted(all.jobs)).toEqual(sorted(expected));
    // Total jobs counts the same jobs.
    expect(all.total).toBe(expected.length);
    const beta = await json<RunsView>(`/api/runs?repo=${BETA}&since=${at(5 * HOUR)}`);
    expect(beta.total).toBe(1);
    expect(sorted(beta.jobs)).toEqual(sorted(expected));
  });

  it('reports nulls, never 0 or NaN, on an empty store (AC2)', async () => {
    expect(await json<RunsView>('/api/runs')).toEqual({
      total: 0,
      completed: 0,
      cancelled: 0,
      active: 0,
      completionRate: null,
      durationMs: { average: null, median: null },
      durationUnknown: 0,
      completedPerHour: null,
      trust: { full: NO_TRUST, fast: NO_TRUST },
      tickets: [],
      jobs: [],
      // Ticket 0269 AC2: a rate without a denominator is null.
      headline: NO_HEADLINE,
    });
  });

  it('leads with the metrics() headline for the repository and window (ticket 0269 AC1, AC2)', async () => {
    seedRuns();
    const ev = (job: string, type: string, min: number, payload: Record<string, unknown> = {}) =>
      appendEvent(store.db, job, type, payload, null, at(min * MIN));
    // Two build visits, the second a repeat; one of four verification runs failed.
    const a = seedJob({ status: 'completed', createdAt: at(0), completedAt: at(5 * HOUR) });
    ev(a, 'stage.started', 1, { stage: 'build' });
    ev(a, 'job.reworked', 2, { from: 'build' });
    ev(a, 'stage.started', 3, { stage: 'build' });
    ev(a, 'stage.completed', 4, { stage: 'build' });
    const vrun = (jobId: string, status: 'failed' | 'passed') =>
      store.db
        .insert(verificationRuns)
        .values({
          jobId,
          head: 'h',
          tree: 't',
          dirty: [],
          configFingerprint: 'f',
          policySource: 'baseline',
          status,
          startedAt: at(MIN),
          completedAt: at(2 * MIN),
        })
        .run();
    for (const status of ['failed', 'passed', 'passed', 'passed'] as const) vrun(a, status);
    const BETA = 'github.com/acme/beta';
    const b = seedJob({ status: 'completed', repo: BETA, createdAt: at(0), completedAt: at(HOUR) });
    vrun(b, 'failed');

    const of = (m: Metrics): RunsHeadline => {
      const build = m.stages.find((s) => s.stage === 'build');
      const [repeats, visits] = [build?.repeats ?? 0, build?.visits ?? 0];
      const { failed, runs } = m.verification;
      return {
        unattended: { n: m.unattended.n, of: m.unattended.of, rate: m.unattended.rate },
        adjustedUnattended: m.unattended.adjusted,
        incidentsByClass: m.attribution.byClass,
        incidentsByCause: m.attribution.byCause,
        incidentTrend: m.attribution.trend,
        incidentOutcomes: m.attribution.outcomes,
        unattendedTrend: m.attribution.unattendedTrend,
        interventions: m.unattended.interventions,
        timeToMerge: m.timeToMerge,
        repeatBuildRate: { repeats, visits, rate: visits === 0 ? null : repeats / visits },
        verificationWait: m.verificationWait,
        verificationFailureRate: { failed, runs, rate: runs === 0 ? null : failed / runs },
        definitions: HEADLINE_DEFINITIONS,
      };
    };
    const all = (await json<RunsView>('/api/runs')).headline;
    expect(all).toEqual(of(metrics(store)));
    expect(all.repeatBuildRate).toEqual({ repeats: 1, visits: 2, rate: 0.5 });
    expect(all.verificationFailureRate).toEqual({ failed: 2, runs: 5, rate: 0.4 });

    const alpha = (await json<RunsView>('/api/runs?repo=github.com/acme/alpha')).headline;
    expect(alpha).toEqual(of(metrics(store, { repo: 'github.com/acme/alpha' })));
    expect(alpha.verificationFailureRate).toEqual({ failed: 1, runs: 4, rate: 0.25 });

    // The window narrows the headline only: job `a` (5h) is in it, the beta job (1h) is not.
    const [since, until] = [at(2 * HOUR), at(9 * HOUR + 1)];
    const windowed = await json<RunsView>(`/api/runs?since=${since}&until=${until}`);
    expect(windowed.headline).toEqual(of(metrics(store, { since, until })));
    expect(windowed.headline.verificationFailureRate).toEqual({ failed: 1, runs: 4, rate: 0.25 });
    expect(windowed.headline.timeToMerge.of).toBe(3);
    expect(windowed.completed).toBe(6);
    const both = await json<RunsView>(`/api/runs?repo=${BETA}&since=${since}`);
    expect(both.headline).toEqual(of(metrics(store, { repo: BETA, since })));
    expect(both.headline.verificationFailureRate).toEqual({ failed: 0, runs: 0, rate: null });

    for (const query of ['since=yesterday', 'until=2026-13-45', `since=${until}&until=${since}`]) {
      expect((await get(`/api/runs?${query}`)).status).toBe(400);
    }
  });

  it('sends each headline definition as docs/metrics.md words it (ticket 0269 AC3)', () => {
    const flat = (text: string) => text.replace(/\s+/g, ' ');
    const doc = flat(readFileSync(join(import.meta.dirname, '..', 'docs', 'metrics.md'), 'utf8'));
    for (const text of Object.values(HEADLINE_DEFINITIONS)) expect(doc).toContain(flat(text));
  });

  it('reports trust and cost per merged ticket, fast against full (ticket 0084 AC1-AC3)', async () => {
    const ticket = (title: string) =>
      createTicket(store, { title, type: 'feature', body: 'b', repo: 'r', repoPath: '/r' }).id;
    const a = ticket('Two jobs');
    const b = ticket('First pass');
    const tokens = (jobId: string, input: number, output: number) => {
      insertUsage(store, {
        ref: `ref-${jobId}`,
        jobId,
        source: 'runner',
        hours: [{ hour: T0, input, output, cacheRead: 0, cacheCreation: 0 }],
      });
    };
    const session = (jobId: string, seconds: number) =>
      appendEvent(store.db, jobId, 'runner.session', { seconds }, null, at(0));
    // Ticket A: a cancelled, escalated job, then a reworked round-2 job that merged.
    const a1 = seedJob({
      ticketId: a,
      status: 'cancelled',
      createdAt: at(0),
      completedAt: at(HOUR),
    });
    appendEvent(store.db, a1, 'job.blocked', {}, null, at(HOUR / 2));
    tokens(a1, 100, 10);
    session(a1, 60);
    const a2 = seedJob({
      ticketId: a,
      status: 'completed',
      prState: 'merged',
      round: 2,
      ciRepairs: 1,
      createdAt: at(2 * HOUR),
      completedAt: at(4 * HOUR),
    });
    appendEvent(store.db, a2, 'job.reworked', {}, null, at(3 * HOUR));
    tokens(a2, 200, 20);
    session(a2, 120);
    // Ticket B: first pass, merged last, nothing recorded.
    const b1 = seedJob({
      ticketId: b,
      status: 'completed',
      prState: 'merged',
      round: 1,
      createdAt: at(0),
      completedAt: at(5 * HOUR),
    });
    // A merged job with no ticket counts in the job rates only; it escalated.
    const c = seedJob({ status: 'completed', prState: 'merged', round: 1, createdAt: at(0) });
    appendEvent(store.db, c, 'job.blocked', {}, null, at(HOUR));
    // Fast: one finished job that never merged, one active job on a ticket.
    seedJob({ status: 'completed', createdAt: at(0), completedAt: at(HOUR) }, 'fast');
    seedJob({ ticketId: ticket('Open'), status: 'running', createdAt: at(0) }, 'fast');

    const r = await json<RunsView>('/api/runs');
    expect(r.trust.full).toEqual({
      finishedJobs: 4,
      escalationRate: 2 / 4,
      firstPassRate: 1 / 3,
      rounds: { median: 1.5, max: 2 },
      ciRepairs: { median: 0.5, max: 1 },
      elapsedMs: 4 * HOUR,
      agentSeconds: 180,
      tokens: 330,
    });
    // No merged fast job: every per-ticket figure and the first-pass rate are null.
    expect(r.trust.fast).toEqual({ ...NO_TRUST, finishedJobs: 1, escalationRate: 0 });
    expect(r.tickets).toEqual([
      {
        ticketKey: ticketKey(b),
        title: 'First pass',
        jobId: b1,
        mode: 'full',
        jobCount: 1,
        rounds: 1,
        ciRepairs: 0,
        escalated: false,
        elapsedMs: 5 * HOUR,
        agentSeconds: null,
        tokens: null,
        tokenJobs: 0,
      },
      {
        ticketKey: ticketKey(a),
        title: 'Two jobs',
        jobId: a2,
        mode: 'full',
        jobCount: 2,
        rounds: 2,
        ciRepairs: 1,
        escalated: true,
        elapsedMs: 3 * HOUR,
        agentSeconds: 180,
        tokens: { input: 300, output: 30, cacheRead: 0, cacheCreation: 0 },
        tokenJobs: 2,
      },
    ]);
  });
});

describe('GET /api/metrics', () => {
  it('returns metrics() unchanged, whole history or a window, and refuses a bad one (ticket 0349 AC1)', async () => {
    seedRuns();
    const plain = (x: unknown) => JSON.parse(JSON.stringify(x)) as unknown;
    const all = await json<Metrics>('/api/metrics');
    expect(all).toEqual(plain(metrics(store)));
    expect(all.jobs.finished).toBe(5);
    // Repeat visits by cause come from the same read model (ticket 0456 AC9).
    expect(all.costs.repeatsByCause['unknown']).toBeDefined();
    expect(all.costs.repeatsByCause).toEqual(plain(metrics(store).costs.repeatsByCause));
    const [since, until] = [at(2 * HOUR), at(9 * HOUR + 1)];
    const windowed = await json<Metrics>(`/api/metrics?since=${since}&until=${until}`);
    expect(windowed).toEqual(plain(metrics(store, { since, until })));
    expect(windowed.jobs.finished).toBe(2);
    expect(windowed.filters).toMatchObject({ since, until });
    for (const query of [
      'since=yesterday',
      'until=2026-13-45',
      `since=${until}&until=${since}`,
      `since=${since}&until=${since}`,
    ]) {
      expect((await get(`/api/metrics?${query}`)).status).toBe(400);
    }
  });

  it('answers an empty store with nulls, never NaN', async () => {
    const res = await get('/api/metrics');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('NaN');
    const m = JSON.parse(text) as Metrics;
    expect(m.unattended).toEqual({
      n: 0,
      of: 0,
      rate: null,
      interventions: {},
      adjusted: { n: 0, of: 0, rate: null, excluded: 0 },
    });
    expect(m.verification).toMatchObject({ runs: 0, failed: 0 });
    for (const s of m.stages) expect(s.totalMs).toBeNull();
  });
});

describe('GET /api/agents', () => {
  const ev = (job: string, type: string, min: number, stage?: string) =>
    appendEvent(store.db, job, type, stage ? { stage } : {}, null, at(min * MIN));

  it('puts every role in exactly one list, in ROLES order (AC6, AC9)', async () => {
    const view = await json<AgentsView>('/api/agents');
    const names = [...view.reviewers, ...view.stages].map((r) => r.role);
    expect(names.sort()).toEqual(ROLES.map((r) => r.name).sort());
    const order = (xs: { role: string }[]) =>
      xs.map((r) => ROLES.findIndex((x) => x.name === r.role));
    for (const xs of [view.reviewers, view.stages]) {
      expect(order(xs)).toEqual([...order(xs)].sort((a, b) => a - b));
    }
    expect(view.reviewers.map((r) => r.role)).toContain('spec-challenger');
    for (const r of [...view.reviewers, ...view.stages]) {
      for (const k of ['open', 'invocations', 'measured', 'source'])
        expect(r).not.toHaveProperty(k);
    }
  });

  it("carries each role's configured model pool and the config file (ticket 0513)", async () => {
    const file = join(store.paths.config, 'factory.json');
    writeFileSync(file, JSON.stringify({ models: { builder: ['sonnet', 'opus'] } }));
    const view = await json<AgentsView>('/api/agents');
    expect(view.models.map((m) => m.role)).toEqual(ROLES.map((r) => r.name));
    expect(view.models.find((m) => m.role === 'builder')?.pool).toEqual(['sonnet', 'opus']);
    expect(view.configFile).toBe(displayPath(file));
  });

  it('counts reviewer verdicts from review rows, skipping open ones (AC3)', async () => {
    const id = seedJob({ createdAt: at(0) });
    const row = (round: number, verdict: 'pass' | 'changes' | null, from: number, to?: number) => ({
      jobId: id,
      round,
      reviewer: 'security',
      verdict,
      createdAt: at(from),
      completedAt: to === undefined ? null : at(to),
    });
    store.db
      .insert(reviews)
      .values([
        row(1, null, 0),
        row(2, 'pass', 0, 10 * MIN),
        row(3, 'changes', 0, 30 * MIN),
        row(4, 'pass', 5 * MIN, 5 * MIN), // recorded without a pending row: zero-length
      ])
      .run();
    const view = await json<AgentsView>('/api/agents');
    expect(view.reviewers.find((r) => r.role === 'security')).toEqual({
      role: 'security',
      runs: 3,
      pass: 2,
      changes: 1,
      unmeasured: 1,
      averageMs: 20 * MIN,
      medianMs: 20 * MIN,
      // Ticket 0083: the measured 10 + 30 minutes; the zero-length run is left out.
      totalMs: 40 * MIN,
      tokens: null,
    });
  });

  it('counts spec-challenger runs from registered spec reviews (AC8)', async () => {
    const art = (jobId: string, path: string, marker: string | null) => ({
      jobId,
      stage: 'spec' as const,
      round: null,
      path,
      bytes: 1,
      marker,
      createdAt: at(0),
    });
    const a = seedJob({ createdAt: at(0) });
    const b = seedJob({ createdAt: at(0) });
    store.db
      .insert(artifacts)
      .values([
        art(a, 'spec-review-1.md', 'changes'),
        art(a, 'spec-review-2.md', 'pass'),
        art(a, 'spec.md', null),
        art(a, 'round-1/review-security.md', 'changes'), // a review artifact, not the challenger's
        art(b, 'spec-review-1.md', 'pass'),
      ])
      .run();
    const view = await json<AgentsView>('/api/agents');
    expect(view.stages.map((r) => r.role)).not.toContain('spec-challenger');
    expect(view.reviewers.find((r) => r.role === 'spec-challenger')).toEqual({
      role: 'spec-challenger',
      runs: 3,
      pass: 2,
      changes: 1,
      unmeasured: 3,
      averageMs: null,
      medianMs: null,
      // Ticket 0083: no spec review has a start time, so nothing is measured.
      totalMs: null,
      tokens: null,
    });
  });

  it('times each spec challenge from the spec.md registration before it (ticket 0514)', async () => {
    const art = (jobId: string, path: string, marker: string | null, ms: number) => ({
      jobId,
      stage: 'spec' as const,
      round: null,
      path,
      bytes: 1,
      marker,
      createdAt: at(ms),
    });
    const registered = (jobId: string, type: string, path: string, ms: number) =>
      appendEvent(store.db, jobId, type, { path }, null, at(ms));
    const S = 1000;
    // (a) one pass: spec.md at 4m10s, spec-review-1 at 7m40s -> 3m30s.
    const a = seedJob({ createdAt: at(0) });
    registered(a, 'artifact.registered', 'spec.md', 250 * S);
    registered(a, 'artifact.registered', 'notes.md', 300 * S); // another path: not a start
    // (b) two rounds: spec-review-2 runs from the rewrite after spec-review-1 (10m -> 15m).
    const b = seedJob({ createdAt: at(0) });
    registered(b, 'artifact.registered', 'spec.md', 0);
    registered(b, 'artifact.replaced', 'spec.md', 10 * MIN);
    // (c) no start: spec-review-2 without a rewrite after spec-review-1, and a job with no event.
    const c = seedJob({ createdAt: at(0) });
    registered(c, 'artifact.registered', 'spec.md', 0);
    const d = seedJob({ createdAt: at(0) });
    store.db
      .insert(artifacts)
      .values([
        art(a, 'spec.md', null, 250 * S),
        art(a, 'spec-review-1.md', 'pass', 460 * S),
        art(b, 'spec.md', null, 10 * MIN),
        art(b, 'spec-review-1.md', 'changes', 6 * MIN),
        art(b, 'spec-review-2.md', 'pass', 15 * MIN),
        art(c, 'spec.md', null, 0),
        art(c, 'spec-review-1.md', 'changes', 2 * MIN),
        art(c, 'spec-review-2.md', 'pass', 9 * MIN),
        art(d, 'spec-review-1.md', 'pass', 4 * MIN),
      ])
      .run();
    const view = await json<AgentsView>('/api/agents');
    // Measured: 3m30s, 6m, 5m, 2m; unmeasured: c's spec-review-2 and d's spec-review-1.
    expect(view.reviewers.find((r) => r.role === 'spec-challenger')).toEqual({
      role: 'spec-challenger',
      runs: 6,
      pass: 4,
      changes: 2,
      unmeasured: 2,
      averageMs: (210 * S + 6 * MIN + 5 * MIN + 2 * MIN) / 4,
      medianMs: (210 * S + 5 * MIN) / 2,
      totalMs: 210 * S + 6 * MIN + 5 * MIN + 2 * MIN,
      tokens: null,
    });
    expect(view.byModel.challengers.map((r) => r.medianMs)).toEqual([(210 * S + 5 * MIN) / 2]);

    // Only unmeasured passes: the per-model median is null, never zero.
    store.db.delete(artifacts).where(eq(artifacts.jobId, a)).run();
    store.db.delete(artifacts).where(eq(artifacts.jobId, b)).run();
    store.db.delete(artifacts).where(eq(artifacts.jobId, c)).run();
    const none = await json<AgentsView>('/api/agents');
    expect(none.reviewers.find((r) => r.role === 'spec-challenger')).toMatchObject({
      runs: 1,
      unmeasured: 1,
      medianMs: null,
    });
    expect(none.byModel.challengers.map((r) => r.medianMs)).toEqual([null]);
  });

  it('maps each stage end to its column and splits builders by mode (AC5)', async () => {
    const full = seedJob({ createdAt: at(0) });
    ev(full, 'stage.started', 0, 'build');
    ev(full, 'stage.completed', 1, 'build');
    ev(full, 'stage.started', 2, 'build');
    ev(full, 'stage.failed', 5, 'build');
    ev(full, 'stage.started', 6, 'build');
    ev(full, 'job.blocked', 10);
    ev(full, 'stage.started', 11, 'build');
    ev(full, 'job.reworked', 12);
    ev(full, 'stage.started', 13, 'build');
    ev(full, 'job.cancelled', 14);
    ev(full, 'stage.started', 15, 'build');
    ev(full, 'job.interrupted', 16);
    ev(full, 'stage.started', 17, 'review'); // review visits belong to no stage role
    ev(full, 'stage.completed', 18, 'review');
    ev(full, 'stage.started', 19, 'build'); // no end yet: not counted
    const fast = seedJob({ createdAt: at(0) }, 'fast');
    ev(fast, 'stage.started', 0, 'build');
    ev(fast, 'stage.completed', 7, 'build');

    const view = await json<AgentsView>('/api/agents');
    const of = (role: string) => view.stages.find((r) => r.role === role);
    const usage = jobUsage(store, full)
      .stages.filter((v) => v.stage === 'build')
      .flatMap((v) => (v.durationMs ? [v.durationMs] : []));
    expect(usage).toEqual([MIN, 3 * MIN, 4 * MIN, MIN, MIN, MIN]);
    expect(of('builder')).toEqual({
      role: 'builder',
      runs: 6,
      completed: 1,
      failed: 1,
      escalated: 1,
      sentBack: 1,
      cancelled: 1,
      interrupted: 1,
      unmeasured: 0,
      averageMs: usage.reduce((a, b) => a + b, 0) / usage.length,
      medianMs: MIN,
      totalMs: 11 * MIN,
      tokens: null,
    });
    expect(of('fast-builder')).toMatchObject({ runs: 1, completed: 1, medianMs: 7 * MIN });
    for (const r of view.stages) {
      expect(r.runs).toBe(
        r.completed + r.failed + r.escalated + r.sentBack + r.cancelled + r.interrupted,
      );
    }
    for (const r of view.reviewers) expect(r.runs).toBe(r.pass + r.changes);
  });

  const counts = (input: number, output = 0, cacheRead = 0, cacheCreation = 0) => ({
    input,
    output,
    cacheRead,
    cacheCreation,
  });
  const usageRow = (ref: string, agents?: Record<string, ReturnType<typeof counts>>) => {
    insertUsage(store, {
      ref,
      jobId: seedJob({ createdAt: at(0) }),
      source: 'runner',
      hours: [{ hour: T0, ...counts(1000, 1000, 1000, 1000) }],
      ...(agents ? { agents } : {}),
    });
  };

  it('counts a row recorded before the split as unattributed, never as zero (ticket 0083 AC5)', async () => {
    usageRow('old');
    let view = await json<AgentsView>('/api/agents');
    expect(view.attributed).toEqual({ sessions: 0, of: 1 });
    expect(view.coordinator).toBeNull();
    expect(view.other).toBeNull();
    for (const r of [...view.reviewers, ...view.stages]) expect(r.tokens).toBeNull();

    usageRow('new', { coordinator: counts(5), security: counts(2, 1) });
    view = await json<AgentsView>('/api/agents');
    expect(view.attributed).toEqual({ sessions: 1, of: 2 });
    // The old row's 1000s appear nowhere; a role with nothing attributed reads zero.
    expect(view.coordinator).toEqual(counts(5));
    expect(view.other).toEqual(counts(0));
    expect(view.reviewers.find((r) => r.role === 'security')?.tokens).toEqual(counts(2, 1));
    expect(view.stages.find((r) => r.role === 'builder')?.tokens).toEqual(counts(0));
  });

  it("sums each role's tokens, coordinator, and other over recorded rows (ticket 0083 AC6)", async () => {
    usageRow('s1', { coordinator: counts(10), builder: counts(1, 2, 3, 4), other: counts(7) });
    usageRow('s2', { coordinator: counts(1), builder: counts(1, 1, 1, 1), correctness: counts(9) });
    const view = await json<AgentsView>('/api/agents');
    expect(view.stages.find((r) => r.role === 'builder')?.tokens).toEqual(counts(2, 3, 4, 5));
    expect(view.reviewers.find((r) => r.role === 'correctness')?.tokens).toEqual(counts(9));
    expect(view.coordinator).toEqual(counts(11));
    expect(view.other).toEqual(counts(7));
    expect(view.attributed).toEqual({ sessions: 2, of: 2 });
  });
});

describe('analytics reads are safe (AC5)', () => {
  it('never exposes owner tokens and never changes a job', async () => {
    seedRuns();
    const claimed = seedJob({ createdAt: at(0) });
    claimJob(store, claimed, { session: 's1' });
    const before = listJobs(store.db);
    for (const path of ['/api/runs', '/api/agents']) {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain('ownerToken');
    }
    expect(listJobs(store.db)).toEqual(before);
  });
});

describe('GET /api/agents per model (ticket 0169, AC4)', () => {
  let repo: { clone: string; bare: string };
  beforeEach(() => {
    repo = drive.makePolicyRepo();
  });
  afterEach(() => {
    for (const d of [repo.clone, repo.bare]) rmSync(d, { recursive: true, force: true });
  });
  const config = (models: Record<string, unknown>) => {
    writeFileSync(join(store.paths.config, 'factory.json'), JSON.stringify({ models }));
  };
  /** The job's PR merged an hour ago: its first successful `pr.merged` evidence. */
  const merged = (id: string) => {
    store.db.update(jobs).set({ prState: 'merged' }).where(eq(jobs.id, id)).run();
    const ts = new Date(Date.now() - HOUR).toISOString();
    appendEvent(store.db, id, 'pr.merged', { ok: true, mergeCommit: 'm' }, null, ts);
  };
  /** One review round: `changes` ask for changes; `findings[k]` raised blocking finding k+1. */
  function round(c: drive.Ctx, changes: string[], findings: string[]): void {
    drive.go(store, c, 'start');
    for (const r of ['security', 'correctness', 'code-quality']) {
      drive.verdict(store, c, r, changes.includes(r) ? 'CHANGES' : 'PASS');
    }
    const n = String(getJob(store.db, c.id).round);
    const lines = findings.map(
      (who, i) => `${String(i + 1)}. [BLOCKING] f — p → q (reviewers: ${who})`,
    );
    const body = drive
      .consolidated(store, c, String(findings.length))
      .replace(/^## Findings\n[\s\S]*?\n\n/m, `## Findings\n${lines.join('\n')}\n\n`);
    drive.add(store, c, `round-${n}/consolidated.md`, body);
    drive.go(store, c, 'complete');
  }
  function rebuild(c: drive.Ctx, answers: string): void {
    drive.go(store, c, 'start');
    commitFile(c.wt, 'src/r2.ts', '// r2\n', 'r2');
    drive.verify(store, c);
    drive.add(
      store,
      c,
      'build.md',
      `${fixture('build.md')}\n## Findings addressed\n\n${answers}\n`,
      true,
    );
    drive.go(store, c, 'complete');
  }

  it('reports reviewer, challenger, and builder rows per model with findings and escapes', async () => {
    // A (default pools): security's 1.1 fixed and passed next round; correctness's 1.2 declined
    // and then approved over; a CI repair after the passing round 2.
    const a = drive.start(store, repo.clone);
    drive.toReview(store, a);
    round(a, ['security'], ['security', 'correctness']);
    rebuild(a, '- 1.1: fixed\n- 1.2: declined — out of scope');
    drive.simplify(store, a);
    drive.passRound(store, a);
    drive.approve(store, a);
    // The event a CI rework writes (core/workflow.ts), after round 2: reaching ci needs a gh shim.
    appendEvent(
      store.db,
      a.id,
      'job.reworked',
      { from: 'ci', reason: 'test failed', ciRepairs: 0 },
      null,
      new Date().toISOString(),
    );
    store.db.update(jobs).set({ ciRepairs: 1 }).where(eq(jobs.id, a.id)).run();
    store.db
      .update(reviews)
      .set({ createdAt: at(0), completedAt: at(10 * MIN) })
      .where(and(eq(reviews.jobId, a.id), eq(reviews.reviewer, 'security')))
      .run();
    insertUsage(store, {
      ref: 'r-a',
      jobId: a.id,
      source: 'backfill',
      hours: [{ hour: T0, input: 100, output: 20, cacheRead: 5, cacheCreation: 3 }],
    });

    // B (legacy: no draw): code-quality's fixed 1.1 has no next round yet; correctness's 1.2 is
    // declined on an active job; its PR merged. A bug ticket names B and records a cause on it.
    const b = drive.start(store, repo.clone);
    store.db
      .delete(events)
      .where(and(eq(events.jobId, b.id), eq(events.type, 'models.drawn')))
      .run();
    drive.toReview(store, b);
    round(b, ['code-quality'], ['code-quality', 'correctness']);
    rebuild(b, '- 1.1: fixed\n- 1.2: declined — not a defect');
    merged(b.id);
    const bug = createTicket(store, {
      title: 'Export breaks',
      type: 'bug',
      body: `After ${b.id}.`,
      repo: 'r',
      repoPath: '/r',
    });

    // C (security on sonnet): correctness's 1.1 never answered, the job escalated and cancelled.
    // Its PR merged; a revert ticket names it and records a cause on C.
    config({ security: 'sonnet' });
    const c = drive.start(store, repo.clone);
    config({});
    drive.toReview(store, c);
    round(c, ['correctness'], ['correctness']);
    drive.go(store, c, 'escalate', 'stuck');
    cancelJob(store, c.id, { source: 'cli', session: drive.SESSION, reason: 'dropped' });
    store.db
      .update(jobs)
      .set({ prUrl: 'https://github.com/acme/alpha/pull/7' })
      .where(eq(jobs.id, c.id))
      .run();
    merged(c.id);
    const revert = createTicket(store, {
      title: 'Revert CSV export',
      type: 'chore',
      body: 'Undo https://github.com/acme/alpha/pull/7',
      repo: 'r',
      repoPath: '/r',
    });

    // Naming a job or its PR in text, or a "revert" title, marks no escape: only CI repairs count.
    const onlyCi = (v: AgentsView) =>
      v.byModel.reviewers.every(
        ({ escapes: e }) => e.confirmed + e.inferred + e.suspected === 0 && e.total === e.ciRepair,
      );
    expect(onlyCi(await json<AgentsView>('/api/agents'))).toBe(true);
    addTicketCause(store, bug.id, { job: { id: b.id }, status: 'inferred' });
    addTicketCause(store, revert.id, { job: { id: c.id }, status: 'confirmed' });

    const view = await json<AgentsView>('/api/agents');
    const zero = {
      onlyObjector: 0,
      realCatches: 0,
      fixed: 0,
      unresolved: 0,
      falseAlarms: { total: 0, declined: 0, overruled: 0, vanished: 0 },
      escapes: { total: 0, of: 0, ciRepair: 0, confirmed: 0, inferred: 0, suspected: 0 },
      medianMs: null,
    };
    const esc = (of: number, ciRepair: number, confirmed: number, inferred: number) => ({
      total: Math.max(ciRepair, confirmed, inferred),
      of,
      ciRepair,
      confirmed,
      inferred,
      suspected: 0,
    });
    const fa = (declined: number, overruled: number, vanished: number) => ({
      total: declined + overruled + vanished,
      declined,
      overruled,
      vanished,
    });
    const row = (
      role: string,
      model: string | null,
      same: boolean | null,
      n: number,
      x: number,
    ) => ({
      role,
      model,
      sameAsAuthor: same,
      fellBack: false,
      reviews: n,
      objections: x,
      objectionRate: x / n,
    });
    expect(view.byModel.reviewers).toEqual([
      { ...row('security', null, null, 1, 0), ...zero, escapes: esc(1, 0, 0, 1) },
      {
        ...row('security', 'opus', true, 2, 1),
        ...zero,
        onlyObjector: 1,
        realCatches: 1,
        escapes: esc(1, 1, 0, 0),
        medianMs: 10 * MIN,
      },
      { ...row('security', 'sonnet', false, 1, 0), ...zero, escapes: esc(1, 0, 1, 0) },
      {
        ...row('correctness', null, null, 1, 0),
        ...zero,
        falseAlarms: fa(1, 0, 0),
        escapes: esc(1, 0, 0, 1),
      },
      {
        ...row('correctness', 'sonnet', false, 3, 1),
        ...zero,
        onlyObjector: 1,
        falseAlarms: fa(0, 1, 1),
        escapes: esc(1, 1, 0, 0),
      },
      { ...row('code-quality', null, null, 1, 1), ...zero, onlyObjector: 1, unresolved: 1 },
      {
        ...row('code-quality', 'sonnet', false, 3, 0),
        ...zero,
        escapes: { total: 2, of: 2, ciRepair: 1, confirmed: 1, inferred: 0, suspected: 0 },
      },
    ]);
    // Driven passes run in real time: a measured one is a few ms, a same-ms one is unmeasured.
    expect(view.byModel.challengers.map((r) => ({ ...r, medianMs: null }))).toEqual([
      { ...row('spec-challenger', null, null, 1, 0), medianMs: null },
      { ...row('spec-challenger', 'sonnet', false, 2, 0), medianMs: null },
    ]);
    for (const r of view.byModel.challengers) expect(r.medianMs ?? 1).toBeGreaterThan(0);
    const builder = (model: string | null, over: Record<string, unknown>) => ({
      role: 'builder',
      model,
      sameAsAuthor: null,
      fellBack: false,
      firstPassRate: 1,
      ...over,
    });
    expect(view.byModel.builders.filter((r) => r.role === 'builder')).toEqual([
      builder(null, {
        jobs: 1,
        meanRounds: 1,
        meanCiRepairs: 0,
        escalationsPerJob: 0,
        tokenJobs: 0,
        meanTokens: null,
      }),
      builder('opus', {
        jobs: 2,
        meanRounds: 1.5,
        meanCiRepairs: 0.5,
        escalationsPerJob: 0.5,
        tokenJobs: 1,
        meanTokens: 128,
      }),
    ]);
    expect(
      view.byModel.builders.filter((r) => r.role === 'spec-writer').map((r) => r.jobs),
    ).toEqual([1, 2]);
    expect(
      view.byModel.authorTotals.find((r) => r.role === 'security' && r.sameAsAuthor === false),
    ).toEqual({
      role: 'security',
      sameAsAuthor: false,
      reviews: 1,
      objections: 0,
      objectionRate: 0,
    });
    expect(view.notes.map((n) => n.text)).toContain(
      'security on opus: 1 objections in 2 reviews; not enough data.',
    );
    expect(view.notes.find((n) => n.text.startsWith('builder on opus'))).toEqual({
      role: 'builder',
      text: 'builder on opus: 2 jobs; not enough data.',
      n: 2,
      confidence: 'low',
    });
    // Legacy rows never appear in a note.
    expect(view.notes.some((n) => n.text.includes('null'))).toBe(false);

    for (const r of view.byModel.reviewers)
      expect(r.escapes.total).toBeLessThanOrEqual(r.escapes.of);

    // A suspected cause is shown and not counted.
    setTicketCauseStatus(store, revert.id, c.id, 'suspected');
    const escapesOf = (v: AgentsView, role: string) =>
      v.byModel.reviewers.find((r) => r.role === role && r.model === 'sonnet')?.escapes;
    const suspected = await json<AgentsView>('/api/agents');
    expect(escapesOf(suspected, 'security')).toEqual({ ...esc(1, 0, 0, 0), suspected: 1 });
    expect(escapesOf(suspected, 'code-quality')).toEqual({ ...esc(2, 1, 0, 0), suspected: 1 });

    // A rejected cause marks nothing.
    setTicketCauseStatus(store, bug.id, b.id, 'rejected');
    setTicketCauseStatus(store, revert.id, c.id, 'rejected');
    expect(onlyCi(await json<AgentsView>('/api/agents'))).toBe(true);
  });

  it("puts a pair's escapes and denominator on the row of the reviewer's latest PASS", async () => {
    const d = drive.start(store, repo.clone);
    drive.toReview(store, d);
    round(d, ['correctness'], ['correctness']);
    // A CI repair after round 1, which security passed on another model than round 2.
    appendEvent(
      store.db,
      d.id,
      'job.reworked',
      { from: 'ci', reason: 'x' },
      null,
      new Date().toISOString(),
    );
    store.db
      .update(reviews)
      .set({ model: 'haiku' })
      .where(and(eq(reviews.jobId, d.id), eq(reviews.reviewer, 'security')))
      .run();
    rebuild(d, '- 1.1: fixed');
    drive.simplify(store, d);
    drive.passRound(store, d);
    merged(d.id);
    const t = createTicket(store, { title: 'Broken', type: 'bug', repo: 'r', repoPath: '/r' });
    addTicketCause(store, t.id, { job: { id: d.id }, status: 'confirmed' });
    const security = (await json<AgentsView>('/api/agents')).byModel.reviewers.filter(
      (r) => r.role === 'security',
    );
    const pick = ({ escapes: e }: (typeof security)[number]) => [
      e.of,
      e.total,
      e.ciRepair,
      e.confirmed,
    ];
    expect(security.map((r) => [r.model, r.reviews, ...pick(r)])).toEqual([
      ['haiku', 1, 0, 0, 0, 0],
      ['opus', 1, 1, 1, 1, 1],
    ]);
  });
});

describe('GET /api/health', () => {
  // The range ends with the hour holding NOW: bucket 22 is T0's hour, bucket 23 the next, partial one.
  const NOW = T0 + 90 * MIN;
  const ev = (job: string, type: string, min: number, payload: Record<string, unknown> = {}) =>
    appendEvent(store.db, job, type, payload, null, at(min * MIN));
  const hours = (v: HealthView, id: string) => v.buckets.slice(21).map((b) => b.values[id]);

  it('serves one value per series per bucket and refuses other ranges (AC1, AC2)', async () => {
    for (const q of ['hours=5', 'hours=abc', '']) {
      const res = await get(`/api/health?${q}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: { type: 'UsageError', message: 'hours must be one of 24, 168, or 720' },
      });
    }
    const before = Date.now();
    const v = await json<HealthView>('/api/health?hours=24');
    expect(v.hours).toBe(24);
    expect(v.buckets).toHaveLength(24);
    const last = Date.parse(v.buckets.at(-1)?.hour ?? '');
    expect([rangeOf(24, before).last, rangeOf(24, Date.now()).last]).toContain(last);
    expect(Date.parse(v.buckets[0]?.hour ?? '')).toBe(last - 23 * HOUR);
    const ids = v.series.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const b of v.buckets) expect(Object.keys(b.values)).toEqual(ids);
    expect(Object.keys(v.total)).toEqual(ids);
    // Groups in table order, and no controller stop series on an empty store.
    expect([...new Set(v.series.map((s) => s.group))]).toEqual([
      'errors',
      'reviewers',
      'throughput',
    ]);
    expect(ids.some((id) => id.startsWith('stop.'))).toBe(false);
    expect(ids.slice(0, 2)).toEqual(['failed.spec', 'failed.build']);
    expect(ids).not.toContain('failed.needs-human');
    for (const s of v.series) expect(v.total[s.id]).toBe(s.unit === 'count' ? 0 : null);
    expect((await json<HealthView>('/api/health?hours=168')).buckets).toHaveLength(168);
    expect(health(store, '720', NOW).buckets).toHaveLength(720);
  });

  it('counts events and rows in the UTC hour of their time (AC3 to AC8, AC12)', () => {
    const a = seedJob({
      status: 'completed',
      round: 1,
      createdAt: at(-30 * MIN),
      completedAt: at(10 * MIN),
    }); // 40 min, first hour
    seedJob({ status: 'completed', round: 3, createdAt: at(0), completedAt: at(20 * MIN) }); // 20 min
    const byEvent = seedJob({ status: 'completed', round: 5, createdAt: at(0) });
    ev(byEvent, 'job.completed', 70); // 70 min, second hour
    seedJob({ status: 'cancelled', round: 9, createdAt: at(0), completedAt: at(-23 * HOUR) }); // too old

    ev(a, 'stage.failed', -22 * 60 - 1, { stage: 'build' }); // one minute before the first bucket
    ev(a, 'stage.failed', 5, { stage: 'build' });
    ev(a, 'stage.failed', 65, { stage: 'build' });
    ev(a, 'stage.failed', 65, { stage: 'bogus' }); // not a stage: no series
    ev(a, 'job.blocked', 6, { from: 'review', reason: MAX_ROUNDS_REASON });
    ev(a, 'job.blocked', 66, { from: 'ci', reason: 'CI went away' });
    ev(a, 'job.blocked', 67, { from: 'build' });
    ev(a, 'runner.stopped', 7, { code: 'no-progress' });
    ev(a, 'runner.stopped', 68, { code: 'merge-blocked' });
    ev(a, 'pr.merged', 8, { ok: false, error: 'refused' });
    ev(a, 'pr.merged', 69, { ok: true, mergeCommit: 'abc', verified: true, ticketId: 't1' });
    ev(a, 'pr.merged', 69, { ok: true, mergeCommit: 'abd', verified: true, ticketId: null });
    ev(a, 'job.reworked', 9, { from: 'ci' });
    ev(a, 'job.reworked', 70, { from: 'ci', integration: true });
    // Failed verification runs are counted from the rows (ticket 0298), not from events.
    const vrun = (status: 'failed' | 'passed', min: number) =>
      store.db
        .insert(verificationRuns)
        .values({
          jobId: a,
          head: 'h',
          tree: 't',
          dirty: [],
          configFingerprint: 'f',
          policySource: 'baseline',
          status,
          startedAt: at(min * MIN),
          completedAt: at(min * MIN),
        })
        .run();
    vrun('failed', 11);
    vrun('passed', 11);
    ev(a, 'verification.completed', 65, { status: 'failed' }); // an event without a row: not counted
    ev(a, 'ci.observed', 12, { outcome: 'failing' });
    ev(a, 'ci.observed', 13); // a `pr status` observation: no outcome

    const ci = seedJob({ createdAt: at(0) });
    ev(ci, 'stage.started', 10, { stage: 'ci' });
    ev(ci, 'stage.completed', 20, { stage: 'ci' }); // 10 min, first hour
    ev(ci, 'stage.started', 30, { stage: 'ci' });
    ev(ci, 'stage.failed', 62, { stage: 'ci' }); // 32 min, second hour
    ev(ci, 'stage.started', 63, { stage: 'ci' }); // still open

    const review = (round: number, verdict: 'pass' | 'changes' | null, done?: number) => ({
      jobId: a,
      round,
      reviewer: 'security',
      verdict,
      createdAt: at(0),
      completedAt: done === undefined ? null : at(done * MIN),
    });
    store.db
      .insert(reviews)
      .values([review(1, 'pass', 15), review(2, 'changes', 75), review(3, null)])
      .run();
    store.db
      .insert(artifacts)
      .values({
        jobId: a,
        stage: 'spec',
        round: null,
        path: 'spec-review-1.md',
        bytes: 1,
        marker: 'CHANGES',
        createdAt: at(16 * MIN),
      })
      .run();

    const before = listJobs(store.db);
    const v = health(store, '24', NOW);
    expect(listJobs(store.db)).toEqual(before);
    expect(v.buckets.slice(21).map((b) => b.hour)).toEqual([at(-HOUR), at(0), at(HOUR)]);
    const expected: Record<string, [(number | null)[], number | null]> = {
      // errors; the event before the range is in no bucket and not in the total (d)
      'failed.build': [[0, 1, 1], 2],
      'failed.ci': [[0, 0, 1], 1],
      'blocked.from.review': [[0, 1, 0], 1],
      'blocked.from.ci': [[0, 0, 1], 1],
      'blocked.reason.max-rounds': [[0, 1, 0], 1],
      'blocked.reason.other': [[0, 0, 2], 2],
      'blocked.reason.scope-gap': [[0, 0, 0], 0],
      'verification.failed': [[0, 1, 0], 1],
      'ci.failed': [[0, 1, 0], 1],
      'ci.repair': [[0, 1, 0], 1],
      'merge.failed': [[0, 1, 0], 1],
      'merge.stopped': [[0, 0, 1], 1],
      'stop.no-progress': [[0, 1, 0], 1],
      'stop.merge-blocked': [[0, 0, 1], 1],
      // reviewers; the cancelled job finished before the range
      'review.runs.security': [[0, 1, 1], 2],
      'review.changes.security': [[0, 0, 1], 1],
      'review.runs.correctness': [[0, 0, 0], 0],
      'spec-challenge.runs': [[0, 1, 0], 1],
      'spec-challenge.changes': [[0, 1, 0], 1],
      'review.rounds': [[null, 2, 5], 3],
      'rework.from.ci': [[0, 1, 1], 2],
      'rework.from.approve': [[0, 0, 0], 0],
      // throughput: medians per hour, null when empty, and over every span in the total
      'tickets.merged': [[0, 0, 1], 1],
      'jobs.completed': [[0, 2, 1], 3],
      'jobs.duration': [[null, 30 * MIN, 70 * MIN], 40 * MIN],
      'ci.visits': [[0, 1, 1], 2],
      'ci.wait': [[null, 10 * MIN, 32 * MIN], 21 * MIN],
    };
    for (const [id, [perHour, total]] of Object.entries(expected)) {
      expect([id, hours(v, id), v.total[id]]).toEqual([id, perHour, total]);
    }
    // Nothing happened in the 21 hours before.
    for (const b of v.buckets.slice(0, 21)) {
      for (const s of v.series) expect(b.values[s.id]).toBe(s.unit === 'count' ? 0 : null);
    }
    // Stop codes seen in the range follow the fixed error series, sorted by code.
    const ids = v.series.map((s) => s.id);
    const i = ids.indexOf('merge.stopped');
    expect(ids.slice(i, i + 4)).toEqual([
      'merge.stopped',
      'stop.merge-blocked',
      'stop.no-progress',
      'review.runs.security',
    ]);
    expect(v.series.find((s) => s.id === 'stop.no-progress')).toEqual({
      id: 'stop.no-progress',
      label: 'Controller stop: no-progress',
      group: 'errors',
      unit: 'count',
    });
    expect(ids).not.toContain('failed.bogus');
  });
});
