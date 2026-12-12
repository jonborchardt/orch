/**
 * The invariants of N Claude children as functions of a session's limits, in the scenario
 * harness (ticket 0482, docs/parallel-children.md "Invariants and tests first"): I10, I13, I14,
 * and I15 each sound below limits of 3 tickets in flight and 2 children and failing on an
 * injected violation, and a walk at those limits that is offered a record with three entries and
 * two recorded children (`nEntries`). Production still runs one child: every second child here
 * is a stand-in a test launches through the watch, never `launchClaude`.
 * The policy repository and the `gh` shim are tests/run-fixture.ts's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ticketKey } from '../../src/core/tickets.ts';
import type { ClaudeChild, LaunchInput } from '../../src/integrations/claude-session.ts';
import { type MergeResult, setMergeAuthorization } from '../../src/ops/merge.ts';
import { runnerScope } from '../../src/ops/repo.ts';
import { LIMIT_WAIT_REASONS } from '../../src/ops/run.ts';
import { readSession, type RunnerSession, writeSession } from '../../src/ops/runner-state.ts';
import { type TempStore, tempStore } from '../helpers.ts';
import { clone, done, idle, jobsOf, launcher, merges, status, store } from '../run-fixture.ts';
import { checkInvariants, INVARIANTS, type Limits, MAX_IN_FLIGHT } from './invariants.ts';
import { N_OPS, scenario, usedOps } from './ops.ts';
import { checkSeed, type World } from './walk.ts';

vi.mock('../../src/ops/merge.ts', async (original) =>
  (await import('./merge-watch.ts')).watchedMerge(
    await original<typeof import('../../src/ops/merge.ts')>(),
  ),
);

/** Not today's limits: three tickets in flight, two Claude children. */
const LIMITS: Limits = { inFlight: 3, children: 2 };
/** Seeds whose walks, offered `nEntries` at `LIMITS`, write the record, resume it, and stop it. */
const N_SEEDS = [3];
const SWEEP = Number(process.env['ORCH_SCENARIO_SWEEP'] ?? 0);

const stores: TempStore[] = [];
const fresh = (): World => {
  const store = tempStore();
  stores.push(store);
  setMergeAuthorization(store, clone, true);
  return { store, s: scenario(store, clone, LIMITS) };
};
/** The fixture's own store, which its scripted children read. */
const here = (): World => ({ store, s: scenario(store, clone, LIMITS) });

/** Every stand-in child a test started: each ends with its test, on a failure too. */
const standIns: { end: () => void }[] = [];
afterEach(() => {
  for (const c of standIns.splice(0)) c.end();
  for (const s of stores.splice(0)) s.cleanup();
});
/** A stand-in for the Claude child that runs until `end` (or a kill). */
function child(): ClaudeChild & { end: () => void } {
  const exit = Promise.withResolvers<{ code: number; signal: null; error: null }>();
  const end = () => {
    exit.resolve({ code: 0, signal: null, error: null });
  };
  const c = { pid: 1, startedAt: new Date().toISOString(), done: exit.promise, kill: end, end };
  standIns.push(c);
  return c;
}
const input = (job: string): LaunchInput => ({
  cwd: clone,
  prompt: '',
  args: [],
  name: `factory ${job}`,
  sessionId: 'none',
  env: {},
});

const slot = () => runnerScope(clone).key;
const record = (w: World): RunnerSession => {
  const s = readSession(w.store.paths, slot());
  if (s === null) throw new Error('no session record');
  return s;
};
const broken = (w: World, limits = LIMITS) =>
  [...checkInvariants(w.store, limits), ...w.s.watch.found].map((v) => v.invariant);
/** Rewrite the record as no controller would. */
const rewrite = (w: World, patch: Partial<RunnerSession>) => {
  writeSession(w.store.paths, { ...record(w), ...patch }, slot());
  w.s.watch.look();
};
const entry = (ticketId: number) => ({ ticketId, pick: 'ready' as const, jobId: null });

/** Three tickets in flight with a job each, in an interrupted session, as `nEntries` writes it. */
function three(w: World): { tickets: number[]; jobs: string[] } {
  const tickets = ['First', 'Second', 'Third'].map((t) => w.s.addTicket(`${t} in flight`));
  const jobs = tickets.map((t) => w.s.createJob(t));
  w.s.nEntries(tickets[0] ?? 0, tickets[1] ?? 0, tickets[2] ?? 0);
  return { tickets, jobs };
}
/** The watched launcher of stand-in children, and those it started. */
function launching(w: World) {
  const started: ReturnType<typeof child>[] = [];
  const launch = w.s.watch.launch(() => {
    const c = child();
    started.push(c);
    return c;
  });
  return { started, launch: (job: string) => launch(input(job)) };
}

