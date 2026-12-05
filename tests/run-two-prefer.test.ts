/**
 * Admission preference (ticket 0290): with `maxJobsInFlight` at 2 and a job waiting for CI, the
 * controller takes a ready ticket of another area ahead of one in the in-flight ticket's area,
 * and says so in the summary; a stranded in-progress ticket is still resumed first, whatever its
 * area. Uses tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { ticketKey } from '../src/core/tickets.ts';
import { startSession, type StepTrace, stopSession } from '../src/ops/run.ts';
import { formatSummary } from '../src/ops/run-report.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { clone, store } from './ci-fixture.ts';
import {
  children,
  dispatched,
  inCi,
  jobsOf,
  overlap,
  passing,
  evidence,
  QUICK,
  session,
} from './two-fixture.ts';

/** A session whose first child asks for `orch stop next`, so exactly one ticket is admitted beside A. */
async function admitOne(a: { ticketId: number; sha: string }) {
  overlap(2);
  const c = children(() => {
    stopSession(store, 'next', 0);
    return undefined;
  });
  const onStep = (s: StepTrace) => {
    if (s.ticketId === a.ticketId && s.op === 'ci' && c.calls.length > 0) passing(a.sha);
  };
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const s = await startSession(
    store,
    { mode: 'queue', repo: clone },
    { launch: c.launch, ...QUICK, onStep, log },
  );
  return { c, s, lines };
}

describe('controller: independent work is admitted first', () => {
  it('takes a ready ticket of another area ahead of one in the in-flight area (AC3)', async () => {
    const a = inCi(); // area `other`
    const same = addTicket(store, { title: 'Same area', repo: clone, priority: 'P1' }).id;
    const apart = addTicket(store, { title: 'Another area', repo: clone, area: 'cli' }).id;

    const { c, s, lines } = await admitOne(a);

    expect(new Set(c.calls)).toEqual(new Set([jobsOf(apart)[0]?.id]));
    expect(jobsOf(same)).toEqual([]);
    const took = {
      ticketId: apart,
      ahead: [same],
      reason: `area other is in flight (${ticketKey(a.ticketId)})`,
    };
    expect(session().outOfOrder).toEqual([took]);
    expect(s.outOfOrder).toEqual([took]);
    const line = `${ticketKey(apart)} went ahead of ${ticketKey(same)}: ${took.reason}`;
    expect(formatSummary(s)).toContain(`Taken out of order (1)\n${line}`);
    expect(lines).toContain(`ticket ${line}`);
    // Ticket 0368: the note is on the session log too, where the next session does not erase it.
    expect(evidence('take').at(-1)).toMatchObject({
      ticket: apart,
      how: 'next',
      admitted: true,
      outOfOrder: took,
    });
  });

  it('still resumes a stranded in-progress ticket of the in-flight area first (AC3)', async () => {
    const a = inCi();
    const stranded = dispatched('Stranded, same area'); // area `other`, as A
    const apart = addTicket(store, {
      title: 'Another area',
      repo: clone,
      area: 'cli',
      priority: 'P0',
    }).id;

    const { c, s } = await admitOne(a);

    expect(new Set(c.calls)).toEqual(new Set([stranded.jobId]));
    expect(jobsOf(apart)).toEqual([]);
    expect(s.outOfOrder).toEqual([]);
    expect(formatSummary(s)).not.toContain('Taken out of order');
    expect(evidence('take').map((t) => [t.ticket, t.pick, t.outOfOrder])).toEqual([
      [a.ticketId, 'resume', null],
      [stranded.ticketId, 'resume', null],
    ]);
  });
});
