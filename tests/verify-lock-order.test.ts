/**
 * The verify lock serves waiters in the order they asked (queue entry `since`, ties by `pid`),
 * and an entry nobody keeps (dead PID, or not touched within the grace) is ignored and removed
 * (ticket 0732).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { acquireVerifyLock, alive, verifyQueueState } from '../src/ops/verify-lock.ts';
import { tempDir } from './helpers.ts';

// A PID no live process can hold (see tests/verify-lock.test.ts).
const DEAD_PID = 2 ** 31 - 1;
const MODULE = pathToFileURL(
  join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src', 'ops', 'verify-lock.ts'),
).href;
// One waiting `acquireVerifyLock` in its own process: it records its job once it holds the lock.
const WAITER =
  "import { appendFileSync } from 'node:fs';" +
  'const [mod, lock, queueDir, jobId, pollMs, out] = process.argv.slice(1);' +
  'const { acquireVerifyLock } = await import(mod);' +
  'const release = acquireVerifyLock(lock, { jobId, queueDir, pollMs: Number(pollMs) });' +
  "appendFileSync(out, jobId + '\\n');" +
  'release();';

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await delay(20);
  }
}

function home(): { lock: string; dir: string; entry: (job: string, pid?: number) => string } {
  const root = tempDir('orch-verify-order-');
  const dir = join(root, 'verify-queue');
  mkdirSync(dir, { recursive: true });
  return {
    lock: join(root, 'verify.lock'),
    dir,
    entry: (job, pid = process.pid) => join(dir, `${job}.${String(pid)}.json`),
  };
}

/** A queue entry written by hand; `ageMs` sets its mtime back. */
function plant(file: string, pid: number, jobId: string, since: string, ageMs = 0): void {
  writeFileSync(file, JSON.stringify({ pid, jobId, since }));
  if (ageMs > 0) {
    const t = new Date(Date.now() - ageMs);
    utimesSync(file, t, t);
  }
}
const OLD = '2026-11-19T00:00:00.000Z';
const sinceOf = (file: string) =>
  (JSON.parse(readFileSync(file, 'utf8')) as { since: string }).since;

