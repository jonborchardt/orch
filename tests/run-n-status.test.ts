/**
 * `orch status` and `GET /api/runner` on a session with several Claude children (ticket 0483,
 * docs/parallel-children.md "Stop, resume, status, and a crash"): each entry shows its own child,
 * `current` is the first entry in admission order with one, and the `next` sentence names every
 * entry, those with a child first. With one entry or one child nothing changes: status.test.ts
 * and run-two-record.test.ts hold that. Uses tests/n-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { runnerStatus, stopSession } from '../src/ops/run.ts';
import { showTicket } from '../src/ops/tickets.ts';
import { store } from './ci-fixture.ts';
import { held, resumeAt } from './n-fixture.ts';
import { DEAD_PID, dispatched, inCi, interrupted, passing } from './two-fixture.ts';

const key = (e: { ticketId: number }) => showTicket(store, e.ticketId).ticket.key;
const controller = () => {
  const [c, ...others] = runnerStatus(store).controllers;
  expect(others).toEqual([]);
  if (c === undefined) throw new Error('no controller');
  return c;
};

describe('orch status with several children', () => {
  it('a live controller with two children: each entry its own child, and a sentence that names every entry (AC9)', async () => {
    const a = inCi();
    const [b, c, d] = [dispatched('Second'), dispatched('Third'), dispatched('Fourth')];
    interrupted([a, b, c, d]);
    const h = held();
    // Two PIDs that are alive, so each child reads as running.
    const pids = [process.pid, process.ppid];
    h.onLaunch = () => {
      h.pid = pids[h.calls.length] ?? DEAD_PID;
    };

    const run = resumeAt(2, h);
    await h.launched(2);
    const status = controller();
    // Then every ticket in flight runs to its outcome, and the run ends.
    passing(a.sha);
    stopSession(store, 'next', 0);
    h.release();
    await run.summary;

    expect(status).toMatchObject({ state: 'running', wait: null });
    expect(status.inFlight).toMatchObject([
      { ticket: key(a), job: a.jobId, waiting: 'ci', childPid: null, childAlive: false },
      { ticket: key(b), job: b.jobId, waiting: 'agent', childPid: pids[0], childAlive: true },
      { ticket: key(c), job: c.jobId, waiting: 'agent', childPid: pids[1], childAlive: true },
      { ticket: key(d), job: d.jobId, waiting: 'agent', childPid: null, childAlive: false },
    ]);
    // Not the first entry: the first with a child.
    expect(status.current).toMatchObject({ ticket: key(b), childPid: pids[0] });
    expect(status.next).toBe(
      `Run ticket ${key(b)} through the factory; run ticket ${key(c)} through the factory; ` +
        `read CI for ticket ${key(a)} and merge it when it passes; ` +
        `run ticket ${key(d)} through the factory once a Claude session of tickets ${key(b)} and ${key(c)} ends; ` +
        'then take the next ready ticket.',
    );
  });

  it('an interrupted record: every child that may still run is named, and without a child the slot rule says who is next (AC9)', () => {
    const a = inCi();
    const [b, c] = [dispatched('Second'), dispatched('Third')];
    const startedAt = new Date().toISOString();
    const child = (e: { jobId: string }, pid: number) => ({ pid, startedAt, jobId: e.jobId });

    interrupted([a, b, c], { children: [child(b, process.pid), child(c, process.ppid)] });
    const both = controller();
    expect(both.current).toMatchObject({ job: b.jobId, childPid: process.pid });
    expect(both.next).toBe(
      `The controller is gone but its Claude processes (PIDs ${String(process.pid)}, ${String(process.ppid)}) may still be running; ` +
        'orch resume checks whether each PID is still the same process, and continues once none is.',
    );

    // The first recorded child is gone and the second may run: that one is named.
    interrupted([a, b, c], { children: [child(b, DEAD_PID), child(c, process.ppid)] });
    expect(controller().next).toContain(`its Claude process (PID ${String(process.ppid)})`);

    // No child: the first entry that needs a session is the one the slot rule serves next.
    interrupted([a, b, c]);
    const none = controller();
    expect(none.current).toMatchObject({ job: b.jobId, childPid: null });
    expect(none.next).toBe(
      'The controller is gone. orch resume continues the session; orch stop discards it.',
    );
  });
});
