/**
 * Saying when `maxJobsInFlight` is ignored (ticket 0356): a whole-queue controller logs it once at
 * start, a repository-scoped one does not, and `orch status` shows the effective setting. Uses
 * tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { runnerStatus, startSession, type StartInput } from '../src/ops/run.ts';
import { writeSession } from '../src/ops/runner-state.ts';
import { clone, store } from './ci-fixture.ts';
import { children, dispatched, inCi, interrupted, overlap, passing, QUICK } from './two-fixture.ts';

/** The log lines of a run that merges one passing ticket in ci. */
async function logOf(input: StartInput): Promise<string[]> {
  const a = inCi();
  passing(a.sha);
  overlap(2);
  const lines: string[] = [];
  await startSession(store, input, {
    launch: children().launch,
    ...QUICK,
    log: (l) => lines.push(l),
  });
  return lines.filter((l) => l.includes('maxJobsInFlight'));
}

describe('controller: maxJobsInFlight ignored outside orch start --repo', () => {
  it('a whole-queue run logs the notice once at start (AC2)', async () => {
    const lines = await logOf({ mode: 'queue', repo: null });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/whole-queue controller keeps one job in flight/);
    expect(lines[0]).toContain('orch start --repo <path>');
  });

  it('a repository-scoped run with the same setting does not (AC2)', async () => {
    expect(await logOf({ mode: 'queue', repo: clone })).toEqual([]);
  });
});

describe('orch status: the effective maxJobsInFlight (AC3, AC4)', () => {
  it('shows "n of 2" for the repository queue and the ignored form for the whole queue', () => {
    const b = dispatched();
    const repoQueue = interrupted([b]);
    // The same session as the whole queue's: no repository, no scope, the unscoped slot.
    writeSession(store.paths, { ...repoQueue, repo: null, scope: undefined }, undefined);
    overlap(2);

    const status = runnerStatus(store);
    const whole = status.controllers.find((c) => c.key === null);
    const scoped = status.controllers.find((c) => c.key !== null);
    expect(scoped).toMatchObject({ maxJobsInFlight: 2, maxJobsInFlightIgnored: null });
    expect(whole?.maxJobsInFlight).toBe(1);
    expect(whole?.maxJobsInFlightIgnored).toContain('orch start --repo');
    const text = formatStatus(status).split('\n');
    expect(text).toContain('in flight   1 of 2 (CI overlap, opt-in)');
    expect(text).toContain(
      'in flight   1 (whole queue: maxJobsInFlight applies to orch start --repo)',
    );

    // At 1 nothing is honoured or ignored: no line, as before the setting existed.
    overlap(1);
    const quiet = runnerStatus(store);
    for (const c of quiet.controllers) {
      expect(c).toMatchObject({ maxJobsInFlight: 1, maxJobsInFlightIgnored: null });
    }
    expect(formatStatus(quiet)).not.toContain('in flight');

    // orch do: its ticket's repository at 2 is ignored, in the one-ticket form.
    overlap(2);
    interrupted([b], { mode: 'ticket', ticket: b.ticketId });
    const [one] = runnerStatus(store).controllers.filter((c) => c.key !== null);
    expect(one).toMatchObject({ mode: 'ticket', maxJobsInFlight: 1 });
    expect(formatStatus(runnerStatus(store)).split('\n')).toContain(
      'in flight   1 (one ticket: maxJobsInFlight applies to orch start --repo)',
    );
  });
});
