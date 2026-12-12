/**
 * Crash and stop consistency of a controller session with three tickets in flight and two
 * recorded Claude children (ticket 0482, docs/parallel-children.md "A crash with N children
 * alive"), on records a test writes: production still starts one child, so each case here is one
 * that needs no second live child from production code. A recorded child is a PID that is gone,
 * or a live PID (this process, its parent) with a start time the test supplies; every launch is a
 * stand-in. The kill is an error thrown from a hook the controller calls (its log), as in
 * tests/crash-two.test.ts. Uses tests/two-fixture.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { ClaudeChild } from '../src/integrations/claude-session.ts';
import { DISCARDED_REASON, RUNNER_SESSION, runnerStatus, stopSession } from '../src/ops/run.ts';
import type { RunnerChild } from '../src/ops/runner-state.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { claimJob } from '../src/storage/jobs.ts';
import { clone, store } from './ci-fixture.ts';
import {
  children,
  DEAD_PID,
  dispatched,
  eventsOf,
  inCi,
  interrupted,
  job,
  jobsOf,
  killed,
  merges,
  passing,
  resume,
  session,
} from './two-fixture.ts';

const CRASH = 'the controller was killed';
const startedAt = new Date().toISOString();
const at = Date.parse(startedAt);
/** A start an hour before the recorded one: the PID belongs to another program now. */
const REUSED = at - 3_600_000;

/** Every stand-in child a test's controller launched: each ends with its test, on a failure too. */
const launched: ClaudeChild[] = [];
afterEach(() => {
  for (const c of launched.splice(0)) c.kill();
});
function standIns(...acts: Parameters<typeof children>): ReturnType<typeof children> {
  const c = children(...acts);
  const inner = c.launch;
  c.launch = (input) => {
    const child = inner(input);
    launched.push(child);
    return child;
  };
  return c;
}

interface Three {
  /** Waits in `ci` with a PR; it never had a child. */
  a: ReturnType<typeof inCi>;
  b: ReturnType<typeof dispatched>;
  c: ReturnType<typeof dispatched>;
}
/** The two recorded children, of B's and C's jobs. */
const recorded = (t: Pick<Three, 'b' | 'c'>, pids = [DEAD_PID, DEAD_PID]): RunnerChild[] =>
  [t.b, t.c].map((e, i) => ({ pid: pids[i] ?? DEAD_PID, startedAt, jobId: e.jobId }));
/** The record a killed controller left: three entries, and a child on each of the last two. */
function three(pids?: number[]): Three {
  const t = { a: inCi(), b: dispatched('Second'), c: dispatched('Third') };
  interrupted([t.a, t.b, t.c], { children: recorded(t, pids) });
  return t;
}
const ids = (t: Three) => [t.a.ticketId, t.b.ticketId, t.c.ticketId];
const attempts = (tickets: number[]) => Object.fromEntries(tickets.map((id) => [String(id), 1]));

