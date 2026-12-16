/**
 * A run-ending result while another Claude child is alive (ticket 0483,
 * docs/parallel-children.md "Stop, resume, status, and a crash"): a resumable one launches
 * nothing more and ends the run only once the live child reached its own exit, so the hand-off
 * and the next `orch resume` meet no orphan; any other ends every child the way `orch stop` does
 * and records every other entry `blocked` with its code. Uses tests/n-fixture.ts.
 */
import { setTimeout as delay } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { stopSession } from '../src/ops/run.ts';
import { store } from './ci-fixture.ts';
import { held, needing, resumeAt, sessions, until } from './n-fixture.ts';
import { dispatched, eventsOf, job, session } from './two-fixture.ts';

/** Three entries at a limit of 2; `orch` is rebuilt while the first two children run. */
async function rebuiltBesideAChild() {
  const entries = needing(3);
  const [b, c, d] = entries.map((e) => e.jobId);
  let version = 'v1';
  const h = held();
  const run = resumeAt(2, h, { build: () => version });
  await h.launched(2);
  version = 'v2';
  // The freed slot goes to the third entry, whose launch meets the rebuilt orch.
  h.exit(c ?? '');
  await until(() => eventsOf(d ?? '', 'runner.stopped').length === 1, 'the rebuilt stop');
  await delay(50);
  return { entries, b: b ?? '', c: c ?? '', d: d ?? '', h, run };
}

describe('controller: a run-ending result beside a live child', () => {
  it('a rebuilt orch launches nothing more and waits for the live child before it hands off (AC7)', async () => {
    const { entries, b, d, h, run } = await rebuiltBesideAChild();

    // The run has not ended: the other child is alive, and was not killed.
    expect(run.ended).toBe(false);
    expect(h.live).toEqual([b]);
    expect(h.killed).toEqual([]);
    expect(h.calls).toHaveLength(2);
    expect(session().children.map((x) => x.jobId)).toEqual([b]);
    expect(eventsOf(d, 'runner.stopped')[0]?.payload).toMatchObject({ code: 'orch-rebuilt' });

    h.exit(b);
    const s = await run.summary;

    expect(s).toMatchObject({ interrupted: true, stopped: false });
    expect(s.handoff).toBeDefined();
    expect(h.killed).toEqual([]);
    expect(h.calls).toHaveLength(2);
    expect(sessions(b)).toMatchObject([{ outcome: 'exited' }]);
    expect(session()).toMatchObject({ finished: null, children: [] });
    expect(session().inFlight.map((e) => e.jobId)).toEqual(entries.map((e) => e.jobId));

    // The new build's `orch resume` meets no orphan and continues every entry.
    stopSession(store, 'next', 0);
    const next = held();
    next.release();
    const resumed = await resumeAt(2, next, { build: () => 'v2' }).summary;
    expect(new Set(next.calls)).toEqual(new Set(entries.map((e) => e.jobId)));
    expect(resumed.tickets.map((t) => t.code)).toEqual(entries.map(() => 'no-progress'));
  });

  it('orch stop while it waits ends the child, and the stopped run is not handed off', async () => {
    const { entries, b, h, run } = await rebuiltBesideAChild();
    expect(run.ended).toBe(false);

    stopSession(store, 'now', 0);
    const s = await run.summary;

    expect(s).toMatchObject({ stopped: true, interrupted: false });
    expect(s.handoff).toBeUndefined();
    expect(h.killed).toEqual([b]);
    expect(sessions(b)).toMatchObject([{ outcome: 'stopped' }]);
    expect(session()).toMatchObject({ finished: null, children: [] });
    expect(session().inFlight.map((e) => e.jobId)).toEqual(entries.map((e) => e.jobId));
  });

  it('a result that ends the run for good kills the live child, then blocks its entry with the code (AC7)', async () => {
    const earlier = dispatched('Failed before');
    const ts = new Date().toISOString();
    // The session's last result was a Claude that could not be started, on another ticket: a
    // second one in a row ends the run (`endsRun`).
    const [b, c] = needing(2, {
      results: [
        {
          ticketId: earlier.ticketId,
          title: 'Failed before',
          repo: job(earlier.jobId).repo,
          jobId: earlier.jobId,
          outcome: 'blocked',
          code: 'claude-failed',
          reason: 'claude: spawn claude ENOENT',
          relands: 0,
          next: null,
          endedAt: ts,
          prState: null,
          ciHead: null,
        },
      ],
    }).map((e) => e.jobId);
    const h = held();

    const run = resumeAt(2, h);
    await h.launched(2);
    h.exit(b ?? '', { code: null, signal: null, error: 'spawn claude ENOENT' });
    const s = await run.summary;

    expect(s.reason).toContain('claude: spawn claude ENOENT');
    expect(s.stopped).toBe(false);
    expect(h.killed).toEqual([c]);
    expect(h.live).toEqual([]);
    // The killed child's job: one `stopped` session, then the run's code, and released.
    expect(sessions(c ?? '')).toMatchObject([{ outcome: 'stopped' }]);
    const stops = eventsOf(c ?? '', 'runner.stopped');
    expect(stops).toHaveLength(1);
    expect(stops[0]?.payload).toMatchObject({ outcome: 'blocked', code: 'claude-failed' });
    expect(job(c ?? '')).toMatchObject({ ownerSession: null, ownerToken: null });
    const results = new Map(session().results.map((r) => [r.jobId, r]));
    expect(results.get(b ?? '')).toMatchObject({ outcome: 'blocked', code: 'claude-failed' });
    expect(results.get(c ?? '')).toMatchObject({ outcome: 'blocked', code: 'claude-failed' });
    expect(session().finished).not.toBeNull();
    expect(session()).toMatchObject({ inFlight: [], children: [] });
  });
});
