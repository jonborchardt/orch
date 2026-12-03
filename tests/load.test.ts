/**
 * The load sampler behind `verification.completed`'s `load` (ticket 0267): live controller slots
 * and their recorded Claude children are counted, a slot on this job is not an "other"
 * controller, and dead PIDs count as zero.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runnerPaths } from '../src/core/paths.ts';
import { startLoad } from '../src/ops/load.ts';
import { acquireRunnerLock, type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { homePaths, tempDir } from './helpers.ts';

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
    child: child === null ? null : { pid: child, startedAt: at, jobId },
    results: [],
    skipped: [],
    finished: null,
  };
}

describe('startLoad', () => {
  it('counts live controllers other than this job and live Claude children; dead PIDs are zero', () => {
    const paths = homePaths(tempDir('orch-load-'));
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
      const load = startLoad(paths, 'job-mine', 50).end();
      expect(load.cpus).toBeGreaterThanOrEqual(1);
      for (const p of [load.start, load.end]) {
        expect(p.busy).toBeGreaterThanOrEqual(0);
        expect(p.busy).toBeLessThanOrEqual(1);
        expect(p.freeMem).toBeGreaterThan(0);
        expect(p).toMatchObject({ claudeChildren: 1, otherControllers: 1 });
      }
      expect(startLoad(paths, 'job-other', 0).end().start.otherControllers).toBe(1);
      expect(startLoad(paths, 'job-none', 0).end().end.otherControllers).toBe(2);
    } finally {
      a();
      b();
    }
    // Released controllers are no longer counted; their recorded children still are, while alive.
    expect(startLoad(paths, 'job-none', 0).end().end).toMatchObject({
      claudeChildren: 1,
      otherControllers: 0,
    });
  });

  it('reads zero of each in an empty runtime home', () => {
    const load = startLoad(homePaths(tempDir('orch-load-')), 'job-mine', 0).end();
    expect(load.start).toMatchObject({ claudeChildren: 0, otherControllers: 0 });
  });
});
