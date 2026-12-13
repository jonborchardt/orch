/**
 * The crash cases that need two live Claude children (ticket 0483, docs/parallel-children.md "A
 * crash with N children alive"): a controller killed while production's own loop runs two
 * children at a child limit of 2. The kill is an error thrown from a hook the controller calls
 * (its log), as in tests/crash-n.test.ts; what it leaves is the record and the leases. Uses
 * tests/n-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { RUNNER_SESSION, runnerStatus, stopSession } from '../src/ops/run.ts';
import { store } from './ci-fixture.ts';
import { held, resumeAt } from './n-fixture.ts';
import {
  DEAD_PID,
  dispatched,
  inCi,
  interrupted,
  job,
  jobsOf,
  killed,
  merges,
  passing,
  session,
} from './two-fixture.ts';

const CRASH = 'the controller was killed';

/**
 * A (in `ci`, no child), B, and C in flight; the controller dies at a CI read of A while the
 * children of B and C run. `pids` are what the two children report.
 */
async function killedWithTwoChildren(pids = [DEAD_PID, DEAD_PID]) {
  const a = inCi();
  const [b, c] = [dispatched('Second'), dispatched('Third')];
  interrupted([a, b, c]);
  const h = held();
  h.onLaunch = () => {
    h.pid = pids[h.calls.length] ?? DEAD_PID;
  };
  let armed = false;
  const run = resumeAt(2, h, {
    log: (line) => {
      if (armed && line.startsWith('  ci:')) throw new Error(CRASH);
    },
  });
  await h.launched(2);
  expect(h.live).toEqual([b.jobId, c.jobId]);
  armed = true;
  await expect(run.summary).rejects.toThrow(CRASH);
  return { a, b, c, record: killed() };
}

describe('a controller killed while its loop runs two children', () => {
  it('each child keeps its lease under orch-runner, the job without one is unheld, and resume continues all (AC10)', async () => {
    const { a, b, c, record } = await killedWithTwoChildren();

    expect(record.finished).toBeNull();
    expect(record.inFlight.map((e) => e.jobId)).toEqual([a.jobId, b.jobId, c.jobId]);
    expect(record.children.map((x) => x.jobId)).toEqual([b.jobId, c.jobId]);
    for (const e of [b, c]) expect(job(e.jobId).ownerSession).toBe(RUNNER_SESSION);
    expect(job(a.jobId)).toMatchObject({ ownerSession: null, ownerToken: null });
    expect(runnerStatus(store).controllers[0]).toMatchObject({ state: 'interrupted', pid: null });

    // The children are gone: resume continues every entry, each once.
    passing(a.sha);
    stopSession(store, 'next', 0);
    const next = held();
    next.release();
    const s = await resumeAt(2, next).summary;

    expect(new Set(next.calls)).toEqual(new Set([b.jobId, c.jobId]));
    expect(s.tickets.map((r) => [r.ticketId, r.outcome]).sort()).toEqual(
      [
        [a.ticketId, 'done'],
        [b.ticketId, 'blocked'],
        [c.ticketId, 'blocked'],
      ].sort(),
    );
    expect(merges()).toHaveLength(1);
    expect(session()).toMatchObject({ inFlight: [], children: [], attempts: record.attempts });
    for (const e of [a, b, c]) expect(jobsOf(e.ticketId).map((j) => j.id)).toEqual([e.jobId]);
  });

  it('a child that outlived the controller beside one that did not: resume and stop refuse and name the live one (AC10)', async () => {
    // B's child reports a PID that is alive (this process); C's is gone.
    const { b, c, record } = await killedWithTwoChildren([process.pid, DEAD_PID]);
    const started = record.children.find((x) => x.jobId === b.jobId)?.startedAt ?? '';
    const startTime = () => Date.parse(started);
    const live = `on job ${b.jobId} (PID ${String(process.pid)}, recorded start ${started})`;

    const next = held();
    const said = [
      await resumeAt(2, next, { startTime }).summary.then(
        () => 'resumed',
        (err: unknown) => String(err),
      ),
      (() => {
        try {
          return stopSession(store, 'now', 0, startTime).message;
        } catch (err) {
          return String(err);
        }
      })(),
    ];

    for (const text of said) {
      expect(text).toContain(live);
      expect(text).not.toContain(c.jobId);
    }
    expect(next.calls).toEqual([]);
    expect(session()).toMatchObject({ finished: null, children: record.children });
    expect(session().inFlight).toEqual(record.inFlight);
    expect(runnerStatus(store).controllers[0]?.inFlight).toMatchObject([
      { childPid: null, childAlive: false },
      { job: b.jobId, childPid: process.pid, childAlive: true },
      { job: c.jobId, childPid: DEAD_PID, childAlive: false },
    ]);
  });
});
