/**
 * `orch metrics` by number of live Claude children (ticket 0484): inside `other-repo` and
 * `same-repo`, verification runs and controller-run jobs split by the other children recorded
 * (`otherChildRepos`) plus the point's own child. A run counts at the larger number of its two
 * points, a job at its children's largest; what was recorded before the evidence is in `of` only.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { type Metrics, metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs, verificationRuns } from '../src/storage/schema.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

const MIN = 60_000;
const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const R = 'orch-runner';
const A = 'github.com/acme/alpha';
const B = 'github.com/acme/beta';

function job(store: TempStore, events: [type: string, payload: Record<string, unknown>][]): string {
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
  for (const [type, payload] of events) appendEvent(store.db, id, type, payload, R, at(5));
  return id;
}

/** A `runner.session` of an hour beside the other children `start` and `end`. */
const child = (start: string[], end: string[]): [string, Record<string, unknown>] => [
  'runner.session',
  { seconds: 3600, otherChildRepos: { start, end } },
];

/** A load point: `children` controller children alive, `others` of them other jobs'. */
const point = (children: number, others?: string[]) => ({
  busy: 0.1,
  freeMem: 1,
  claudeChildren: children,
  otherControllers: 1,
  ...(others === undefined ? {} : { otherChildRepos: others }),
});

function run(
  store: TempStore,
  jobId: string,
  status: 'passed' | 'failed',
  start: object,
  end: object,
): void {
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
      startedAt: at(1),
      completedAt: at(2),
    })
    .returning({ id: verificationRuns.id })
    .get();
  const load = { cpus: 4, start, end };
  appendEvent(store.db, jobId, 'verification.completed', { runId: id, load }, R, at(2));
}

const NO_RUNS = { runs: null, failed: null, changed: null, flaky: null };
const NO_JOBS = { jobs: null, delivered: null, childHours: null, perChildHour: null };
const none = <T>(v: T) => ({ '1': v, '2': v, '3': v, '4': v });

describe('orch metrics by number of live children (ticket 0484)', () => {
  let store: TempStore;
  let m: Metrics;

  beforeAll(() => {
    store = tempStore();
    // Two children beside other-repository children: one at 2 live, one at 2 then 3. At 3.
    const x = job(store, [
      child([B], [B]),
      child([B], [B, B]),
      ['pr.merged', { ok: true, verified: true, mergeCommit: '1'.repeat(40), ticketId: 1 }],
    ]);
    // A controller run (its own child alive) whose points are at 2 and 3: it counts at 3.
    run(store, x, 'failed', point(2, [B]), point(3, [B, B]));
    // A hand-run /factory run beside one other child: no own child, 1 at both points.
    run(store, x, 'passed', point(1, [B]), point(1, [B]));
    // Recorded before otherChildRepos: in `of` only.
    run(store, x, 'failed', point(2), point(2));
    // Beside its own repository and three more: 5 live at the start, past the fixed four.
    job(store, [child([A, B, B, B], [A])]);
    // An older build's child: in `of` only.
    job(store, [['runner.session', { seconds: 3600 }]]);
    m = metrics(store);
  });
  afterAll(() => {
    store.cleanup();
  });

  it('splits verification runs by the larger number of their two points (AC1, AC5)', () => {
    const f = m.failureByCompany;
    expect(f.n).toBe(2);
    expect(f.of).toBe(3);
    expect(f.groups['other-repo']).toEqual({
      runs: 2,
      failed: 1,
      changed: 0,
      flaky: { n: null, covered: 0 },
      byChildren: {
        ...none(NO_RUNS),
        '1': { runs: 1, failed: 0, changed: 0, flaky: { n: null, covered: 0 } },
        '3': { runs: 1, failed: 1, changed: 1, flaky: { n: null, covered: 0 } },
      },
    });
    expect(f.groups['same-repo']).toEqual({ ...NO_RUNS, byChildren: none(NO_RUNS) });
    expect(f.groups.alone).toEqual(NO_RUNS);
    const runs = Object.values(f.groups['other-repo'].byChildren).map((g) => g.runs ?? 0);
    expect(runs.reduce((a, b) => a + b)).toBe(f.groups['other-repo'].runs);
  });

  it('splits controller-run jobs by the largest number among their children, own child counted (AC2)', () => {
    const d = m.deliveredByCompany;
    expect(d.n).toBe(2);
    expect(d.of).toBe(3);
    const x = { jobs: 1, delivered: 1, childHours: 2, perChildHour: 0.5 };
    expect(d.groups['other-repo']).toEqual({ ...x, byChildren: { ...none(NO_JOBS), '3': x } });
    const y = { jobs: 1, delivered: 0, childHours: 1, perChildHour: 0 };
    expect(d.groups['same-repo']).toEqual({
      ...y,
      byChildren: { ...none(NO_JOBS), '5': y },
    });
  });

  it('reads null for a number without a member in JSON and n/a in the text (AC5)', () => {
    const r = json<Metrics>(orch(store.home, tempDir(), ['metrics', '--json']));
    expect(r.failureByCompany.groups['other-repo'].byChildren['2']).toEqual(NO_RUNS);
    expect(r.deliveredByCompany.groups['same-repo'].byChildren['5']?.jobs).toBe(1);
    expect(formatMetrics(m)).toContain(
      [
        'Verification failure beside other children, by number of live children (the larger of the two points; out of the group):',
        '  other-repo 1: 1 of 2 runs; failed 0 of 1, changed number 0 of 1, flaky n/a of 0 covered runs',
        '  other-repo 2: n/a',
        '  other-repo 3: 1 of 2 runs; failed 1 of 1, changed number 1 of 1, flaky n/a of 0 covered runs',
        '  other-repo 4: n/a',
        '  same-repo 1: n/a',
      ].join('\n'),
    );
    expect(formatMetrics(m)).toContain(
      '  same-repo 5: 1 of 1 jobs; 0.00 delivered per child hour (0 tickets over 1.00 child hours)',
    );
  });
});
