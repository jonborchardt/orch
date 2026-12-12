/**
 * Crash consistency of a controller session with two tickets in flight (ticket 0352,
 * docs/ci-overlap.md "A crash with two jobs in flight"): A waits in `ci` with a PR, B has the
 * child slot. Each test kills the controller at one point, then runs `orch resume`. The kill is
 * an error thrown from a hook the controller calls there (its sleep, its log); a thrown error
 * unwinds a per-read claim, which a dead process would not, so that test claims the job again as
 * the dead controller before it resumes (as tests/crash-merge.test.ts does). Tests (d) and (e)
 * let the controller admit the second ticket itself (`maxJobsInFlight` at 2, ticket 0289).
 * Uses tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { leaseExpired } from '../src/core/ownership.ts';
import { now } from '../src/core/workflow.ts';
import { RUNNER_SESSION, type RunOptions, startSession, stopSession } from '../src/ops/run.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { claimJob } from '../src/storage/jobs.ts';
import { clone, store } from './ci-fixture.ts';
import {
  children,
  dispatched,
  eventsOf,
  inCi,
  interrupted,
  job,
  jobsOf,
  killed,
  leases,
  merges,
  overlap,
  passing,
  QUICK,
  resume,
  session,
} from './two-fixture.ts';

const CRASH = 'the controller was killed';
const crash = (): never => {
  throw new Error(CRASH);
};
const heldByController = (jobId: string) => {
  const j = job(jobId);
  return j.ownerSession === RUNNER_SESSION && !leaseExpired(j, now());
};

interface Two {
  a: ReturnType<typeof inCi>;
  b: ReturnType<typeof dispatched>;
}
function two(): Two {
  const a = inCi();
  const b = dispatched();
  interrupted([a, b]);
  return { a, b };
}

/** The first run: it ends at the kill, leaving a record whose controller is gone. */
async function killedRun(opts: RunOptions, c = children(() => ({ hang: true }))) {
  await expect(resume(c, opts)).rejects.toThrow(CRASH);
  return killed();
}

/**
 * `orch resume` after the kill, to the end of both tickets: A's CI passes and it is merged; B's
 * sessions exit without moving its job. `orch stop next` keeps the run from taking anything else.
 */
async function resumed({ a, b }: Two) {
  passing(a.sha);
  stopSession(store, 'next', 0);
  const c = children();
  const s = await resume(c);
  expect(c.overlaps).toBe(0);
  // Nothing merged twice, no second job for a ticket, and no entry lost.
  expect(merges().length).toBeLessThanOrEqual(1);
  expect(eventsOf(a.jobId, 'pr.merged')).toHaveLength(1);
  expect(eventsOf(b.jobId, 'pr.merged')).toHaveLength(0);
  expect(jobsOf(a.ticketId).map((j) => j.id)).toEqual([a.jobId]);
  expect(jobsOf(b.ticketId).map((j) => j.id)).toEqual([b.jobId]);
  const record = session();
  for (const t of [a.ticketId, b.ticketId]) {
    const accounted =
      record.inFlight.some((e) => e.ticketId === t) || record.results.some((r) => r.ticketId === t);
    expect(accounted).toBe(true);
  }
  expect(record.results.find((r) => r.ticketId === a.ticketId)).toMatchObject({ outcome: 'done' });
  expect(showTicket(store, a.ticketId).ticket.status).toBe('done');
  return s;
}

