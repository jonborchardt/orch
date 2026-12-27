/**
 * Ticket 0726: a controller says which base new jobs get before it creates the first one, and
 * `orch status` shows it for a controller of one repository; the dashboard's read never asks
 * origin. The fixture's clone is this file's own, left on a side branch.
 */
import { describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { runnerScope } from '../src/ops/repo.ts';
import { runnerStatus, startSession, statusBase } from '../src/ops/run.ts';
import { type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { gitIn } from './helpers.ts';
import { clone, DEAD_PID, idle, jobsOf, launcher, quick, store, ticket } from './run-fixture.ts';

const BASE = "main, origin's default branch (side is checked out)";

/** The record a killed controller of `repo`'s queue (null: the whole queue) leaves. */
function interrupted(repo: string | null): void {
  const ts = new Date().toISOString();
  const s: RunnerSession = {
    pid: DEAD_PID,
    startedAt: ts,
    beatAt: ts,
    mode: 'queue',
    repo,
    ...(repo === null ? {} : { scope: runnerScope(repo).name }),
    ticket: null,
    inFlight: [],
    children: [],
    results: [],
    attempts: {},
    skipped: [],
    finished: null,
  };
  writeSession(store.paths, s, repo === null ? undefined : runnerScope(repo).key);
}

describe('the base new jobs get, with the checkout on a side branch', () => {
  it('orch do logs it once, before the job is dispatched, and the job takes it (AC8)', async () => {
    if (gitIn(clone, 'rev-parse', '--abbrev-ref', 'HEAD') !== 'side') {
      gitIn(clone, 'checkout', '-q', '-b', 'side');
    }
    const id = ticket('Work from a side branch');
    const lines: string[] = [];
    await startSession(
      store,
      { mode: 'ticket', ticket: id },
      { launch: launcher(idle).launch, log: (l) => lines.push(l), ...quick },
    );
    const said = lines.filter((l) => l.includes('base:'));
    expect(said).toEqual([`  base: new jobs get ${BASE}`]);
    const dispatched = lines.findIndex((l) => l.endsWith(': dispatched'));
    expect(dispatched).toBeGreaterThan(lines.indexOf(said[0] ?? ''));
    expect(jobsOf(id)[0]?.baseBranch).toBe('main');
  });

  it('orch status prints it for a repository controller; never for the whole queue or without a reader (AC9)', () => {
    if (gitIn(clone, 'rev-parse', '--abbrev-ref', 'HEAD') !== 'side') {
      gitIn(clone, 'checkout', '-q', '-b', 'side');
    }
    interrupted(clone);
    const status = runnerStatus(store, { base: statusBase });
    expect(status.controllers[0]?.base).toEqual({
      branch: 'main',
      source: 'origin',
      checkedOut: 'side',
    });
    expect(formatStatus(status).split('\n')).toContain(`base        new jobs get ${BASE}`);
    // What GET /api/runner computes: no reader, no question to origin.
    const dashboard = runnerStatus(store);
    expect(dashboard.controllers[0]?.base).toBeNull();
    expect(formatStatus(dashboard)).not.toContain('base  ');
  });

  it('a whole-queue controller has no base', () => {
    interrupted(null);
    expect(runnerStatus(store, { base: statusBase }).controllers[0]?.base).toBeNull();
  });
});
