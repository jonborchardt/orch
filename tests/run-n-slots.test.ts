/**
 * Who gets a free child slot (ticket 0483, docs/parallel-children.md "The child slot rule"),
 * driven through `orch resume` of a record whose every job needs a Claude session: after a
 * resume the slots go in admission order, and the last job to need one has it after at most
 * L - C session exits. At one slot and two entries the other job goes first after an exit, as
 * before. Uses tests/n-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { type StepTrace, stopSession } from '../src/ops/run.ts';
import { store } from './ci-fixture.ts';
import { held, needing, resumeAt, sessions } from './n-fixture.ts';
import { dispatched, failing, inCi, interrupted, jobsOf, session } from './two-fixture.ts';

describe('controller: the child slot rule with several slots', () => {
  it.each([
    [3, 2],
    [4, 2],
    [3, 1],
  ])(
    '%i entries at a limit of %i: slots in admission order, the last after L - C exits (AC3, AC5)',
    async (l, c) => {
      const entries = needing(l);
      const jobs = entries.map((e) => e.jobId);
      const { attempts } = session();
      stopSession(store, 'next', 0);
      const h = held();

      const run = resumeAt(c, h);
      await h.launched(c);
      expect(h.calls).toEqual(jobs.slice(0, c));
      // One session exits at a time, the oldest first, until the last job has its slot.
      let exits = 0;
      while (!h.calls.includes(jobs.at(-1) ?? '')) {
        const launches = h.calls.length;
        h.exit(h.live[0] ?? '');
        exits += 1;
        await h.launched(launches + 1);
        expect(h.live).toHaveLength(c);
      }

      expect(exits).toBe(l - c);
      // Every entry was continued, in admission order, before any got a second session.
      expect(h.calls.slice(0, l)).toEqual(jobs);
      h.release();
      const s = await run.summary;

      expect(s.reason).toBe('stopped after the current ticket (orch stop next)');
      expect(h.most).toBe(c);
      expect(h.twice).toBe(0);
      expect(s.tickets.map((r) => r.code)).toEqual(entries.map(() => 'no-progress'));
      // Continued once: no ticket was counted or dispatched again.
      expect(session()).toMatchObject({ inFlight: [], children: [], attempts });
      for (const e of entries) expect(jobsOf(e.ticketId).map((j) => j.id)).toEqual([e.jobId]);
    },
  );

  it('one slot, two entries: the other job goes first when it first needs a session in the pass of the exit (AC3)', async () => {
    const b = dispatched('Has the child');
    const a = inCi('Reworked by CI');
    // B is first in admission order: only the exit puts A ahead of it.
    interrupted([b, a]);
    stopSession(store, 'next', 0);
    const h = held();
    // A's checks fail once B's child runs; the read that reworks A ends that child in its poll.
    h.onLaunch = () => {
      if (h.calls.length === 0) failing(a.sha);
    };
    const onStep = (s: StepTrace) => {
      if (s.ticketId === a.ticketId && s.op === 'ci' && s.due === 0 && h.live.length > 0) {
        h.exit(b.jobId);
      }
    };

    const run = resumeAt(1, h, { onStep });
    await h.launched(2);

    expect(h.calls).toEqual([b.jobId, a.jobId]);
    // A's need arose in the pass that gave it the slot.
    h.release();
    await run.summary;
    expect(sessions(a.jobId)[0]).toMatchObject({ childWaitMs: 0, inFlight: 2 });
    expect(h.most).toBe(1);
    expect(h.twice).toBe(0);
  });
});
