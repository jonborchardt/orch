/**
 * The board's database reads (GET /api/jobs, ticket 0488): with the dashboard's caches they are
 * reused while the database is unchanged (`Store.dataVersion`), a write through this store or
 * through another connection is a miss at once, and what the clock decides (elapsed times,
 * liveness) is computed per call, so a cached board always equals a fresh one.
 */
import { DatabaseSync, StatementSync } from 'node:sqlite';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { board } from '../src/server/api.ts';
import { readCaches } from '../src/server/read-cache.ts';
import { jobs } from '../src/storage/schema.ts';
import { seedDashboard, type SeededJobs } from './fixtures/dashboard.ts';
import { tempDir, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let ids: SeededJobs;
beforeAll(() => {
  store = tempStore();
  ids = seedDashboard(store, { alpha: tempDir(), beta: tempDir(), gamma: tempDir() });
});
afterAll(() => {
  store.cleanup();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Statements the read executed. */
const statements = <V>(read: () => V): { value: V; n: number } => {
  const spies = (['all', 'get', 'run', 'iterate'] as const).map((m) =>
    vi.spyOn(StatementSync.prototype, m),
  );
  const value = read();
  const n = spies.reduce((sum, s) => sum + s.mock.calls.length, 0);
  for (const s of spies) s.mockRestore();
  return { value, n };
};

const title = (rows: ReturnType<typeof board>, id: string) => rows.find((r) => r.id === id)?.title;

describe('board database reads', () => {
  it('are reused while the database is unchanged; a write by any connection is a miss', () => {
    // After the seeded jobs were created, so their elapsed times are positive and grow.
    const start = Date.now() + 60_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const caches = readCaches();
    const first = statements(() => board(store, {}, caches));
    expect(first.n).toBeGreaterThan(1);
    // A hit: only the version read, and the same body as a fresh read.
    const hit = statements(() => board(store, {}, caches));
    expect(hit.n).toBe(1);
    expect(hit.value).toEqual(board(store));

    // The clock still moves the rows: elapsed times are computed per call.
    vi.setSystemTime(start + 3_600_000);
    const later = statements(() => board(store, {}, caches));
    expect(later.n).toBe(1);
    expect(later.value).toEqual(board(store));
    expect(later.value).not.toEqual(first.value);

    // A write through this store is a miss at once.
    store.db.update(jobs).set({ title: 'Renamed here' }).where(eq(jobs.id, ids.reviewing)).run();
    const own = statements(() => board(store, {}, caches));
    expect(own.n).toBeGreaterThan(1);
    expect(title(own.value, ids.reviewing)).toBe('Renamed here');

    // So is a write by another process's connection.
    const other = new DatabaseSync(store.file);
    try {
      other.prepare('UPDATE jobs SET title = ? WHERE id = ?').run('Renamed there', ids.reviewing);
    } finally {
      other.close();
    }
    const theirs = statements(() => board(store, {}, caches));
    expect(theirs.n).toBeGreaterThan(1);
    expect(title(theirs.value, ids.reviewing)).toBe('Renamed there');
    expect(theirs.value).toEqual(board(store));

    // A repository filter is its own key.
    const repo = theirs.value[0]?.repo;
    expect(board(store, { repo }, caches)).toEqual(board(store, { repo }));
  });
});
