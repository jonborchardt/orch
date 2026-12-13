/**
 * The dashboard's read caches (ticket 0488, decision 2026-12-13-dashboard-read-caches): the
 * header's build check, the checkout lookup, and an acceptance document's diff. Inside a
 * cache's lifetime a second read runs no Git, after it Git runs again; a rebuild (a changed
 * `buildStamp`) is a miss at once; cached and uncached reads are deeply equal; and the
 * controller's own ticket reads (no lookup argument) never use the dashboard's lookup. Git runs
 * are counted through a pass-through wrapper of `node:child_process`, as in
 * tests/server-repos-git.test.ts. Job and repository reads: tests/server-read-cache-jobs.test.ts.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { gitCounter } from './read-cache-fixture.ts';
import { commitFile, gitIn, makeRepo, makeRepoWithOrigin, tempStore } from './helpers.ts';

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
const { canonicalPath, jobArtifactDir } = await import('../src/core/paths.ts');
const { now: iso } = await import('../src/core/workflow.ts');
const { acceptanceDiff } = await import('../src/ops/acceptance.ts');
const { BUILD_INFO, installBuild } = await import('../src/ops/install-build.ts');
const { runnerStatus } = await import('../src/ops/run.ts');
const { addTicket, CHECKOUT_LOOKUP_TTL_MS, checkoutLookupCache, listTickets, openQuestions } =
  await import('../src/ops/tickets.ts');
const { INSTALL_BUILD_TTL_MS, JOB_READ_TTL_MS, readCaches } =
  await import('../src/server/read-cache.ts');
const { upsertArtifact } = await import('../src/storage/artifacts.ts');
const { createJob } = await import('../src/storage/jobs.ts');
const { jobs } = await import('../src/storage/schema.ts');

const { clock, now, under, cachedFor } = gitCounter(runs, canonicalPath);
beforeEach(() => {
  runs.length = 0;
});

describe('install build', () => {
  const stamp = (root: string, commit: string) => {
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, BUILD_INFO), JSON.stringify({ commit }));
  };

  it('runs Git once per INSTALL_BUILD_TTL_MS, and again after it', () => {
    const root = makeRepo();
    stamp(root, gitIn(root, 'rev-parse', 'HEAD'));
    const caches = readCaches(now);
    const shown = cachedFor(() => caches.installBuild(root), root, INSTALL_BUILD_TTL_MS);
    expect(shown?.stale).toBe(false);
    expect(caches.installBuild(root)).toEqual(installBuild(root));
  });

  it('reads a rebuild (a changed buildStamp) as a miss at once, without Git deciding it', () => {
    const root = makeRepo();
    stamp(root, gitIn(root, 'rev-parse', 'HEAD'));
    const caches = readCaches(now);
    expect(caches.installBuild(root)?.stale).toBe(false);
    // HEAD moves: inside the lifetime the cached line still says current.
    commitFile(root, 'a.txt', 'a');
    runs.length = 0;
    expect(caches.installBuild(root)?.stale).toBe(false);
    expect(under(root)).toEqual([]);
    // The same commit rebuilt: only the stamp's modification time changes.
    utimesSync(join(root, BUILD_INFO), new Date(), new Date(Date.now() + 5000));
    expect(caches.installBuild(root)?.stale).toBe(true);
    expect(under(root).length).toBeGreaterThan(0);
  });
});

describe('checkout lookup', () => {
  it('remembers only a found checkout, for CHECKOUT_LOOKUP_TTL_MS', () => {
    const calls: string[] = [];
    const answers: Record<string, string | undefined | { timedOut: true }> = {
      found: '/x/.git',
      none: undefined,
      slow: { timedOut: true },
    };
    const lookup = checkoutLookupCache(now, (p) => {
      calls.push(p);
      return answers[p];
    });
    for (const p of ['found', 'none', 'slow', 'found', 'none', 'slow']) lookup(p, 100);
    expect(calls).toEqual(['found', 'none', 'slow', 'none', 'slow']);
    clock.t += CHECKOUT_LOOKUP_TTL_MS - 1;
    lookup('found', 100);
    expect(calls).toHaveLength(5);
    clock.t += 1;
    lookup('found', 100);
    expect(calls).toHaveLength(6);
  });

  it('is used only when passed: the controller reads (no lookup) ask Git every time', () => {
    const repo = makeRepo('git@github.com:acme/fresh.git');
    const store = tempStore();
    try {
      const t = addTicket(store, { title: 'Ready', repo });
      addTicket(store, { title: 'Which?', repo, type: 'question' });
      const caches = readCaches(now);
      // The dashboard's reads warm the lookup for this checkout, and use it.
      listTickets(store, {}, caches);
      runs.length = 0;
      listTickets(store, { view: 'ready' }, caches);
      openQuestions(store, null, caches);
      expect(under(repo)).toEqual([]);
      const reads = { lookup: caches.lookup, installBuild: () => caches.installBuild() };
      expect(runnerStatus(store, reads)).toEqual(runnerStatus(store));
      expect(listTickets(store, {}, caches)).toEqual(listTickets(store));

      // Made unanswering inside the lifetime: the checkout stays, its repository goes.
      rmSync(join(repo, '.git'), { recursive: true, force: true });
      for (const raw of [
        { view: 'ready' },
        { view: 'blocked', status: 'open' },
        { view: 'ready' },
        { view: 'blocked', status: 'open' },
      ]) {
        runs.length = 0;
        const row = listTickets(store, raw).tickets.find((r) => r.id === t.id);
        expect(under(repo).length).toBeGreaterThan(0);
        if (raw.view === 'ready') expect(row).toBeUndefined();
        else expect(row?.blockedBy[0]?.detail).toMatch(/is not available here/);
      }
      for (let i = 0; i < 2; i++) {
        runs.length = 0;
        expect(openQuestions(store)[0]?.blockedBy.map((b) => b.kind) ?? []).toContain('repository');
        expect(under(repo).length).toBeGreaterThan(0);
      }
      // The dashboard's own read still answers from its lookup inside the lifetime.
      expect(listTickets(store, { view: 'ready' }, caches).tickets.map((r) => r.id)).toContain(
        t.id,
      );
    } finally {
      store.cleanup();
    }
  });
});

describe('acceptance document diff', () => {
  it('runs Git once per JOB_READ_TTL_MS, equal to a fresh read; a new registered head is a miss', () => {
    const { clone } = makeRepoWithOrigin();
    commitFile(clone, 'README.md', 'Old wording.\n');
    gitIn(clone, 'push', '-q', 'origin', 'main');
    gitIn(clone, 'checkout', '-q', '-b', 'factory/job');
    const head = commitFile(clone, 'README.md', 'New wording.\n');
    gitIn(clone, 'checkout', '-q', 'main');
    const store = tempStore();
    try {
      const body = '## Acceptance items\n\n- document README.md: Is this wording right?\n';
      const ticketId = addTicket(store, { title: 'Reword', repo: clone, body }).id;
      const { id } = createJob(store, {
        title: 'Ticket: Reword',
        description: 'reword',
        repo: 'github.com/acme/alpha',
        repoPath: clone,
        baseBranch: 'main',
        ticketId,
      });
      const at = iso();
      store.db
        .update(jobs)
        .set({ stage: 'completed', status: 'completed', ciHead: head, completedAt: at })
        .where(eq(jobs.id, id))
        .run();
      const rel = 'acceptance/a1/README.md';
      const file = join(jobArtifactDir(id, store.paths), ...rel.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'New wording.\n');
      upsertArtifact(store.db, {
        jobId: id,
        stage: 'pr',
        round: null,
        path: rel,
        bytes: 13,
        sha256: createHash('sha256').update('New wording.\n').digest('hex'),
        marker: null,
        head,
        specSha256: null,
        createdAt: at,
      });
      const caches = readCaches(now);
      const diff = cachedFor(() => caches.acceptanceDiff(store, id, 'a1'), clone, JOB_READ_TTL_MS);
      expect(diff.diff).toContain('+New wording.');
      expect(caches.acceptanceDiff(store, id, 'a1')).toEqual(acceptanceDiff(store, id, 'a1'));

      // Registered again at a new head inside the lifetime: the next read is the new head's diff.
      gitIn(clone, 'checkout', '-q', 'factory/job');
      const newer = commitFile(clone, 'README.md', 'Newer wording.\n');
      gitIn(clone, 'checkout', '-q', 'main');
      writeFileSync(file, 'Newer wording.\n');
      store.db.update(jobs).set({ ciHead: newer }).where(eq(jobs.id, id)).run();
      upsertArtifact(store.db, {
        jobId: id,
        stage: 'pr',
        round: null,
        path: rel,
        bytes: 15,
        sha256: createHash('sha256').update('Newer wording.\n').digest('hex'),
        marker: null,
        head: newer,
        specSha256: null,
        createdAt: iso(),
      });
      const again = caches.acceptanceDiff(store, id, 'a1');
      expect(again.head).toBe(newer);
      expect(again.diff).toContain('+Newer wording.');
      expect(again).toEqual(acceptanceDiff(store, id, 'a1'));
    } finally {
      store.cleanup();
    }
  });
});
