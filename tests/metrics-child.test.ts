/**
 * `orch metrics` child time, no-child time, and child wait (ticket 0351): a run's child time is the
 * overlap of its session's children (`runner.session` events, `[createdAt - seconds, createdAt]`)
 * with its measured span; child wait is `childWaitMs` over the window's events.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { runnerPaths } from '../src/core/paths.ts';
import { metrics } from '../src/ops/metrics.ts';
import { repoScope } from '../src/ops/repo.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { type TempStore, tempStore } from './helpers.ts';

const MIN = 60_000;
const T0 = Math.floor((Date.now() - 1000 * MIN) / MIN) * MIN;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const ALPHA = 'github.com/acme/alpha';
const BETA = 'github.com/acme/beta';

let store: TempStore;
function job(repo: string, mode: 'full' | 'fast'): string {
  const { id } = createJob(store, {
    title: 'Seeded',
    description: 'Seeded',
    repo,
    repoPath: `/repos/${repo.split('/').at(-1) ?? ''}`,
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(0), mode, status: 'completed', completedAt: at(400) })
    .where(eq(jobs.id, id))
    .run();
  return id;
}
/** A child that ended at `end` after `minutes`. */
function child(jobId: string, end: number, minutes: number, extra: Record<string, unknown>): void {
  const payload = { seconds: minutes * 60, buildCommit: 'aaa111', ...extra };
  appendEvent(store.db, jobId, 'runner.session', payload, 'orch-runner', at(end));
}

beforeAll(() => {
  store = tempStore();
  const jA = job(ALPHA, 'full');
  const jB = job(BETA, 'fast');
  const s1 = { controllerSession: 's1' };
  child(jA, 30, 10, { ...s1, childWaitMs: 1000 }); // [20, 30]: run A
  child(jA, 50, 5, { ...s1, childWaitMs: 3000 }); // [45, 50]: run A
  child(jA, 105, 45, { ...s1, childWaitMs: 2000 }); // [60, 105]: 10 in run A, 5 in run B
  child(jA, 170, 20, { ...s1, childWaitMs: 5000 }); // [150, 170]: 10 in run B
  child(jB, 120, 5, { ...s1, buildCommit: 'bbb222' }); // [115, 120]: run B, another repository
  child(jA, 210, 5, { childWaitMs: 7000 }); // no controllerSession: in no sum
  child(jA, 310, 5, { controllerSession: 's3', buildCommit: 'ccc333', childWaitMs: 4000 }); // open run

  const file = runnerPaths(store.paths, repoScope(ALPHA, null)?.key ?? '').log;
  mkdirSync(dirname(file), { recursive: true });
  const line = (kind: string, session: string | null, min: number, build: string) =>
    JSON.stringify({
      kind,
      session,
      at: at(min),
      pid: 1,
      build,
      mode: 'queue',
      scope: ALPHA,
      ticket: null,
      ...(kind === 'end' ? { code: 'finished', reason: 'r' } : {}),
    });
  writeFileSync(
    file,
    [
      line('start', 's1', 10, 'aaa111'), // run A: 60 min
      line('end', 's1', 70, 'aaa111'),
      line('resume', 's1', 100, 'bbb222'), // run B: 60 min, the same session resumed
      line('end', 's1', 160, 'bbb222'),
      line('start', null, 200, 'aaa111'), // run C: no session id
      line('end', null, 220, 'aaa111'),
      line('start', 's3', 300, 'aaa111'), // run D: open
    ].join('\n') + '\n',
  );
});
afterAll(() => {
  store.cleanup();
});

const runs = (m: ReturnType<typeof metrics>) =>
  [...(m.sessions.rows ?? [])]
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map((r) => [r.startedAt, r.activeMs, r.childMs, r.noChildMs]);

