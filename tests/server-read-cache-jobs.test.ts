/**
 * The dashboard's per-job and per-repository read caches (ticket 0488, decision
 * 2026-12-13-dashboard-read-caches): a job page, the Merge dialog's readiness grade, the Repos
 * tab, Home, a ticket page and its receipt, and the metrics' controller slots each run Git once
 * per lifetime and again after it (a job page also when its row changes), and equal a fresh
 * read. Git runs are counted as in tests/server-read-cache.test.ts.
 */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fastBuild, startFast } from './drive.ts';
import { gitCounter } from './read-cache-fixture.ts';
import { commitFile, gitIn, type TempStore, useJobRepo } from './helpers.ts';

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
const { metrics } = await import('../src/ops/metrics.ts');
const { buildReceipt } = await import('../src/ops/receipt.ts');
const { addTicket, CHECKOUT_LOOKUP_TTL_MS, showTicket } = await import('../src/ops/tickets.ts');
const { detail, readiness } = await import('../src/server/api.ts');
const { home, reposOverview } = await import('../src/server/home.ts');
const { JOB_READ_TTL_MS, REPO_READ_TTL_MS, readCaches } =
  await import('../src/server/read-cache.ts');
const { getJob } = await import('../src/storage/jobs.ts');
const { jobs } = await import('../src/storage/schema.ts');

const { now, under, cachedFor } = gitCounter(runs, canonicalPath);
let store: TempStore;
let clone: string;
useJobRepo({ shim: 'acme/alpha', policy: true }, (s) => ({ store, clone } = s));
beforeEach(() => {
  runs.length = 0;
});

describe('job and repository reads', () => {
  it('a job page: Git once per JOB_READ_TTL_MS, again after it or when the job row changes', () => {
    const c = startFast(store, clone);
    const caches = readCaches(now);
    const cached = cachedFor(() => detail(store, c.id, caches), c.wt, JOB_READ_TTL_MS);
    expect(detail(store, c.id, caches)).toEqual(detail(store, c.id));
    expect(cached.plan?.worktree?.head).toBe(gitIn(c.wt, 'rev-parse', 'HEAD'));

    // A commit inside the lifetime is not seen; a changed job row is a miss at once.
    const head = commitFile(c.wt, 'b.txt', 'b');
    expect(detail(store, c.id, caches).plan?.worktree?.head).not.toBe(head);
    const job = getJob(store.db, c.id);
    store.db
      .update(jobs)
      .set({ revision: job.revision + 1 })
      .where(eq(jobs.id, c.id))
      .run();
    runs.length = 0;
    expect(detail(store, c.id, caches).plan?.worktree?.head).toBe(head);
    expect(under(c.wt).length).toBeGreaterThan(0);
  });

  it('Home: an active job policy drift once per JOB_READ_TTL_MS', () => {
    const c = startFast(store, clone);
    const caches = readCaches(now);
    cachedFor(() => home(store, false, caches), c.wt, JOB_READ_TTL_MS);
    expect(home(store, false, caches)).toEqual(home(store, false));
  });

  it('a ticket page: its receipt once per JOB_READ_TTL_MS, its checkout per lookup lifetime', () => {
    const t = addTicket(store, { title: 'Fix a typo', repo: clone });
    const c = startFast(store, clone, t.id);
    fastBuild(store, c);
    const caches = readCaches(now);
    const job = getJob(store.db, c.id);
    cachedFor(() => caches.receipt(store, job), clone, JOB_READ_TTL_MS);
    expect(caches.receipt(store, job)).toEqual(buildReceipt(store, job));

    const open = addTicket(store, { title: 'Still open', repo: clone });
    cachedFor(() => showTicket(store, open.id, caches), clone, CHECKOUT_LOOKUP_TTL_MS);
    expect(showTicket(store, open.id, caches)).toEqual(showTicket(store, open.id));
  });

  it('the Merge dialog readiness grade: Git once per REPO_READ_TTL_MS', () => {
    const c = startFast(store, clone);
    const caches = readCaches(now);
    cachedFor(() => readiness(store, c.id, caches), clone, REPO_READ_TTL_MS);
    expect(readiness(store, c.id, caches)).toEqual(readiness(store, c.id));
  });

  it('the Repos tab and the metrics slots: Git once per REPO_READ_TTL_MS', () => {
    addTicket(store, { title: 'Ready', repo: clone });
    const caches = readCaches(now);
    const at = Date.now();
    cachedFor(() => reposOverview(store, at, caches), clone, REPO_READ_TTL_MS);
    expect(reposOverview(store, at, caches)).toEqual(reposOverview(store, at));

    const rows = [{ repo: 'github.com/acme/alpha', repoPath: clone, createdAt: 'x' }];
    cachedFor(() => caches.repoSlots(rows, ['github.com/acme/alpha']), clone, REPO_READ_TTL_MS);
    // A fixed `until`, so both reads measure open spans to the same instant.
    const filter = { repo: 'github.com/acme/alpha', until: new Date().toISOString() };
    expect(metrics(store, filter, caches.repoSlots)).toEqual(metrics(store, filter));
  });
});
