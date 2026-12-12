/**
 * A controller session with two tickets in flight, in the scenario harness (ticket 0352): the
 * operations that write such a record and resume, stop, and stop-next it, in hand-written
 * sequences and in walks that offer them, with I10 to I13 checked after every operation and
 * every controller step; and each of those invariants failing on an injected violation.
 * Production's merges go through the session watch (I14, ./merge-watch.ts).
 * The policy repository and the `gh` shim are tests/run-fixture.ts's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ticketKey } from '../../src/core/tickets.ts';
import type { ClaudeChild } from '../../src/integrations/claude-session.ts';
import { setMergeAuthorization } from '../../src/ops/merge.ts';
import { runnerScope } from '../../src/ops/repo.ts';
import {
  readSession,
  readSessionLog,
  type RunnerSession,
  writeSession,
} from '../../src/ops/runner-state.ts';
import { showTicket } from '../../src/ops/tickets.ts';
import { ticketJobs } from '../../src/storage/tickets.ts';
import { type TempStore, tempStore } from '../helpers.ts';
import { clone, hanging, launcher, store } from '../run-fixture.ts';
import { checkInvariants, INVARIANTS } from './invariants.ts';
import { scenario, TWO_OPS, usedOps } from './ops.ts';
import { checkSeed, type Step, type World } from './walk.ts';

/** Seeds whose walks, offered the two-in-flight operations, write a record and resume and stop it. */
const TWO_SEEDS = [1];
/** Seeds whose walks are offered the CI-overlap queue pass as well (ticket 0289). */
const ADMIT_SEEDS = [1];
const SWEEP = Number(process.env['ORCH_SCENARIO_SWEEP'] ?? 0);

vi.mock('../../src/ops/merge.ts', async (original) =>
  (await import('./merge-watch.ts')).watchedMerge(
    await original<typeof import('../../src/ops/merge.ts')>(),
  ),
);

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
const here = (): World => ({ store, s: scenario(store, clone) });

const slot = () => runnerScope(clone).key;
const record = (w: World): RunnerSession => {
  const s = readSession(w.store.paths, slot());
  if (s === null) throw new Error('no session record');
  return s;
};
const broken = (w: World) =>
  [...checkInvariants(w.store), ...w.s.watch.found].map((v) => v.invariant);
/** Two open tickets in flight in an interrupted session, as `twoEntries` writes it. */
function two(w: World): [number, number] {
  const a = w.s.addTicket('First in flight');
  const b = w.s.addTicket('Second in flight');
  w.s.twoEntries(a, b);
  return [a, b];
}

describe('two tickets in flight: sequences', () => {
  it('stop next, then resume: both reach an outcome and nothing else is taken', async () => {
    const w = here();
    const [a, b] = two(w);
    const third = w.s.addTicket('Ready, never taken');
    expect(w.s.stop('next').message).toContain(`tickets ${ticketKey(a)} and ${ticketKey(b)}`);

    // Both jobs are dispatched; their sessions exit without moving them.
    const l = launcher();
    const s = await w.s.resumePass(l.launch);

    expect(s.reason).toBe('stopped after the current ticket (orch stop next)');
    expect(s.tickets.map((r) => [r.ticketId, r.code])).toEqual([
      [a, 'no-progress'],
      [b, 'no-progress'],
    ]);
    // One session at a time, the other job first after each exit.
    const [ja, jb] = [a, b].map((t) => ticketJobs(w.store.db, t)[0]?.id);
    expect(l.calls.map((c) => c.jobId)).toEqual([ja, jb, ja, jb]);
    expect(record(w)).toMatchObject({ inFlight: [], attempts: { [a]: 1, [b]: 1 } });
    expect(record(w).finished).not.toBeNull();
    expect(showTicket(w.store, third).ticket.status).toBe('open');
  });

  it('resume, stop during the child, resume again, then stop discards it: both entries stay throughout', async () => {
    const w = here();
    const [a, b] = two(w);
    const inFlight = () => record(w).inFlight.map((e) => e.ticketId);

    // `orch stop` arrives while the first child runs.
    const first = hanging();
    expect(await w.s.resumePass(first.launch)).toMatchObject({ stopped: true });
    expect(first.killed).toBe(1);
    expect(inFlight()).toEqual([a, b]);
    expect(record(w).finished).toBeNull();

    const second = hanging();
    expect(await w.s.resumePass(second.launch)).toMatchObject({ stopped: true });
    expect(inFlight()).toEqual([a, b]);
    expect(record(w).attempts).toEqual({ [a]: 1, [b]: 1 });

    // Nobody runs it now: `orch stop` discards the session and names both tickets.
    const said = w.s.stop('now').message;
    expect(said).toMatch(/discarded/);
    expect(said).toContain(ticketKey(a));
    expect(said).toContain(ticketKey(b));
    expect(record(w).finished).not.toBeNull();
    for (const t of [a, b]) {
      expect(ticketJobs(w.store.db, t)).toHaveLength(1);
      expect(ticketJobs(w.store.db, t)[0]).toMatchObject({ ownerSession: null });
    }
  });

  it('a queue pass at maxJobsInFlight 2 keeps I10 to I13 and records the setting (ticket 0289)', async () => {
    const w = here();
    const a = w.s.addTicket('Taken first');
    const b = w.s.addTicket('Taken after');
    // Neither job waits for CI, so nothing is admitted: one at a time, each to its outcome.
    const l = launcher();
    const s = await w.s.overlapPass(l.launch);
    expect(s.tickets.map((r) => r.ticketId)).toEqual([a, b]);
    expect(readSessionLog(w.store.paths, slot()).map((e) => e.maxJobsInFlight)).toEqual([2, 2]);
    expect(broken(w)).toEqual([]);
    expect(TWO_OPS.filter((op) => !usedOps.has(op))).toEqual([]);
  });
});

