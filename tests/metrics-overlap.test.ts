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
function job(
  sessions: Record<string, unknown>[],
  overlap?: Record<string, unknown>,
  into: TempStore = store,
): void {
  const { id } = createJob(into, {
    title: 'Seeded',
    description: 'Seeded',
    repo: 'github.com/acme/alpha',
    repoPath: '/repos/alpha',
    baseBranch: 'main',
  });
  into.db
    .update(jobs)
    .set({ createdAt: at(0), status: 'completed', completedAt: at(50) })
    .where(eq(jobs.id, id))
    .run();
  for (const s of sessions) {
    appendEvent(into.db, id, 'runner.session', { seconds: 60, ...s }, 'orch-runner', at(5));
  }
  const merge = { ok: true, verified: true, mergeCommit: String(++n).repeat(40) };
  appendEvent(into.db, id, 'pr.merged', merge, 'orch-runner', at(60));
  if (overlap !== undefined) {
    appendEvent(into.db, id, 'job.overlap', { merges: [], ...overlap }, 'orch-runner', at(60));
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
      '3': group(0, 0, 0),
      '4': group(0, 0, 0),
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
        '  3: 0 of 0 merged; shared files 0 of 0 (n/a), unreadable 0; conflicts 0, material merges 0, repeated stages 0',
        '  4: 0 of 0 merged; shared files 0 of 0 (n/a), unreadable 0; conflicts 0, material merges 0, repeated stages 0',
        '  manual: 1 of 1 merged; shared files 0 of 1 (0.0), unreadable 1; conflicts 1, material merges 0, repeated stages 0',
      ].join('\n'),
    );
  });

  it('--max-in-flight keeps the mixed job under either value, in group 2, and drops the manual one', () => {
    const one = metrics(store, { maxInFlight: 1 }).overlap;
    expect(one).toEqual({
      '1': group(2, 1, 0),
      '2': group(1, 1, 1, { material: 1, repeated: 1 }),
      '3': group(0, 0, 0),
      '4': group(0, 0, 0),
      manual: group(0, 0, 0),
    });
    const two = metrics(store, { maxInFlight: 2 }).overlap;
    expect(two).toEqual({
      '1': group(0, 0, 0),
      '2': group(1, 1, 1, { material: 1, repeated: 1 }),
      '3': group(0, 0, 0),
      '4': group(0, 0, 0),
      manual: group(0, 0, 0),
    });
  });
});

describe('orch metrics overlap and shared-base cost at maxJobsInFlight 3 and 4 (ticket 0484)', () => {
  let wide: TempStore;
  beforeAll(() => {
    wide = tempStore();
    // Sessions at 2 and 3: group 3, the largest. Another job merged under it.
    job([{ maxJobsInFlight: 2 }, { maxJobsInFlight: 3 }], { files: [] }, wide);
    // At 4, nothing merged under it.
    job([{ maxJobsInFlight: 4 }], undefined, wide);
    // A value outside 2 to 4 counts as 1.
    job([{ maxJobsInFlight: 7 }], undefined, wide);
  });
  afterAll(() => {
    wide.cleanup();
  });

  it('groups each job by its largest setting and splits shared-base cost the same way', () => {
    const m = metrics(wide);
    expect(m.overlap['1'].merged).toBe(1);
    expect(m.overlap['2'].merged).toBe(0);
    expect(m.overlap['3']).toEqual(group(1, 1, 0));
    expect(m.overlap['4'].merged).toBe(1);
    const jobsOf = (k: '1' | '2' | '3' | '4' | 'manual') => [
      m.sharedBaseCost.byMaxInFlight[k].mergedUnder.jobs,
      m.sharedBaseCost.byMaxInFlight[k].notMergedUnder.jobs,
    ];
    expect(jobsOf('1')).toEqual([null, 1]);
    expect(jobsOf('2')).toEqual([null, null]);
    expect(jobsOf('3')).toEqual([1, null]);
    expect(jobsOf('4')).toEqual([null, 1]);
    expect(jobsOf('manual')).toEqual([null, null]);
    // The totals are the groups' sum.
    expect([m.sharedBaseCost.mergedUnder.jobs, m.sharedBaseCost.notMergedUnder.jobs]).toEqual([
      1, 2,
    ]);
  });

  it('--max-in-flight 3 keeps the job with a session at 3, in group 3', () => {
    const three = metrics(wide, { maxInFlight: 3 });
    expect(three.overlap['3'].merged).toBe(1);
    expect(three.overlap['4'].merged).toBe(0);
    expect(three.sharedBaseCost.byMaxInFlight['3'].mergedUnder.jobs).toBe(1);
  });
});
