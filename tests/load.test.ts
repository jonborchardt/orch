/**
 * The load sampler behind `verification.completed`'s `load` (ticket 0267): live controller slots
 * and their recorded Claude children are counted, a slot on this job is not an "other"
 * controller, and dead PIDs count as zero. `otherChildRepos` names the repository of each live
 * child of another job (ticket 0454).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { runnerPaths } from '../src/core/paths.ts';
import { otherChildRepos, startLoad } from '../src/ops/load.ts';
import { acquireRunnerLock, type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { createJob } from '../src/storage/jobs.ts';
import { type TempStore, tempStore } from './helpers.ts';

const stores: TempStore[] = [];
/** A fresh store; `job(repo)` adds a job of that repository and returns its id. */
function fresh(): { store: TempStore; job: (repo: string) => string } {
  const store = tempStore();
  stores.push(store);
  return {
    store,
    job: (repo) =>
      createJob(store, {
        title: 'Seeded',
        description: 'Seeded',
        repo,
        repoPath: '/repos/seeded',
        baseBranch: 'main',
      }).id,
  };
}
afterAll(() => {
  for (const s of stores) s.cleanup();
});

const DEAD = 2 ** 31 - 1;

function session(pid: number, jobId: string, child: number | null): RunnerSession {
  const at = new Date().toISOString();
  return {
    pid,
    startedAt: at,
    beatAt: at,
    mode: 'ticket',
    repo: null,
    ticket: null,
    inFlight: [{ ticketId: 1, pick: null, jobId }],
    children: child === null ? [] : [{ pid: child, startedAt: at, jobId }],
    results: [],
    skipped: [],
    finished: null,
  };
}

describe('startLoad', () => {
  it('counts live controllers other than this job and live Claude children; dead PIDs are zero', () => {
    const { store } = fresh();
    const { paths } = store;
    // Slot a: a live controller on job-mine with a live child.
    const a = acquireRunnerLock(paths, 'a');
    writeSession(paths, session(process.pid, 'job-mine', process.pid), 'a');
    // Slot b: a live controller on another job whose child is dead.
    const b = acquireRunnerLock(paths, 'b');
    writeSession(paths, session(process.pid, 'job-other', DEAD), 'b');
    // Slot c: a dead controller with a dead child.
    const lock = runnerPaths(paths, 'c').lock;
    mkdirSync(lock, { recursive: true });
    writeFileSync(
      join(lock, '1'),
      JSON.stringify({ pid: DEAD, startedAt: '2026-01-01T00:00:00Z' }),
    );
    writeSession(paths, session(DEAD, 'job-gone', DEAD), 'c');
    try {
      const load = startLoad(store, 'job-mine', 50).end();
      expect(load.cpus).toBeGreaterThanOrEqual(1);
      for (const p of [load.start, load.end]) {
        expect(p.busy).toBeGreaterThanOrEqual(0);
        expect(p.busy).toBeLessThanOrEqual(1);
        expect(p.freeMem).toBeGreaterThan(0);
        expect(p).toMatchObject({ claudeChildren: 1, otherControllers: 1 });
      }
      expect(startLoad(store, 'job-other', 0).end().start.otherControllers).toBe(1);
      expect(startLoad(store, 'job-none', 0).end().end.otherControllers).toBe(2);
    } finally {
      a();
      b();
    }
    // Released controllers are no longer counted; their recorded children still are, while alive.
    expect(startLoad(store, 'job-none', 0).end().end).toMatchObject({
      claudeChildren: 1,
      otherControllers: 0,
    });
  });

  it('reads zero of each in an empty runtime home', () => {
    const load = startLoad(fresh().store, 'job-mine', 0).end();
    expect(load.start).toMatchObject({
      claudeChildren: 0,
      otherControllers: 0,
      otherChildRepos: [],
    });
  });

  it("names the repository of each other job's live child at both points, never its own", () => {
    const { store, job } = fresh();
    const mine = job('github.com/acme/alpha');
    const other = job('github.com/acme/beta');
    const dead = job('github.com/acme/gamma');
    writeSession(store.paths, session(process.pid, mine, process.pid), 'a');
    writeSession(store.paths, session(process.pid, other, process.pid), 'b');
    writeSession(store.paths, session(process.pid, dead, DEAD), 'c');
    const load = startLoad(store, mine, 0).end();
    expect(load.start.otherChildRepos).toEqual(['github.com/acme/beta']);
    expect(load.end.otherChildRepos).toEqual(['github.com/acme/beta']);
    // Seen from the other job, the first one's child is the company.
    expect(otherChildRepos(store, other)).toEqual(['github.com/acme/alpha']);
    // A live child whose job row cannot be read is unknown, not absent.
    writeSession(store.paths, session(process.pid, 'job-gone', process.pid), 'd');
    expect(otherChildRepos(store, mine)).toEqual(['github.com/acme/beta', null]);
  });

  it('counts both live children of one record, and names the other one from each (ticket 0481)', () => {
    const { store, job } = fresh();
    const mine = job('github.com/acme/alpha');
    const other = job('github.com/acme/beta');
    const dead = job('github.com/acme/gamma');
    const at = new Date().toISOString();
    writeSession(
      store.paths,
      {
        ...session(process.pid, mine, null),
        children: [
          { pid: process.pid, startedAt: at, jobId: mine },
          { pid: process.ppid, startedAt: at, jobId: other },
          { pid: DEAD, startedAt: at, jobId: dead },
        ],
      },
      'a',
    );
    expect(startLoad(store, mine, 0).end().start).toMatchObject({
      claudeChildren: 2,
      otherChildRepos: ['github.com/acme/beta'],
    });
    expect(otherChildRepos(store, other)).toEqual(['github.com/acme/alpha']);
  });
});
