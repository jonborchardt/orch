/**
 * Ticket 0288: the session record holds the tickets in flight as a list (`inFlight`), and
 * `child` names its job. A record the previous build wrote (scalar `ticketId`, `pick`, `jobId`;
 * a `child` without `jobId`) reads in the new shape, and every reader answers as before; the
 * queue's selection never returns a ticket in flight. Uses tests/run-fixture.ts.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { runnerPaths } from '../src/core/paths.ts';
import { ticketKey } from '../src/core/tickets.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import {
  nextRetake,
  queueNext,
  resumeSession,
  RUNNER_SESSION,
  runnerStatus,
  stopSession,
} from '../src/ops/run.ts';
import {
  acquireRunnerLock,
  controllerTakesCi,
  interruptedRefusal,
  readSession,
  type RunnerSession,
  writeSession,
} from '../src/ops/runner-state.ts';
import { claimJob, getJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { clone, DEAD_PID, done, eventsOf, launcher, quick, store, ticket } from './run-fixture.ts';

/** A record in the previous build's shape, written as that build wrote it. */
function writeOld(o: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const file = runnerPaths(store.paths).state;
  mkdirSync(dirname(file), { recursive: true });
  const record = {
    id: 'session-old',
    pid: DEAD_PID,
    startedAt: ts,
    beatAt: ts,
    mode: 'queue',
    repo: null,
    ticket: null,
    ticketId: null,
    pick: null,
    jobId: null,
    child: null,
    results: [],
    attempts: {},
    skipped: [],
    finished: null,
    ...o,
  };
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
}
const raw = () =>
  JSON.parse(readFileSync(runnerPaths(store.paths).state, 'utf8')) as Record<string, unknown>;

/** The same state as `writeOld` gives, in the new shape. */
function asNew(o: Partial<RunnerSession>): RunnerSession {
  const s = readSession(store.paths);
  if (s === null) throw new Error('no session');
  return { ...s, ...o };
}

