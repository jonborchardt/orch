/**
 * A controller that runs several Claude children at once, in the scenario harness (ticket 0483,
 * docs/parallel-children.md "Invariants and tests first"): `childrenPass` resumes a record of
 * three entries at child limits 2 and 3, and I10 to I15 hold after it, in sequences and in walks
 * that are offered it. No command passes a child limit: the pass uses the test-only
 * `RunOptions.childLimit`. The policy repository and the `gh` shim are tests/run-fixture.ts's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ClaudeChild, LaunchInput } from '../../src/integrations/claude-session.ts';
import { setMergeAuthorization } from '../../src/ops/merge.ts';
import { runnerScope } from '../../src/ops/repo.ts';
import { readSession, requestStop } from '../../src/ops/runner-state.ts';
import { type TempStore, tempStore } from '../helpers.ts';
import { clone, exiting, idle, jobsOf, launcher, store } from '../run-fixture.ts';
import { checkInvariants, type Limits } from './invariants.ts';
import { CHILDREN_OPS, scenario, usedOps } from './ops.ts';
import { checkSeed, LIMIT_STDERR, type World } from './walk.ts';

vi.mock('../../src/ops/merge.ts', async (original) =>
  (await import('./merge-watch.ts')).watchedMerge(
    await original<typeof import('../../src/ops/merge.ts')>(),
  ),
);

const limitsAt = (children: number): Limits => ({ inFlight: 3, children });
/** Seeds whose walks, offered `childrenPass`, resume a three-entry record with it. */
const SEEDS = [2, 7];
const SWEEP = Number(process.env['ORCH_SCENARIO_SWEEP'] ?? 0);

const stores: TempStore[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.cleanup();
});
const fresh = (limits: Limits) => (): World => {
  const store = tempStore();
  stores.push(store);
  setMergeAuthorization(store, clone, true);
  return { store, s: scenario(store, clone, limits) };
};
/** The fixture's own store, which its scripted children read. */
const here = (limits: Limits): World => ({ store, s: scenario(store, clone, limits) });
const record = (w: World) => readSession(w.store.paths, runnerScope(clone).key);
const broken = (w: World) =>
  [...checkInvariants(w.store, w.s.limits), ...w.s.watch.found].map((v) => v.invariant);

/** Three tickets in flight with a job each, in an interrupted session, as `nEntries` writes it. */
function three(w: World): { tickets: number[]; jobs: string[] } {
  const tickets = ['First', 'Second', 'Third'].map((t) => w.s.addTicket(`${t} in flight`));
  const jobs = tickets.map((t) => w.s.createJob(t));
  w.s.nEntries(tickets[0] ?? 0, tickets[1] ?? 0, tickets[2] ?? 0);
  return { tickets, jobs };
}
/** Counts the children alive at once behind a launcher. */
function counting(launch: (input: LaunchInput) => ClaudeChild) {
  const seen = { live: 0, most: 0 };
  return {
    seen,
    launch: (input: LaunchInput): ClaudeChild => {
      const child = launch(input);
      seen.most = Math.max(seen.most, (seen.live += 1));
      void child.done.then(() => (seen.live -= 1));
      return child;
    },
  };
}

describe.each([2, 3])('several children: a pass at a child limit of %i', (limit) => {
  const limits = limitsAt(limit);

  it('resumes three entries with that many children at once, and breaks no invariant', async () => {
    const w = here(limits);
    const { tickets, jobs } = three(w);
    w.s.stop('next');
    const l = launcher();
    const { seen, launch } = counting(l.launch);

    const s = await w.s.childrenPass(launch);

    expect(seen.most).toBe(limit);
    expect(s.tickets.map((r) => [r.ticketId, r.code]).sort()).toEqual(
      tickets.map((t) => [t, 'no-progress']).sort(),
    );
    expect(new Set(l.calls.map((c) => c.jobId))).toEqual(new Set(jobs));
    expect(record(w)).toMatchObject({ inFlight: [], children: [] });
    for (const t of tickets) expect(jobsOf(t)).toHaveLength(1);
    expect(broken(w)).toEqual([]);
    expect(CHILDREN_OPS.filter((op) => !usedOps.has(op))).toEqual([]);
  });

  it('launches nothing during an outage wait one child began (I15)', async () => {
    const w = here(limits);
    three(w);
    // The first child cannot reach the API; every other one exits without moving its job. A
    // stop request would end the wait, so `orch stop next` is asked for by a launch after it.
    const stopNext: typeof idle = () => {
      requestStop(store.paths, 'next', runnerScope(clone).key);
    };
    const l = exiting(launcher(idle, idle, idle, stopNext), {
      code: 1,
      signal: null,
      error: null,
      stderrTail: LIMIT_STDERR.unreachable,
    });
    const { seen, launch } = counting(l.launch);

    const s = await w.s.childrenPass(launch, { limitWaits: { backoffSeconds: [0.02] } });

    expect(seen.most).toBe(limit);
    expect(s.tickets.map((r) => r.code)).toEqual(['no-progress', 'no-progress', 'no-progress']);
    expect(broken(w)).toEqual([]);
  });

  it.each(SEEDS)('seed %i, offered childrenPass, breaks no invariant', async (seed) => {
    const walked = await checkSeed(seed, fresh(limits), { children: true });
    // Production accepted the pass after the three-entry record was written.
    const ops = walked.steps.map((x) => x.op);
    const wrote = ops.indexOf('nEntries');
    expect(wrote).toBeGreaterThanOrEqual(0);
    expect(ops.lastIndexOf('childrenPass')).toBeGreaterThan(wrote);
  });

  it.skipIf(SWEEP === 0).each(Array.from({ length: SWEEP }, (_, i) => i + 1))(
    'sweep seed %i, offered childrenPass, breaks no invariant',
    async (seed) => {
      await checkSeed(seed, fresh(limits), { children: true });
    },
  );
});
