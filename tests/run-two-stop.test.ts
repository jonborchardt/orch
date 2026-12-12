/**
 * `orch stop` and `orch stop next` on a session with two tickets in flight (ticket 0352): stop
 * ends the one child and keeps both entries and both jobs as they are, for `orch resume`; stop
 * next runs both tickets to their outcome and takes nothing new. Uses tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { type StepTrace, stopSession } from '../src/ops/run.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { clone, store } from './ci-fixture.ts';
import {
  children,
  dispatched,
  eventsOf,
  inCi,
  interrupted,
  job,
  jobsOf,
  merges,
  passing,
  resume,
  session,
} from './two-fixture.ts';

const state = (id: string) => {
  const { stage, status } = job(id);
  return { stage, status };
};

describe('controller: stopping a session with two tickets in flight', () => {
  it('orch stop ends the child and keeps both entries and jobs; orch resume continues both (AC3)', async () => {
    const a = inCi();
    const b = dispatched();
    const { attempts } = interrupted([a, b]);
    let was: ReturnType<typeof state>[] = [];
    let said = '';
    // B's child runs until `orch stop`, asked for from another terminal, kills it.
    const stopping = () =>
      children(() => {
        was = [state(a.jobId), state(b.jobId)];
        said = stopSession(store, 'now', 0).message;
        return { hang: true };
      });
    const reads = () => eventsOf(a.jobId, 'ci.observed').length;

    const first = stopping();
    const before = reads();
    const stopped = await resume(first);

    expect(stopped).toMatchObject({ stopped: true });
    expect(said).toContain('Stop requested');
    expect(first.killed).toBe(1);
    expect(first.calls).toEqual([b.jobId]);
    // A was read once before B's child started.
    expect(reads()).toBe(before + 1);
    expect(session()).toMatchObject({
      finished: null,
      children: [],
      inFlight: [
        { ticketId: a.ticketId, jobId: a.jobId },
        { ticketId: b.ticketId, jobId: b.jobId },
      ],
      attempts,
    });
    for (const id of [a.jobId, b.jobId]) {
      expect(job(id)).toMatchObject({ ownerSession: null, ownerToken: null });
    }
    expect([state(a.jobId), state(b.jobId)]).toEqual(was);

    // `orch resume` continues both: A is read again, B gets its session again, nothing is counted.
    const second = stopping();
    const again = await resume(second);
    expect(again).toMatchObject({ stopped: true });
    expect(reads()).toBe(before + 2);
    expect(second.calls).toEqual([b.jobId]);
    expect(second.overlaps).toBe(0);
    expect(session()).toMatchObject({ finished: null, attempts });
    expect(session().inFlight.map((e) => e.ticketId)).toEqual([a.ticketId, b.ticketId]);
    expect(jobsOf(a.ticketId)).toHaveLength(1);
    expect(jobsOf(b.ticketId)).toHaveLength(1);
  });

  it('orch stop next runs both tickets to their outcome and takes nothing new (AC4)', async () => {
    const a = inCi();
    const b = dispatched();
    const third = addTicket(store, { title: 'Ready, never taken', repo: clone }).id;
    interrupted([a, b]);
    expect(stopSession(store, 'next', 0).message).toContain(
      `tickets ${showTicket(store, a.ticketId).ticket.key} and ${showTicket(store, b.ticketId).ticket.key}`,
    );
    // B's sessions exit without moving its job; A's CI passes after its first read.
    const c = children();
    const onStep = (s: StepTrace) => {
      if (s.ticketId === a.ticketId && s.op === 'ci') passing(a.sha);
    };

    const s = await resume(c, { onStep });

    expect(s.reason).toBe('stopped after the current ticket (orch stop next)');
    expect(s.stopped).toBe(false);
    const results = new Map(session().results.map((r) => [r.ticketId, r]));
    expect(results.get(a.ticketId)).toMatchObject({ outcome: 'done', jobId: a.jobId });
    expect(results.get(b.ticketId)).toMatchObject({ outcome: 'blocked', code: 'no-progress' });
    expect(session().inFlight).toEqual([]);
    expect(session().finished).not.toBeNull();
    expect(merges()).toHaveLength(1);
    expect(c.overlaps).toBe(0);
    expect(new Set(c.calls)).toEqual(new Set([b.jobId]));
    // The ready ticket was left alone.
    expect(showTicket(store, third).ticket.status).toBe('open');
    expect(jobsOf(third)).toEqual([]);
    expect(results.has(third)).toBe(false);
  });
});
