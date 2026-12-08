/**
 * `orch metrics` recovery cost (ticket 0386): each interruption with what it lost, duplicated,
 * and needed to continue, by exact value on one seeded store; and the window and `--repo` on
 * both queue blocks.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import type { Interruption } from '../src/core/interruption.ts';
import { metrics, type Recovery } from '../src/ops/metrics.ts';
import { type TempStore, tempStore } from './helpers.ts';
import {
  ALPHA,
  at,
  BETA,
  end,
  job,
  type JobEv,
  MIN,
  open,
  sessionLog,
  take,
  ticket,
  wait,
} from './queue-fixture.ts';

const visit = (from: number, to: number, endedBy: string): JobEv[] => [
  [from, 'stage.started', { stage: 'build' }],
  [to, endedBy, { stage: 'build' }],
];
const merged: JobEv = [70, 'pr.merged', { ok: true, mergeCommit: 'c0ffee', verified: true }];

let store: TempStore;
let alpha: string | null;
let beta: string | null;
let r: Recovery;
let text = '';
const j = { redone: '', wentOn: '', limited: '', inFlight: '' };
const row = (at: number) => r.rows.find((x) => x.at === new Date(at).toISOString());

beforeAll(() => {
  store = tempStore();
  const t = () => ticket(store, ALPHA, 0);
  const [t1, t2, t3, t4] = [t(), t(), t(), t()];
  // Its build visit was open at the stop and ended in job.interrupted; cancelled, then run again.
  j.redone = job(
    store,
    ALPHA,
    21,
    { ticketId: t1, status: 'cancelled', completedAt: at(59) },
    visit(25, 58, 'job.interrupted'),
  );
  job(store, ALPHA, 65, { ticketId: t1 });
  // Its visit went on to a workflow outcome, and it merged.
  j.wentOn = job(store, ALPHA, 22, { ticketId: t2, status: 'completed', completedAt: at(70) }, [
    ...visit(24, 52, 'stage.completed'),
    merged,
  ]);
  // Held up by a usage limit the controller waited out.
  j.limited = job(store, ALPHA, 26, { status: 'completed', completedAt: at(70) }, [
    ...visit(28, 45, 'stage.completed'),
    merged,
  ]);
  j.inFlight = job(store, ALPHA, 61, { ticketId: t4 }, visit(62, 90, 'stage.completed'));

  alpha = sessionLog(store, ALPHA, [
    // Before the slot's first take line: which jobs it affected is not recorded.
    open('start', 's0', 0),
    end('s0', 10, 'stopped'),
    open('start', 's1', 20),
    take('s1', 21, t1),
    take('s1', 22, t2),
    take('s1', 23, t3),
    ...wait('s1', 30, 40, 'limit', 'elapsed', j.limited),
    ...wait('s1', 41, 42, 'queue'),
    // A checkout wait has no job yet: neither an interruption nor idle time (docs/metrics.md).
    ...wait('s1', 43, 44, 'checkout', 'elapsed'),
    end('s1', 50, 'stopped'),
    end('s1', 55, 'discarded'),
    open('start', 's2', 60),
    take('s2', 61, t4),
    end('s2', 80, 'orch-rebuilt'),
    open('resume', 's2', 81),
  ]);
  // Another repository's slot.
  beta = sessionLog(store, BETA, [
    open('start', 'b0', 0),
    ...wait('b0', 5, 15),
    end('b0', 25, 'interrupted'),
  ]);
  job(store, BETA, 0, {});

  const m = metrics(store);
  if (m.recovery === null) throw new Error('no recovery block');
  r = { ...m.recovery, rows: m.recovery.rows.filter((x) => x.slot === alpha) };
  text = formatMetrics(m);
});
afterAll(() => {
  store.cleanup();
});

describe('recovery', () => {
  it('reads the exact stage time redone, the duplicate job, and two commands after a stop and a discard', () => {
    expect(row(Date.parse(at(50)))).toEqual({
      kind: 'stop',
      code: 'stopped',
      slot: alpha,
      session: 's1',
      at: at(50),
      jobs: [j.redone, j.wentOn].sort(),
      lostMs: 25 * MIN,
      duplicated: 1,
      continuedBy: 'start',
      gapMs: 10 * MIN,
      commands: 2,
    } satisfies Interruption);
  });

  it('reads 0 lost for a visit that went on to stage.completed, and unknown duplicates while the job is unfinished', () => {
    expect(row(Date.parse(at(80)))).toMatchObject({
      kind: 'rebuild',
      jobs: [j.inFlight],
      lostMs: 0,
      duplicated: null,
      continuedBy: 'resume',
      gapMs: MIN,
      commands: 1,
    });
  });

  it('reads null, printed unknown, for a run with no take coverage', () => {
    expect(row(Date.parse(at(10)))).toMatchObject({
      kind: 'stop',
      jobs: null,
      lostMs: null,
      duplicated: null,
      continuedBy: 'start',
      commands: 1,
    });
    expect(text).toContain(
      `  ${at(10)} stop (stopped), slot ${alpha ?? ''}, session s0: jobs unknown; lost unknown, duplicated unknown; continued by start after 10.0m, commands 1`,
    );
  });

  it('reads an elapsed limit wait as continued by the controller with no command', () => {
    expect(row(Date.parse(at(30)))).toEqual({
      kind: 'limit-wait',
      code: 'limit',
      slot: alpha,
      session: 's1',
      at: at(30),
      jobs: [j.limited],
      lostMs: 0,
      duplicated: 0,
      continuedBy: 'controller',
      gapMs: 10 * MIN,
      commands: 0,
    } satisfies Interruption);
  });

  it('totals by kind, known lost and duplicated, and the most commands', () => {
    const all = metrics(store).recovery;
    expect(all).toMatchObject({
      count: 5,
      byKind: { stop: 2, kill: 1, rebuild: 1, 'limit-wait': 1 },
      lost: { ms: 25 * MIN, n: 3, of: 5 },
      duplicated: { jobs: 1, n: 2, of: 5 },
      maxCommands: 2,
      coverageFrom: at(21),
    });
    expect(text).toContain(
      'Recovery: 5 interruptions; by kind: stop 2, kill 1, rebuild 1, limit-wait 1',
    );
    expect(text).toContain(
      '  lost work: 25.0m (3 of 5 known); duplicated jobs: 1 (2 of 5 known); most commands to continue: 2',
    );
    // Nothing continued the killed run of the other slot.
    expect(text).toContain('continued by unknown after unknown, commands unknown');
  });
});

describe('the window and --repo narrow both queue blocks', () => {
  const read = (filter: Parameters<typeof metrics>[1]) => {
    const m = metrics(store, filter);
    return {
      waits: m.liveness?.idle.waits.map((w) => `${w.slot ?? ''} ${w.from}`),
      interruptions: m.recovery?.rows.map((x) => `${x.slot ?? ''} ${x.at}`),
    };
  };
  const a = (min: number) => `${alpha ?? ''} ${at(min)}`;
  const b = (min: number) => `${beta ?? ''} ${at(min)}`;

  it('whole history has every wait and interruption', () => {
    expect(read({})).toEqual({
      waits: [a(41), b(5)],
      interruptions: [a(10), b(25), a(30), a(50), a(80)],
    });
  });

  it('--since and --until leave out what is outside them', () => {
    expect(read({ since: at(26), until: at(60) })).toEqual({
      waits: [a(41)],
      interruptions: [a(30), a(50)],
    });
  });

  it("--repo leaves out another repository's slot", () => {
    expect(read({ repo: ALPHA })).toEqual({
      waits: [a(41)],
      interruptions: [a(10), a(30), a(50), a(80)],
    });
  });
});
