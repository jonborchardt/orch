/**
 * A queue pass through the empty-queue wait (ticket 0265), as vocabulary operations with every
 * invariant checked after each one: another session takes the job over mid-pass, the queue passes
 * the ticket over and waits for that lease, and takes the ticket again once it is released; and a
 * job parked on a ticket another session is working holds the queue until that ticket is done
 * (ticket 0754).
 */
import { describe, expect, it } from 'vitest';

import { ticketKey } from '../../src/core/tickets.ts';
import { RUNNER_SESSION } from '../../src/ops/run.ts';
import {
  type Act,
  clone,
  done,
  jobsOf,
  launcher,
  MIN,
  sleeper,
  status,
  store,
} from '../run-fixture.ts';
import { scenario } from './ops.ts';

describe('a queue pass that waits', () => {
  it('waits for a job another session holds, then takes its ticket again and merges it', async () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Taken over');
    // The controller's lease lapses while its child runs, and another session claims the job.
    const takenOver: Act = (j) => {
      s.expireLease(j.id);
      s.claim(j.id);
    };
    const l = launcher(takenOver, done);
    // That session lets go during the second tick.
    const { seen, sleep } = sleeper(() => {
      if (seen.sleeps.length === 2) s.release(jobsOf(t)[0]?.id ?? '');
    });

    const summary = await s.queuePass(l.launch, {
      sleep,
      pollMs: 120 * MIN,
      queueWaits: { boundSeconds: 600 },
    });

    expect(seen.sleeps).toEqual([MIN, MIN]);
    expect(seen.waits.map((w) => w.reason)).toEqual([
      `another session's lease for ticket ${ticketKey(t)}`,
    ]);
    expect(l.calls).toHaveLength(2);
    expect(summary.tickets.map((r) => [r.ticketId, r.outcome])).toEqual([[t, 'done']]);
    expect(jobsOf(t)).toHaveLength(1);
    expect(status(t)).toBe('done');
  });

  it('waits for a ticket a parked job waits on while another session works it, then continues the parked job', async () => {
    const s = scenario(store, clone);
    const b = s.addTicket('The fix');
    const jobB = s.createJob(b);
    s.claim(jobB);
    const a = s.addTicket('Needs the fix');
    // The first child parks its job on b, as `orch job wait --on` does.
    const parkOnB: Act = (j) => {
      s.claim(j.id, RUNNER_SESSION);
      s.wait(j.id, [b], 'needs the fix first');
    };
    const l = launcher(parkOnB, done);
    // The other session finishes b during the second tick.
    const { seen, sleep } = sleeper(() => {
      if (seen.sleeps.length === 2) {
        s.cancel(jobB, 'fixed by hand');
        s.ticketDone(b, { note: 'fixed by hand' });
      }
    });

    const summary = await s.queuePass(l.launch, {
      sleep,
      pollMs: 120 * MIN,
      queueWaits: { boundSeconds: 600 },
    });

    expect(seen.sleeps).toEqual([MIN, MIN]);
    expect(seen.waits.map((w) => w.reason)).toEqual([
      `another session's lease on a ticket it waits on for ticket ${ticketKey(a)}`,
    ]);
    expect(l.calls).toHaveLength(2);
    expect(summary.tickets.map((r) => [r.ticketId, r.outcome])).toEqual([[a, 'done']]);
    expect(jobsOf(a)).toHaveLength(1);
    expect(status(a)).toBe('done');
  });
});