describe('a controller with three tickets in flight and two recorded children, killed', () => {
  it('(1) orch status shows it interrupted, with every entry and each recorded child on its own', () => {
    // B's child may be alive (a live PID); C's is gone.
    const t = three([process.pid, DEAD_PID]);

    const [controller, ...others] = runnerStatus(store).controllers;
    expect(others).toEqual([]);
    expect(controller).toMatchObject({ state: 'interrupted', pid: null });
    expect(controller?.inFlight).toMatchObject([
      { job: t.a.jobId, stage: 'ci', childPid: null, childAlive: false },
      { job: t.b.jobId, childPid: process.pid, childAlive: true },
      { job: t.c.jobId, childPid: DEAD_PID, childAlive: false },
    ]);
    expect(session().children).toHaveLength(2);
  });

  it('(2) resume and stop refuse while either recorded child may be alive, naming each job, PID, and start', async () => {
    const t = three([process.pid, process.ppid]);
    const named = (e: { jobId: string }, pid: number) =>
      `on job ${e.jobId} (PID ${String(pid)}, recorded start ${startedAt})`;
    const [b, c] = [named(t.b, process.pid), named(t.c, process.ppid)];
    const refusals = async (startTime: (pid: number) => number | null) => {
      const launches = standIns();
      const said = [
        await resume(launches, { startTime }).then(
          () => 'resumed',
          (err: unknown) => String(err),
        ),
        (() => {
          try {
            return stopSession(store, 'now', 0, startTime).message;
          } catch (err) {
            return String(err);
          }
        })(),
      ];
      expect(launches.calls).toEqual([]);
      expect(session()).toMatchObject({
        finished: null,
        children: recorded(t, [process.pid, process.ppid]),
      });
      expect(session().inFlight.map((e) => e.ticketId)).toEqual(ids(t));
      return said;
    };

    // Both may be alive: each is named, by resume and by stop.
    for (const said of await refusals(() => at)) {
      expect(said).toContain(b);
      expect(said).toContain(c);
    }
    // One outlived the controller beside one that did not: the whole session is still refused.
    for (const said of await refusals((pid) => (pid === process.pid ? at : REUSED))) {
      expect(said).toContain(b);
      expect(said).not.toContain(c);
    }
    for (const said of await refusals((pid) => (pid === process.pid ? REUSED : null))) {
      expect(said).not.toContain(b);
      expect(said).toContain(c);
      expect(said).toContain('identity unknown');
    }
  });

  it('(3) once the children are gone, resume continues every entry exactly once', async () => {
    const t = three();
    passing(t.a.sha);
    stopSession(store, 'next', 0);

    const c = standIns();
    const s = await resume(c);

    expect(c.overlaps).toBe(0);
    expect(new Set(c.calls)).toEqual(new Set([t.b.jobId, t.c.jobId]));
    expect(s.tickets.map((r) => [r.ticketId, r.outcome]).sort()).toEqual(
      [
        [t.a.ticketId, 'done'],
        [t.b.ticketId, 'blocked'],
        [t.c.ticketId, 'blocked'],
      ].sort(),
    );
    // No ticket was taken again, and none got a second job.
    expect(session()).toMatchObject({ inFlight: [], children: [], attempts: attempts(ids(t)) });
    for (const e of [t.a, t.b, t.c]) expect(jobsOf(e.ticketId).map((j) => j.id)).toEqual([e.jobId]);
    expect(merges()).toHaveLength(1);
    expect(eventsOf(t.a.jobId, 'pr.merged')).toHaveLength(1);
  });

  it('(4) orch stop on the interrupted session releases every job and discards the session', () => {
    const t = three();
    // What the dead controller left: its leases on the jobs its children ran.
    for (const e of [t.b, t.c]) claimJob(store, e.jobId, { session: RUNNER_SESSION });
    expect(job(t.b.jobId).ownerSession).toBe(RUNNER_SESSION);

    const said = stopSession(store, 'now', 0).message;

    expect(said).toMatch(/discarded/);
    for (const id of ids(t)) expect(said).toContain(showTicket(store, id).ticket.key);
    for (const e of [t.a, t.b, t.c]) {
      expect(job(e.jobId)).toMatchObject({ ownerSession: null, ownerToken: null });
      expect(jobsOf(e.ticketId)).toHaveLength(1);
    }
    expect(session()).toMatchObject({ children: [], finished: { reason: DISCARDED_REASON } });
    expect(session().inFlight.map((e) => e.ticketId)).toEqual(ids(t));
    expect(runnerStatus(store).controllers).toEqual([]);
  });

  it('(5) killed after the merge and before the session write: resume merges nothing again, the ticket is done', async () => {
    const t = three();
    passing(t.a.sha);
    // `mergeJob` has returned merged; the result is not on the session record yet.
    const first = standIns(() => ({ hang: true }));
    await expect(
      resume(first, {
        log: (l) => {
          if (l.startsWith('  merge: merged')) throw new Error(CRASH);
        },
      }),
    ).rejects.toThrow(CRASH);
    const record = killed();
    expect(merges()).toHaveLength(1);
    expect(showTicket(store, t.a.ticketId).ticket.status).toBe('done');
    expect(record.inFlight.map((e) => e.ticketId)).toEqual(ids(t));
    expect(record.results).toEqual([]);

    stopSession(store, 'next', 0);
    const c = standIns();
    const s = await resume(c);

    expect(merges()).toHaveLength(1);
    expect(eventsOf(t.a.jobId, 'pr.merged')).toHaveLength(1);
    expect(s.tickets.find((r) => r.ticketId === t.a.ticketId)).toMatchObject({ outcome: 'done' });
    expect(showTicket(store, t.a.ticketId).ticket.status).toBe('done');
    expect(session()).toMatchObject({ inFlight: [], attempts: attempts(ids(t)) });
    expect(c.overlaps).toBe(0);
  });

  it('(6) an entry saved before its dispatch is dispatched once on resume', async () => {
    const [b, c] = [dispatched('First'), dispatched('Second')];
    const saved = addTicket(store, { title: 'Saved, never dispatched', repo: clone }).id;
    interrupted([b, c, { ticketId: saved, jobId: null }], { children: recorded({ b, c }) });
    expect(jobsOf(saved)).toEqual([]);
    stopSession(store, 'next', 0);

    const launches = standIns();
    const s = await resume(launches);

    expect(jobsOf(saved)).toHaveLength(1);
    const made = jobsOf(saved)[0]?.id;
    expect(new Set(launches.calls)).toEqual(new Set([b.jobId, c.jobId, made]));
    expect(s.tickets.map((r) => [r.ticketId, r.jobId]).sort()).toEqual(
      [
        [b.ticketId, b.jobId],
        [c.ticketId, c.jobId],
        [saved, made],
      ].sort(),
    );
    expect(session()).toMatchObject({
      inFlight: [],
      attempts: attempts([b.ticketId, c.ticketId, saved]),
    });
    for (const e of [b, c]) expect(jobsOf(e.ticketId).map((j) => j.id)).toEqual([e.jobId]);
    expect(launches.overlaps).toBe(0);
  });
});
