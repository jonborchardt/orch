/**
 * Two tickets in flight, one child slot (ticket 0352): the launcher is never called while a child
 * is alive, and a job that comes to need a session while the other job's child runs gets the very
 * next one. Uses tests/two-fixture.ts.
 */
import { setTimeout as delay } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { ticketKey } from '../src/core/tickets.ts';
import type { ChildExit } from '../src/integrations/claude-session.ts';
import { type ControllerStatus, runnerStatus, type StepTrace } from '../src/ops/run.ts';
import { requestStop } from '../src/ops/runner-state.ts';
import { store } from './ci-fixture.ts';
import {
  children,
  dispatched,
  eventsOf,
  failing,
  inCi,
  interrupted,
  job,
  leases,
  resume,
  session,
  slot,
} from './two-fixture.ts';

describe('controller: two tickets in flight share one child slot', () => {
  it('never launches while a child is alive, and gives the slot to the job that waited (AC2)', async () => {
    const a = inCi();
    const b = dispatched();
    interrupted([a, b]);
    const before = leases(a.jobId).length;

    const first = Promise.withResolvers<ChildExit>();
    const c = children(
      // B's session runs until A has come to need one.
      () => ({ done: first.promise }),
      // A's session: the test ends here, with `orch stop`.
      () => {
        requestStop(store.paths, 'now', slot());
        return { hang: true };
      },
    );
    let reads = 0;
    const unheld: boolean[] = [];
    const onStep = (s: StepTrace) => {
      if (s.ticketId !== a.ticketId) return;
      if (s.op === 'ci') {
        reads += 1;
        // Between two reads nobody holds the job that has no child.
        unheld.push(job(a.jobId).ownerSession === null);
        // After the first read (before B's child starts) CI fails: the next read, made while B's
        // child runs, reworks A to build.
        if (reads === 1) failing(a.sha);
      } else if (reads > 1 && s.due === null && c.live === 1) {
        // A needs a session and B's child is alive: A waits for it. B's session ends now.
        first.resolve({ code: 0, signal: null, error: null });
      }
    };

    // `orch status` from another terminal, while B's child runs and A waits for its verdict.
    let status: ControllerStatus | undefined;
    const sleep = () => {
      if (c.live === 1) status ??= runnerStatus(store).controllers[0];
      return delay(0);
    };

    const s = await resume(c, { onStep, sleep });

    expect(s.stopped).toBe(true);
    expect(c.overlaps).toBe(0);
    // B first (the only job that needed a session), then A at once: B is not launched again.
    expect(c.calls).toEqual([b.jobId, a.jobId]);
    expect(job(a.jobId)).toMatchObject({ stage: 'build', ownerSession: null });
    expect(reads).toBe(2);
    expect(unheld).toEqual([true, true]);
    // One claim and one release per read of the job without a child.
    expect(leases(a.jobId).slice(before, before + 4)).toEqual([
      'job.claimed',
      'job.released',
      'job.claimed',
      'job.released',
    ]);
    expect(session().children).toEqual([]);

    // AC7: both entries, in admission order, with what each waits for and who has the child.
    expect(status).toMatchObject({
      state: 'running',
      inFlight: [
        { job: a.jobId, stage: 'ci', waiting: 'ci', childPid: null },
        { job: b.jobId, waiting: 'agent', childAlive: false },
      ],
      current: { job: b.jobId },
      next:
        `Run ticket ${ticketKey(b.ticketId)} through the factory; read CI for ticket ` +
        `${ticketKey(a.ticketId)} and merge it when it passes; then take the next ready ticket.`,
    });
    expect(status?.inFlight[1]?.childPid).not.toBeNull();

    // Evidence (AC10): two in flight; B's launch directly after the resume has no wait on record,
    // A's need arose in this process and its wait for the slot is.
    const [ofB] = eventsOf(b.jobId, 'runner.session');
    const [ofA] = eventsOf(a.jobId, 'runner.session');
    expect(ofB?.payload).toMatchObject({ inFlight: 2 });
    expect(ofB?.payload).not.toHaveProperty('childWaitMs');
    expect(ofA?.payload).toMatchObject({ inFlight: 2 });
    expect(ofA?.payload['childWaitMs']).toEqual(expect.any(Number));
    expect(ofA?.payload['childWaitMs']).toBeGreaterThanOrEqual(0);
  });
});