describe('N in flight: each invariant fails on an injected violation, at 3 in flight and 2 children', () => {
  it('nEntries writes three entries and two recorded children, which the limits allow', () => {
    const w = here();
    const { tickets, jobs } = three(w);
    expect(record(w).inFlight.map((e) => [e.ticketId, e.jobId])).toEqual(
      tickets.map((t, i) => [t, jobs[i]]),
    );
    expect(record(w).children.map((c) => c.jobId)).toEqual(jobs.slice(0, 2));
    expect(broken(w)).toEqual([]);
    // Today's limits allow two entries: the same record breaks them.
    expect(broken(w, { inFlight: 2, children: 1 })).toEqual([INVARIANTS.I10]);
    expect(N_OPS.filter((op) => !usedOps.has(op))).toEqual([]);
  });

  it('I10: a fourth entry, and a fifth whatever the limit', () => {
    const w = here();
    const more = [w.s.addTicket('Fourth'), w.s.addTicket('Fifth')];
    const { tickets } = three(w);
    expect(broken(w)).toEqual([]);
    const fourth = [...tickets, more[0] ?? 0].map(entry);
    rewrite(w, { inFlight: fourth });
    expect(broken(w)).toEqual([INVARIANTS.I10]);

    // A limit above the most a session may hold is that most.
    const high = { inFlight: MAX_IN_FLIGHT + 5, children: 2 };
    expect(fourth).toHaveLength(MAX_IN_FLIGHT);
    expect(broken(w, high)).toEqual([]);
    rewrite(w, { inFlight: [...fourth, entry(more[1] ?? 0)] });
    expect(broken(w, high)).toEqual([INVARIANTS.I10]);
  });

  it('I13: a third child while two are alive', async () => {
    const w = here();
    const { jobs } = three(w);
    const [a = '', b = '', c = ''] = jobs;
    const { started, launch } = launching(w);

    // Two alive at once, and a third once one of them exited, are within the limit.
    launch(a);
    launch(b);
    started[0]?.end();
    await started[0]?.done;
    launch(c);
    expect(broken(w)).toEqual([]);
    // B and C are alive.
    launch(a);
    expect(broken(w)).toEqual([INVARIANTS.I13]);
    expect(w.s.watch.found[0]).toMatchObject({
      subject: `factory ${a}`,
      detail: 'was launched while 2 Claude children were alive',
    });
  });

  it('I13: a second child for a job whose child is alive', () => {
    const w = here();
    const [a = '', b = ''] = three(w).jobs;
    const { launch } = launching(w);

    launch(a);
    expect(broken(w)).toEqual([]);
    // One child alive, the limit is two: only the job is wrong.
    launch(a);
    expect(broken(w)).toEqual([INVARIANTS.I13]);
    expect(w.s.watch.found[0]?.detail).toBe(
      'was launched while its job already had a live Claude child',
    );
    expect(b).not.toBe(a);
  });

  it('I13: a child for a job that is not in flight', () => {
    const w = here();
    const [a = ''] = three(w).jobs;
    const outside = w.s.createJob(w.s.addTicket('Not in flight'));
    const { launch } = launching(w);

    launch(a);
    expect(broken(w)).toEqual([]);
    launch(outside);
    expect(broken(w)).toEqual([INVARIANTS.I13]);
    expect(w.s.watch.found[0]).toMatchObject({
      subject: `factory ${outside}`,
      detail: 'was launched for a job that is not in flight in an open session',
    });
  });

  it('I13: an entry saved before its job id is in flight by its ticket; in a finished session it is not', () => {
    const w = here();
    const { tickets, jobs } = three(w);
    const [a = ''] = jobs;
    rewrite(w, { inFlight: tickets.map(entry) });
    const { started, launch } = launching(w);
    launch(a);
    expect(broken(w)).toEqual([]);
    started[0]?.end();

    writeSession(
      w.store.paths,
      { ...record(w), inFlight: [], finished: { at: new Date().toISOString(), reason: 'done' } },
      slot(),
    );
    launch(a);
    expect(w.s.watch.found.map((v) => v.invariant)).toEqual([INVARIANTS.I13]);
  });

  it('I14: a merge call that starts before another returned', () => {
    const w = here();
    const [a = '', b = ''] = three(w).jobs;
    const merged = { outcome: 'merged' } as MergeResult;
    const who = { session: 'a-person' };

    // One after the other is sound.
    const merge = w.s.watch.merge(() => merged);
    merge(w.store, a, who);
    merge(w.store, b, who);
    expect(broken(w)).toEqual([]);
    // B's merge is called while A's is under way.
    const overlapping = w.s.watch.merge((s, job) => (job === a ? merge(s, b, who) : merged));
    overlapping(w.store, a, who);
    expect(broken(w)).toEqual([INVARIANTS.I14]);
    expect(w.s.watch.found[0]).toMatchObject({
      subject: b,
      detail: 'was merged while another merge call had not returned',
    });
  });

  it("I14: a merge during a controller pass that is not its step's", async () => {
    const w = here();
    const first = w.s.addTicket('Merged by the controller step');
    const second = w.s.addTicket('Merged by something else');
    let before: { broken: string[]; merges: number; first: string } | null = null;
    // The first child leaves its job ready to merge; the second merges on its own.
    const l = launcher(
      done,
      (job) => {
        before = { broken: broken(w), merges: merges().length, first: status(first) };
        w.s.watch.merge(() => ({ outcome: 'merged' }) as MergeResult)(w.store, job.id, {
          session: 'not-the-controller',
        });
      },
      idle,
    );

    await expect(w.s.queuePass(l.launch)).rejects.toThrow(INVARIANTS.I14);

    // The step's own merge, through the mock of src/ops/merge.ts, was sound.
    expect(before).toEqual({ broken: [], merges: 1, first: 'done' });
    expect(broken(w)).toEqual([INVARIANTS.I14]);
    expect(w.s.watch.found[0]).toMatchObject({
      subject: jobsOf(second)[0]?.id,
      detail: 'was merged during a controller pass by a call that is not the one of a step',
    });
  });

  it('I15: a child launched during a limit or outage wait, and not during another wait', async () => {
    const w = here();
    const [a = ''] = three(w).jobs;
    const { started, launch } = launching(w);
    const until = new Date(Date.now() + 60_000).toISOString();
    const launchAndEnd = async () => {
      launch(a);
      started.at(-1)?.end();
      await started.at(-1)?.done;
    };

    // No wait, and a wait for a checkout that does not answer Git, are sound.
    await launchAndEnd();
    rewrite(w, { wait: { reason: 'the repository checkout to answer Git', until } });
    await launchAndEnd();
    expect(broken(w)).toEqual([]);

    const reasons = Object.values(LIMIT_WAIT_REASONS);
    for (const reason of reasons) {
      rewrite(w, { wait: { reason, until } });
      await launchAndEnd();
    }
    expect(reasons).toHaveLength(4);
    expect(broken(w)).toEqual(reasons.map(() => INVARIANTS.I15));
    expect(w.s.watch.found[0]).toMatchObject({ subject: `factory ${a}` });
    expect(w.s.watch.found.map((v) => v.detail)).toEqual(
      reasons.map((r) => `was launched while its session waited for ${r}`),
    );
  });
});