describe('a record the previous build wrote (AC2)', () => {
  it('reads as one entry in flight, its child naming the job; a null ticket as none', () => {
    const startedAt = new Date().toISOString();
    writeOld({
      ticketId: 7,
      pick: 'resume',
      jobId: 'job-0000000a',
      child: { pid: DEAD_PID, startedAt },
    });
    const s = readSession(store.paths);
    expect(s?.inFlight).toEqual([{ ticketId: 7, pick: 'resume', jobId: 'job-0000000a' }]);
    expect(s?.children).toEqual([{ pid: DEAD_PID, startedAt, jobId: 'job-0000000a' }]);
    expect(s).not.toHaveProperty('ticketId');
    expect(s).not.toHaveProperty('jobId');
    expect(s).not.toHaveProperty('pick');
    expect(interruptedRefusal(undefined, asNew({}))).toContain(' at ticket 0007.');

    writeOld({});
    expect(readSession(store.paths)).toMatchObject({ inFlight: [], children: [] });
    expect(interruptedRefusal(undefined, asNew({}))).toContain(' was interrupted. Continue');
  });

  it('controllerTakesCi answers for the old record as for the new one', () => {
    const startedAt = new Date().toISOString();
    const job = { id: 'job-0000000a' };
    writeOld({
      pid: process.pid,
      ticketId: 7,
      jobId: job.id,
      child: { pid: process.pid, startedAt },
    });
    expect(controllerTakesCi(store.paths, job)).toBe(false); // no live holder yet
    const release = acquireRunnerLock(store.paths);
    try {
      expect(controllerTakesCi(store.paths, job)).toBe(true);
      expect(controllerTakesCi(store.paths, { id: 'job-0000000b' })).toBe(false);
      writeOld({ pid: process.pid, ticketId: 7, jobId: job.id, child: null });
      expect(controllerTakesCi(store.paths, job)).toBe(false);
    } finally {
      release();
    }
  });

  it('orch status shows the old record exactly as the same state in the new shape (AC4)', () => {
    const id = ticket('In flight');
    const job = dispatchJob(store, { ticket: id, session: RUNNER_SESSION, cwd: clone }).job;
    const startedAt = new Date().toISOString();
    writeOld({ ticketId: id, pick: 'ready', jobId: job.id, child: { pid: DEAD_PID, startedAt } });
    const old = runnerStatus(store);
    expect(old.controllers[0]?.current).toMatchObject({
      pick: 'ready',
      job: job.id,
      childPid: DEAD_PID,
      childAlive: false,
    });

    writeSession(
      store.paths,
      asNew({
        inFlight: [{ ticketId: id, pick: 'ready', jobId: job.id }],
        children: [{ pid: DEAD_PID, startedAt, jobId: job.id }],
      }),
    );
    expect(raw()).not.toHaveProperty('ticketId');
    expect(runnerStatus(store)).toEqual(old);
  });

  it('the orphan check names the job of the old record', async () => {
    const startedAt = new Date().toISOString();
    writeOld({
      ticketId: 7,
      jobId: 'job-0000000a',
      child: { pid: process.pid, startedAt },
    });
    const same = () => Date.parse(startedAt);
    const named = /started on job job-0000000a \(PID \d+, recorded start /;
    expect(() => stopSession(store, 'now', 0, same)).toThrow(named);
    await expect(resumeSession(store, {}, { startTime: same, ...quick })).rejects.toThrow(named);
  });

  it('orch stop discards it, hands its job back, and names its ticket', () => {
    const id = ticket('Discarded');
    const job = dispatchJob(store, { ticket: id, session: RUNNER_SESSION, cwd: clone }).job;
    claimJob(store, job.id, { session: RUNNER_SESSION });
    writeOld({ ticketId: id, jobId: job.id });

    const stopped = stopSession(store, 'now', 0);

    expect(stopped.message).toBe(
      `The interrupted session was discarded. Its job is kept as it was; orch do ${ticketKey(id)} continues it.`,
    );
    expect(getJob(store.db, job.id).ownerSession).toBeNull();
    expect(readSession(store.paths)?.finished?.reason).toContain('discarded');
  });
});

describe('orch resume of a record the previous build wrote (AC3)', () => {
  it('continues the same ticket and job, uncounted, keeps its pick, and writes the new shape', async () => {
    const id = ticket('Resumed across the change');
    const job = dispatchJob(store, { ticket: id, session: 'earlier', cwd: clone }).job;
    store.db
      .update(jobs)
      .set({ stage: 'build', status: 'pending', ownerSession: null, ownerToken: null })
      .where(eq(jobs.id, job.id))
      .run();
    writeOld({ ticketId: id, pick: 'resume', jobId: job.id, attempts: { [String(id)]: 1 } });
    let during: Record<string, unknown> = {};
    const l = launcher((j, input) => {
      during = raw();
      done(j, input);
    });

    const r = await resumeSession(store, {}, { launch: l.launch, ...quick });

    expect(l.calls.map((c) => c.jobId)).toEqual([job.id]);
    expect(r.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[id, 'done']]);
    expect(during).toMatchObject({
      inFlight: [{ ticketId: id, pick: 'resume', jobId: job.id }],
      attempts: { [String(id)]: 1 },
    });
    expect(during).not.toHaveProperty('ticketId');
    expect(during).not.toHaveProperty('jobId');
    expect(eventsOf(job.id, 'runner.session')[0]?.payload['pick']).toBe('resume');
    expect(raw()).toMatchObject({ id: 'session-old', inFlight: [], attempts: { [String(id)]: 1 } });
    expect(raw()).not.toHaveProperty('ticketId');
  });
});

describe('the queue never selects a ticket in flight (AC6)', () => {
  it('leaves it out of the retake, the stranded resume, and the ready list', () => {
    const retaken = ticket('Skipped, now mergeable', { priority: 'P1' });
    const strandedTicket = ticket('Stranded', { priority: 'P1' });
    const job = dispatchJob(store, { ticket: strandedTicket, session: 'earlier', cwd: clone }).job;
    store.db
      .update(jobs)
      .set({ stage: 'build', status: 'pending', ownerSession: null, ownerToken: null })
      .where(eq(jobs.id, job.id))
      .run();
    const ready = ticket('Ready', { priority: 'P2' });
    const ts = new Date().toISOString();
    const session = (inFlight: number[]): RunnerSession => ({
      pid: DEAD_PID,
      startedAt: ts,
      beatAt: ts,
      mode: 'queue',
      repo: null,
      ticket: null,
      inFlight: inFlight.map((ticketId) => ({ ticketId, pick: 'ready', jobId: null })),
      children: [],
      results: [],
      skipped: [{ ticketId: retaken, reason: 'merging is not enabled for its repository' }],
      finished: null,
    });

    // Nothing in flight: each path returns its ticket.
    expect(nextRetake(store, session([]), undefined)?.ticketId).toBe(retaken);
    expect(queueNext(store, session([])).resume?.id).toBe(strandedTicket);
    expect(queueNext(store, session([strandedTicket])).next?.id).toBe(ready);
    expect(queueNext(store, session([strandedTicket])).resume).toBeUndefined();

    // In flight: none of the three returns it; a ticket not in flight still is.
    expect(nextRetake(store, session([retaken]), undefined)).toBeNull();
    expect(queueNext(store, session([ready])).resume?.id).toBe(strandedTicket);
    expect(queueNext(store, session([strandedTicket, ready])).next).toBeUndefined();
  });
});
