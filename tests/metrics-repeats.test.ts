/**
 * `orch metrics` repeat visits by what sent the job back (ticket 0456, docs/metrics.md "Repeat
 * visits by cause"). Each job is seeded in its own repository so `--repo` reads one at a time;
 * events are one minute apart, so a visit lasts as many minutes as events it spans.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';

import { type Cost, metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { type Integration, integrations, jobs } from '../src/storage/schema.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

const MIN = 60_000;
const T0 = Math.floor((Date.now() - 1000 * MIN) / MIN) * MIN;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();

type Ev = [type: string, payload?: Record<string, unknown>, actor?: string];
/** An integration row started just after the event at that index. */
type Row = [status: Integration['status'], afterIndex: number, material?: string[]];

const started = (stage: string): Ev => ['stage.started', { stage }];
const completed = (stage: string, extra: Record<string, unknown> = {}): Ev => [
  'stage.completed',
  { stage, ...extra },
];
const visit = (stage: string): Ev[] => [started(stage), completed(stage)];
const review = (by: string[], blocking = by.length): Ev[] => [
  started('review'),
  completed('review', { changesRequestedBy: by, blocking }),
];
const PASS = review([]);
/** build, review passing, approve, pr, ci, every one completed. */
const DELIVERED = [...visit('build'), ...PASS, ...visit('approve'), ...visit('pr'), ...visit('ci')];

let store: TempStore;
const repo = (name: string) => `github.com/acme/${name}`;

function job(name: string, evs: Ev[], rows: Row[] = []): void {
  const { id } = createJob(store, {
    title: name,
    description: name,
    repo: repo(name),
    repoPath: `/repos/${name}`,
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(0), status: 'completed', completedAt: at(evs.length + 1) })
    .where(eq(jobs.id, id))
    .run();
  evs.forEach(([type, payload = {}, actor = 'factory'], i) => {
    appendEvent(store.db, id, type, payload, actor, at(i + 1));
  });
  for (const [status, after, material] of rows) {
    store.db
      .insert(integrations)
      .values({
        jobId: id,
        status,
        fromHead: 'a',
        baseRef: 'main',
        baseSha: 'b',
        material: material ?? null,
        startedAt: at(after + 1.5),
        completedAt: at(after + 1.6),
      })
      .run();
  }
}

const cost = (count: number, min: number): Cost => ({
  count,
  ms: count === 0 ? null : min * MIN,
  n: count,
  of: count,
});
const NONE = cost(0, 0);
const byCause = (name: string) => metrics(store, { repo: repo(name) }).costs.repeatsByCause;

