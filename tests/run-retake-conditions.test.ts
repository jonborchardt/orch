/**
 * The queue takes a passed-over ticket again in the same session once its condition changed
 * (ticket 0263, `retake` in src/core/retake.ts): a lease released, the merge opt-in enabled, a
 * no-progress ticket once more, under a per-ticket attempt budget kept in `runner.json`. Uses
 * tests/run-fixture.ts.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ticketKey } from '../src/core/tickets.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { setMergeAuthorization } from '../src/ops/merge.ts';
import { resumeSession, startSession } from '../src/ops/run.ts';
import { formatSummary } from '../src/ops/run-report.ts';
import { readSession, type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { jobs } from '../src/storage/schema.ts';
import {
  clone,
  DEAD_PID,
  done,
  finish,
  idle,
  jobsOf,
  lastSession,
  launcher,
  merges,
  queue,
  quick,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const inAnHour = () => new Date(Date.now() + 3600_000).toISOString();

/** An interrupted queue session whose first ticket ended `claimed` on a job another session holds. */
function claimedEarlier(a: number): string {
  const theirs = dispatchJob(store, { ticket: a, session: 'someone-else', cwd: clone }).job.id;
  store.db
    .update(jobs)
    .set({ ownerSession: 'someone-else', ownerToken: 'theirs', leaseExpiresAt: inAnHour() })
    .where(eq(jobs.id, theirs))
    .run();
  const ts = new Date().toISOString();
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
        ticketId: a,
        title: 'Raced',
        repo: 'github.com/acme/alpha',
        jobId: theirs,
        outcome: 'claimed',
        code: 'claimed',
        reason: `job ${theirs} was created for it meanwhile`,
        relands: 0,
        next: null,
        endedAt: ts,
        prState: null,
        ciHead: null,
      },
    ],
    attempts: { [String(a)]: 1 },
    skipped: [],
    finished: null,
  };
  writeSession(store.paths, session);
  return theirs;
}

describe('the queue reconsiders a passed-over ticket', () => {
  it('takes a claimed ticket again once the other session released its lease (AC2, AC4)', async () => {
    const a = ticket('Raced', { priority: 'P1' });
    const b = ticket('Plain', { priority: 'P2' });
    const theirs = claimedEarlier(a);
    const l = launcher((job) => {
      // The other session lets go while the controller runs the next ticket.
      store.db
        .update(jobs)
        .set({ ownerSession: null, ownerToken: null, leaseExpiresAt: null })
        .where(eq(jobs.id, theirs))
        .run();
      finish(job);
    }, done);

    const s = await resumeSession(store, {}, { launch: l.launch, ...quick });

    expect(l.calls.map((c) => c.jobId)).toEqual([jobsOf(b)[0]?.id, theirs]);
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [b, 'done'],
      [a, 'done'],
    ]);
    expect(status(a)).toBe('done');
    // The count written before `orch resume` went on from where it was.
    expect(readSession(store.paths)?.attempts).toEqual({ [String(a)]: 2, [String(b)]: 1 });
  });

  it('leaves it passed over while the lease is live', async () => {
    const a = ticket('Raced', { priority: 'P1' });
    const b = ticket('Plain', { priority: 'P2' });
    claimedEarlier(a);
    const l = launcher(done);

    const s = await resumeSession(store, {}, { launch: l.launch, ...quick });

    expect(l.calls.map((c) => c.jobId)).toEqual([jobsOf(b)[0]?.id]);
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [a, 'claimed'],
      [b, 'done'],
    ]);
  });

  it('takes a skipped ticket, and a not-authorized merge, again once merging is enabled (AC3)', async () => {
    const a = ticket('Merge refused', { priority: 'P1' });
    const b = ticket('Skipped', { priority: 'P2' });
    const lines: string[] = [];
    // The session completes A's job, and the opt-in is turned off before the merge.
    const l = launcher((job) => {
      finish(job);
      setMergeAuthorization(store, clone, false);
    }, done);
    const log = (line: string) => {
      lines.push(line);
      // A person enables merging once B was skipped.
      if (line.startsWith(`ticket ${ticketKey(b)} [`)) setMergeAuthorization(store, clone, true);
    };

    const s = await startSession(
      store,
      { mode: 'queue', repo: null },
      { launch: l.launch, ...quick, log },
    );

    expect(lines.some((x) => x.includes('not-authorized'))).toBe(true);
    expect(lines).toContain(
      `ticket ${ticketKey(a)} taken again: merging is now enabled for its repository`,
    );
    expect(lines).toContain(
      `ticket ${ticketKey(b)} taken again: merging is now enabled for its repository`,
    );
    // A's completed job reached mergeJob again without a second Claude session.
    expect(l.calls.map((c) => c.jobId)).toEqual([jobsOf(a)[0]?.id, jobsOf(b)[0]?.id]);
    expect(merges()).toHaveLength(2);
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [a, 'done'],
      [b, 'done'],
    ]);
    expect(s.skipped).toEqual([]);
    expect(s.reason).toBe('no ready ticket is left');
  });

  it('ends after a bounded number of launches when every ticket keeps failing (AC4, AC5)', async () => {
    const a = ticket('Stuck', { priority: 'P1' });
    const b = ticket('Also stuck', { priority: 'P2' });
    const l = launcher(idle);

    const s = await queue(l);

    // Two launches per no-progress attempt, two attempts per ticket.
    expect(l.calls).toHaveLength(8);
    expect(s.tickets.map((t) => [t.ticketId, t.code])).toEqual([
      [a, 'no-progress'],
      [b, 'no-progress'],
    ]);
    expect(lastSession()?.attempts).toEqual({ [String(a)]: 2, [String(b)]: 2 });
    expect(s.spent).toEqual([
      { ticketId: a, attempts: 2 },
      { ticketId: b, attempts: 2 },
    ]);
    expect(formatSummary(s)).toContain(
      `Attempt bound reached (2)\n${ticketKey(a)} attempted 2 times this session`,
    );
    expect(s.reason).toBe('no ready ticket is left that can be started (2 passed over)');
  });
});
