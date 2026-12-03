/**
 * `orch metrics` overlap counts (ticket 0290): merged deliveries, their `job.overlap` records, and
 * the rework those name, by the `maxJobsInFlight` of the job's `runner.session` events (`2` when
 * any says 2, `1` for any other job with one, `manual` without one).
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { json, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

const MIN = 60_000;
const T0 = Math.floor((Date.now() - 100 * 60 * MIN) / MIN) * MIN;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();

let store: TempStore;
let n = 0;
/** A completed job with a verified merge, a `runner.session` per entry, and maybe a record. */
function job(sessions: Record<string, unknown>[], overlap?: Record<string, unknown>): void {
  const { id } = createJob(store, {
    title: 'Seeded',
    description: 'Seeded',
    repo: 'github.com/acme/alpha',
    repoPath: '/repos/alpha',
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(0), status: 'completed', completedAt: at(50) })
    .where(eq(jobs.id, id))
    .run();
  for (const s of sessions) {
    appendEvent(store.db, id, 'runner.session', { seconds: 60, ...s }, 'orch-runner', at(5));
  }
  const merge = { ok: true, verified: true, mergeCommit: String(++n).repeat(40) };
  appendEvent(store.db, id, 'pr.merged', merge, 'orch-runner', at(60));
  if (overlap !== undefined) {
    appendEvent(store.db, id, 'job.overlap', { merges: [], ...overlap }, 'orch-runner', at(60));
  }
}

beforeAll(() => {
  store = tempStore();
  // Sessions at both settings: group 2.
  job([{}, { maxJobsInFlight: 2 }], { files: ['a.ts'], integration: 'material', repeated: true });
  // Group 1: one with a record that shares nothing, one nothing merged under.
  job([{}], { files: [], integration: 'clean', repeated: false });
  job([{ maxJobsInFlight: 1 }]);
  // No controller session: manual. Git could not read its files.
  job([], { files: null, integration: 'conflict', repeated: false });
});
afterAll(() => {
  store.cleanup();
});

const group = (merged: number, recorded: number, shared: number, over = {}) => ({
  merged,
  recorded,
  shared: { n: shared, of: recorded, per100: recorded === 0 ? null : (100 * shared) / recorded },
  unreadable: 0,
  conflicts: 0,
  material: 0,
  repeated: 0,
  ...over,
});

describe('orch metrics overlap by concurrency setting (ticket 0290)', () => {
  it('counts deliveries, records, shared files, and rework per group, in JSON', () => {
    const r = orch(store.home, tempDir(), ['metrics', '--json']);
    expect(json<{ overlap: unknown }>(r).overlap).toEqual({
      '1': group(2, 1, 0),
      '2': group(1, 1, 1, { material: 1, repeated: 1 }),
      manual: group(1, 1, 0, { unreadable: 1, conflicts: 1 }),
    });
  });

  it('prints one line per group', () => {
    const text = orch(store.home, tempDir(), ['metrics']).out;
    expect(text).toContain(
      [
        'Overlap (merged deliveries another job merged under, by maxJobsInFlight):',
        '  1: 1 of 2 merged; shared files 0 of 1 (0.0), unreadable 0; conflicts 0, material merges 0, repeated stages 0',
        '  2: 1 of 1 merged; shared files 1 of 1 (100.0), unreadable 0; conflicts 0, material merges 1, repeated stages 1',
        '  manual: 1 of 1 merged; shared files 0 of 1 (0.0), unreadable 1; conflicts 1, material merges 0, repeated stages 0',
      ].join('\n'),
    );
  });

  it('--max-in-flight keeps the mixed job under either value, in group 2, and drops the manual one', () => {
    const one = metrics(store, { maxInFlight: 1 }).overlap;
    expect(one).toEqual({
      '1': group(2, 1, 0),
      '2': group(1, 1, 1, { material: 1, repeated: 1 }),
      manual: group(0, 0, 0),
    });
    const two = metrics(store, { maxInFlight: 2 }).overlap;
    expect(two).toEqual({
      '1': group(0, 0, 0),
      '2': group(1, 1, 1, { material: 1, repeated: 1 }),
      manual: group(0, 0, 0),
    });
  });
});