beforeAll(() => {
  store = tempStore();
  // AC4: one review send-back; build, simplify, and review repeat under it.
  job('review-one', [
    ...visit('build'),
    ...visit('simplify'),
    ...review(['reviewer-x']),
    ...visit('build'),
    ...visit('simplify'),
    ...PASS,
    ...visit('approve'),
    ...visit('pr'),
    ...visit('ci'),
  ]);
  job('review-several', [...visit('build'), ...review(['a', 'b']), ...visit('build')]);
  job('review-consolidated', [...visit('build'), ...review([], 2), ...visit('build')]);
  job('review-unrecorded', [
    ...visit('build'),
    started('review'),
    completed('review'),
    ...visit('build'),
  ]);
  job('scope-gap', [
    ...visit('build'),
    ...PASS,
    started('approve'),
    ['job.reworked', { from: 'approve' }],
    ...visit('build'),
  ]);
  // AC5: a CI repair chain with an orch-rebuilt restart of its build.
  job('ci-repair', [
    ...visit('build'),
    ...PASS,
    ...visit('approve'),
    ...visit('pr'),
    started('ci'),
    ['job.reworked', { from: 'ci' }],
    started('build'),
    ['runner.stopped', { code: 'orch-rebuilt' }, 'orch-runner'],
    ['job.interrupted', {}],
    ...visit('build'),
    ...PASS,
    ...visit('approve'),
    ...visit('pr'),
    ...visit('ci'),
  ]);
  for (const kind of ['expected', 'external', undefined]) {
    job(`base-${kind ?? 'move'}`, [
      ...DELIVERED,
      ['job.reopened', kind === undefined ? {} : { kind }],
      ...visit('pr'),
      ...visit('ci'),
    ]);
  }
  // AC12 (a): a conflict row in the first base rework, none in the second.
  job(
    'base-window',
    [
      ...visit('build'),
      ...PASS,
      ...visit('approve'),
      started('pr'),
      ['job.reworked', { from: 'pr', integration: true }],
      ...visit('build'),
      ...PASS,
      ...visit('approve'),
      ...visit('pr'),
      started('ci'),
      ['job.reworked', { from: 'ci', integration: true }],
      ...visit('build'),
    ],
    [['conflict', 6]],
  );
  job(
    'base-material',
    [
      ...DELIVERED.slice(0, -1),
      ['job.reworked', { from: 'ci', integration: true }],
      ...visit('build'),
    ],
    // An older conflict row outside the window, a material merge inside it.
    [
      ['conflict', 2],
      ['merged', 8, ['b.ts']],
    ],
  );
  job('person-resume', [
    ...visit('build'),
    ...review(['x']),
    ['job.blocked', { from: 'review' }],
    ['job.resumed', { to: 'build' }, 'jon'],
    ...visit('build'),
  ]);
  job('person-rejected', [...DELIVERED, ['job.reopened', { kind: 'rejected' }], ...visit('build')]);
  // AC6: a failed run, a block, the controller's exit stop, a person's resume to the same stage.
  job('verification-failed', [
    ...visit('build'),
    ...visit('simplify'),
    ...review(['x']),
    started('build'),
    ['verification.completed', { runId: 1, status: 'failed' }],
    ['stage.failed', { stage: 'build' }],
    ['job.blocked', { from: 'build' }],
    ['runner.stopped', { code: 'needs-human' }, 'orch-runner'],
    ['job.resumed', { to: 'build' }, 'jon'],
    ...visit('build'),
    ...visit('simplify'),
  ]);
  job('verification-flaky', [
    ...visit('build'),
    ...review(['x']),
    started('build'),
    ['verification.completed', { runId: 2, status: 'failed' }],
    ['stage.failed', { stage: 'build' }],
    ...visit('build'),
    ['verification.flaky', { runId: 2, rule: 'vitest-fail' }],
  ]);
  for (const [name, code] of [
    ['limit', 'usage-limit'],
    ['stop', 'stopped'],
  ] as const) {
    job(`interruption-${name}`, [
      ...visit('build'),
      ...review(['x']),
      started('build'),
      ['runner.stopped', { code }, 'orch-runner'],
      ['job.interrupted', {}],
      ...visit('build'),
    ]);
  }
  // A visit with no end before the next start of its stage.
  job('interruption-other', [
    ...visit('build'),
    ...review(['x']),
    started('build'),
    ...visit('build'),
  ]);
  // AC7: a stop inside a review that completed asking for changes.
  job('stop-in-review', [
    ...visit('build'),
    started('review'),
    ['runner.stopped', { code: 'stopped' }, 'orch-runner'],
    completed('review', { changesRequestedBy: ['reviewer-x'], blocking: 1 }),
    ...visit('build'),
  ]);
  // AC12 (b): a rework from pr without integration ends the review chain.
  job('unknown-pr', [
    ...visit('build'),
    ...review(['x']),
    ...visit('build'),
    ...PASS,
    ...visit('approve'),
    started('pr'),
    ['job.reworked', { from: 'pr' }],
    ...visit('build'),
  ]);
  job('unknown-runner-resume', [
    ...visit('build'),
    ...review(['x']),
    ['job.blocked', { from: 'review' }],
    ['job.resumed', { to: 'build' }, 'orch-runner'],
    ...visit('build'),
  ]);
  job('unknown-no-starter', [...visit('build'), ...visit('build')]);
  job('unknown-failed-no-run', [
    ...visit('build'),
    ...review(['x']),
    started('build'),
    ['stage.failed', { stage: 'build' }],
    ...visit('build'),
  ]);
});
afterAll(() => {
  store.cleanup();
});

