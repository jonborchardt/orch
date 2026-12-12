/**
 * `orch metrics --max-in-flight 1|2` (ticket 0289): controller runs by the `maxJobsInFlight` of
 * the entry that opened them, jobs by the one on their `runner.session` events; a record without
 * the field counts as 1.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runnerPaths } from '../src/core/paths.ts';
import { metrics } from '../src/ops/metrics.ts';
import { repoScope } from '../src/ops/repo.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { orch, tempDir, type TempStore, tempStore } from './helpers.ts';

const MIN = 60_000;
const T0 = Math.floor((Date.now() - 100 * 60 * MIN) / MIN) * MIN;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const ALPHA = 'github.com/acme/alpha';

let store: TempStore;
function job(payload: Record<string, unknown>): void {
  const { id } = createJob(store, {
    title: 'Seeded',
    description: 'Seeded',
    repo: ALPHA,
    repoPath: '/repos/alpha',
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(0), status: 'completed', completedAt: at(50) })
    .where(eq(jobs.id, id))
    .run();
  appendEvent(store.db, id, 'runner.session', { seconds: 60, ...payload }, 'orch-runner', at(5));
}

beforeAll(() => {
  store = tempStore();
  // One job a run at 2 gave a session; one from before the field (counts as 1).
  job({ maxJobsInFlight: 2 });
  job({});
  const file = runnerPaths(store.paths, repoScope(ALPHA, null)?.key ?? '').log;
  mkdirSync(dirname(file), { recursive: true });
  const line = (kind: string, min: number, max?: number) =>
    JSON.stringify({
      kind,
      session: 's1',
      at: at(min),
      pid: 1,
      build: 'aaa',
      mode: 'queue',
      scope: ALPHA,
      ticket: null,
      ...(max === undefined ? {} : { maxJobsInFlight: max }),
      ...(kind === 'end' ? { code: 'finished', reason: 'r' } : {}),
    });
  // A run before the field, then a run at 2 (its end carries it too).
  writeFileSync(
    file,
    [line('start', 10), line('end', 20), line('resume', 30, 2), line('end', 40, 2)].join('\n') +
      '\n',
  );
});
afterAll(() => {
  store.cleanup();
});

describe('orch metrics --max-in-flight (ticket 0289)', () => {
  it('narrows runs and jobs; a record without the field is 1', () => {
    const two = metrics(store, { maxInFlight: 2 });
    expect(two.filters.maxInFlight).toBe(2);
    expect(two.sessions.rows?.map((r) => r.startedAt)).toEqual([at(30)]);
    expect(two.jobs.finished).toBe(1);
    const one = metrics(store, { maxInFlight: 1 });
    expect(one.sessions.rows?.map((r) => r.startedAt)).toEqual([at(10)]);
    expect(one.jobs.finished).toBe(1);
    expect(metrics(store).sessions.rows).toHaveLength(2);
    expect(metrics(store).jobs.finished).toBe(2);
  });

  it('refuses any other value with exit 2', () => {
    for (const v of ['5', '0', 'two']) {
      expect(orch(store.home, tempDir(), ['metrics', '--max-in-flight', v]).code).toBe(2);
    }
    for (const v of ['2', '3', '4']) {
      expect(orch(store.home, tempDir(), ['metrics', '--max-in-flight', v]).code).toBe(0);
    }
  });
});