describe('N in flight: walks at 3 in flight and 2 children', () => {
  const accepted = new Set<string>();

  it.each(N_SEEDS)('seed %i, offered nEntries, breaks no invariant', async (seed) => {
    const walked = await checkSeed(seed, fresh, { n: true });
    const ops = walked.steps.map((x) => x.op);
    for (const op of ops) accepted.add(op);
    // A resume or a stop that production accepted after the three-entry record was written.
    const wrote = ops.indexOf('nEntries');
    if (wrote >= 0 && ops.lastIndexOf('resumePass') > wrote) accepted.add('resumed');
    if (wrote >= 0 && ops.lastIndexOf('stop') > wrote) accepted.add('stopped');
  });

  it('the seeds wrote a three-entry record, resumed one, and stopped one', () => {
    expect([...accepted].filter((op) => /^(nEntries|resumed|stopped)$/.test(op)).sort()).toEqual([
      'nEntries',
      'resumed',
      'stopped',
    ]);
  });

  it.skipIf(SWEEP === 0).each(Array.from({ length: SWEEP }, (_, i) => i + 1))(
    'sweep seed %i, offered nEntries, breaks no invariant',
    async (seed) => {
      await checkSeed(seed, fresh, { n: true });
    },
  );
});

describe('N in flight: sequences', () => {
  it('resume of three entries with two recorded children gone: each reaches an outcome, one child at a time', async () => {
    const w = here();
    const { tickets, jobs } = three(w);
    expect(w.s.stop('next').message).toContain(ticketKey(tickets[0] ?? 0));

    const l = launcher();
    const s = await w.s.resumePass(l.launch);

    expect(s.tickets.map((r) => [r.ticketId, r.code])).toEqual(
      tickets.map((t) => [t, 'no-progress']),
    );
    expect(new Set(l.calls.map((c) => c.jobId))).toEqual(new Set(jobs));
    expect(record(w)).toMatchObject({
      inFlight: [],
      children: [],
      attempts: Object.fromEntries(tickets.map((t) => [t, 1])),
    });
    for (const t of tickets) expect(jobsOf(t)).toHaveLength(1);
    expect(broken(w)).toEqual([]);
  });
});