describe('a controller with two tickets in flight, killed and resumed', () => {
  it('(a) killed while the child runs: its job stays held, the other is unheld (AC8a)', async () => {
    const t = two();
    const { a, b } = t;
    const before = eventsOf(a.jobId, 'ci.observed').length;
    const c = children(() => ({ hang: true }));
    // The first pause of the wait for B's child: A was read once in this run before it.
    const record = await killedRun(
      { sleep: () => (c.live === 1 ? crash() : Promise.resolve()) },
      c,
    );

    expect(eventsOf(a.jobId, 'ci.observed')).toHaveLength(before + 1);
    expect(record.inFlight.map((e) => e.ticketId)).toEqual([a.ticketId, b.ticketId]);
    expect(record.children).toMatchObject([{ jobId: b.jobId }]);
    expect(heldByController(b.jobId)).toBe(true);
    expect(job(a.jobId)).toMatchObject({ stage: 'ci', ownerSession: null, ownerToken: null });
    expect(leases(a.jobId).at(-1)).toBe('job.released');

    const s = await resumed(t);
    expect(s.tickets.find((r) => r.ticketId === b.ticketId)).toMatchObject({
      outcome: 'blocked',
      code: 'no-progress',
    });
    expect(merges()).toHaveLength(1);
  });

  it('(b) killed during a CI read of the other job: resume takes its claim under the same name (AC8b)', async () => {
    const t = two();
    const { a, b } = t;
    // The read's own log line, written while the claim for that read is held.
    let held = false;
    const record = await killedRun({
      log: (l) => {
        if (!l.startsWith('  ci: ')) return;
        held = heldByController(a.jobId);
        crash();
      },
    });
    expect(held).toBe(true);
    expect(record.inFlight.map((e) => e.ticketId)).toEqual([a.ticketId, b.ticketId]);
    expect(record.children).toEqual([]);
    // What the dead controller left: its claim for the read, never released.
    claimJob(store, a.jobId, { session: RUNNER_SESSION });
    expect(heldByController(a.jobId)).toBe(true);

    const s = await resumed(t);
    expect(s.tickets.map((r) => r.code)).not.toContain('ownership');
    expect(merges()).toHaveLength(1);
    expect(job(a.jobId).ownerSession).toBeNull();
  });

  it('(c) killed after the merge and before the session write: the ticket is done, nothing merges again (AC8c)', async () => {
    const t = two();
    const { a, b } = t;
    passing(a.sha);
    // `mergeJob` has returned merged; the result is not on the session record yet.
    const record = await killedRun({
      log: (l) => (l.startsWith('  merge: merged') ? crash() : undefined),
    });
    expect(merges()).toHaveLength(1);
    expect(showTicket(store, a.ticketId).ticket.status).toBe('done');
    expect(record.inFlight.map((e) => e.ticketId)).toEqual([a.ticketId, b.ticketId]);
    expect(record.results).toEqual([]);
    expect(job(a.jobId)).toMatchObject({ prState: 'merged', ownerSession: null });

    const s = await resumed(t);
    expect(merges()).toHaveLength(1);
    expect(s.tickets.find((r) => r.ticketId === a.ticketId)).toMatchObject({ outcome: 'done' });
  });

  /**
   * A queue run at 2 with A in ci and B ready, killed at B's line `crashAt` names; then resumed to
   * the end of both, with stop next: no entry lost and one job per ticket.
   */
  async function admittedAndKilled(crashAt: (line: string, keyB: string) => boolean) {
    const a = inCi();
    const b = addTicket(store, { title: 'Admitted, then killed', repo: clone }).id;
    const keyB = showTicket(store, b).ticket.key;
    overlap(2);
    const c = children(() => ({ hang: true }));
    const log = (l: string) => (crashAt(l, keyB) ? crash() : undefined);
    await expect(
      startSession(store, { mode: 'queue', repo: clone }, { launch: c.launch, ...QUICK, log }),
    ).rejects.toThrow(CRASH);
    expect(c.calls).toEqual([]);
    const record = killed();
    expect(record.inFlight.map((e) => e.ticketId)).toEqual([a.ticketId, b]);
    // A's visit-long lease went back at admission: it is unheld.
    expect(job(a.jobId)).toMatchObject({ stage: 'ci', ownerSession: null });

    passing(a.sha);
    stopSession(store, 'next', 0);
    const again = children();
    const s = await resume(again);
    expect(again.overlaps).toBe(0);
    expect(jobsOf(a.ticketId).map((j) => j.id)).toEqual([a.jobId]);
    expect(jobsOf(b)).toHaveLength(1);
    expect(new Set(again.calls)).toEqual(new Set([jobsOf(b)[0]?.id]));
    expect(s.tickets.find((r) => r.ticketId === a.ticketId)).toMatchObject({ outcome: 'done' });
    expect(s.tickets.find((r) => r.ticketId === b)).toMatchObject({ code: 'no-progress' });
    expect(merges()).toHaveLength(1);
    return record;
  }

  it('(d) killed right after admission, before dispatch: resume dispatches it once (AC10)', async () => {
    const record = await admittedAndKilled((l, keyB) => l.startsWith(`ticket ${keyB} [`));
    expect(record.inFlight[1]?.jobId).toBeNull();
  });

  it('(e) killed right after the second job was dispatched: resume finds that job (AC10)', async () => {
    const record = await admittedAndKilled((l) => l.endsWith(': dispatched'));
    // The job id was not saved yet; the ticket's unfinished job is found, never a second one.
    expect(record.inFlight[1]?.jobId).toBeNull();
  });
});
