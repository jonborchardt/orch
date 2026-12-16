/**
 * `orch metrics` by company (ticket 0454): verification runs and controller-run jobs grouped by
 * the Claude children of other jobs recorded beside them (`otherChildRepos`), and merged
 * deliveries by whether another job merged under them. What was recorded before the evidence
 * existed is in `of` only: never in a group, never zero.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { FLAKY_EVENT } from '../src/core/flake.ts';
import { type Metrics, metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { integrations, jobs, ticketCauses, verificationRuns } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

const MIN = 60_000;
const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const R = 'orch-runner';
const A = 'github.com/acme/alpha';
const B = 'github.com/acme/beta';

type Ev = [min: number, type: string, payload?: Record<string, unknown>];
type Repos = (string | null)[];

function job(store: TempStore, evs: Ev[]): string {
  const { id } = createJob(store, {
    title: 'Seeded',
    description: 'Seeded',
    repo: A,
    repoPath: '/repos/alpha',
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(0), status: 'completed', completedAt: at(90) })
    .where(eq(jobs.id, id))
    .run();
  for (const [min, type, payload] of [...evs].sort((a, b) => a[0] - b[0])) {
    appendEvent(store.db, id, type, payload ?? {}, R, at(min));
  }
  return id;
}

/** A `runner.session` of `seconds`; without `company` it has the shape of an older build. */
const child = (seconds: number, company?: { start: Repos; end: Repos }): Ev => [
  5,
  'runner.session',
  { seconds, ...(company === undefined ? {} : { otherChildRepos: company }) },
];
const merged = (min: number, ticketId: number): Ev => [
  min,
  'pr.merged',
  { ok: true, verified: true, mergeCommit: String(ticketId).repeat(40), ticketId },
];
const both = (repos: Repos) => ({ start: repos, end: repos });

/** A run from `from` to `to`; `load` is its `verification.completed` payload's (none: no event). */
function run(
  store: TempStore,
  jobId: string,
  status: 'passed' | 'failed',
  load?: Record<string, unknown>,
  [from, to] = [1, 2],
): number {
  const { id } = store.db
    .insert(verificationRuns)
    .values({
      jobId,
      head: 'a',
      tree: 't',
      dirty: [],
      configFingerprint: 'f',
      policySource: 'baseline',
      status,
      startedAt: at(from),
      completedAt: at(to),
    })
    .returning({ id: verificationRuns.id })
    .get();
  if (load !== undefined) {
    appendEvent(store.db, jobId, 'verification.completed', { runId: id, load }, R, at(to));
  }
  return id;
}
const OLD_POINT = { busy: 0.1, freeMem: 1, claudeChildren: 1, otherControllers: 1 };
/** A load whose points name the other children's repositories. */
const load = (start: Repos, end: Repos) => ({
  cpus: 4,
  start: { ...OLD_POINT, otherChildRepos: start },
  end: { ...OLD_POINT, otherChildRepos: end },
});
const OLD_LOAD = { cpus: 4, start: OLD_POINT, end: OLD_POINT };

const integration = (
  store: TempStore,
  jobId: string,
  status: 'merged' | 'conflict',
  material: string[],
) =>
  store.db
    .insert(integrations)
    .values({
      jobId,
      status,
      material,
      fromHead: 'a',
      baseRef: 'main',
      baseSha: 'b',
      startedAt: at(20),
      completedAt: at(21),
    })
    .run();

const NO_RUNS = { runs: null, failed: null, changed: null, flaky: null };
const NO_JOBS = { jobs: null, delivered: null, childHours: null, perChildHour: null };
const NO_COST = {
  jobs: null,
  expectedReopens: null,
  reverifications: null,
  reverificationMs: null,
  reverificationTimed: null,
  conflicts: null,
  materialMerges: null,
  repeatedStages: null,
  correctives: null,
};
/** Per number of live children `1` to `4`: `none` except where `at` says (ticket 0484). */
const byChildren = (none: object, at: Record<string, object> = {}) => ({
  byChildren: { '1': none, '2': none, '3': none, '4': none, ...at },
});
const NO_COST_BY_SETTING = {
  '1': { mergedUnder: NO_COST, notMergedUnder: NO_COST },
  '2': { mergedUnder: NO_COST, notMergedUnder: NO_COST },
  '3': { mergedUnder: NO_COST, notMergedUnder: NO_COST },
  '4': { mergedUnder: NO_COST, notMergedUnder: NO_COST },
  manual: { mergedUnder: NO_COST, notMergedUnder: NO_COST },
};

