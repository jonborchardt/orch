/**
 * A merge GitHub refused for a reason that is not transient, or never answered, concerns that
 * job's merge (ticket 0264, decision 2026-11-30-narrowed-run-ending-outcomes): the ticket is passed
 * over, the queue goes on, and it is tried once more after another ticket ended. In both session
 * kinds. The transient refusal that still ends the run is in tests/run-github-retry.test.ts. Uses
 * tests/run-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { startSession } from '../src/ops/run.ts';
import { getJob } from '../src/storage/jobs.ts';
import {
  clone,
  done,
  editPr,
  eventsOf,
  finish,
  jobsOf,
  lastSession,
  launcher,
  merges,
  MIN,
  queue,
  quick,
  shim,
  store,
  ticket,
} from './run-fixture.ts';

/** A refusal `transientGitHubError` does not call transient: GitHub's merge-rule message. */
const RULE = 'GraphQL: Repository rule violations found (mergePullRequest)';

describe.each([
  ['every repository', () => null],
  ['one repository', () => clone],
])('a merge that fails for one job, in a run over %s', (_, repo) => {
  it('refused by a rule: passed over, the next ticket merges, and it is tried exactly once more', async () => {
    const first = ticket('Refused', { priority: 'P1' });
    const second = ticket('Plain', { priority: 'P2' });
    shim.write({ fail: 'pr merge', failMessage: RULE, failTimes: 1 });

    const s = await queue(launcher(done), repo());

    const jobFirst = jobsOf(first)[0]?.id ?? '';
    expect(eventsOf(jobFirst, 'runner.stopped').map((e) => e.payload)).toMatchObject([
      {
        outcome: 'blocked',
        code: 'github-refused',
        reason: expect.stringContaining(RULE) as string,
      },
    ]);
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [second, 'done'],
      [first, 'done'],
    ]);
    expect(lastSession()?.attempts).toEqual({ [String(first)]: 2, [String(second)]: 1 });
    // One refused call and one that merged for the first ticket, one for the second.
    expect(merges()).toHaveLength(3);
    expect(s.reason).toBe('no ready ticket is left');
  });

  it('mergeability never decided: passed over, the next ticket merges, and it is tried exactly once more', async () => {
    const first = ticket('No answer', { priority: 'P1' });
    const second = ticket('Plain', { priority: 'P2' });
    let jobFirst = '';
    const l = launcher(
      (job) => {
        jobFirst = finish(job, { mergeable: 'UNKNOWN' }).id;
      },
      (job) => {
        // The first ticket gave no answer and was passed over; GitHub decides meanwhile.
        expect(eventsOf(jobFirst, 'runner.stopped').map((e) => e.payload['code'])).toEqual([
          'merge-no-answer',
        ]);
        editPr(getJob(store.db, jobFirst), { mergeable: 'MERGEABLE' });
        finish(job);
      },
    );

    // A poll longer than the wait between two tries: one sleep per wait, not thousands.
    const s = await startSession(
      store,
      { mode: 'queue', repo: repo() },
      { launch: l.launch, ...quick, pollMs: MIN },
    );

    expect(l.calls).toHaveLength(2);
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [second, 'done'],
      [first, 'done'],
    ]);
    expect(lastSession()?.attempts).toEqual({ [String(first)]: 2, [String(second)]: 1 });
    expect(merges()).toHaveLength(2);
  });
});

it('a rule that refuses every merge: each ticket is tried twice, and the run ends on none', async () => {
  const first = ticket('Refused', { priority: 'P1' });
  const second = ticket('Refused too', { priority: 'P2' });
  shim.write({ fail: 'pr merge', failMessage: RULE });

  const s = await queue(launcher(done));

  expect(s.tickets.map((t) => [t.ticketId, t.outcome, t.code])).toEqual([
    [first, 'blocked', 'github-refused'],
    [second, 'blocked', 'github-refused'],
  ]);
  expect(merges()).toHaveLength(4);
  expect(s.spent).toEqual([
    { ticketId: first, attempts: 2 },
    { ticketId: second, attempts: 2 },
  ]);
  expect(s.reason).toBe('no ready ticket is left that can be started (2 passed over)');
});
