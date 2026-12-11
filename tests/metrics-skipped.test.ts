/** `orch metrics`: local runs skipped after a clean base merge are counted (ticket 0457). */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { type TempStore, tempStore } from './helpers.ts';

const AT = '2026-01-05T00:30:00.000Z';

let store: TempStore;
beforeAll(() => {
  store = tempStore();
});
afterAll(() => {
  store.cleanup();
});

/** A completed job in `repo` with `skipped` `verification.skipped` events. */
function job(repo: string, skipped: number): void {
  const { id } = createJob(store, {
    title: 'J',
    description: 'Seeded',
    repo,
    repoPath: '/repos/x',
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: '2026-01-05T00:00:00.000Z', status: 'completed', completedAt: AT })
    .where(eq(jobs.id, id))
    .run();
  for (let i = 0; i < skipped; i++) {
    const payload = {
      integration: i + 1,
      run: 1,
      fromHead: 'a',
      head: `b${String(i)}`,
      baseSha: 'c',
    };
    appendEvent(store.db, id, 'verification.skipped', payload, 'claude-session', AT);
  }
}

describe('skipped local runs in the metrics (AC4)', () => {
  it('counts the events and prints them beside re-verification after a base move', () => {
    job('github.com/acme/skips', 2);
    job('github.com/acme/skips', 1);
    job('github.com/acme/none', 0);

    const m = metrics(store, { repo: 'github.com/acme/skips' });
    expect(m.skippedRuns).toBe(3);
    const line = formatMetrics(m)
      .split('\n')
      .find((l) => l.includes('re-verification after a base move'));
    expect(line).toMatch(
      /^ {2}re-verification after a base move: .*; local runs skipped after a clean base merge: 3$/,
    );

    const none = metrics(store, { repo: 'github.com/acme/none' });
    expect(none.skippedRuns).toBe(0);
    expect(formatMetrics(none)).toContain('; local runs skipped after a clean base merge: 0');
  });
});
