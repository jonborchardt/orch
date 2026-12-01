/**
 * The queue ends only on an outcome that would hit every ticket (`endsRun`, decision
 * 2026-11-30-narrowed-run-ending-outcomes); any other ticket that cannot be finished is
 * reported, passed over for the session, and the next ready ticket runs. Uses tests/run-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { resumeSession } from '../src/ops/run.ts';
import { type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { finishLines } from '../src/ops/tickets.ts';
import {
  DEAD_PID,
  done,
  eventsOf,
  idle,
  jobsOf,
  launcher,
  queue,
  quick,
  status,
  store,
  ticket,
} from './run-fixture.ts';

describe('the queue passes over a ticket-specific outcome', () => {
  it('a merge that leaves the ticket open is reported with a true next step, and the queue goes on', async () => {
    const first = ticket('Box left', {
      priority: 'P1',
      body: '- [ ] run the benchmark after merge\n',
    });
    const second = ticket('Plain', { priority: 'P2' });

    const s = await queue(launcher(done));

    const [open, merged] = s.tickets;
    expect(open).toMatchObject({ ticketId: first, outcome: 'blocked', code: 'ticket-open' });
    expect(open?.next).toBe(
      `finish the ticket on the dashboard (orch ui), one of: ${finishLines(first).join('; ')}`,
    );
    expect(open?.next).not.toContain('tries again');
    expect(merged).toMatchObject({ ticketId: second, outcome: 'done' });
    expect(s).toMatchObject({ completed: 1, blocked: 1 });
    expect(s.reason).toBe('no ready ticket is left that can be started (1 passed over)');
    expect(status(first)).toBe('in-progress');
    expect(eventsOf(open?.jobId ?? '', 'runner.stopped').at(-1)?.payload).toMatchObject({
      code: 'ticket-open',
      next: open?.next,
    });
  });

  it('a no-progress ticket is passed over, then tried once more after another ticket ended', async () => {
    const first = ticket('Stuck', { priority: 'P1' });
    const second = ticket('Plain', { priority: 'P2' });
    const l = launcher(idle, idle, done);

    const s = await queue(l);

    const jobFirst = jobsOf(first)[0]?.id;
    expect(l.calls.map((c) => c.jobId)).toEqual([
      jobFirst,
      jobFirst,
      jobsOf(second)[0]?.id,
      jobFirst,
    ]);
    expect(s.tickets.map((t) => [t.ticketId, t.outcome, t.code])).toEqual([
      [second, 'done', 'done'],
      [first, 'done', 'done'],
    ]);
    expect(s.reason).toBe('no ready ticket is left');
  });

  // claude-failed is in tests/run-claude-failed.test.ts; a refused or unanswered merge in
  // tests/run-merge-refused.test.ts.

  it('orch resume does not try a passed-over ticket again, even from a record without a code', async () => {
    const first = ticket('Blocked earlier', { priority: 'P1' });
    const second = ticket('Next', { priority: 'P2' });
    const ts = new Date().toISOString();
    // Written before results carried a code.
    const session: RunnerSession = {
      pid: DEAD_PID,
      startedAt: ts,
      beatAt: ts,
      mode: 'queue',
      repo: null,
      ticket: null,
      ticketId: null,
      jobId: null,
      child: null,
      results: [
        {
          ticketId: first,
          title: 'Blocked earlier',
          repo: 'x',
          jobId: null,
          outcome: 'blocked',
          reason: 'earlier',
          relands: 0,
          next: null,
        },
      ],
      skipped: [],
      finished: null,
    };
    writeSession(store.paths, session);
    const l = launcher(done);

    const r = await resumeSession(store, {}, { launch: l.launch, ...quick });

    expect(jobsOf(first)).toHaveLength(0);
    expect(r.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [first, 'blocked'],
      [second, 'done'],
    ]);
    expect(r.reason).toBe('no ready ticket is left that can be started (1 passed over)');
  });
});
