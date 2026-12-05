/**
 * The `admission` lines of a run with two tickets in `ci` at once (ticket 0368, decision
 * 2026-12-04-controller-records-waits-and-admission): one line per `ci` visit of each entry, and
 * no reason on the visit of the entry that was never first. Uses tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { RUNNER_SESSION, startSession, type StepTrace } from '../src/ops/run.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { claimJob, releaseJob } from '../src/storage/jobs.ts';
import { clone, store } from './ci-fixture.ts';
import { type Ctx, deliverPr, go, head, toPr } from './drive.ts';
import {
  children,
  evidence,
  failing,
  inCi,
  job,
  jobsOf,
  overlap,
  passing,
  pending,
  QUICK,
  session,
} from './two-fixture.ts';

describe('controller: admission evidence with two entries in ci', () => {
  it('writes one line per visit, and no reason for the entry that was not first', async () => {
    const a = inCi();
    const b = addTicket(store, { title: 'Admitted beside A', repo: clone }).id;
    overlap(2);
    let shaB = '';
    let readsB = 0;
    const c = children(
      // B's first session delivers it: both jobs then wait for a verdict.
      (jobId) => {
        const { token } = claimJob(store, jobId, { session: RUNNER_SESSION });
        const ctx: Ctx = {
          id: jobId,
          token,
          dir: jobArtifactDir(jobId, store.paths),
          wt: job(jobId).worktreePath ?? '',
        };
        toPr(store, ctx);
        deliverPr(store, ctx);
        go(store, ctx, 'start');
        shaB = head(ctx.wt);
        pending(shaB);
        releaseJob(store, jobId, { token });
        return undefined;
      },
      // Its later ones move nothing; A's verdict passes once B's visit is over.
      () => {
        passing(a.sha);
        return undefined;
      },
    );
    const onStep = (s: StepTrace) => {
      // B's second read finds a failed check: its visit ends while A is still first, and waiting.
      if (s.ticketId === b && s.op === 'ci' && ++readsB === 2) failing(shaB);
    };

    const s = await startSession(
      store,
      { mode: 'queue', repo: clone },
      { launch: c.launch, ...QUICK, onStep },
    );

    const [jobB] = jobsOf(b);
    expect(s.tickets.find((t) => t.ticketId === a.ticketId)).toMatchObject({ outcome: 'done' });
    const visits = evidence('admission');
    expect(visits.every((v) => v.session === session().id)).toBe(true);
    // A's one visit: B was admitted during it.
    const ofA = visits.filter((v) => v.ticket === a.ticketId);
    expect(ofA).toMatchObject([{ job: a.jobId, admitted: true }]);
    // B's one visit, never the first entry: admission was not evaluated for it.
    const ofB = visits.filter((v) => v.ticket === b);
    expect(ofB).toEqual([
      expect.objectContaining({ job: jobB?.id, admitted: false, refusedBy: [] }),
    ]);
    expect(ofB[0]?.reads).toBeGreaterThanOrEqual(2);
  });
});
