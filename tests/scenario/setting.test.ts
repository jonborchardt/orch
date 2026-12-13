/**
 * Several tickets of one repository building at once, reached through the user's settings, in the
 * scenario harness (ticket 0485, docs/parallel-children.md "Go or no-go"): `settingPass` is a
 * queue pass at `maxJobsInFlight` 3 and `maxChildren` 3, which admits a ticket while children
 * run. I10 to I15 hold after it, every merge is verified, and no job comes near `base-moving`,
 * in a sequence and in walks that are offered it. Never `RunOptions.childLimit`. The policy
 * repository and the `gh` shim are tests/run-fixture.ts's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setMergeAuthorization } from '../../src/ops/merge.ts';
import { runnerScope } from '../../src/ops/repo.ts';
import { readSession } from '../../src/ops/runner-state.ts';
import { baseReopens, getJob } from '../../src/storage/jobs.ts';
import { type TempStore, tempStore } from '../helpers.ts';
import { holding } from '../n-setting-fixture.ts';
import { clone, eventsOf, finish, jobsOf, store } from '../run-fixture.ts';
import { checkInvariants, type Limits } from './invariants.ts';
import { scenario, SETTING_OPS, usedOps } from './ops.ts';
import { checkSeed, type World } from './walk.ts';

vi.mock('../../src/ops/merge.ts', async (original) =>
  (await import('./merge-watch.ts')).watchedMerge(
    await original<typeof import('../../src/ops/merge.ts')>(),
  ),
);

const LIMITS: Limits = { inFlight: 3, children: 3 };
/** Seeds whose walks, offered `settingPass`, make it. */
const SEEDS = [1, 4];
const SWEEP = Number(process.env['ORCH_SCENARIO_SWEEP'] ?? 0);

const stores: TempStore[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.cleanup();
});
const fresh = (): World => {
  const store = tempStore();
  stores.push(store);
  setMergeAuthorization(store, clone, true);
  return { store, s: scenario(store, clone, LIMITS) };
};
const broken = (w: World) =>
  [...checkInvariants(w.store, w.s.limits), ...w.s.watch.found].map((v) => v.invariant);

describe('several children by the setting: a queue pass at L 3 and C 3', () => {
  it('admits two tickets beside live children, merges all three verified in admission order, and breaks no invariant', async () => {
    // The fixture's own store, which `finish` writes.
    const w: World = { store, s: scenario(store, clone, LIMITS) };
    const tickets = ['First', 'Second', 'Third'].map((t) => w.s.addTicket(`${t} at once`));
    const h = holding();
    // Once the third child starts, every job is completed and every child exits.
    h.onLaunch = () => {
      if (h.calls.length < 3) return;
      for (const id of [...h.calls].reverse()) finish(getJob(store.db, id));
      // After this launch returned: the third child is alive beside the other two first.
      queueMicrotask(h.release);
    };

    const s = await w.s.settingPass(h.launch);

    const jobs = tickets.map((t) => jobsOf(t)[0]?.id ?? '');
    expect(h.calls).toEqual(jobs);
    expect(h.most()).toBe(3);
    expect(s.tickets.map((r) => [r.ticketId, r.code])).toEqual(tickets.map((t) => [t, 'done']));
    const merges = jobs.map((id) => eventsOf(id, 'pr.merged'));
    expect(merges.map((m) => m.map((e) => e.payload['verified']))).toEqual([
      [true],
      [true],
      [true],
    ]);
    const order = merges.map((m) => m[0]?.id ?? 0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // No job was reopened more often than L minus 1, and none answered `base-moving`.
    for (const id of jobs) {
      expect(baseReopens(store.db, id).expected).toBeLessThanOrEqual(LIMITS.inFlight - 1);
      expect(eventsOf(id, 'runner.stopped')).toEqual([]);
    }
    expect(readSession(store.paths, runnerScope(clone).key)).toMatchObject({
      inFlight: [],
      children: [],
    });
    expect(broken(w)).toEqual([]);
    expect(SETTING_OPS.filter((op) => !usedOps.has(op))).toEqual([]);
  });

  it.each(SEEDS)('seed %i, offered settingPass, breaks no invariant', async (seed) => {
    const walked = await checkSeed(seed, fresh, { setting: true });
    // Production accepted the pass.
    expect(walked.steps.map((x) => x.op)).toContain('settingPass');
  });

  it.skipIf(SWEEP === 0).each(Array.from({ length: SWEEP }, (_, i) => i + 1))(
    'sweep seed %i, offered settingPass, breaks no invariant',
    async (seed) => {
      await checkSeed(seed, fresh, { setting: true });
    },
  );
});