describe('repeat visits by cause (ticket 0456)', () => {
  it('AC4: a review send-back owns its whole chain, with its hours', () => {
    expect(byCause('review-one')).toEqual({ 'review:reviewer-x': cost(3, 3), unknown: NONE });
  });

  it('AC3: review causes by role, several, consolidated, and unrecorded', () => {
    expect(byCause('review-several')).toEqual({ 'review:several': cost(1, 1), unknown: NONE });
    expect(byCause('review-consolidated')).toEqual({
      'review:consolidated': cost(1, 1),
      unknown: NONE,
    });
    expect(byCause('review-unrecorded')).toEqual({
      'review:unrecorded': cost(1, 1),
      unknown: NONE,
    });
  });

  it('AC3: an approver scope rework', () => {
    expect(byCause('scope-gap')).toEqual({ 'approve:scope-gap': cost(1, 1), unknown: NONE });
  });

  it('AC5: a CI repair chain with an interruption restart inside it', () => {
    // build (interrupted, 2m), review, approve, pr, ci repeat under the repair; the restart is 1m.
    expect(byCause('ci-repair')).toEqual({
      'ci-repair': cost(5, 6),
      'interruption:orch-rebuilt': cost(1, 1),
      unknown: NONE,
    });
  });

  it('AC3: base moves by reopen kind', () => {
    expect(byCause('base-expected')).toEqual({ 'base:expected': cost(2, 2), unknown: NONE });
    expect(byCause('base-external')).toEqual({ 'base:external': cost(2, 2), unknown: NONE });
    expect(byCause('base-move')).toEqual({ 'base:move': cost(2, 2), unknown: NONE });
  });

  it('AC12 (a): a conflict row from an earlier visit never explains a later base rework', () => {
    // build, review, approve, pr after the conflict (pr reworked at once: 1m); build after the merge.
    expect(byCause('base-window')).toEqual({
      'base:conflict': cost(4, 4),
      'base:merge': cost(1, 1),
      unknown: NONE,
    });
  });

  it('AC3: a material merge in the window, not an older one', () => {
    expect(byCause('base-material')).toEqual({ 'base:material': cost(1, 1), unknown: NONE });
  });

  it("AC3: a person's resume to another stage and a rejected acceptance item", () => {
    expect(byCause('person-resume')).toEqual({ person: cost(1, 1), unknown: NONE });
    expect(byCause('person-rejected')).toEqual({ person: cost(1, 1), unknown: NONE });
  });

  it("AC6: a verification restart wins over the person's resume and opens the chain", () => {
    expect(byCause('verification-failed')).toEqual({
      'review:x': cost(1, 2),
      'verification:failed': cost(2, 2),
      unknown: NONE,
    });
  });

  it('AC3: a failed run flagged flaky after the visit', () => {
    expect(byCause('verification-flaky')).toEqual({
      'review:x': cost(1, 2),
      'verification:flaky': cost(1, 1),
      unknown: NONE,
    });
  });

  it('AC3: interruptions by the stop inside the visit, or none', () => {
    for (const name of ['limit', 'stop']) {
      expect(byCause(`interruption-${name}`)).toEqual({
        'review:x': cost(1, 2),
        [`interruption:${name}`]: cost(1, 1),
        unknown: NONE,
      });
    }
    // The open build is paired with the next build's end: 2m.
    expect(byCause('interruption-other')).toEqual({
      'review:x': cost(1, 2),
      'interruption:other': cost(1, 1),
      unknown: NONE,
    });
  });

  it('AC7: a stop inside a completed review is no interruption of the build after it', () => {
    expect(byCause('stop-in-review')).toEqual({ 'review:reviewer-x': cost(1, 1), unknown: NONE });
  });

  it('AC3, AC12 (b): unknown is its own cause and never inherits an older opener', () => {
    expect(byCause('unknown-pr')).toEqual({ 'review:x': cost(2, 2), unknown: cost(1, 1) });
    expect(byCause('unknown-runner-resume')).toEqual({ unknown: cost(1, 1) });
    expect(byCause('unknown-no-starter')).toEqual({ unknown: cost(1, 1) });
    expect(byCause('unknown-failed-no-run')).toEqual({
      'review:x': cost(1, 1),
      unknown: cost(1, 1),
    });
  });

  it('AC2: over the mixed cohort the causes sum to repeat visits', () => {
    const { repeats, repeatsByCause } = metrics(store).costs;
    const all = Object.values(repeatsByCause);
    expect(repeats.count).toBeGreaterThan(30);
    expect(Object.keys(repeatsByCause).length).toBeGreaterThan(20);
    const total = (k: 'count' | 'n' | 'of' | 'ms') => all.reduce((a, x) => a + (x[k] ?? 0), 0);
    expect(total('count')).toBe(repeats.count);
    expect(total('n')).toBe(repeats.n);
    expect(total('of')).toBe(repeats.of);
    expect(total('ms')).toBe(repeats.ms);
  });

  it('AC8: text prints one line per cause under repeat visits, unknown last; JSON carries them', () => {
    const args = ['metrics', '--repo', repo('unknown-pr')];
    const text = orch(store.home, tempDir(), args).out;
    expect(text).toContain(
      [
        '  repeat visits: 3, 3.0m (3 of 3 timed)',
        '    review:x: 2, 2.0m (2 of 2 timed)',
        '    unknown: 1, 1.0m (1 of 1 timed)',
      ].join('\n'),
    );
    const none = orch(store.home, tempDir(), ['metrics', '--repo', repo('review-one')]).out;
    expect(none).toContain('    unknown: 0, n/a (0 of 0 timed)');
    const r = json<{ costs: { repeatsByCause: unknown } }>(
      orch(store.home, tempDir(), [...args, '--json']),
    );
    expect(r.costs.repeatsByCause).toEqual(byCause('unknown-pr'));
  });
});
