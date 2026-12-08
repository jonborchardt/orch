/**
 * The controller outcomes a pass meets only under a scripted condition (ticket 0317): a usage
 * limit or an unreachable API past the wait bound, a rebuilt `orch`, a config that stopped
 * validating, and a merge GitHub refuses. Each has an operation (`ENDING_OPS`), used here in a
 * hand-written sequence and offered to walks asked for them, with every invariant checked after
 * every operation. The policy repository and the `gh` shim are tests/run-fixture.ts's.
 */
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';

import { configPath } from '../../src/ops/factory.ts';
import { setMergeAuthorization } from '../../src/ops/merge.ts';
import type { RunSummary } from '../../src/ops/run.ts';
import { type TempStore, tempStore } from '../helpers.ts';
import { clone, done, exiting, launcher, shim, store } from '../run-fixture.ts';
import { ENDING_OPS, scenario, usedOps } from './ops.ts';
import { type Check, checkSeed, LIMIT_STDERR, type World } from './walk.ts';

/** Seeds whose walks, offered the ending passes, end a pass on one of their codes. */
const ENDING_SEEDS = [3, 16];
/** What those walks reach: a merge is out of a walk's reach, so `github-refused` is not among them. */
const WALKED = ['api-unreachable', 'bad-config', 'orch-rebuilt', 'usage-limit'];
const SWEEP = Number(process.env['ORCH_SCENARIO_SWEEP'] ?? 0);

const stores: TempStore[] = [];
const fresh = (): World => {
  const store = tempStore();
  stores.push(store);
  setMergeAuthorization(store, clone, true);
  return { store, s: scenario(store, clone) };
};
afterEach(() => {
  for (const s of stores.splice(0)) s.cleanup();
});
/** The fixture's own store, which its scripted children read (as sequences.test.ts does). */
const here = () => scenario(store, clone);
const blocked = (code: string, more: object = {}) =>
  expect.arrayContaining([expect.objectContaining({ outcome: 'blocked', code, ...more })]) as [];
const RESUMABLE = { next: 'orch resume' };

describe('run-ending conditions: sequences', () => {
  it.each([
    ['usage-limit', LIMIT_STDERR.limited],
    ['api-unreachable', LIMIT_STDERR.unreachable],
    ['claude-signed-out', LIMIT_STDERR.signedOut],
  ])('a child that reports it ends a pass with no wait %s', async (code, stderrTail) => {
    const s = here();
    s.addTicket('Runs out');
    const l = exiting(launcher(), { code: 1, signal: null, error: null, stderrTail });

    expect((await s.limitPass(l.launch)).tickets).toEqual(blocked(code, RESUMABLE));
  });

  it('a build that changes before the first launch ends the pass orch-rebuilt', async () => {
    const s = here();
    s.addTicket('Rebuilt under');
    const l = launcher();

    expect((await s.rebuiltPass(l.launch)).tickets).toEqual(blocked('orch-rebuilt', RESUMABLE));
    expect(l.calls).toHaveLength(0);
  });

  it('a config broken at the first launch ends the pass bad-config, and the file is put back', async () => {
    const s = here();
    s.addTicket('Config breaks');
    const before = readFileSync(configPath(store), 'utf8');

    expect((await s.badConfigPass(launcher().launch)).tickets).toEqual(
      blocked('bad-config', RESUMABLE),
    );
    expect(readFileSync(configPath(store), 'utf8')).toBe(before);
  });

  it('a merge GitHub refuses ends the ticket github-refused, and the shim is put back', async () => {
    const s = here();
    s.addTicket('Refused');
    const before = shim.read();

    expect((await s.refusedMergePass(launcher(done).launch)).tickets).toEqual(
      blocked('github-refused'),
    );
    const after = shim.read();
    expect(after).toMatchObject({ prs: [{ state: 'OPEN' }] });
    expect([after.fail, after.failMessage]).toEqual([before.fail, before.failMessage]);
    expect(ENDING_OPS.filter((op) => !usedOps.has(op))).toEqual([]);
  });
});

describe('run-ending conditions: walks', () => {
  /** The codes the ending passes of the recorded seeds returned. */
  const returned = new Set<string>();
  const observer: Check = (_, step, result) => {
    if (ENDING_OPS.includes(step.op)) {
      for (const r of (result as RunSummary).tickets) returned.add(r.code ?? '');
    }
    return null;
  };

  it.each(ENDING_SEEDS)('seed %i, offered the ending passes, breaks no invariant', async (seed) => {
    const walked = await checkSeed(seed, fresh, { two: true, endings: true, check: observer });
    expect(walked.failure).toBeNull();
  });

  it('the seeds ended passes on a limit, an outage, a rebuild, and a bad config', () => {
    expect(WALKED.filter((code) => returned.has(code))).toEqual(WALKED);
  });

  it.skipIf(SWEEP === 0).each(Array.from({ length: SWEEP }, (_, i) => i + 1))(
    'sweep seed %i, offered the ending passes, breaks no invariant',
    async (seed) => {
      await checkSeed(seed, fresh, { two: true, endings: true });
    },
  );
});