describe('orch metrics by company, from recorded payload (ticket 0454)', () => {
  let store: TempStore;
  let m: Metrics;

  beforeAll(() => {
    store = tempStore();
    // A manual job (no child) with the verification runs.
    const manual = job(store, []);
    run(store, manual, 'passed', load([], [])); // alone, before flags began
    const flagged = run(store, manual, 'failed', load([], [B])); // changes group: other-repo
    appendEvent(store.db, manual, FLAKY_EVENT, { runId: flagged, rule: 'unrelated' }, R, at(3));
    run(store, manual, 'passed', load([A], [A, B])); // same-repo at both points
    run(store, manual, 'failed', OLD_LOAD); // an older build's payload
    run(store, manual, 'failed', load([], [null])); // a child whose job was unknown
    run(store, manual, 'failed'); // no completed event

    // Delivered before `job.overlap` was first recorded in this store, by an older build's child.
    job(store, [child(600), merged(10, 1)]);
    // Alone; another job merged under it: every cost comes from its own rows and events.
    const under = job(store, [
      child(1800, both([])),
      [30, 'job.reopened', { kind: 'expected' }],
      [31, 'job.reopened', { kind: 'expected' }],
      [32, 'job.reopened', { kind: 'rejected' }],
      merged(60, 2),
      // The payload says the opposite of the rows: it must only select the group.
      [60, 'job.overlap', { merges: [], files: [], integration: 'conflict', repeated: true }],
    ]);
    integration(store, under, 'merged', ['x.ts']);
    run(store, under, 'passed', undefined, [22, 24]);
    const fix = createTicket(store, {
      title: 'T',
      type: 'bug',
      body: 'b',
      repo: A,
      repoPath: '/r',
    });
    store.db
      .insert(ticketCauses)
      .values({
        ticketId: fix.id,
        jobId: under,
        status: 'confirmed',
        basis: 'seeded',
        createdAt: at(0),
        updatedAt: at(0),
      })
      .run();
    // Children in two groups: the job counts beside another repository. Nothing merged under it.
    const apart = job(store, [
      child(1800, both([])),
      child(5400, { start: [B], end: [] }),
      [40, 'stage.started', { stage: 'build' }],
      [41, 'stage.completed', { stage: 'build' }],
      [42, 'stage.started', { stage: 'build' }],
      [43, 'stage.completed', { stage: 'build' }],
      merged(70, 3),
    ]);
    integration(store, apart, 'conflict', []);
    // One child of an older build: the job is not covered.
    job(store, [child(600), child(600, both([]))]);
    // Beside a same-repository child, no child time, nothing delivered.
    job(store, [child(0, both([A]))]);
    m = metrics(store);
  });
  afterAll(() => {
    store.cleanup();
  });

  it('groups verification runs by the span rule and leaves unrecorded ones in `of`', () => {
    expect(m.failureByCompany).toEqual({
      groups: {
        // Recorded before the store's first flag: never a 0-flaky run.
        alone: { runs: 1, failed: 0, changed: 0, flaky: { n: null, covered: 0 } },
        'other-repo': {
          runs: 1,
          failed: 1,
          changed: 1,
          flaky: { n: 1, covered: 1 },
          // Own child at the start (1 child of no other), one other at the end: 1 at both.
          ...byChildren(NO_RUNS, {
            '1': { runs: 1, failed: 1, changed: 0, flaky: { n: 1, covered: 1 } },
          }),
        },
        'same-repo': {
          runs: 1,
          failed: 0,
          changed: 0,
          flaky: { n: 0, covered: 1 },
          // One other child at the start, two at the end: at 2, a change of number.
          ...byChildren(NO_RUNS, {
            '2': { runs: 1, failed: 0, changed: 1, flaky: { n: 0, covered: 1 } },
          }),
        },
      },
      n: 3,
      of: 7,
    });
  });

  it('groups controller-run jobs by the child with the most company, per child hour', () => {
    expect(m.deliveredByCompany).toEqual({
      groups: {
        alone: { jobs: 1, delivered: 1, childHours: 0.5, perChildHour: 2 },
        'other-repo': {
          jobs: 1,
          delivered: 1,
          childHours: 2,
          perChildHour: 0.5,
          // Its child beside one other: 2 live children.
          ...byChildren(NO_JOBS, {
            '2': { jobs: 1, delivered: 1, childHours: 2, perChildHour: 0.5 },
          }),
        },
        'same-repo': {
          jobs: 1,
          delivered: 0,
          childHours: 0,
          perChildHour: null,
          ...byChildren(NO_JOBS, {
            '2': { jobs: 1, delivered: 0, childHours: 0, perChildHour: null },
          }),
        },
      },
      n: 3,
      of: 5,
    });
  });

  it('gives shared-base cost per delivered job from each named source, not the overlap payload', () => {
    const mergedUnder = {
      jobs: 1,
      expectedReopens: 2,
      reverifications: 1,
      reverificationMs: 2 * MIN,
      reverificationTimed: { n: 1, of: 1 },
      conflicts: 0,
      materialMerges: 1,
      repeatedStages: 0,
      correctives: 1,
    };
    const notMergedUnder = {
      jobs: 1,
      expectedReopens: 0,
      reverifications: 0,
      reverificationMs: null,
      reverificationTimed: { n: 0, of: 0 },
      conflicts: 1,
      materialMerges: 0,
      repeatedStages: 1,
      correctives: 0,
    };
    expect(m.sharedBaseCost).toEqual({
      mergedUnder,
      notMergedUnder,
      // Both under controllers without the setting: group 1.
      byMaxInFlight: { ...NO_COST_BY_SETTING, '1': { mergedUnder, notMergedUnder } },
      // The delivery merged before the first `job.overlap` is in `of` only.
      n: 2,
      of: 3,
      coverageFrom: at(60),
    });
  });

  it('prints every value with its n of m', () => {
    expect(formatMetrics(m)).toContain(
      [
        "Verification failure by company (3 of 7 runs with other children's repositories recorded; the rest not recorded):",
        '  alone: 1 of 3 runs; failed 0 of 1, changed group 0 of 1, flaky n/a of 0 covered runs',
        '  other-repo: 1 of 3 runs; failed 1 of 1, changed group 1 of 1, flaky 1 of 1 covered runs',
        '  same-repo: 1 of 3 runs; failed 0 of 1, changed group 0 of 1, flaky 0 of 1 covered runs',
        "Delivered per child hour by company (3 of 5 controller-run jobs with other children's repositories recorded on every child; manual jobs not counted):",
        '  alone: 1 of 3 jobs; 2.00 delivered per child hour (1 tickets over 0.50 child hours)',
        '  other-repo: 1 of 3 jobs; 0.50 delivered per child hour (1 tickets over 2.00 child hours)',
        '  same-repo: 1 of 3 jobs; n/a delivered per child hour (0 tickets over 0.00 child hours)',
        `Shared-base cost per delivered job (2 of 3 deliveries merged since ${at(60)}; the rest not recorded):`,
        '  another job merged under: 1 of 2 jobs; per job: expected reopens 2.00, re-verifications 1.00 taking 2.0m (1 of 1 timed), conflicts 0.00, material merges 1.00, repeated stages 0.00, corrective tickets 1.00',
        '  no other job merged under: 1 of 2 jobs; per job: expected reopens 0.00, re-verifications 0.00 taking n/a (0 of 0 timed), conflicts 1.00, material merges 0.00, repeated stages 1.00, corrective tickets 0.00',
      ].join('\n'),
    );
  });
});

