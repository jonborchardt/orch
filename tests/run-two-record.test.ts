/**
 * What is read from, and done to, an interrupted session record with two tickets in flight
 * (ticket 0352): `orch status` lists both entries, and `orch stop` discards the session only
 * once the recorded child is gone, releasing both jobs. Uses tests/two-fixture.ts.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { ticketKey } from '../src/core/tickets.ts';
import { RUNNER_SESSION, runnerStatus, stopSession } from '../src/ops/run.ts';
import { claimJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { store } from './ci-fixture.ts';
import { DEAD_PID, dispatched, interrupted, job, session } from './two-fixture.ts';

describe('a session record with two tickets in flight', () => {
  it('orch stop refuses while the child may be alive, then releases both jobs and names both tickets (AC5)', () => {
    const a = dispatched('First');
    const b = dispatched('Second');
    const startedAt = new Date().toISOString();
    // The recorded child is this process: alive, so only its start time tells whose PID it is.
    interrupted([a, b], { children: [{ pid: process.pid, startedAt, jobId: b.jobId }] });
    for (const id of [a.jobId, b.jobId]) claimJob(store, id, { session: RUNNER_SESSION });
    const at = Date.parse(startedAt);

    expect(() => stopSession(store, 'now', 0, () => at)).toThrow(/identity confirmed/);
    expect(() => stopSession(store, 'now', 0, () => null)).toThrow(/identity unknown/);
    expect(session().finished).toBeNull();
    for (const id of [a.jobId, b.jobId]) expect(job(id).ownerSession).toBe(RUNNER_SESSION);

    // Another program has that PID now: it started an hour before the child was launched.
    const r = stopSession(store, 'now', 0, () => at - 3600_000);

    expect(r).toMatchObject({ requested: 'now', pid: null });
    expect(r.message).toContain(ticketKey(a.ticketId));
    expect(r.message).toContain(ticketKey(b.ticketId));
    expect(r.message).toMatch(/discarded/);
    // One controller per repository: the two continue one after the other.
    expect(r.message).toContain(
      `orch do ${ticketKey(a.ticketId)}, then orch do ${ticketKey(b.ticketId)} continue them`,
    );
    for (const id of [a.jobId, b.jobId]) {
      expect(job(id)).toMatchObject({ ownerSession: null, ownerToken: null, stage: 'spec' });
    }
    expect(session().finished).not.toBeNull();
    expect(session().children).toEqual([]);
  });

  it('orch status lists both entries in admission order and says which has the child (AC7)', () => {
    const a = dispatched('Waits for CI');
    const b = dispatched('Has the child');
    // What a delivered job's row says while it waits for its verdict.
    store.db
      .update(jobs)
      .set({ stage: 'ci', status: 'running', prUrl: 'https://github.com/acme/alpha/pull/1' })
      .where(eq(jobs.id, a.jobId))
      .run();
    interrupted([a, b], {
      children: [{ pid: DEAD_PID, startedAt: new Date().toISOString(), jobId: b.jobId }],
    });

    const status = runnerStatus(store);
    const [c] = status.controllers;
    const repo = job(a.jobId).repo;
    expect(c?.inFlight).toEqual([
      {
        ticket: ticketKey(a.ticketId),
        pick: 'ready',
        job: a.jobId,
        repo,
        stage: 'ci',
        status: 'running',
        waiting: 'ci',
        childPid: null,
        childAlive: false,
      },
      {
        ticket: ticketKey(b.ticketId),
        pick: 'ready',
        job: b.jobId,
        repo,
        stage: 'spec',
        status: 'pending',
        waiting: 'agent',
        childPid: DEAD_PID,
        childAlive: false,
      },
    ]);
    // `current` is the entry with the child.
    expect(c?.current).toEqual(c?.inFlight[1]);
    const text = formatStatus(status).split('\n');
    expect(text).toContain(`ticket      ${ticketKey(a.ticketId)} (pick ready)`);
    expect(text).toContain(`job         ${a.jobId} ci/running (${repo})`);
    expect(text).toContain(`ticket      ${ticketKey(b.ticketId)} (pick ready)`);
    expect(text).toContain(`job         ${b.jobId} spec/pending (${repo})`);
    expect(text).toContain(`claude      PID ${String(DEAD_PID)} (exited)`);

    // Without a child, `current` is the entry the switching rule gives the slot: B, not A in ci.
    interrupted([a, b]);
    const [next] = runnerStatus(store).controllers;
    expect(next?.current).toEqual(next?.inFlight[1]);
    expect(next?.current).toMatchObject({ job: b.jobId, childPid: null });

    // One entry: the list is `current` and nothing else.
    interrupted([b]);
    const [one] = runnerStatus(store).controllers;
    expect(one?.inFlight).toEqual([one?.current]);
    expect(one?.current).toMatchObject({ job: b.jobId, waiting: 'agent' });
  });
});
