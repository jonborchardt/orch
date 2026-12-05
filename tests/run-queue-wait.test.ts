/**
 * The empty-queue wait (ticket 0265, decision 2026-12-01-controller-waits-for-self-clearing-work):
 * a queue session whose passed-over ticket is held by a live lease waits for it, bounded, shows the
 * wait in `orch status`, and answers a stop or a rebuild; one whose tickets wait for a person ends
 * at once. Uses tests/run-fixture.ts; the CI cases are in run-queue-wait-ci.test.ts and
 * run-queue-wait-base.test.ts.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { ticketKey } from '../src/core/tickets.ts';
import {
  QUEUE_WAITS,
  REBUILT_REASON,
  resumeSession,
  RUNNER_SESSION,
  type RunnerStatus,
  runnerStatus,
  type RunOptions,
  startSession,
} from '../src/ops/run.ts';
import { requestStop, runnerSlots } from '../src/ops/runner-state.ts';
import { claimJob, transitionJob } from '../src/storage/jobs.ts';
import { type Job, jobs } from '../src/storage/schema.ts';
import {
  claimedEarlier,
  done,
  type Launcher,
  lastSession,
  launcher,
  MIN,
  quick,
  shim,
  sleeper,
  waitLines,
  evidence,
  status,
  store,
  ticket,
} from './run-fixture.ts';

// A poll longer than any tick: one sleep per tick. The bound is production's unless a test sets it.
const opts = (l: Launcher, o: RunOptions = {}): RunOptions => ({
  launch: l.launch,
  ...quick,
  pollMs: 120 * MIN,
  queueWaits: QUEUE_WAITS,
  ...o,
});
const lease = (jobId: string, patch: Partial<Job>) => {
  store.db.update(jobs).set(patch).where(eq(jobs.id, jobId)).run();
};
const FREE = { ownerSession: null, ownerToken: null, leaseExpiresAt: null };
const waitFor = (id: number) => `another session's lease for ticket ${ticketKey(id)}`;

describe('the queue waits before it ends', () => {
  it.each([
    ['released', FREE],
    ['expired', { leaseExpiresAt: new Date(Date.now() - MIN).toISOString() }],
  ])(
    'for a claimed ticket under a live lease, and takes it once the lease is %s (AC5, AC7)',
    async (_, patch) => {
      const a = ticket('Raced');
      const theirs = claimedEarlier(a);
      let shown = null as RunnerStatus | null; // set from a closure: no narrowing to null
      const { seen, sleep } = sleeper(() => {
        shown ??= runnerStatus(store);
        if (seen.sleeps.length === 2) lease(theirs, patch);
      });
      const l = launcher(done);
      const before = Date.now();

      const s = await resumeSession(store, {}, opts(l, { sleep }));

      expect(seen.sleeps).toEqual([MIN, MIN]);
      expect(waitLines()).toEqual(['queue start', 'queue end taken']); // ticket 0368
      const [wait] = seen.waits;
      expect(seen.waits).toHaveLength(1);
      expect(wait?.reason).toBe(waitFor(a));
      const until = Date.parse(wait?.until ?? '');
      expect(until).toBeGreaterThanOrEqual(before + 60 * MIN);
      expect(until).toBeLessThanOrEqual(Date.now() + 60 * MIN);
      // `orch status` and GET /api/runner while it waits, with no ticket in flight.
      expect(seen.status).toMatchObject({ state: 'running', current: null, wait });
      expect(seen.status?.next).toBe(
        `Waiting for ${waitFor(a)} until ${wait?.until ?? '?'} at the latest, ` +
          'then take the next workable ticket or end.',
      );
      expect(seen.status?.next).not.toContain('select the next ready one');
      if (shown === null) throw new Error('the wait was never seen');
      expect(formatStatus(shown).split('\n')).toContain(
        `wait        ${waitFor(a)}, until ${wait?.until ?? '?'}`,
      );
      // The same line for the limit and checkout waits: it prints whatever `wait` holds.
      const limit = { reason: 'the usage limit to reset', until: '2026-12-01T15:01:00.000Z' };
      const limited = shown.controllers.map((c) => ({ ...c, wait: limit }));
      expect(formatStatus({ ...shown, controllers: limited })).toContain(
        `wait        ${limit.reason}, until ${limit.until}\n`,
      );

      expect(l.calls.map((c) => c.jobId)).toEqual([theirs]);
      expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[a, 'done']]);
      expect(s.reason).toBe('no ready ticket is left');
      expect(status(a)).toBe('done');
      expect(lastSession()).toMatchObject({ wait: null, attempts: { [String(a)]: 2 } });
    },
  );

  it('for no longer than its bound when the lease never ends, then ends finished and says so (AC6)', async () => {
    const a = ticket('Raced');
    claimedEarlier(a);
    const { seen, sleep } = sleeper();
    const l = launcher(done);

    const s = await resumeSession(store, {}, opts(l, { sleep, queueWaits: { boundSeconds: 150 } }));

    expect(seen.sleeps).toEqual([MIN, MIN, MIN / 2]);
    expect(seen.waitMs).toBe(150_000);
    // Ticket 0368: three ticks are one wait on the session log, a start and an end.
    const [start, end, ...more] = evidence().filter((e) => e.kind === 'wait');
    expect(more).toEqual([]);
    const same = { wait: 'queue', reason: waitFor(a), ticket: null, job: null };
    expect(start).toMatchObject({ ...same, phase: 'start', until: seen.waits[0]?.until });
    expect(end).toMatchObject({ ...same, phase: 'end', outcome: 'bound' });
    // The same moment, read from the clock twice.
    expect(Date.parse(end?.startedAt ?? '')).toBeLessThanOrEqual(Date.parse(start?.at ?? ''));
    expect(end?.elapsedSeconds).toEqual(expect.any(Number));
    expect(seen.waits).toHaveLength(1);
    expect(l.calls).toEqual([]);
    expect(s).toMatchObject({ stopped: false, interrupted: false });
    expect(s.reason).toBe(
      `no ready ticket is left that can be started (1 passed over); waited 3 min for ${waitFor(a)}`,
    );
    expect(lastSession()).toMatchObject({ wait: null, finished: { reason: s.reason } });
    expect(status(a)).toBe('in-progress');
  });

  it('not at all when every passed-over ticket waits for a person (AC3)', async () => {
    const a = ticket('Two designs');
    let calls = -1;
    const escalate = (job: Job): void => {
      const { token } = claimJob(store, job.id, { session: RUNNER_SESSION });
      transitionJob(store, job.id, 'start', { token });
      transitionJob(store, job.id, 'escalate', { token, reason: 'two designs are possible' });
      calls = shim.read().calls.length;
    };
    const { seen, sleep } = sleeper();

    const s = await startSession(
      store,
      { mode: 'queue', repo: null },
      opts(launcher(escalate), { sleep }),
    );

    expect(s.tickets).toMatchObject([{ ticketId: a, outcome: 'needs-human' }]);
    expect(s.reason).toBe('no ready ticket is left (1 waits for a person)');
    expect(seen.sleeps).toEqual([]);
    expect(seen.waits).toEqual([]);
    expect(waitLines()).toEqual([]);
    expect(shim.read().calls).toHaveLength(calls);
    expect(lastSession()?.wait ?? null).toBeNull();
  });

  it.each(['now', 'next'] as const)('orch stop %s ends the wait (AC8)', async (how) => {
    const a = ticket('Raced');
    claimedEarlier(a);
    const { seen, sleep } = sleeper(() => {
      for (const x of runnerSlots(store.paths)) {
        if (x.pid !== null) requestStop(store.paths, how, x.key);
      }
    });

    const s = await resumeSession(store, {}, opts(launcher(done), { sleep }));

    expect(seen.sleeps).toHaveLength(1);
    expect(waitLines()).toEqual(['queue start', 'queue end stopped']);
    expect(lastSession()?.wait ?? null).toBeNull();
    if (how === 'now') {
      // Unfinished: `orch resume` continues the session.
      expect(s).toMatchObject({ stopped: true });
      expect(lastSession()?.finished).toBeNull();
    } else {
      expect(s).toMatchObject({
        stopped: false,
        reason: 'stopped after the current ticket (orch stop next)',
      });
      expect(lastSession()?.finished).not.toBeNull();
    }
  });

  it('a rebuild during a tick halts before the freed ticket is taken (AC9)', async () => {
    const a = ticket('Raced');
    const theirs = claimedEarlier(a);
    let version = 'v1';
    const { seen, sleep } = sleeper(() => {
      version = 'v2';
      lease(theirs, FREE);
    });
    const l = launcher(done);

    const s = await resumeSession(store, {}, opts(l, { sleep, build: () => version }));

    expect(seen.sleeps).toHaveLength(1);
    expect(l.calls).toEqual([]);
    expect(s).toMatchObject({ interrupted: true, reason: REBUILT_REASON });
    expect(waitLines()).toEqual(['queue start', 'queue end halted']);
    expect(lastSession()).toMatchObject({
      finished: null,
      wait: null,
      attempts: { [String(a)]: 1 },
    });
  });
});