describe('orch metrics by company on a store recorded by an older build', () => {
  let store: TempStore;

  beforeAll(() => {
    store = tempStore();
    const id = job(store, [child(600), merged(60, 1)]);
    run(store, id, 'failed', OLD_LOAD);
  });
  afterAll(() => {
    store.cleanup();
  });

  it('reads null for every group in JSON, never 0', () => {
    const r = json<Metrics>(orch(store.home, tempDir(), ['metrics', '--json']));
    expect(r.failureByCompany).toEqual({
      groups: {
        alone: NO_RUNS,
        'other-repo': { ...NO_RUNS, ...byChildren(NO_RUNS) },
        'same-repo': { ...NO_RUNS, ...byChildren(NO_RUNS) },
      },
      n: 0,
      of: 1,
    });
    expect(r.deliveredByCompany).toEqual({
      groups: {
        alone: NO_JOBS,
        'other-repo': { ...NO_JOBS, ...byChildren(NO_JOBS) },
        'same-repo': { ...NO_JOBS, ...byChildren(NO_JOBS) },
      },
      n: 0,
      of: 1,
    });
    // No `job.overlap` event in the store: nothing is covered.
    expect(r.sharedBaseCost).toEqual({
      mergedUnder: NO_COST,
      notMergedUnder: NO_COST,
      byMaxInFlight: NO_COST_BY_SETTING,
      n: 0,
      of: 1,
      coverageFrom: null,
    });
  });

  it('prints n/a for every group', () => {
    expect(formatMetrics(metrics(store))).toContain(
      [
        "Verification failure by company (0 of 1 runs with other children's repositories recorded; the rest not recorded):",
        '  alone: n/a',
        '  other-repo: n/a',
        '  same-repo: n/a',
        "Delivered per child hour by company (0 of 1 controller-run jobs with other children's repositories recorded on every child; manual jobs not counted):",
        '  alone: n/a',
        '  other-repo: n/a',
        '  same-repo: n/a',
        'Shared-base cost per delivered job (0 of 1 deliveries; the store has no job.overlap event, so none is recorded):',
        '  another job merged under: n/a',
        '  no other job merged under: n/a',
      ].join('\n'),
    );
  });
});
