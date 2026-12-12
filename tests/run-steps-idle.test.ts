/**
 * The waits that hold the controller's loop (a limit wait, a running child) call the step
 * function on every poll (ticket 0350). With one ticket in flight that steps nothing: no GitHub
 * call, no job event, and no second ticket taken. Uses tests/run-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import type { ChildExit, ClaudeChild, LaunchInput } from '../src/integrations/claude-session.ts';
import { startSession, type StepTrace } from '../src/ops/run.ts';
import { listEvents } from '../src/storage/events.ts';
import { getJob } from '../src/storage/jobs.ts';
import {
  DEAD_PID,
  finish,
  jobsOf,
  lastSession,
  quick,
  shim,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const OK: ChildExit = { code: 0, signal: null, error: null };
const LIMITED: ChildExit = {
  code: 1,
  signal: null,
  error: null,
  stderrTail: 'starting\n5-hour limit reached ∙ resets Mon\n',
};

describe('controller: one ticket in flight', () => {
  it('steps nothing during a limit wait or while its child runs, and takes no second ticket (AC9, AC12)', async () => {
    const a = ticket('Limited, then runs', { priority: 'P1' });
    const b = ticket('Waits its turn', { priority: 'P2' });
    const POLLS = 3;
    let launches = 0;
    let end: (e: ChildExit) => void = () => undefined;
    // First a usage limit; then a session on the same job that runs for a few polls and leaves
    // it completed; then the second ticket's, which exits at once.
    const launch = (input: LaunchInput): ClaudeChild => {
      launches += 1;
      const jobId = /job-[0-9a-f]{8}/.exec(input.prompt)?.[0] ?? '';
      const child = { pid: DEAD_PID, startedAt: new Date().toISOString(), kill: () => undefined };
      if (launches === 1) return { ...child, done: Promise.resolve(LIMITED) };
      finish(getJob(store.db, jobId));
      if (launches > 2) return { ...child, done: Promise.resolve(OK) };
      return { ...child, done: new Promise<ChildExit>((r) => (end = r)) };
    };
    const steps: (StepTrace & { inFlight: number[]; taken: number })[] = [];
    const onStep = (s: StepTrace) => {
      const inFlight = lastSession()?.inFlight.map((e) => e.ticketId) ?? [];
      steps.push({ ...s, inFlight, taken: jobsOf(b).length });
    };
    // What the controller had done by each poll: GitHub calls, the job's events, steps, tickets taken.
    const snap = () => ({
      gh: shim.read().calls.length,
      events: listEvents(store.db, jobsOf(a)[0]?.id ?? '', 1000).length,
      steps: steps.length,
      taken: jobsOf(b).length,
    });
    const seen = { wait: [] as ReturnType<typeof snap>[], child: [] as ReturnType<typeof snap>[] };
    const sleep = () => {
      const s = lastSession();
      if (s?.wait != null) seen.wait.push(snap());
      else if (s?.children.length === 1 && launches === 2) {
        seen.child.push(snap());
        if (seen.child.length === POLLS) end(OK);
      }
      return Promise.resolve();
    };

    const s = await startSession(
      store,
      { mode: 'queue', repo: null },
      {
        launch,
        ...quick,
        sleep,
        onStep,
        limitWaits: { probeSeconds: (POLLS * quick.pollMs) / 1000 },
      },
    );

    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [a, 'done'],
      [b, 'done'],
    ]);
    expect(launches).toBe(3);
    // Every poll of the limit wait and of the child's run found what the first one did.
    expect(seen.wait).toHaveLength(POLLS);
    expect(seen.child).toHaveLength(POLLS);
    expect(new Set(seen.wait.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(new Set(seen.child.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(seen.child[0]?.taken).toBe(0);
    // The ticket's own steps came from the loop: placed before each session, then one merge call.
    const own = steps.filter((x) => x.ticketId === a);
    expect(own.map((x) => x.op)).toEqual([null, null, 'merge']);
    // Selection is skipped while the list has an entry: the second ticket had no job until then.
    expect(own.every((x) => x.taken === 0 && x.inFlight.length === 1 && x.inFlight[0] === a)).toBe(
      true,
    );
    expect(steps.filter((x) => x.ticketId === b).map((x) => x.op)).toEqual([null, 'merge']);
    expect(status(a)).toBe('done');
    expect(status(b)).toBe('done');
  });
});