describe('verify lock order', () => {
  it('serves three waiting processes in the order they asked, past a dead waiter', async () => {
    const h = home();
    const out = join(tempDir('orch-verify-order-out-'), 'order');
    const dead = h.entry('job-dead', DEAD_PID);
    expect(alive(DEAD_PID)).toBe(false);
    plant(dead, DEAD_PID, 'job-dead', OLD);
    const holder = acquireVerifyLock(h.lock, { jobId: 'job-holder' });
    const children: ChildProcess[] = [];
    const exits: Promise<unknown>[] = [];
    try {
      // The first to ask polls far more slowly than the later two: a poll race would pass it.
      for (const [job, pollMs] of [
        ['job-a', 1500],
        ['job-b', 20],
        ['job-c', 20],
      ] as const) {
        const child = spawn(
          process.execPath,
          ['--input-type=module', '-e', WAITER, MODULE, h.lock, h.dir, job, String(pollMs), out],
          { stdio: 'ignore' },
        );
        children.push(child);
        exits.push(new Promise((r) => child.on('exit', r)));
        await until(() => existsSync(h.entry(job, child.pid)));
        await delay(5); // a later `since`
      }
      const ahead = (job: string) => verifyQueueState(h.lock, h.dir, job)?.ahead;
      expect(['job-a', 'job-b', 'job-c'].map(ahead)).toEqual([0, 1, 2]);
      expect(existsSync(dead)).toBe(false);
      holder();
      await Promise.all(exits);
    } finally {
      holder();
      for (const c of children) c.kill();
      await Promise.all(exits);
    }
    expect(readFileSync(out, 'utf8').trim().split('\n')).toEqual(['job-a', 'job-b', 'job-c']);
    expect(existsSync(h.lock)).toBe(false);
  }, 120_000);

  it('a free lock is not taken while an earlier live waiter is queued', () => {
    const h = home();
    const older = h.entry('job-older');
    plant(older, process.pid, 'job-older', OLD);
    const places: number[] = [];
    let polls = 0;
    const release = acquireVerifyLock(h.lock, {
      jobId: 'job-new',
      queueDir: h.dir,
      pollMs: 10,
      onWait: (holder, ahead) => {
        expect(holder).toBeUndefined();
        places.push(ahead);
      },
      onPoll: () => {
        polls += 1;
        expect(existsSync(h.lock)).toBe(false);
        expect(verifyQueueState(h.lock, h.dir, 'job-new')).toMatchObject({
          state: 'queued',
          holderJobId: null,
          ahead: 1,
        });
        if (polls === 3) rmSync(older); // the earlier waiter took its turn and left
      },
    });
    try {
      expect(places).toEqual([1]);
      expect(polls).toBe(3);
      expect(verifyQueueState(h.lock, h.dir, 'job-new')?.state).toBe('running');
      expect(existsSync(h.entry('job-new'))).toBe(false);
    } finally {
      release();
    }
  });

  it('an entry whose process is gone, or that nobody touched within the grace, is removed and holds nobody back', () => {
    const h = home();
    const dead = h.entry('job-dead', DEAD_PID);
    const abandoned = h.entry('job-abandoned'); // a running PID (reused), no waiter behind it
    plant(dead, DEAD_PID, 'job-dead', OLD);
    plant(abandoned, process.pid, 'job-abandoned', OLD, 120_000);
    plant(h.entry('job-mine'), process.pid, 'job-mine', new Date().toISOString());
    expect(verifyQueueState(h.lock, h.dir, 'job-abandoned')).toBeNull();
    expect(verifyQueueState(h.lock, h.dir, 'job-mine')).toMatchObject({ ahead: 0 });
    expect([existsSync(dead), existsSync(abandoned)]).toEqual([true, true]); // reads remove nothing
    let waited = 0;
    const release = acquireVerifyLock(h.lock, {
      jobId: 'job-mine',
      queueDir: h.dir,
      pollMs: 10,
      onWait: () => (waited += 1),
    });
    release();
    expect(waited).toBe(0);
    expect(release.waiters).toBe(0);
    expect([existsSync(dead), existsSync(abandoned)]).toEqual([false, false]);
  });

  it('a waiter keeps its entry: each poll restores it with the same since', () => {
    const h = home();
    const mine = h.entry('job-waiter');
    const holder = acquireVerifyLock(h.lock, { jobId: 'job-holder' });
    let polls = 0;
    let since = '';
    try {
      const release = acquireVerifyLock(h.lock, {
        jobId: 'job-waiter',
        queueDir: h.dir,
        pollMs: 10,
        onPoll: () => {
          polls += 1;
          if (polls === 1) {
            since = sinceOf(mine);
            rmSync(mine);
          } else if (polls === 2) {
            expect(sinceOf(mine)).toBe(since);
            const t = new Date(Date.now() - 120_000);
            utimesSync(mine, t, t);
          } else {
            expect(sinceOf(mine)).toBe(since);
            expect(Date.now() - statSync(mine).mtimeMs).toBeLessThan(30_000);
            holder();
          }
        },
      });
      release();
    } finally {
      holder();
    }
    expect(polls).toBe(3);
    expect(since).not.toBe('');
  });

  it('two waiters that asked in the same millisecond are ordered by pid', () => {
    const h = home();
    const since = new Date().toISOString();
    const [low, high] = [process.pid, process.ppid].sort((a, b) => a - b) as [number, number];
    expect(alive(high) && low !== high).toBe(true);
    plant(h.entry('job-high', high), high, 'job-high', since);
    plant(h.entry('job-low', low), low, 'job-low', since);
    expect(verifyQueueState(h.lock, h.dir, 'job-low')).toMatchObject({ ahead: 0 });
    expect(verifyQueueState(h.lock, h.dir, 'job-high')).toMatchObject({ ahead: 1 });
  });
});
