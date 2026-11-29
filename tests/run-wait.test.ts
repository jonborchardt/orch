/**
 * The controller and a job parked on another ticket (ticket 0238): the ticket is passed over as
 * `waiting-on-ticket` with no further child, CI read, or recovery episode while the blocker is
 * unfinished, and taken again (pick `resume`, same stage, no person) once it is done. Uses
 * tests/run-fixture.ts.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { ticketKey, WAITING_ON_TICKET } from '../src/core/tickets.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { recoverPass } from '../src/ops/recover.ts';
import { formatSummary, runSubject } from '../src/ops/run-report.ts';
import { RUNNER_SESSION, runnerStatus } from '../src/ops/run.ts';
import { ticketAction } from '../src/ops/tickets.ts';
import { claimJob, getJob, waitJob } from '../src/storage/jobs.ts';
import { type Job, jobs } from '../src/storage/schema.ts';
import {
  type Act,
  clone,
  done,
  eventsOf,
  finish,
  idle,
  jobsOf,
  launcher,
  one,
  queue,
  shim,
  SHA,
  store,
  ticket,
} from './run-fixture.ts';

/** What a session's `orch job wait --on <on>` does from build. */
const parkOn =
  (on: () => number): Act =>
  (job) => {
    store.db.update(jobs).set({ stage: 'build' }).where(eq(jobs.id, job.id)).run();
    const { token } = claimJob(store, job.id, { session: RUNNER_SESSION });
    waitJob(store, job.id, { token }, { on: [on()], reason: 'fix the flake first' });
  };

describe('the controller passes over a job parked on another ticket', () => {
  it('runs the blocker next, then continues the parked job where it stopped (AC4, AC5)', async () => {
    const a = ticket('Blocked by a flake', { priority: 'P1' });
    const b = ticket('Fix the flake', { priority: 'P2' });
    let again: Pick<Job, 'stage' | 'status'> | null = null;
    const resumeAt: Act = (job) => {
      again = { stage: job.stage, status: job.status };
      finish(job);
    };
    const l = launcher(
      parkOn(() => b),
      done,
      resumeAt,
    );

    const s = await queue(l);

    const jobA = jobsOf(a)[0]?.id ?? '';
    const jobB = jobsOf(b)[0]?.id ?? '';
    expect(l.calls.map((c) => c.jobId)).toEqual([jobA, jobB, jobA]);
    expect(again).toEqual({ stage: 'build', status: 'pending' });
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [b, 'done'],
      [a, 'done'],
    ]);
    const stops = eventsOf(jobA, 'runner.stopped');
    expect(stops.map((e) => e.payload['code'])).toEqual([WAITING_ON_TICKET]);
    expect(stops[0]?.payload).toMatchObject({ outcome: 'blocked', stage: 'build' });
    expect(eventsOf(jobA, 'runner.session').map((e) => e.payload['pick'])).toEqual([
      'ready',
      'resume',
    ]);
    // No person and no resume transition: the job was pending in build all along.
    expect(eventsOf(jobA, 'job.resumed')).toEqual([]);
    expect(eventsOf(jobA, 'job.blocked')).toEqual([]);
  });

  it('launches nothing for it while the blocker is unfinished, even in a new session (AC4, AC7)', async () => {
    const a = ticket('Blocked by a flake', { priority: 'P1' });
    const b = ticket('Fix the flake', { priority: 'P2' });

    const s = await queue(
      launcher(
        parkOn(() => b),
        idle,
      ),
    );

    const jobB = jobsOf(b)[0]?.id ?? '';
    expect(s.tickets.map((t) => [t.ticketId, t.outcome, t.code])).toEqual([
      [a, 'blocked', WAITING_ON_TICKET],
      [b, 'blocked', 'no-progress'],
    ]);
    const [ka, kb] = [ticketKey(a), ticketKey(b)];
    const text = formatSummary(s);
    expect(text).toContain('Waiting on another ticket (1)');
    expect(text).toContain(`${ka} waits on ${kb} in build: fix the flake first`);
    const needs = text.slice(text.indexOf('Needs you'), text.indexOf('Waiting on another ticket'));
    expect(needs).toContain('Needs you (1)');
    expect(needs).not.toContain(ka);
    expect(runSubject(s)).toBe('session ended: 0 merged, 1 need you');
    const status = formatStatus(runnerStatus(store));
    expect(status).toContain(`waiting on  ${kb}: ticket ${ka}`);
    expect(status).not.toContain('needs you');

    // A new session has passed nothing over: only `stranded` keeps the parked job unlaunched.
    const l = launcher(idle);
    await queue(l);
    expect(new Set(l.calls.map((c) => c.jobId))).toEqual(new Set([jobB]));
  });

  it('reads no CI for a parked ci job with a PR, and the recovery worker leaves it alone (AC4)', async () => {
    const a = ticket('In ci');
    const b = ticket('Blocker');
    const job = dispatchJob(store, { ticket: a, session: 'earlier', cwd: clone }).job;
    store.db
      .update(jobs)
      .set({
        stage: 'ci',
        status: 'running',
        prUrl: 'https://github.com/acme/alpha/pull/7',
        ciHead: SHA,
        ownerSession: null,
        ownerToken: null,
        leaseExpiresAt: null,
      })
      .where(eq(jobs.id, job.id))
      .run();
    // A person's dependency parks it the same way.
    ticketAction(store, a, { action: 'dep-add', target: b });
    const calls = shim.read().calls.length;
    const l = launcher();

    const s = await one(l, a);

    expect(s.tickets[0]).toMatchObject({ outcome: 'blocked', code: WAITING_ON_TICKET });
    expect(l.calls).toEqual([]);
    expect(shim.read().calls.slice(calls)).toEqual([]);
    expect(getJob(store.db, job.id)).toMatchObject({ stage: 'ci', ownerSession: null });

    const pass = recoverPass(store);
    const entry = pass.jobs.find((j) => j.jobId === job.id);
    expect(entry).toMatchObject({ action: 'none' });
    expect(entry?.reason).toContain(`waits on ${ticketKey(b)}`);
    expect(eventsOf(job.id, 'recovery.attempted')).toEqual([]);
    const reads = shim
      .read()
      .calls.slice(calls)
      .filter((c) => !c.join(' ').includes('rate_limit'));
    expect(reads).toEqual([]);
  });
});
