/**
 * `orch stop`, `orch stop next`, and a lost lock on a run with two live Claude children (ticket
 * 0483, docs/parallel-children.md "Stop, resume, status, and a crash"): stop ends every child
 * through the controller's own handles and keeps every entry for `orch resume`; stop next admits
 * nothing and runs every ticket in flight to its outcome; a lost lock ends both children and
 * writes nothing. Uses tests/n-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { LostLockError } from '../src/core/errors.ts';
import { RUNNER_SESSION, stopSession } from '../src/ops/run.ts';
import { acquireRunnerLock, writeSession } from '../src/ops/runner-state.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { clone, store } from './ci-fixture.ts';
import { held, needing, resumeAt, sessions } from './n-fixture.ts';
import { eventsOf, job, jobsOf, session, slot } from './two-fixture.ts';

describe('controller: stopping a run with two live children', () => {
  it('orch stop kills and awaits both, keeps every entry, and orch resume continues each (AC4)', async () => {
    const entries = needing(3);
    const [b, c, d] = entries.map((e) => e.jobId);
    const { attempts } = session();
    const h = held();

    const run = resumeAt(2, h);
    await h.launched(2);
    expect(stopSession(store, 'now', 0).message).toContain('Stop requested');
    const s = await run.summary;

    expect(s).toMatchObject({ stopped: true });
    expect(h.killed).toEqual([b, c]);
    expect(h.live).toEqual([]);
    for (const id of [b, c]) {
      expect(sessions(id ?? '')).toMatchObject([{ outcome: 'stopped', maxChildren: 2 }]);
    }
    expect(sessions(d ?? '')).toEqual([]);
    for (const e of entries) {
      expect(job(e.jobId)).toMatchObject({ ownerSession: null, ownerToken: null });
      expect(eventsOf(e.jobId, 'runner.stopped')).toEqual([]);
    }
    expect(session()).toMatchObject({ finished: null, children: [], attempts });
    expect(session().inFlight.map((e) => e.jobId)).toEqual([b, c, d]);

    // `orch resume` continues every entry: the same two get the slots, the third after an exit.
    stopSession(store, 'next', 0);
    const again = held();
    const resumed = resumeAt(2, again);
    await again.launched(2);
    expect(again.calls).toEqual([b, c]);
    again.release();
    const r = await resumed.summary;

    expect(r.tickets.map((t) => t.code)).toEqual(['no-progress', 'no-progress', 'no-progress']);
    expect(new Set(again.calls)).toEqual(new Set([b, c, d]));
    expect(again.most).toBe(2);
    expect(session()).toMatchObject({ inFlight: [], children: [], attempts });
    for (const e of entries) expect(jobsOf(e.ticketId)).toHaveLength(1);
  });

  it('orch stop next admits nothing and runs every ticket in flight to its outcome (AC5)', async () => {
    const entries = needing(3);
    const ready = addTicket(store, { title: 'Ready, never taken', repo: clone }).id;
    const h = held();

    const run = resumeAt(2, h);
    await h.launched(2);
    expect(stopSession(store, 'next', 0).message).toContain('then exits');
    h.release();
    const s = await run.summary;

    expect(s.reason).toBe('stopped after the current ticket (orch stop next)');
    expect(s.stopped).toBe(false);
    expect(h.killed).toEqual([]);
    expect(h.most).toBe(2);
    expect(h.twice).toBe(0);
    expect(s.tickets.map((t) => [t.ticketId, t.code])).toEqual(
      entries.map((e) => [e.ticketId, 'no-progress']),
    );
    expect(session().finished).not.toBeNull();
    expect(session()).toMatchObject({ inFlight: [], children: [] });
    expect(showTicket(store, ready).ticket.status).toBe('open');
    expect(jobsOf(ready)).toEqual([]);
  });

  it('a lost lock kills both, awaits both, and writes nothing more (AC7)', async () => {
    const [b, c] = needing(2).map((e) => e.jobId);
    const h = held();

    const run = resumeAt(2, h);
    await h.launched(2);
    // A starter on wake: it finds the live controller stale and takes the next generation.
    const hoursAgo = new Date(Date.now() - 3 * 3600_000).toISOString();
    writeSession(store.paths, { ...session(), beatAt: hoursAgo }, slot());
    acquireRunnerLock(store.paths, slot());
    const record = session();

    await expect(run.summary).rejects.toBeInstanceOf(LostLockError);

    expect([...h.killed].sort()).toEqual([b, c].sort());
    expect(h.live).toEqual([]);
    // Nothing was recorded: the jobs keep their leases, and the record its children.
    expect(session()).toEqual(record);
    expect(record.children.map((x) => x.jobId)).toEqual([b, c]);
    for (const id of [b, c]) {
      expect(sessions(id ?? '')).toEqual([]);
      expect(job(id ?? '').ownerSession).toBe(RUNNER_SESSION);
    }
  });
});
