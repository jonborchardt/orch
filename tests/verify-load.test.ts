/**
 * Every finished verification run records the machine load it ran under on
 * `verification.completed` (ticket 0267), and the one-second start sample is the only delay.
 */
import { describe, expect, it } from 'vitest';

import { busyReason } from '../src/core/verification.ts';
import { verifyJob } from '../src/ops/verify.ts';
import { listEvents } from '../src/storage/events.ts';
import { start } from './drive.ts';
import { commitFile } from './helpers.ts';
import { clone, store } from './verify-fixture.ts';

const completed = (id: string) =>
  listEvents(store.db, id, 10_000)
    .filter((e) => e.type === 'verification.completed')
    .map((e) => e.payload);

describe('verification load', () => {
  it('records load on passed and failed runs', () => {
    const c = start(store, clone);
    expect(verifyJob(store, c.id, { token: c.token }, { loadSampleMs: 10 }).status).toBe('passed');
    commitFile(c.wt, 'marker.txt', 'BREAK\n');
    expect(verifyJob(store, c.id, { token: c.token }, { loadSampleMs: 10 }).status).toBe('failed');
    const all = completed(c.id);
    // The machine's own load is recorded here, so the failed run is rerun once, and fails again,
    // exactly when its recorded load is a busy one (ticket 0455).
    const busy = busyReason(all[1]?.['load'], 'failed') !== null;
    expect(all.map((p) => p['status'])).toEqual(['passed', 'failed', ...(busy ? ['failed'] : [])]);
    for (const p of all) {
      const load = p['load'] as {
        cpus: number;
        start: Record<string, number>;
        end: Record<string, number>;
      };
      expect(load.cpus).toBeGreaterThanOrEqual(1);
      for (const point of [load.start, load.end]) {
        expect(point['busy']).toBeGreaterThanOrEqual(0);
        expect(point['busy']).toBeLessThanOrEqual(1);
        expect(point['freeMem']).toBeGreaterThan(0);
        // No other controller child in this store: recorded as an empty list, never left out.
        expect(point['otherChildRepos']).toEqual([]);
        for (const k of ['claudeChildren', 'otherControllers']) {
          expect(Number.isInteger(point[k]) && Number(point[k]) >= 0).toBe(true);
        }
      }
    }
  });

  it('the default sample adds about one second, and no more than two', () => {
    const c = start(store, clone);
    const timed = (opts: { loadSampleMs?: number }) => {
      const t0 = Date.now();
      expect(verifyJob(store, c.id, { token: c.token }, opts).status).toBe('passed');
      return Date.now() - t0;
    };
    const quick = timed({ loadSampleMs: 0 });
    commitFile(c.wt, 'again.txt', 'x\n');
    const sampled = timed({});
    expect(sampled - quick).toBeLessThan(2000);
    expect(sampled).toBeGreaterThanOrEqual(1000);
  });
});
