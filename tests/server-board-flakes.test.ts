import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FLAKY_EVENT } from '../src/core/flake.ts';
import { currentFlakes } from '../src/ops/verify.ts';
import { board } from '../src/server/api.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob, listJobs } from '../src/storage/jobs.ts';
import { type TempStore, tempStore } from './helpers.ts';

let store: TempStore;

beforeAll(() => {
  store = tempStore();
  const mk = (repo: string) =>
    createJob(store, {
      title: repo,
      description: repo,
      repo,
      repoPath: `/fixture/${repo}`,
      baseBranch: 'main',
    }).id;
  const [a, b, c] = ['github.com/acme/alpha', 'github.com/acme/beta', 'github.com/acme/beta'].map(
    mk,
  );
  const flag = (id: string, runId: number, file: string) =>
    appendEvent(
      store.db,
      id,
      FLAKY_EVENT,
      { runId, head: 'h', check: 'test', tests: [{ file, name: 'x' }], rule: 'unchanged-file' },
      null,
      'at',
    );
  // The same test flagged in two repositories: `sharedWith` crosses the board's repo filter.
  flag(a ?? '', 1, 'tests/a.test.ts');
  flag(b ?? '', 2, 'tests/b.test.ts');
  flag(b ?? '', 3, 'tests/a.test.ts');
  flag(c ?? '', 4, 'tests/c.test.ts');
});

afterAll(() => {
  store.cleanup();
});

describe('currentFlakes given the board job list', () => {
  it('equals currentFlakes reading its own list, and the board shows it filtered or not', () => {
    const own = currentFlakes(store);
    expect(own.size).toBe(3);
    expect([...own.values()].some((f) => f.sharedWith.length > 0)).toBe(true);
    expect(currentFlakes(store, listJobs(store.db))).toEqual(own);
    for (const filter of [{}, { repo: 'github.com/acme/beta' }]) {
      const rows = board(store, filter);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.flake).toEqual(own.get(r.id) ?? null);
    }
  });
});
