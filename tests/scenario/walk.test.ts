/**
 * Generated walks (ticket 0261): the fixed seeds run in `npm run check`; `ORCH_SCENARIO_SWEEP=<n>`
 * adds seeds 1..n (docs/development.md). Each walk and each replay gets its own store; the
 * policy repository and the `gh` shim are tests/run-fixture.ts's.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { setMergeAuthorization } from '../../src/ops/merge.ts';
import { stranded } from '../../src/ops/run.ts';
import type { RunSummary } from '../../src/ops/run.ts';
import { listJobs } from '../../src/storage/jobs.ts';
import { waitingOn } from '../../src/storage/tickets.ts';
import { type TempStore, tempStore } from '../helpers.ts';
import { clone } from '../run-fixture.ts';
import { scenario } from './ops.ts';
import {
  type Check,
  checkSeed,
  format,
  KNOWN_DEFECTS,
  prng,
  type Reduced,
  replay,
  type Step,
  type Walk,
  walk,
  type World,
} from './walk.ts';

/** The seeds every `npm run check` walks: 40 steps each, at most one controller pass of each kind. */
const FIXED_SEEDS = [8, 21, 10, 11, 7];
/**
 * Seeds that found a defect, by its ticket, with what the walk reports. They walk with the
 * candidates `KNOWN_DEFECTS` withholds offered again; when one starts passing, the defect is
 * fixed: drop its `KNOWN_DEFECTS` entry and move the seed to `FIXED_SEEDS`.
 */
const DEFECT_SEEDS: { ticket: string; seed: number; breaks: string }[] = [];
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

const jobOf = (step: Step) => (step.args[0] as { j: number }).j;

/** The AC6 states the fixed seeds reached, each read from production's own models. */
const reached = new Set<string>();
const observer = (): Check => {
  // `expireLease` is a row write: once a walk used it, it proves no stranded job.
  let expired = false;
  return (w, step, result) => {
    expired ||= step.op === 'expireLease';
    const passes = step.op === 'queuePass' ? (result as RunSummary).tickets : [];
    if (passes.some((r) => !['done', 'stopped'].includes(r.outcome))) reached.add('passed-over');
    for (const job of listJobs(w.store.db)) {
      if (!expired && stranded(w.store, job.id)) reached.add('stranded');
      if (waitingOn(w.store.db, job).length > 0) reached.add('waiting-on-ticket');
    }
    return null;
  };
};
/** A recorded `escalate` with choices, and a later recorded `answer` on the same job. */
const answered = (steps: readonly Step[]) =>
  steps.some(
    (e, at) =>
      e.op === 'escalate' &&
      e.args[2] !== undefined &&
      steps.slice(at + 1).some((a) => a.op === 'answer' && jobOf(a) === jobOf(e)),
  );

describe('the seeded generator', () => {
  it('yields the same numbers for the same seed, and others for another', () => {
    const draw = (seed: number) => Array.from({ length: 5 }, prng(seed));
    expect(draw(7)).toEqual(draw(7));
    expect(draw(7)).not.toEqual(draw(8));
    expect(draw(7).every((n) => n >= 0 && n < 1)).toBe(true);
  });

  it('walks one seed to the same steps on two fresh stores, and another seed elsewhere (AC1)', async () => {
    const [a, b, other] = [
      await walk(21, fresh(), { steps: 10 }),
      await walk(21, fresh(), { steps: 10 }),
      await walk(10, fresh(), { steps: 10 }),
    ];
    expect(a.steps).toHaveLength(10);
    expect(format(a.steps)).toBe(format(b.steps));
    expect(format(a.steps)).not.toBe(format(other.steps));
  });
});

describe('generated walks', () => {
  it.each(FIXED_SEEDS)(
    'seed %i breaks no invariant, and its steps replay with nothing refused (AC2, AC3)',
    async (seed) => {
      const walked = await checkSeed(seed, fresh, { check: observer() });
      if (answered(walked.steps)) reached.add('needs-human-answered');
      expect(await replay(walked.steps, fresh())).toEqual({ kind: 'passed' });
    },
  );

  it('the fixed seeds reached a passed-over ticket, a stranded job, a waiting job, and an answered escalation (AC6)', () => {
    expect([...reached].sort()).toEqual([
      'needs-human-answered',
      'passed-over',
      'stranded',
      'waiting-on-ticket',
    ]);
  });

  it.skipIf(SWEEP === 0).each(Array.from({ length: SWEEP }, (_, i) => i + 1))(
    'sweep seed %i breaks no invariant',
    async (seed) => {
      await checkSeed(seed, fresh);
    },
  );

  it('a priority change on a done ticket is not read as its last status change', async () => {
    // Found by seed 3: I1 took the `to` of `ticket.priority-changed` for a status.
    const steps: Step[] = [
      { op: 'addTicket', args: ['Closed by hand'] },
      { op: 'ticketDone', args: [{ t: 0 }, { note: 'done' }] },
      { op: 'edit', args: [{ t: 0 }, { priority: 'P1' }] },
    ];
    expect(await replay(steps, fresh())).toEqual({ kind: 'passed' });
  });
});

