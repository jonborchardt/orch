/**
 * The Repos tab describes each repository once (ticket 0362): `reposOverview` counts every real
 * Git run through a pass-through wrapper of `node:child_process`, since `findProjectRoot` uses
 * `execFileSync` and `spawnTool` uses `spawnSync`.
 */
import { basename, join } from 'node:path';

import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import {
  cleanupTempDirs,
  gitIn,
  makeRepo,
  makeRepoWithOrigin,
  tempDir,
  tempStore,
} from './helpers.ts';

const runs = vi.hoisted(() => [] as { cwd: string; args: string }[]);

vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const record = (file: unknown, args: unknown, opts: unknown) => {
    if (typeof file !== 'string' || !/(^|[\\/])git(\.exe)?$/i.test(file)) return;
    const cwd = (opts as { cwd?: unknown } | undefined)?.cwd;
    runs.push({
      cwd: typeof cwd === 'string' ? cwd : '',
      args: Array.isArray(args) ? args.join(' ') : '',
    });
  };
  return {
    ...real,
    spawnSync: ((file: string, args: unknown, opts: unknown) => {
      record(file, args, opts);
      return (real.spawnSync as (...a: unknown[]) => unknown)(file, args, opts);
    }) as typeof real.spawnSync,
    execFileSync: ((file: string, args: unknown, opts: unknown) => {
      record(file, args, opts);
      return (real.execFileSync as (...a: unknown[]) => unknown)(file, args, opts);
    }) as typeof real.execFileSync,
  };
});

// tests/setup.ts loaded src/ through helpers.ts before this mock existed: load it again.
vi.resetModules();
const { canonicalPath } = await import('../src/core/paths.ts');
const { repoCheckout, runnerScope } = await import('../src/ops/repo.ts');
const { addTicket } = await import('../src/ops/tickets.ts');
const { reposOverview } = await import('../src/server/home.ts');

beforeEach(() => {
  runs.length = 0;
});
afterAll(cleanupTempDirs);

const under = (dir: string) => {
  const root = canonicalPath(dir).toLowerCase();
  return runs.filter((r) => r.cwd !== '' && canonicalPath(r.cwd).toLowerCase().startsWith(root));
};
const count = (rows: { args: string }[], args: string) =>
  rows.filter((r) => r.args === args).length;

/** One store whose tickets record each ready checkout; the overview is read once, freshly. */
function overview(...clones: string[]) {
  const store = tempStore();
  for (const repo of clones) addTicket(store, { title: 'Ready', repo });
  runs.length = 0;
  try {
    return reposOverview(store);
  } finally {
    store.cleanup();
  }
}

function expectOneDescribe(row: { args: string }[]) {
  expect(count(row, 'config --get remote.origin.url')).toBe(1);
  expect(count(row, 'rev-parse --abbrev-ref HEAD')).toBe(1);
  expect(count(row, 'rev-parse --git-common-dir')).toBeLessThanOrEqual(2);
  expect(count(row, 'rev-parse --show-toplevel')).toBeLessThanOrEqual(2);
}

it('asks Git each describe question once for a ready row, within 12 runs', () => {
  const { clone } = makeRepoWithOrigin('git@github.com:acme/one.git');
  const o = overview(clone);
  expect(o.rows[0]?.readiness?.status).toBe('ready');
  expect(runs.every((r) => under(clone).includes(r))).toBe(true);
  expectOneDescribe(runs);
  expect(runs.length).toBeLessThanOrEqual(12);
});

it('costs two rows exactly the sum of each row, nothing per request on top', () => {
  const a = makeRepoWithOrigin('git@github.com:acme/two.git').clone;
  const b = makeRepoWithOrigin('git@github.com:acme/three.git').clone;
  const o = overview(a, b);
  expect(o.rows.map((r) => r.readiness?.status)).toEqual(['ready', 'ready']);
  const [ra, rb] = [under(a), under(b)];
  expectOneDescribe(ra);
  expectOneDescribe(rb);
  expect(ra.length).toBe(rb.length);
  expect(runs.length).toBe(ra.length + rb.length);
});

it('gives a resolved row the scope runnerScope gives its checkout, with and without origin', () => {
  const withOrigin = makeRepo('git@github.com:acme/four.git');
  const plain = makeRepo();
  const tree = join(tempDir('orch-wt-'), 'wt');
  gitIn(withOrigin, 'worktree', 'add', '-q', '-b', 'side', tree);
  for (const [path, identity, checkout] of [
    [withOrigin, 'github.com/acme/four', withOrigin],
    [tree, 'github.com/acme/four', withOrigin],
    [plain, basename(plain).toLowerCase(), plain],
  ] as const) {
    const r = repoCheckout([{ repo: identity, repoPath: path, createdAt: 'x' }], identity);
    expect(r.checkout).not.toBeNull();
    expect(r.scope).toEqual(runnerScope(checkout));
  }
});
