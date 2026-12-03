/**
 * With `maxJobsInFlight` absent (1), nothing admits a second ticket (tickets 0352, 0289): a queue run whose
 * one job waits in `ci` takes nothing else, however ready the next ticket is, and its `ci` visit
 * keeps the one lease it always had. Uses tests/two-fixture.ts for the job, with one entry.
 */
import { describe, expect, it } from 'vitest';

import { startSession, type StepTrace } from '../src/ops/run.ts';
import { requestStop } from '../src/ops/runner-state.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { clone, store } from './ci-fixture.ts';
import {
  children,
  eventsOf,
  inCi,
  job,
  jobsOf,
  leases,
  passing,
  QUICK,
  session,
  slot,
} from './two-fixture.ts';

describe('controller: one ticket in flight', () => {
  it('takes no second ticket while its job waits for CI, and holds one lease per ci visit (AC11)', async () => {
    // A stranded in-progress ticket whose job waits for its verdict, and a ready one behind it.
    const a = inCi();
    const second = addTicket(store, { title: 'Ready behind it', repo: clone }).id;
    const before = leases(a.jobId).length;
    const c = children(() => {
      requestStop(store.paths, 'now', slot());
      return { hang: true };
    });
    const READS = 3;
    const seen: { inFlight: number[]; launches: number; claims: string[]; second: string }[] = [];
    const onStep = (s: StepTrace) => {
      if (s.op !== 'ci') return;
      seen.push({
        inFlight: session().inFlight.map((e) => e.ticketId),
        launches: c.calls.length,
        claims: leases(a.jobId).slice(before),
        second: showTicket(store, second).ticket.status,
      });
      if (seen.length === READS - 1) passing(a.sha);
    };

    const s = await startSession(
      store,
      { mode: 'queue', repo: clone },
      { launch: c.launch, ...QUICK, onStep },
    );

    expect(s.stopped).toBe(true);
    expect(seen).toHaveLength(READS);
    for (const at of seen) {
      // Only A is in flight; nothing was launched or dispatched for the ready ticket.
      expect(at).toMatchObject({ inFlight: [a.ticketId], launches: 0, second: 'open' });
    }
    // One claim for the whole visit, never one per read; completing the job let it go.
    expect(seen.map((at) => at.claims)).toEqual(Array(READS).fill(['job.claimed']));
    expect(job(a.jobId)).toMatchObject({ stage: 'completed', ownerSession: null });
    // The second ticket was taken only once A had its result.
    expect(s.tickets[0]).toMatchObject({ ticketId: a.ticketId, outcome: 'done' });
    const [next] = jobsOf(second);
    expect(c.calls).toEqual([next?.id]);
    // Evidence (AC10): one in flight, and a numeric wait for the slot.
    const [launched] = eventsOf(next?.id ?? '', 'runner.session');
    expect(launched?.payload).toMatchObject({ inFlight: 1 });
    expect(launched?.payload['childWaitMs']).toEqual(expect.any(Number));
  });
});
