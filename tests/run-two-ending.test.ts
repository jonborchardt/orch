/**
 * A run-ending result with two tickets in flight (ticket 0352): a resumable one keeps both
 * entries, and the rebuilt-controller hand-off resumes both; any other ends the session and
 * records the other entry `blocked` with the same code. Uses tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { handOff, type HandoffLaunch, resumeSession } from '../src/ops/run.ts';
import { requestStop } from '../src/ops/runner-state.ts';
import { showTicket } from '../src/ops/tickets.ts';
import { shim, store } from './ci-fixture.ts';
import {
  children,
  dispatched,
  eventsOf,
  inCi,
  interrupted,
  job,
  QUICK,
  resume,
  session,
  slot,
} from './two-fixture.ts';

const both = (a: { ticketId: number }, b: { ticketId: number }) => [a.ticketId, b.ticketId];
const inFlight = () => session().inFlight.map((e) => e.ticketId);
const reads = (jobId: string) => eventsOf(jobId, 'ci.observed').length;

describe('controller: a run-ending result with two tickets in flight', () => {
  it('a usage limit past its wait keeps both entries for orch resume (AC6a)', async () => {
    const a = inCi();
    const b = dispatched();
    interrupted([a, b]);
    const limited = children(() => ({
      done: Promise.resolve({
        code: 1,
        signal: null,
        error: null,
        stderrTail: '5-hour limit reached ∙ resets Mon\n',
      }),
    }));

    const s = await resume(limited, { limitWaits: { boundSeconds: 0 } });

    expect(s).toMatchObject({ stopped: false, interrupted: false });
    expect(s.tickets.find((r) => r.ticketId === b.ticketId)).toMatchObject({
      outcome: 'blocked',
      code: 'usage-limit',
      next: 'orch resume',
    });
    expect(session().finished).toBeNull();
    expect(inFlight()).toEqual(both(a, b));
    // The other entry has no result, and its job is as it was, held by nobody.
    expect(session().results.map((r) => r.ticketId)).toEqual([b.ticketId]);
    expect(job(a.jobId)).toMatchObject({ stage: 'ci', ownerSession: null });
    expect(eventsOf(a.jobId, 'runner.stopped')).toEqual([]);
  });

  it('a rebuilt orch keeps both entries, and the hand-off resumes both (AC6a)', async () => {
    const a = inCi();
    const b = dispatched();
    interrupted([a, b]);
    // The build reads `v1` when the run starts and at its first check, `v2` at B's launch.
    let builds = 0;
    const build = () => ((builds += 1) > 2 ? 'v2' : 'v1');
    const none = children();
    const before = reads(a.jobId);

    const s = await resume(none, { build });

    expect(s).toMatchObject({ interrupted: true });
    expect(s.handoff).toBeDefined();
    expect(none.calls).toEqual([]);
    expect(session().finished).toBeNull();
    expect(inFlight()).toEqual(both(a, b));
    expect(reads(a.jobId)).toBe(before + 1);

    // The new build's `orch resume`, in-process: it continues both, then `orch stop` ends it.
    const next = children(() => {
      requestStop(store.paths, 'now', slot());
      return { hang: true };
    });
    const launch: HandoffLaunch = async (_exe, args) => {
      const at = args.indexOf('--repo');
      const r = await resumeSession(store, at < 0 ? {} : { repo: args[at + 1] }, {
        launch: next.launch,
        ...QUICK,
      });
      return r.stopped ? 0 : 1;
    };
    if (s.handoff === undefined) throw new Error('no handoff');
    const code = await handOff(s.handoff, { log: () => undefined, launch });

    expect(code).toBe(0);
    expect(next.calls).toEqual([b.jobId]);
    expect(next.killed).toBe(1);
    expect(reads(a.jobId)).toBe(before + 2);
    expect(inFlight()).toEqual(both(a, b));
    expect(session().attempts).toEqual({ [String(a.ticketId)]: 1, [String(b.ticketId)]: 1 });
  });

  it('any other run-ending result ends the session and blocks the other entry with its code (AC6b)', async () => {
    const a = inCi();
    const b = dispatched();
    const earlier = dispatched('Failed before');
    const ts = new Date().toISOString();
    // A session whose last result was a Claude that could not be started, on another ticket: a
    // second one in a row ends the run (`endsRun`).
    interrupted([a, b], {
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
    });
    const failed = children(() => ({
      done: Promise.resolve({ code: null, signal: null, error: 'spawn claude ENOENT' }),
    }));
    const was = job(a.jobId);

    const s = await resume(failed);

    expect(s.reason).toContain('claude: spawn claude ENOENT');
    expect(s.stopped).toBe(false);
    expect(session().finished).not.toBeNull();
    expect(session().inFlight).toEqual([]);
    const results = new Map(session().results.map((r) => [r.ticketId, r]));
    expect(results.get(b.ticketId)).toMatchObject({ outcome: 'blocked', code: 'claude-failed' });
    expect(results.get(a.ticketId)).toMatchObject({
      outcome: 'blocked',
      code: 'claude-failed',
      jobId: a.jobId,
    });
    // The other job: a `runner.stopped` with that code, released, and otherwise as it was.
    const stops = eventsOf(a.jobId, 'runner.stopped');
    expect(stops).toHaveLength(1);
    expect(stops[0]?.payload).toMatchObject({ outcome: 'blocked', code: 'claude-failed' });
    expect(job(a.jobId)).toMatchObject({
      stage: was.stage,
      status: was.status,
      prUrl: was.prUrl,
      ownerSession: null,
      ownerToken: null,
    });
    // Its ticket stays in progress: stranded for the next `orch start`.
    expect(showTicket(store, a.ticketId).ticket.status).toBe('in-progress');
  });

  it('a result that ends the run is settled before the child slot is given: no child starts', async () => {
    const a = inCi();
    const b = dispatched();
    interrupted([a, b]);
    // A's first read fails with its backoff spent, in the pass that finds B needing a session.
    shim.write({ fail: 'pr view', failMessage: 'HTTP 502: Bad Gateway' });
    const none = children();
    let s;
    try {
      s = await resume(none, { githubBackoff: [] });
    } finally {
      shim.write({ fail: undefined, failMessage: undefined });
    }

    expect(none.calls).toEqual([]);
    expect(s.stopped).toBe(false);
    expect(session().finished).not.toBeNull();
    expect(session().inFlight).toEqual([]);
    const results = new Map(session().results.map((r) => [r.ticketId, r]));
    expect(results.get(a.ticketId)).toMatchObject({
      outcome: 'blocked',
      code: 'github-unreadable',
    });
    expect(results.get(b.ticketId)).toMatchObject({
      outcome: 'blocked',
      code: 'github-unreadable',
    });
    expect(eventsOf(b.jobId, 'runner.stopped').map((e) => e.payload)).toMatchObject([
      { outcome: 'blocked', code: 'github-unreadable' },
    ]);
    expect(job(b.jobId)).toMatchObject({ ownerSession: null, ownerToken: null });
  });
});
