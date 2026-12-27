/**
 * `orch verify` runs checks one at a time per runtime home: a waiting command renews the lease
 * (never the token), a dead holder's lock is taken over, and the lock is always released.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { verifyLockPath, verifyQueueDir } from '../src/core/paths.ts';
import { planJob } from '../src/ops/factory.ts';
import { showVerification, verifyJob } from '../src/ops/verify.ts';
import { acquireVerifyLock, alive, verifyQueueState } from '../src/ops/verify-lock.ts';
import { listEvents } from '../src/storage/events.ts';
import { authorize, getJob } from '../src/storage/jobs.ts';
import { listRuns } from '../src/storage/verification.ts';
import { makePolicyRepo, start } from './drive.ts';
import { commitFile, json, orch, orchAsync, tempDir } from './helpers.ts';
import { clone, extra, store } from './verify-fixture.ts';

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const entries = () => {
  const dir = verifyQueueDir(store.paths);
  return existsSync(dir) ? readdirSync(dir) : [];
};
const queueOf = (id: string) => showVerification(store, id)?.queue ?? null;
// A PID no live process can hold on any platform (Linux pid_max <= 2^22, Windows PIDs are far
// lower). A just-exited child's PID is not dead for long: Windows reuses it under load.
const DEAD_PID = 2 ** 31 - 1;

async function until(cond: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await delay(100);
  }
}

describe('verify lock', () => {
  it('waits while another verification holds the lock, renewing the lease but keeping the token', async () => {
    const c = start(store, clone);
    const lock = verifyLockPath(store.paths);
    const before = getJob(store.db, c.id).leaseExpiresAt ?? '';
    const release = acquireVerifyLock(lock, { jobId: 'job-holder' });
    const child = orchAsync(store.home, tmpdir(), ['verify', c.id, '--token', c.token]);
    try {
      await until(() => (getJob(store.db, c.id).leaseExpiresAt ?? '') > before);
      await until(() => queueOf(c.id) !== null);
      await delay(1500); // the child polls once a second; it must still be waiting
      expect(listRuns(store.db, c.id)).toEqual([]);
      // Queued, visibly: in `orch verify show` and in the plan.
      const shown = json<{ queue: unknown }>(
        orch(store.home, tmpdir(), ['--json', 'verify', 'show', c.id]),
      );
      expect(shown.queue).toMatchObject({
        state: 'queued',
        holderJobId: 'job-holder',
        ahead: 0,
        since: expect.any(String) as unknown,
      });
      expect(planJob(store, c.id).verification?.queue).toMatchObject({ state: 'queued' });
    } finally {
      release();
    }
    const r = await child;
    expect(r.err).toContain('waiting for another verification to finish (job job-holder, pid');
    expect(r.err).toContain(', 0 queued ahead of this one; checks run one at a time.');
    expect(queueOf(c.id)).toBeNull();
    expect(entries()).toEqual([]);
    expect(r.code).toBe(0);
    expect(listRuns(store.db, c.id).map((x) => x.status)).toEqual(['passed']);
    expect(getJob(store.db, c.id).ownerToken).toBe(c.token);
    expect(() => authorize(store, c.id, { token: c.token })).not.toThrow();
    expect(existsSync(lock)).toBe(false);
  });

  it('takes over a lock whose holder is no longer running', () => {
    const c = start(store, clone);
    const lock = verifyLockPath(store.paths);
    expect(alive(DEAD_PID)).toBe(false);
    writeFileSync(lock, JSON.stringify({ pid: DEAD_PID, startedAt: new Date().toISOString() }));
    const r = orch(store.home, tmpdir(), ['verify', c.id, '--token', c.token]);
    expect(r.err).not.toContain('waiting');
    expect(r.code).toBe(0);
    expect(existsSync(lock)).toBe(false);
  });

  it('reusing a still-valid run never waits for the lock', () => {
    const c = start(store, clone);
    const first = verifyJob(store, c.id, { token: c.token });
    const events = listEvents(store.db, c.id, 10_000).length;
    const held = acquireVerifyLock(verifyLockPath(store.paths), { jobId: 'job-holder' });
    try {
      const r = orch(store.home, tmpdir(), ['--json', 'verify', c.id, '--token', c.token]);
      expect(r.code).toBe(0);
      expect(r.err).not.toContain('waiting');
      expect(json(r)).toMatchObject({ reused: true, runId: first.runId });
      expect(listEvents(store.db, c.id, 10_000)).toHaveLength(events);
    } finally {
      held();
    }
  });

  it('releases the lock when a check fails or verification throws; no policy never takes it', () => {
    const c = start(store, clone);
    const lock = verifyLockPath(store.paths);
    commitFile(c.wt, 'marker.txt', 'BREAK\n');
    expect(verifyJob(store, c.id, { token: c.token }).status).toBe('failed');
    expect(existsSync(lock)).toBe(false);
    // The worktree gets dirty while waiting: the recheck under the lock throws, and releases it.
    const release = acquireVerifyLock(lock);
    const waiting = () => {
      writeFileSync(join(c.wt, 'late.txt'), 'x');
      release();
    };
    expect(() =>
      verifyJob(store, c.id, { token: c.token }, { onWait: waiting, pollMs: 10 }),
    ).toThrow(/Commit first/);
    expect(existsSync(lock)).toBe(false);
    expect(entries()).toEqual([]);
    // configuration-required returns at once even while another process would hold the lock.
    const plain = makePolicyRepo('https://github.com/acme/plain.git', null);
    extra.push(plain.clone, plain.bare);
    const p = start(store, plain.clone, 'No policy');
    const held = acquireVerifyLock(lock);
    try {
      expect(verifyJob(store, p.id, { token: p.token }).status).toBe('configuration-required');
    } finally {
      held();
    }
  });

  it('reports the holder as running, and drops the queue entry when a waiter throws', () => {
    const c = start(store, clone);
    const lock = verifyLockPath(store.paths);
    const release = acquireVerifyLock(lock, { jobId: c.id });
    expect(queueOf(c.id)).toMatchObject({ state: 'running', holderJobId: c.id, ahead: 0 });
    expect(planJob(store, c.id).verification?.queue?.state).toBe('running');
    const dir = verifyQueueDir(store.paths);
    expect(verifyQueueState(lock, dir, 'job-other')).toBeNull();
    // A waiter that throws while waiting leaves no queue entry behind.
    expect(() =>
      acquireVerifyLock(lock, {
        jobId: 'job-other',
        queueDir: dir,
        onWait: () => {
          expect(verifyQueueState(lock, dir, 'job-other')).toMatchObject({
            state: 'queued',
            holderJobId: c.id,
          });
          throw new Error('gave up');
        },
      }),
    ).toThrow('gave up');
    expect(entries()).toEqual([]);
    release();
    expect(queueOf(c.id)).toBeNull();
  });

  it('never reports a dead holder or waiter as running or queued', () => {
    const c = start(store, clone);
    expect(alive(DEAD_PID)).toBe(false);
    const dir = verifyQueueDir(store.paths);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      verifyLockPath(store.paths),
      JSON.stringify({ pid: DEAD_PID, startedAt: new Date().toISOString(), jobId: c.id }),
    );
    writeFileSync(
      join(dir, `${c.id}.${String(DEAD_PID)}.json`),
      JSON.stringify({ pid: DEAD_PID, jobId: c.id, since: new Date().toISOString() }),
    );
    expect(queueOf(c.id)).toBeNull();
    rmSync(dir, { recursive: true });
  });

  it('an old lock without a job still blocks, and reports the holder job as unknown', () => {
    const c = start(store, clone);
    const lock = verifyLockPath(store.paths);
    writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    // One live waiter asked before this run: the notice says the place (ticket 0732).
    const earlier = join(verifyQueueDir(store.paths), `job-earlier.${String(process.pid)}.json`);
    mkdirSync(dirname(earlier), { recursive: true });
    writeFileSync(
      earlier,
      JSON.stringify({ pid: process.pid, jobId: 'job-earlier', since: '2026-11-19T00:00:00.000Z' }),
    );
    let notice = '';
    let queued: unknown = null;
    const r = verifyJob(
      store,
      c.id,
      { token: c.token },
      {
        pollMs: 10,
        onWait: (m) => {
          notice = m;
          queued = queueOf(c.id);
          rmSync(lock); // the holder finishes
          rmSync(earlier); // and the earlier waiter has had its turn
        },
      },
    );
    expect(r.status).toBe('passed');
    expect(notice).toMatch(/\(pid \d+\), 1 queued ahead of this one; checks run one at a time\./);
    expect(queued).toMatchObject({ state: 'queued', holderJobId: null, ahead: 1 });
    expect(entries()).toEqual([]);
  });

  it('records how long a run waited for the lock, and how many others waited (ticket 0267)', async () => {
    const c = start(store, clone);
    const lock = verifyLockPath(store.paths);
    const out = join(tempDir('orch-holder-'), 'released');
    mkdirSync(dirname(lock), { recursive: true });
    // Another process takes the lock, holds it for 1.5 s after the waiter's queue entry appears
    // (so the wait does not depend on how long the waiter takes to get there), then records when
    // it let go.
    const holder = spawn(
      process.execPath,
      [
        '-e',
        "const fs = require('fs'); const [lock, queue, out] = process.argv.slice(1);" +
          "fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), jobId: 'job-holder' }), { flag: 'wx' });" +
          'const queued = () => { try { return fs.readdirSync(queue).length > 0; } catch { return false; } };' +
          'const release = () => { fs.writeFileSync(out, String(Date.now())); fs.unlinkSync(lock); process.exit(0); };' +
          'const until = Date.now() + 120000;' +
          'const poll = setInterval(() => { if (queued() || Date.now() > until) { clearInterval(poll); setTimeout(release, 1500); } }, 20);',
        lock,
        verifyQueueDir(store.paths),
        out,
      ],
      { stdio: 'ignore' },
    );
    const exited = new Promise((r) => holder.on('exit', r));
    await until(() => existsSync(lock));
    const called = Date.now();
    const r = verifyJob(store, c.id, { token: c.token }, { pollMs: 50, loadSampleMs: 10 });
    await exited;
    const releasedAt = Number(readFileSync(out, 'utf8'));
    expect(r.status).toBe('passed');
    const started = () =>
      listEvents(store.db, c.id, 10_000).filter((e) => e.type === 'verification.started');
    const waited = started()[0]?.payload ?? {};
    const run = listRuns(store.db, c.id)[0];
    const requested = Date.parse(String(waited['requestedAt']));
    expect(requested).toBeGreaterThanOrEqual(called - 5);
    // The wait the holder measured: from this run's request to the holder's release.
    expect(Math.abs(Number(waited['waitedMs']) - (releasedAt - requested))).toBeLessThan(1000);
    expect(Number(waited['waitedMs'])).toBeGreaterThanOrEqual(1400);
    expect(requested).toBeLessThan(Date.parse(run?.startedAt ?? ''));
    expect(Number.isInteger(waited['waiters']) && Number(waited['waiters']) >= 0).toBe(true);

    // Uncontended: next to no wait, nobody else queued.
    commitFile(c.wt, 'again.txt', 'x\n');
    expect(verifyJob(store, c.id, { token: c.token }, { loadSampleMs: 10 }).status).toBe('passed');
    const alone = started()[1]?.payload ?? {};
    expect(Number(alone['waitedMs'])).toBeLessThan(1000);
    expect(alone['waiters']).toBe(0);
  });

  it('a waiter that took the lock reports its acquisition time, not its request time', () => {
    const lock = verifyLockPath(store.paths);
    const dir = verifyQueueDir(store.paths);
    const first = acquireVerifyLock(lock, { jobId: 'job-first' });
    const t0 = Date.now();
    const second = acquireVerifyLock(lock, {
      jobId: 'job-second',
      queueDir: dir,
      pollMs: 20,
      onPoll: () => {
        if (Date.now() - t0 >= 300) first();
      },
    });
    try {
      const since = verifyQueueState(lock, dir, 'job-second')?.since ?? '';
      expect(since).toBe(second.acquiredAt);
      const gap = Date.parse(since) - Date.parse(second.requestedAt);
      expect(gap).toBeGreaterThanOrEqual(250);
      expect(Math.abs(gap - second.waitedMs)).toBeLessThan(50);
      expect(JSON.parse(readFileSync(lock, 'utf8'))).toMatchObject({
        requestedAt: second.requestedAt,
        startedAt: second.acquiredAt,
        jobId: 'job-second',
      });
    } finally {
      second();
    }
    expect(existsSync(lock)).toBe(false);
  });
});
