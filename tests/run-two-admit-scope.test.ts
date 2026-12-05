/**
 * What CI-overlap mode never admits (ticket 0289): a ticket that depends on the one in flight,
 * and anything in a whole-queue session or `orch do`, whatever the setting. Uses
 * tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { type RunOptions, startSession, type StartInput, type StepTrace } from '../src/ops/run.ts';
import { readSession, readSessionEvidence, readSessionLog } from '../src/ops/runner-state.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { clone, store } from './ci-fixture.ts';
import {
  children,
  eventsOf,
  evidence,
  inCi,
  jobsOf,
  overlap,
  passing,
  QUICK,
  slot,
} from './two-fixture.ts';

/** A run with A in ci and `second` ready: A passes on its third read; the widest list seen. */
async function watch(input: StartInput, second: number, a: ReturnType<typeof inCi>) {
  let widest = 0;
  let reads = 0;
  const atLaunch: string[] = [];
  const c = children(() => {
    atLaunch.push(showTicket(store, a.ticketId).ticket.status);
    return undefined;
  });
  const onStep = (s: StepTrace) => {
    const key = input.mode === 'queue' && input.repo === null ? undefined : slot();
    widest = Math.max(widest, readSession(store.paths, key)?.inFlight.length ?? 0);
    if (s.ticketId === a.ticketId && s.op === 'ci' && ++reads === 3) passing(a.sha);
  };
  const opts: RunOptions = { launch: c.launch, ...QUICK, onStep };
  const s = await startSession(store, input, opts);
  expect(c.overlaps).toBe(0);
  return { s, widest, atLaunch, jobs: jobsOf(second) };
}

describe('controller: CI-overlap mode does not admit', () => {
  it('a ticket that depends on the one in flight: it is taken only once that one is done (AC8)', async () => {
    const a = inCi();
    const dependent = addTicket(store, {
      title: 'Builds on the first',
      repo: clone,
      dependsOn: [a.ticketId],
    }).id;
    overlap(2);

    const r = await watch({ mode: 'queue', repo: clone }, dependent, a);

    expect(r.widest).toBe(1);
    expect(r.jobs).toHaveLength(1);
    // Every launch of its job came after A's ticket was done.
    expect(r.atLaunch.length).toBeGreaterThan(0);
    expect(new Set(r.atLaunch)).toEqual(new Set(['done']));
    expect(r.s.tickets.map((t) => t.ticketId)).toEqual([a.ticketId, dependent]);
    expect(readSessionLog(store.paths, slot()).map((e) => e.maxJobsInFlight)).toEqual([2, 2]);
    // Ticket 0368: A's visit of three reads is one line, and says why nothing was admitted.
    const [visit, ...more] = evidence('admission').filter((v) => v.ticket === a.ticketId);
    expect(more).toEqual([]);
    expect(visit).toMatchObject({ job: a.jobId, admitted: false });
    expect(visit?.reads).toBeGreaterThanOrEqual(3);
    expect(visit?.refusedBy).toContain('no-ticket');
    expect(new Set(visit?.refusedBy).size).toBe(visit?.refusedBy.length);
    expect(evidence('take').map((t) => [t.ticket, t.admitted])).toEqual([
      [a.ticketId, false],
      [dependent, false],
    ]);
  });

  it('in a whole-queue session, whatever the setting (AC3)', async () => {
    const a = inCi();
    const second = addTicket(store, { title: 'Ready in the whole queue', repo: clone }).id;
    overlap(2);

    const r = await watch({ mode: 'queue', repo: null }, second, a);

    expect(r.widest).toBe(1);
    expect(new Set(r.atLaunch)).toEqual(new Set(['done']));
    // The run records the effective value, 1, and the payloads carry none (absent is 1).
    expect(readSessionLog(store.paths).map((e) => e.maxJobsInFlight)).toEqual([1, 1]);
    // Ticket 0368: a run that may hold one ticket records its takes, and no admission.
    const lines = readSessionEvidence(store.paths);
    expect(lines.filter((e) => e.kind === 'take')).toHaveLength(2);
    expect(lines.filter((e) => e.kind === 'admission')).toEqual([]);
    for (const e of eventsOf(r.jobs[0]?.id ?? '', 'runner.session', 'runner.stopped')) {
      expect(e.payload).not.toHaveProperty('maxJobsInFlight');
    }
  });

  it('in orch do, whatever the setting (AC3)', async () => {
    const a = inCi();
    const second = addTicket(store, { title: 'Ready beside orch do', repo: clone }).id;
    overlap(2);

    const r = await watch({ mode: 'ticket', ticket: a.ticketId }, second, a);

    expect(r.widest).toBe(1);
    expect(r.jobs).toEqual([]);
    expect(r.s.tickets).toEqual([
      expect.objectContaining({ ticketId: a.ticketId, outcome: 'done' }),
    ]);
    expect(readSessionLog(store.paths, slot()).map((e) => e.maxJobsInFlight)).toEqual([1, 1]);
    expect(evidence('admission')).toEqual([]);
    expect(evidence('take')).toMatchObject([{ ticket: a.ticketId, how: 'first', pick: null }]);
  });
});