describe('two tickets in flight: walks', () => {
  const accepted = new Set<string>();

  it.each(TWO_SEEDS)(
    'seed %i, offered the two-in-flight operations, breaks no invariant',
    async (seed) => {
      const walked = await checkSeed(seed, fresh, { two: true });
      const ops = walked.steps.map((x: Step) =>
        x.op === 'stop' ? `stop ${String(x.args[0])}` : x.op,
      );
      for (const op of ops) accepted.add(op);
      // A resume that production accepted after a two-entry record was written.
      if (ops.includes('twoEntries') && ops.indexOf('resumePass') > ops.indexOf('twoEntries')) {
        accepted.add('resumed');
      }
    },
  );

  it('the seeds wrote a two-entry record, resumed one, and stopped one both ways', () => {
    expect([...accepted].filter((op) => /^(twoEntries|resumed|stop )/.test(op)).sort()).toEqual([
      'resumed',
      'stop next',
      'stop now',
      'twoEntries',
    ]);
  });

  it.each(ADMIT_SEEDS)(
    'seed %i, offered the CI-overlap queue pass too, breaks no invariant',
    async (seed) => {
      const walked = await checkSeed(seed, fresh, { two: true, admit: true });
      expect(walked.steps.map((x) => x.op)).toContain('overlapPass');
    },
  );

  it.skipIf(SWEEP === 0).each(Array.from({ length: SWEEP }, (_, i) => i + 1))(
    'sweep seed %i, offered the two-in-flight operations, breaks no invariant',
    async (seed) => {
      await checkSeed(seed, fresh, { two: true });
    },
  );
});

describe('two tickets in flight: each invariant fails on an injected violation', () => {
  const ticket = (ticketId: number) => ({ ticketId, pick: 'ready' as const, jobId: null });
  /** Rewrite the record as no controller would. */
  const rewrite = (w: World, patch: Partial<RunnerSession>) => {
    writeSession(w.store.paths, { ...record(w), ...patch }, slot());
    w.s.watch.look();
  };

  it('I10: a third entry', () => {
    const w = here();
    const [a, b] = two(w);
    expect(broken(w)).toEqual([]);
    rewrite(w, { inFlight: [ticket(a), ticket(b), ticket(w.s.addTicket('Third'))] });
    expect(broken(w)).toEqual([INVARIANTS.I10]);
  });

  it('I11: a ticket in flight twice, and one taken again while in flight', () => {
    const w = here();
    const [a, b] = two(w);
    rewrite(w, { inFlight: [ticket(a), ticket(a)] });
    // B left without a result as well.
    expect(broken(w)).toEqual([INVARIANTS.I11, INVARIANTS.I12]);
    expect(w.s.watch.found[0]?.detail).toContain(ticketKey(b));

    writeSession(
      store.paths,
      { ...record(w), finished: { at: new Date().toISOString(), reason: 'done' }, inFlight: [] },
      slot(),
    );
    const again = here();
    const [c, d] = two(again);
    rewrite(again, { attempts: { [String(c)]: 2, [String(d)]: 1 } });
    expect(broken(again)).toEqual([INVARIANTS.I11]);
    expect(again.s.watch.found[0]?.detail).toContain(ticketKey(c));
  });

  it('I12: an entry gone without a result; with its result it may go', () => {
    const w = here();
    const [a, b] = two(w);
    const result = {
      ticketId: b,
      title: 'Second in flight',
      repo: 'github.com/acme/alpha',
      jobId: null,
      outcome: 'blocked' as const,
      code: 'no-progress' as const,
      reason: 'nothing moved',
      relands: 0,
      next: null,
      endedAt: new Date().toISOString(),
    };
    rewrite(w, { inFlight: [ticket(a)], results: [result] });
    expect(broken(w)).toEqual([]);
    rewrite(w, { inFlight: [] });
    expect(broken(w)).toEqual([INVARIANTS.I12]);
    expect(w.s.watch.found[0]?.detail).toContain(ticketKey(a));
    // A step that would otherwise pass now reports it, with the operations that led there.
    expect(() => w.s.note(a, 'still there?')).toThrow(INVARIANTS.I12);
  });

  it('I13: a second child while the first is alive', async () => {
    const w = here();
    const child = (): ClaudeChild & { end: () => void } => {
      const done = Promise.withResolvers<{ code: number; signal: null; error: null }>();
      const end = () => {
        done.resolve({ code: 0, signal: null, error: null });
      };
      return { pid: 1, startedAt: new Date().toISOString(), done: done.promise, kill: end, end };
    };
    const started: ReturnType<typeof child>[] = [];
    const launch = w.s.watch.launch(() => {
      const c = child();
      started.push(c);
      return c;
    });
    // Both jobs are in flight: a launch is for a ticket of the session.
    const a = w.s.addTicket('First in flight');
    const b = w.s.addTicket('Second in flight');
    const [ja, jb] = [w.s.createJob(a), w.s.createJob(b)];
    w.s.twoEntries(a, b);
    const input = (job: string) => ({
      cwd: clone,
      prompt: '',
      args: [],
      name: `factory ${job}`,
      sessionId: 'none',
      env: {},
    });

    try {
      // One after the other is sound.
      launch(input(ja));
      started[0]?.end();
      await started[0]?.done;
      launch(input(ja));
      expect(broken(w)).toEqual([]);
      // The second is still alive.
      launch(input(jb));
      expect(broken(w)).toEqual([INVARIANTS.I13]);
      expect(w.s.watch.found[0]?.subject).toBe(`factory ${jb}`);
    } finally {
      for (const c of started) c.end();
    }
  });
});
