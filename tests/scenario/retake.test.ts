/**
 * A person's answer gives a budget-spent ticket one more attempt in the same session, and only
 * one (ticket 0620, decision 2026-12-24-an-answer-reopens-a-spent-budget), as vocabulary
 * operations with every invariant checked after each one.
 */
import { describe, expect, it } from 'vitest';

import { nextRetake, RUNNER_SESSION } from '../../src/ops/run.ts';
import { getJob } from '../../src/storage/jobs.ts';
import { type Act, clone, jobsOf, lastSession, launcher, store } from '../run-fixture.ts';
import { RETAKE_OPS, scenario, usedOps } from './ops.ts';

describe('a budget-spent ticket a person answered', () => {
  it('is taken once more by the same session, and not again without a new answer', async () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Base branch missing');
    const id = s.createJob(t, 'fast');
    s.claim(id, RUNNER_SESSION);
    s.start(id);
    s.escalate(id, 'its base branch is not on origin');
    s.release(id);
    // The session stopped on it three times and was killed.
    s.spentEntry(t);
    // The person pushes the branch and resumes the job.
    s.factoryResume(id, 'build');

    const stopsAgain: Act = (j) => {
      s.claim(j.id, RUNNER_SESSION);
      s.start(j.id);
      s.escalate(j.id, 'its base branch is still not on origin');
    };
    const l = launcher(stopsAgain);
    const summary = await s.resumePass(l.launch);

    // Taken again although its attempts were at the budget: 3 -> 4.
    expect(l.calls.map((c) => c.jobId)).toEqual([id]);
    expect(jobsOf(t)).toHaveLength(1);
    expect(summary.tickets.map((r) => [r.ticketId, r.outcome])).toEqual([[t, 'needs-human']]);
    const record = lastSession();
    expect(record?.attempts).toEqual({ [String(t)]: 4 });
    // It stopped at needs-human again with no new answer: the session did not take it a fifth
    // time, and its record takes nothing more.
    expect(getJob(store.db, id).stage).toBe('needs-human');
    expect(summary.spent).toEqual([{ ticketId: t, attempts: 4 }]);
    expect(record === null ? 'no record' : nextRetake(store, record, undefined)).toBeNull();
  });

  it('uses the operation ticket 0620 added', () => {
    expect(RETAKE_OPS.filter((op) => !usedOps.has(op))).toEqual([]);
  });
});
