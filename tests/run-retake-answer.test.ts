/**
 * A person's answer after a ticket's newest result gives a budget-spent ticket one more attempt in
 * the session (ticket 0620, decision 2026-12-24-an-answer-reopens-a-spent-budget), and `orch
 * status` names a job the open session will not take for its spent budget. Seeds interrupted
 * session records and job rows; uses tests/run-fixture.ts.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ticketKey } from '../src/core/tickets.ts';
import { formatStatus } from '../src/cli/run.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { nextRetake, runnerStatus } from '../src/ops/run.ts';
import { type RunnerSession, type TicketResult, writeSession } from '../src/ops/runner-state.ts';
import { appendEvent } from '../src/storage/events.ts';
import { type Job, jobs } from '../src/storage/schema.ts';
import { clone, DEAD_PID, store, ticket } from './run-fixture.ts';

const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
const ENDED = 600;

/** An in-progress ticket's unowned job, at `row`'s stage and status (pr/pending by default). */
function jobFor(title: string, row: Partial<Job> = {}): { t: number; id: string } {
  const t = ticket(title);
  const id = dispatchJob(store, { ticket: t, session: 'seed', cwd: clone }).job.id;
  store.db
    .update(jobs)
    .set({
      stage: 'pr',
      status: 'pending',
      ownerSession: null,
      ownerToken: null,
      leaseExpiresAt: null,
      ...row,
    })
    .where(eq(jobs.id, id))
    .run();
  return { t, id };
}

const result = (t: number, id: string, o: Partial<TicketResult> = {}): TicketResult => ({
  ticketId: t,
  title: 'Seeded',
  repo: 'github.com/acme/alpha',
  jobId: id,
  outcome: 'needs-human',
  code: 'needs-human',
  reason: 'its base branch is not on origin',
  relands: 0,
  next: null,
  endedAt: at(ENDED),
  prState: null,
  ciHead: null,
  ...o,
});

/** An interrupted whole-queue session with `results`, each ticket at `attempts`. */
function session(results: TicketResult[], attempts = 3): RunnerSession {
  const s: RunnerSession = {
    pid: DEAD_PID,
    startedAt: at(3600),
    beatAt: at(60),
    mode: 'queue',
    repo: null,
    ticket: null,
    inFlight: [],
    children: [],
    results,
    attempts: Object.fromEntries(results.map((r) => [String(r.ticketId), attempts])),
    skipped: [],
    finished: null,
  };
  writeSession(store.paths, s);
  return s;
}

const answer = (id: string, secondsAgo: number, payload: Record<string, unknown> = { to: 'pr' }) =>
  appendEvent(store.db, id, 'job.resumed', payload, 'terminal', at(secondsAgo));

describe("a person's answer reopens a spent budget once (ticket 0620)", () => {
  it('takes a budget-spent ticket whose job a person resumed after its last stop', () => {
    const { t, id } = jobFor('Base branch missing');
    answer(id, ENDED - 60);
    const s = session([result(t, id)]);
    expect(nextRetake(store, s, undefined)).toEqual({
      ticketId: t,
      reason: 'a person moved its job on',
    });
    expect(runnerStatus(store).notTaken).toEqual([]);
  });

  it('an acceptance accept after the last stop is an answer too', () => {
    const { t, id } = jobFor('Accepted');
    appendEvent(store.db, id, 'acceptance.decided', { decision: 'accept' }, 'dashboard', at(10));
    expect(nextRetake(store, session([result(t, id)]), undefined)?.ticketId).toBe(t);
  });

  it('no extra attempt for an answer before the last stop, a reject, or a resume without `to`', () => {
    for (const write of [
      (id: string) => answer(id, ENDED + 60),
      (id: string) => answer(id, 10, { stage: 'pr' }),
      (id: string) =>
        appendEvent(
          store.db,
          id,
          'acceptance.decided',
          { decision: 'reject' },
          'dashboard',
          at(10),
        ),
    ]) {
      const { t, id } = jobFor('Not answered');
      write(id);
      expect(nextRetake(store, session([result(t, id)]), undefined)).toBeNull();
    }
  });

  it('an answer to an older stop gives nothing once a later result ended', () => {
    const { t, id } = jobFor('Stopped again');
    answer(id, ENDED - 60);
    const s = session([
      result(t, id, { endedAt: at(ENDED) }),
      result(t, id, { outcome: 'blocked', code: 'no-progress', endedAt: at(ENDED - 120) }),
    ]);
    expect(nextRetake(store, s, undefined)).toBeNull();
    // Named once, though the session holds two entries of its job.
    expect(runnerStatus(store).notTaken).toEqual([
      { ticketId: t, jobId: id, reason: 'attempt budget spent' },
    ]);
  });
});

describe('orch status names a job the session will not take (ticket 0620)', () => {
  it('lists the unfinished, unowned, budget-spent job, and none of the others', () => {
    const spent = jobFor('Spent');
    const answered = jobFor('Answered');
    answer(answered.id, ENDED - 60);
    const waiting = jobFor('Waits for a person', { stage: 'needs-human', status: 'blocked' });
    const finished = jobFor('Completed', { stage: 'completed', status: 'completed' });
    const cancelled = jobFor('Cancelled', { status: 'cancelled' });
    const held = jobFor('Held', {
      ownerSession: 'someone',
      ownerToken: 'theirs',
      leaseExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    session([spent, answered, waiting, finished, cancelled, held].map((j) => result(j.t, j.id)));

    const status = runnerStatus(store);
    expect(status.notTaken).toEqual([
      { ticketId: spent.t, jobId: spent.id, reason: 'attempt budget spent' },
    ]);
    const text = formatStatus(status);
    expect(text).toContain(
      `not taken   ticket ${ticketKey(spent.t)} (job ${spent.id}): attempt budget spent`,
    );
    expect(text.match(/not taken/g)).toHaveLength(1);
    // The JSON output is the status object itself.
    expect(JSON.parse(JSON.stringify(status))).toHaveProperty('notTaken');
  });
});
