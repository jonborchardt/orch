/**
 * `orch stop next`, `orch stop`, and `orch resume` on a session whose second ticket was admitted
 * (ticket 0289, `maxJobsInFlight` at 2). Uses tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { startSession, type StepTrace, stopSession } from '../src/ops/run.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { clone, store } from './ci-fixture.ts';
import {
  children,
  eventsOf,
  inCi,
  job,
  jobsOf,
  merges,
  overlap,
  passing,
  QUICK,
  resume,
  session,
} from './two-fixture.ts';

const start = (c: ReturnType<typeof children>, onStep?: (s: StepTrace) => void) =>
  startSession(store, { mode: 'queue', repo: clone }, { launch: c.launch, ...QUICK, onStep });

describe('controller: stopping a session with an admitted ticket', () => {
  it('orch stop next lets both admitted tickets finish and admits nothing more (AC7)', async () => {
    const a = inCi();
    const b = addTicket(store, { title: 'Admitted second', repo: clone }).id;
    const third = addTicket(store, { title: 'Never admitted', repo: clone }).id;
    overlap(2);
    // B's first session asks for `orch stop next` from another terminal; its sessions move nothing.
    const c = children(() => {
      stopSession(store, 'next', 0);
      return undefined;
    });
    const onStep = (s: StepTrace) => {
      if (s.ticketId === a.ticketId && s.op === 'ci' && c.calls.length > 0) passing(a.sha);
    };

    const s = await start(c, onStep);

    expect(s.reason).toBe('stopped after the current ticket (orch stop next)');
    const results = new Map(session().results.map((r) => [r.ticketId, r]));
    expect(results.get(a.ticketId)).toMatchObject({ outcome: 'done' });
    expect(results.get(b)).toMatchObject({ outcome: 'blocked', code: 'no-progress' });
    expect(merges()).toHaveLength(1);
    expect(c.overlaps).toBe(0);
    expect(new Set(c.calls)).toEqual(new Set([jobsOf(b)[0]?.id]));
    expect(showTicket(store, third).ticket.status).toBe('open');
    expect(jobsOf(third)).toEqual([]);
  });

  it('orch stop ends the child and keeps both entries and jobs; orch resume continues both (AC7)', async () => {
    const a = inCi();
    const b = addTicket(store, { title: 'Admitted, then stopped', repo: clone }).id;
    overlap(2);
    const first = children(() => {
      stopSession(store, 'now', 0);
      return { hang: true };
    });

    const stopped = await start(first);

    const jobB = jobsOf(b)[0]?.id ?? '';
    expect(stopped.stopped).toBe(true);
    expect(first.killed).toBe(1);
    expect(first.calls).toEqual([jobB]);
    expect(session()).toMatchObject({
      finished: null,
      children: [],
      inFlight: [
        { ticketId: a.ticketId, jobId: a.jobId },
        { ticketId: b, jobId: jobB },
      ],
    });
    for (const id of [a.jobId, jobB]) {
      expect(job(id)).toMatchObject({ ownerSession: null, ownerToken: null });
    }
    expect(job(a.jobId).stage).toBe('ci');

    // `orch resume` continues both: A's CI passes and it merges; B's sessions move nothing.
    const reads = eventsOf(a.jobId, 'ci.observed').length;
    passing(a.sha);
    stopSession(store, 'next', 0);
    const second = children();
    const s = await resume(second);
    expect(second.overlaps).toBe(0);
    expect(new Set(second.calls)).toEqual(new Set([jobB]));
    expect(eventsOf(a.jobId, 'ci.observed').length).toBeGreaterThan(reads);
    expect(s.tickets.find((r) => r.ticketId === a.ticketId)).toMatchObject({ outcome: 'done' });
    expect(s.tickets.find((r) => r.ticketId === b)).toMatchObject({ code: 'no-progress' });
    expect(jobsOf(a.ticketId)).toHaveLength(1);
    expect(jobsOf(b)).toHaveLength(1);
    expect(session().inFlight).toEqual([]);
  });
});
