/**
 * The `maxChildren` setting beside `maxJobsInFlight` (ticket 0485, docs/parallel-children.md "The
 * setting"): only the user's `factory.json` sets either, only a repository-scoped queue honours
 * them, a whole-queue start says it ignores them, `orch status` shows the limits in force, and a
 * run's child limit comes from the setting. Uses tests/run-fixture.ts and
 * tests/n-setting-fixture.ts.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { runnerScope } from '../src/ops/repo.ts';
import { runnerStatus, startSession, stopSession } from '../src/ops/run.ts';
import { type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { orch } from './helpers.ts';
import { holding, limits, QUICK, until } from './n-setting-fixture.ts';
import { beta, clone, DEAD_PID, jobsOf, launcher, store, ticket } from './run-fixture.ts';

/** The record a killed controller of `repo`'s queue (null: the whole queue) leaves, nothing in flight. */
function interrupted(repo: string | null): void {
  const ts = new Date().toISOString();
  const s: RunnerSession = {
    id: 'session-setting',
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
const controller = () => runnerStatus(store).controllers[0];
const inFlightLine = () =>
  formatStatus(runnerStatus(store))
    .split('\n')
    .filter((l) => l.startsWith('in flight'));

describe('maxChildren: where it is read and what honours it', () => {
  it('orch status shows both limits for a repository queue above L 2 or C 1, and the CI-overlap line at L 2 and C 1 (AC7)', () => {
    interrupted(clone);

    limits(store, clone, 3, 1);
    expect(controller()).toMatchObject({ maxJobsInFlight: 3, maxChildren: 1 });
    expect(inFlightLine()).toEqual(['in flight   0 of 3, children 0 of 1 (opt-in)']);

    limits(store, clone, 2, 2);
    expect(controller()).toMatchObject({ maxJobsInFlight: 2, maxChildren: 2 });
    expect(inFlightLine()).toEqual(['in flight   0 of 2, children 0 of 2 (opt-in)']);

    // maxJobsInFlight 2 alone: the line as it was.
    limits(store, clone, 2, 1);
    expect(controller()).toMatchObject({ maxJobsInFlight: 2, maxChildren: 1 });
    expect(inFlightLine()).toEqual(['in flight   0 of 2 (CI overlap, opt-in)']);

    limits(store, clone, 1, 1);
    expect(controller()).toMatchObject({ maxJobsInFlight: 1, maxChildren: 1 });
    expect(inFlightLine()).toEqual([]);
  });

  it('a whole-queue controller ignores both, says so once at start, and orch status shows the notice line (AC2)', async () => {
    limits(store, clone, 3, 2);
    const lines: string[] = [];
    await startSession(
      store,
      { mode: 'queue', repo: null },
      { launch: launcher().launch, ...QUICK, log: (l) => lines.push(l) },
    );
    const said = lines.filter((l) => l.includes('maxChildren'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/maxJobsInFlight is 3 for .*; maxChildren is 2 for /);
    expect(said[0]).toContain(
      'a whole-queue controller keeps one job in flight and one Claude child',
    );
    expect(said[0]).toContain('orch start --repo <path>');

    interrupted(null);
    expect(controller()).toMatchObject({ maxJobsInFlight: 1, maxChildren: 1 });
    expect(controller()?.maxJobsInFlightIgnored).toContain('orch start --repo <path>');
    expect(inFlightLine()).toEqual([
      'in flight   0 (whole queue: maxJobsInFlight applies to orch start --repo)',
    ]);
  });

  it('a repository’s own factory.json sets neither (AC1)', () => {
    const file = join(beta.clone, 'factory.json');
    const id = runnerScope(beta.clone).name;
    const policy = JSON.parse(readFileSync(file, 'utf8')) as object;
    writeFileSync(
      file,
      JSON.stringify({ ...policy, maxJobsInFlight: { [id]: 4 }, maxChildren: { [id]: 4 } }),
    );
    interrupted(beta.clone);

    expect(controller()).toMatchObject({
      maxJobsInFlight: 1,
      maxChildren: 1,
      maxJobsInFlightIgnored: null,
    });
    expect(inFlightLine()).toEqual([]);
  });

  it('orch factory config --json shows both (AC1)', () => {
    limits(store, clone, 3, 2);
    const id = runnerScope(clone).name;
    const r = orch(store.home, tmpdir(), ['--json', 'factory', 'config']);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({
      maxJobsInFlight: { [id]: 3 },
      maxChildren: { [id]: 2 },
    });
  });

  it('a maxChildren above the repository’s maxJobsInFlight is a bad config: the run halts before any ticket (AC1)', async () => {
    const t = ticket('Never started');
    limits(store, clone, 2, 3);
    const l = launcher();
    const s = await startSession(store, { mode: 'queue', repo: clone }, { ...QUICK, ...l });

    expect(s).toMatchObject({ interrupted: true });
    expect(s.reason).toContain('"maxChildren" for');
    expect(l.calls).toEqual([]);
    expect(jobsOf(t)).toEqual([]);
  });
});

describe('maxChildren: the run’s child limit is the setting', () => {
  it('at L 2 and C 1 a second ticket is not admitted beside a live child; at C 2 it is, and never a third child', async () => {
    const tickets = ['First', 'Second', 'Third'].map((x) => ticket(x));
    limits(store, clone, 2, 1);
    const one = holding();
    const first = startSession(
      store,
      { mode: 'queue', repo: clone },
      { launch: one.launch, ...QUICK },
    );
    await until(() => one.calls.length === 1, 'the first child');
    await delay(50);
    // CI overlap as it was: one child, and nothing admitted while it is alive.
    expect(one.calls).toHaveLength(1);
    expect(jobsOf(tickets[1] ?? 0)).toEqual([]);
    stopSession(store, 'now', 0);
    await first;
    stopSession(store, 'now', 0);

    limits(store, clone, 2, 2);
    const two = holding();
    const second = startSession(
      store,
      { mode: 'queue', repo: clone },
      { launch: two.launch, ...QUICK },
    );
    await until(() => two.calls.length === 2, 'two children');
    await delay(50);
    expect(two.live()).toBe(2);
    expect(jobsOf(tickets[2] ?? 0)).toEqual([]);
    stopSession(store, 'next', 0);
    two.release();
    await second;
    expect(two.most()).toBe(2);
  });
});