describe('seeds that found a filed defect', () => {
  it('each names a ticket the generator steers around', () => {
    expect(DEFECT_SEEDS.map((d) => d.ticket)).toEqual(Object.keys(KNOWN_DEFECTS));
  });

  it.fails.each(DEFECT_SEEDS)(
    'seed $seed walks clean with nothing withheld (ticket $ticket)',
    async ({ seed, breaks }) => {
      const walked = await walk(seed, fresh(), { steer: false });
      expect(walked.failure?.message ?? '').not.toContain(breaks);
    },
  );
});

describe('ticket 0316: a ticket started by hand after its job was cancelled', () => {
  it("the ticket's reduced sequence now passes", async () => {
    const steps: Step[] = [
      { op: 'addTicket', args: ['T0', { body: '', priority: 'P3' }] },
      { op: 'addTicket', args: ['T1', { body: '', priority: 'P2' }] },
      { op: 'createJob', args: [{ t: 1 }, 'full'] },
      { op: 'resumeJob', args: [{ j: 0 }] },
      { op: 'release', args: [{ j: 0 }] },
      { op: 'dashboard', args: [{ j: 0 }, 'cancel'] },
      { op: 'lifecycle', args: [{ t: 1 }, 'start'] },
    ];
    expect(await replay(steps, fresh())).toEqual({ kind: 'passed' });
  });
});

describe('ticket 0315: a blocked ticket is not started by hand', () => {
  it('seed 17 with nothing withheld no longer strands a started ticket', async () => {
    const walked = await walk(17, fresh(), { steer: false });
    expect(walked.failure?.message ?? '').not.toContain('none can be created for it');
  });

  it("the ticket's reduced sequence is refused at its start", async () => {
    const steps: Step[] = [
      { op: 'addTicket', args: ['T0', { body: '- [x] one\n', priority: 'P1' }] },
      { op: 'ticketDone', args: [{ t: 0 }, { note: 'done by hand' }] },
      { op: 'addTicket', args: ['T1', { body: '- [x] one\n', priority: 'P3' }] },
      { op: 'depAdd', args: [{ t: 1 }, { t: 0 }] },
      { op: 'lifecycle', args: [{ t: 0 }, 'reopen'] },
      { op: 'lifecycle', args: [{ t: 1 }, 'start'] },
    ];
    const replayed = await replay(steps, fresh());
    expect(replayed).toMatchObject({ kind: 'invalid', at: 5 });
    expect(replayed.kind === 'invalid' ? replayed.why : '').toContain('depends on 0001');
  });
});

describe('a failing walk', () => {
  // Injected here only: "no job ever runs" is not a rule of the product. Seed 22 breaks it at its
  // sixth step, before any controller pass, so each replay is cheap.
  const INJECTED = 'TEST-no-job-runs';
  const check: Check = (w) =>
    listJobs(w.store.db).some((j) => j.status === 'running') ? INJECTED : null;
  const without = (steps: readonly Step[], i: number) => steps.filter((_, at) => at !== i);

  it('reports its seed and a reduced sequence that replays, breaks the same check, and is a fixed point (AC5)', async () => {
    const error = (await checkSeed(22, fresh, { check }).catch((e: unknown) => e)) as Error & {
      walked: Walk;
      reduced: Reduced;
    };
    const { walked, reduced } = error;
    expect(walked.failure?.invariant).toBe(INJECTED);
    expect(error.message).toContain(`Seed 22 breaks ${INJECTED}`);
    expect(error.message).toContain(format(reduced.steps));

    // A candidate whose later step lost its ticket or job, or was refused, was thrown away whole.
    expect(reduced.discarded.some((d) => /missing referent|refused/.test(d.why))).toBe(true);
    expect(reduced.steps.length).toBeLessThanOrEqual(walked.steps.length);
    expect(await replay(reduced.steps, fresh(), check)).toMatchObject({
      kind: 'failed',
      at: reduced.steps.length - 1,
      invariant: INJECTED,
    });
    // Greedy removal reached a fixed point: no single step can go.
    for (const i of reduced.steps.keys()) {
      const r = await replay(without(reduced.steps, i), fresh(), check);
      expect(r.kind === 'failed' && r.invariant === INJECTED, format(reduced.steps)).toBe(false);
    }
  });
});