describe('child and no-child time per run and in total (AC2 to AC5)', () => {
  it('sums the overlap of each child with its run; a resumed session splits a child, once', () => {
    const m = metrics(store);
    expect(runs(m)).toEqual([
      [at(10), 60 * MIN, 25 * MIN, 35 * MIN],
      [at(100), 60 * MIN, 20 * MIN, 40 * MIN],
      [at(200), 20 * MIN, null, null],
      [at(300), null, null, null],
    ]);
    expect(m.sessions.child).toEqual({
      ms: 45 * MIN,
      noChildMs: 75 * MIN,
      activeMs: 120 * MIN,
      runs: { n: 2, of: 3 },
      events: { n: 6, of: 7 },
    });
  });

  it('clips children to the same span as activeMs under --since and --until', () => {
    const m = metrics(store, { since: at(40), until: at(130) });
    expect(runs(m)).toEqual([
      [at(10), 30 * MIN, 15 * MIN, 15 * MIN],
      [at(100), 30 * MIN, 10 * MIN, 20 * MIN],
    ]);
    expect(m.sessions.child).toEqual({
      ms: 25 * MIN,
      noChildMs: 35 * MIN,
      activeMs: 60 * MIN,
      runs: { n: 2, of: 2 },
      events: { n: 3, of: 3 },
    });
    expect(m.childWait).toEqual({ medianMs: 2500, p90Ms: 3000, n: 2, of: 3 });
  });

  it('prints n/a, never 0, with no covered run', () => {
    const m = metrics(store, { since: at(190), until: at(250) });
    expect(m.sessions.child).toEqual({
      ms: null,
      noChildMs: null,
      activeMs: null,
      runs: { n: 0, of: 1 },
      events: { n: 0, of: 1 },
    });
    expect(formatMetrics(m)).toContain(
      '  child time: n/a, no child n/a, of active n/a (0 of 1 runs, 0 of 1 events)',
    );
  });
});

describe('child wait (AC6)', () => {
  it('is the median and nearest-rank P90 of childWaitMs, n of the events in the set', () => {
    const m = metrics(store);
    expect(m.childWait).toEqual({ medianMs: 3500, p90Ms: 7000, n: 6, of: 7 });
    expect(formatMetrics(m)).toContain('Child wait: median 3.5s, P90 7.0s (6 of 7)');
  });

  it('is n/a with no event carrying it', () => {
    const m = metrics(store, { repo: BETA });
    expect(m.childWait).toEqual({ medianMs: null, p90Ms: null, n: 0, of: 1 });
    expect(formatMetrics(m)).toContain('Child wait: median n/a, P90 n/a (0 of 1)');
  });
});

describe('filters (AC7) and text (AC1)', () => {
  it('--repo narrows the event set but a run keeps every child of its session', () => {
    const m = metrics(store, { repo: ALPHA });
    expect(m.sessions.child).toEqual({
      ms: 45 * MIN,
      noChildMs: 75 * MIN,
      activeMs: 120 * MIN,
      runs: { n: 2, of: 3 },
      events: { n: 5, of: 6 },
    });
    expect(m.childWait).toEqual({ medianMs: 3500, p90Ms: 7000, n: 6, of: 6 });
  });

  it('--build narrows runs and events by build commit', () => {
    const m = metrics(store, { build: 'aaa' });
    expect(runs(m).map((r) => r[0])).toEqual([at(10), at(200), at(300)]);
    expect(m.sessions.child).toEqual({
      ms: 25 * MIN,
      noChildMs: 35 * MIN,
      activeMs: 60 * MIN,
      runs: { n: 1, of: 2 },
      events: { n: 4, of: 5 },
    });
    expect(m.childWait).toEqual({ medianMs: 3000, p90Ms: 7000, n: 5, of: 5 });
  });

  it('--type and --mode do not change them', () => {
    const all = metrics(store);
    for (const m of [metrics(store, { mode: 'fast' }), metrics(store, { type: 'bug' })]) {
      expect(m.sessions.child).toEqual(all.sessions.child);
      expect(m.sessions.rows).toEqual(all.sessions.rows);
      expect(m.childWait).toEqual(all.childWait);
    }
  });

  it('prints child and no-child time on each run row', () => {
    const text = formatMetrics(metrics(store));
    expect(text).toContain('active 1.0h, child 25.0m, no child 35.0m, ended finished');
    expect(text).toContain('active 20.0m, child n/a, no child n/a, ended finished');
    expect(text).toContain(
      '  child time: 45.0m, no child 1.3h, of active 2.0h (2 of 3 runs, 6 of 7 events)',
    );
  });
});
