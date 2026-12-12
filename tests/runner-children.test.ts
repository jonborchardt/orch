/**
 * Ticket 0481: the session record holds a list of Claude children (`children`). Records written
 * with the one `child` field still read; with two children on a record a test writes (nothing
 * starts a second one), the orphan check, `controllerTakesCi`, and `orch status` answer per
 * child. Uses tests/two-fixture.ts.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runnerPaths } from '../src/core/paths.ts';
import { runnerStatus, stopSession } from '../src/ops/run.ts';
import { acquireRunnerLock, controllerTakesCi, readSession } from '../src/ops/runner-state.ts';
import { store } from './ci-fixture.ts';
import {
  children,
  DEAD_PID,
  dispatched,
  interrupted,
  resume,
  session,
  slot,
} from './two-fixture.ts';

/** A record as an earlier build wrote it: `over` replaces fields of a current one, raw. */
function writeRaw(over: Record<string, unknown>): void {
  const file = runnerPaths(store.paths, slot()).state;
  mkdirSync(dirname(file), { recursive: true });
  const record = { ...interrupted([]), children: undefined, ...over };
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
}

describe('a record written before `children` (AC2)', () => {
  const startedAt = '2026-12-12T10:00:00.000Z';
  const child = { pid: DEAD_PID, startedAt, jobId: 'job-0000000a' };

  it('reads `child: null` as no children and `child: c` as that one child', () => {
    writeRaw({ child: null });
    expect(session().children).toEqual([]);
    expect(session()).not.toHaveProperty('child');
    writeRaw({ child });
    expect(session().children).toEqual([child]);
    expect(session()).not.toHaveProperty('child');
  });

  it('reads the older scalar record, whose child names no job, with the scalar job', () => {
    writeRaw({
      inFlight: undefined,
      ticketId: 7,
      pick: 'ready',
      jobId: 'job-0000000a',
      child: { pid: DEAD_PID, startedAt },
    });
    expect(session().children).toEqual([child]);
    expect(session().inFlight).toEqual([{ ticketId: 7, pick: 'ready', jobId: 'job-0000000a' }]);
  });
});

describe('a record with two children', () => {
  const startedAt = new Date().toISOString();
  const at = Date.parse(startedAt);
  // Two PIDs that are alive: this process and its parent.
  const two = (a: { jobId: string }, b: { jobId: string }) => [
    { pid: process.pid, startedAt, jobId: a.jobId },
    { pid: process.ppid, startedAt, jobId: b.jobId },
  ];
  const [mine, parent] = [String(process.pid), String(process.ppid)];
  const inspect = (list: string) =>
    process.platform === 'win32'
      ? `Get-Process -Id ${list} | Select-Object Id,StartTime,Path`
      : `ps -o pid,lstart,command -p ${list}`;

  it('stop and resume refuse while any may be alive, naming each job, PID, and start (AC4)', async () => {
    const a = dispatched('First');
    const b = dispatched('Second');
    interrupted([a, b], { children: two(a, b) });
    // The first PID started when its child was launched; the second's start cannot be read.
    const mixed = (pid: number) => (pid === process.pid ? at : null);
    const refusal =
      `The Claude process the interrupted controller started on job ${a.jobId} ` +
      `(PID ${mine}, recorded start ${startedAt}) ` +
      'is still running: the process at that PID started then (identity confirmed). ' +
      `The Claude process the interrupted controller started on job ${b.jobId} ` +
      `(PID ${parent}, recorded start ${startedAt}) ` +
      'may still be running: the start time of the process at that PID could not be read ' +
      '(identity unknown). ' +
      `orch does not signal a PID it only read from a file. Inspect them with: ${inspect(`${mine},${parent}`)}. ` +
      'If they are those Claude processes, wait for them to exit or end them yourself, ';
    expect(() => stopSession(store, 'now', 0, mixed)).toThrow(
      `${refusal}then run orch stop again. Only if it is another program, run orch resume --force.`,
    );
    const launches = children();
    await expect(resume(launches, { startTime: mixed })).rejects.toThrow(
      `${refusal}then run orch resume again.`,
    );
    expect(launches.calls).toHaveLength(0);
    expect(session().finished).toBeNull();
    expect(session().children).toHaveLength(2);

    // One child left, the other's PID reused: the refusal is the one-child text, unchanged.
    const one = (pid: number) => (pid === process.pid ? at - 3_600_000 : at);
    expect(() => stopSession(store, 'now', 0, one)).toThrow(
      `The Claude process the interrupted controller started on job ${b.jobId} ` +
        `(PID ${parent}, recorded start ${startedAt}) ` +
        'is still running: the process at that PID started then (identity confirmed). ' +
        `orch does not signal a PID it only read from a file. Inspect it with: ${inspect(parent)}. ` +
        'If it is that Claude process, wait for it to exit or end it yourself, then run orch stop ' +
        'again. Only if it is another program, run orch resume --force.',
    );

    // Both PIDs belong to other programs now: the session is discarded.
    expect(stopSession(store, 'now', 0, () => at - 3_600_000).message).toMatch(/discarded/);
    expect(session().children).toEqual([]);
  });

  it('controllerTakesCi is true for each child’s job, and orch status puts each child on its own entry (AC5)', () => {
    const a = dispatched('First');
    const b = dispatched('Second');
    interrupted([a, b], {
      pid: process.pid,
      children: [
        { pid: process.pid, startedAt, jobId: a.jobId },
        { pid: DEAD_PID, startedAt, jobId: b.jobId },
      ],
    });
    expect(controllerTakesCi(store.paths, { id: a.jobId })).toBe(false); // no live holder yet
    const release = acquireRunnerLock(store.paths, slot());
    try {
      expect(controllerTakesCi(store.paths, { id: a.jobId })).toBe(true);
      expect(controllerTakesCi(store.paths, { id: b.jobId })).toBe(true);
      expect(controllerTakesCi(store.paths, { id: 'job-0000000b' })).toBe(false);
    } finally {
      release();
    }
    expect(runnerStatus(store).controllers[0]?.inFlight).toMatchObject([
      { job: a.jobId, childPid: process.pid, childAlive: true },
      { job: b.jobId, childPid: DEAD_PID, childAlive: false },
    ]);
    expect(readSession(store.paths, slot())?.children).toHaveLength(2);
  });
});
