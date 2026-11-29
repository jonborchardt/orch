/**
 * Ten more hand-written cross-feature sequences (ticket 0297), each a list of vocabulary
 * operations with every invariant checked after every one (`scenario` in ./ops.ts). Two make one
 * controller pass each (a ticket pass and a queue pass); the rest run in-process at the storage
 * level, with the Git facts the gates read recorded as production records them.
 */
import { describe, expect, it } from 'vitest';

import { ticketKey } from '../../src/core/tickets.ts';
import {
  ciCarriesThroughIntegration,
  REQUIRED_REVIEWERS,
  reviewedHeadRefusal,
  SCOPE_GAP_REASON,
} from '../../src/core/workflow.ts';
import { RUNNER_SESSION, stranded } from '../../src/ops/run.ts';
import { listTickets, showTicket } from '../../src/ops/tickets.ts';
import { eventsOfTypes } from '../../src/storage/events.ts';
import { getJob } from '../../src/storage/jobs.ts';
import { listIntegrations } from '../../src/storage/verification.ts';
import {
  type Act,
  clone,
  done,
  finish,
  jobsOf,
  launcher,
  OTHER,
  SHA,
  status,
  store,
} from '../run-fixture.ts';
import { reviewedHeadFacts } from './invariants.ts';
import { MULTI_OPS, type Scenario, scenario, usedOps } from './ops.ts';
import { approve, CI, ci, merge, passReview, pr, stage, toApprove, toSimplified } from './steps.ts';

const job = (id: string) => getJob(store.db, id);
const ready = () => listTickets(store, { view: 'ready' }).tickets.map((t) => t.id);
const jobOf = (ticket: number) => jobsOf(ticket)[0]?.id ?? '';

/** A full job for `t` to approve, approved with `lines`, delivered, and merged at `SHA`. */
function deliverFull(s: Scenario, t: number, lines: string[], account: (id: string) => void) {
  const id = s.createJob(t);
  s.claim(id);
  toApprove(s, id, SHA);
  account(id);
  approve(s, id, ...lines);
  pr(s, id);
  ci(s, id, SHA);
  return { id, merged: merge(s, id, SHA) };
}

describe('multi-feature sequences', () => {
  it('(1) a box deferred to a follow-up leaves with the merge, and the follow-up becomes ready', () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Two parts', { body: '- [ ] part one\n- [ ] part two\n' });
    const later = s.addTicket('Part two', { body: '- [ ] part two\n' });
    s.depAdd(later, t);
    deliverFull(s, t, [`- [ ] part two — deferred to ${ticketKey(later)}`], () => {
      // Before approval the session ticks what it delivered and moves the rest out.
      s.edit(t, { body: '- [x] part one\n' });
      s.note(t, `part two: deferred to ${ticketKey(later)}`);
      expect(ready()).not.toContain(later);
    });
    expect(status(t)).toBe('done');
    expect(ready()).toContain(later);
  });

  it('(2) a box that does not apply leaves the body, and the merge closes the ticket', () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Either or', {
      body: '- [ ] if slow: cache it\n- [ ] if fast: say so\n',
    });
    const { merged } = deliverFull(
      s,
      t,
      ['- [ ] if slow: cache it — does not apply: it is fast'],
      () => {
        s.edit(t, { body: '- [x] if fast: say so\n' });
        s.note(t, 'if slow: cache it: does not apply: it is fast');
      },
    );
    expect(merged.ticket).toMatchObject({ id: t, status: 'done', completed: true });
  });

  it('(3) a job cancelled while it waits on another ticket frees its ticket, which waits on the same', () => {
    const s = scenario(store, clone);
    const a = s.addTicket('Needs the fix');
    const b = s.addTicket('The fix');
    const id = s.createJob(a, 'fast');
    s.claim(id);
    s.start(id);
    s.wait(id, [b], 'needs the fix first');
    s.dashboard(id, 'cancel', { reason: 'start over after the fix' });
    expect(job(id).status).toBe('cancelled');
    expect(showTicket(store, a).ticket).toMatchObject({ status: 'open', dependsOn: [b] });
    expect(ready()).not.toContain(a);

    s.ticketDone(b, { note: 'fixed by hand' });
    expect(ready()).toContain(a);
    const again = s.createJob(a, 'fast');
    expect(job(again)).toMatchObject({ stage: 'build', status: 'pending' });
  });

  it('(4) accepting a policy on the dashboard returns the job to its stage, and a session continues it', () => {
    const s = scenario(store, clone);
    const id = s.createJob(s.addTicket('New checks'), 'fast');
    s.claim(id);
    s.worktree(id);
    s.start(id);
    s.escalate(id, 'factory.json changed: the verification policy needs a human to accept it');
    s.release(id);
    s.dashboard(id, 'accept-policy');
    expect(job(id)).toMatchObject({ stage: 'build', status: 'pending', ownerSession: null });
    expect(eventsOfTypes(store.db, id, ['policy.authorized'])).toHaveLength(1);
    expect(stranded(store, id)).toBe(true);
    s.claim(id, RUNNER_SESSION);
    s.start(id);
    expect(job(id)).toMatchObject({ stage: 'build', status: 'running' });
  });

  it('(5) the base moves after CI passed: one clean integration carries the pass to approval, and the merge commit is checked', () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Base moves in review');
    const id = s.createJob(t);
    s.claim(id);
    toSimplified(s, id, SHA, CI);
    pr(s, id, CI);
    ci(s, id, SHA, CI);
    s.start(id);
    s.integrate(id, SHA, OTHER);
    expect(ciCarriesThroughIntegration(job(id), OTHER, listIntegrations(store.db, id))).toBe(true);
    for (const reviewer of REQUIRED_REVIEWERS) s.review(id, reviewer, OTHER);
    s.artifact(id, 'round-1/consolidated.md');
    s.complete(id, CI);
    approve(s, id);
    pr(s, id, CI);
    expect(ci(s, id, OTHER, { ...CI, approved: true })).toMatchObject({ stage: 'completed' });
    merge(s, id, OTHER);
    expect(status(t)).toBe('done');
  });

  it('(6) a PR that conflicts is re-landed by a new job, which merges and closes the ticket', async () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Conflicts once');
    const conflicting: Act = (j) => {
      finish(j, { mergeable: 'CONFLICTING' });
    };

    const summary = await s.controllerPass(t, launcher(conflicting, done).launch);

    const [first, second] = jobsOf(t);
    expect(first?.supersededBy).toBe(second?.id);
    expect(summary.tickets[0]).toMatchObject({ outcome: 'done', jobId: second?.id, relands: 1 });
    expect(status(t)).toBe('done');
  });

  it('(7) a needs-human job answered while the queue passed it over is taken again in the same pass', async () => {
    const s = scenario(store, clone);
    const a = s.addTicket('Escalates', { priority: 'P1' });
    const b = s.addTicket('Plain', { priority: 'P2' });
    const escalate: Act = (j) => {
      s.claim(j.id, RUNNER_SESSION);
      s.start(j.id);
      s.escalate(j.id, 'two designs are possible');
    };
    // While B runs, a person answers A on the dashboard.
    const answerA: Act = (j) => {
      s.answer(jobOf(a), 0);
      finish(j);
    };
    const l = launcher(escalate, answerA, done);

    const summary = await s.queuePass(l.launch);

    expect(l.calls.map((c) => c.jobId)).toEqual([jobOf(a), jobOf(b), jobOf(a)]);
    expect(summary.tickets.map((r) => [r.ticketId, r.outcome])).toEqual([
      [b, 'done'],
      [a, 'done'],
    ]);
    expect(jobsOf(a)).toHaveLength(1);
    expect(status(a)).toBe('done');
  });

  it('(8) a ci-authority job merges the base cleanly between simplify and review, and review completes', () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Base moves in pr');
    const id = s.createJob(t);
    s.claim(id);
    toSimplified(s, id, SHA, CI);
    s.start(id);
    s.integrate(id, SHA, OTHER);
    s.artifact(id, 'pr.md');
    s.recordPr(id, 'https://github.com/acme/alpha/pull/1');
    s.complete(id, CI);
    ci(s, id, OTHER, CI);
    const facts = reviewedHeadFacts(listIntegrations(store.db, id), SHA, OTHER);
    expect(reviewedHeadRefusal(1, 'round-1/simplify.md', SHA, OTHER, facts)).toBeNull();
    expect(passReview(s, id, OTHER, CI)).toMatchObject({ stage: 'approve' });
    approve(s, id);
    pr(s, id, CI);
    ci(s, id, OTHER, { ...CI, approved: true });
    merge(s, id, OTHER);
    expect(status(t)).toBe('done');
  });

  it('(9) a scope gap reworks once, the second escalates, and a person resumes it from a terminal', () => {
    const s = scenario(store, clone);
    const id = s.createJob(s.addTicket('Less than asked'));
    s.claim(id);
    toApprove(s, id, SHA);
    s.start(id);
    s.artifact(id, 'decision.md', 'REWORK-BUILD');
    s.rework(id, 'the export is missing');
    expect(job(id)).toMatchObject({ stage: 'build', scopeReworks: 1 });
    s.start(id);
    s.artifact(id, 'build.md', undefined, { head: SHA });
    s.complete(id);
    stage(s, id, 'round-2/simplify-review.md', 'round-2/simplify.md');
    s.start(id);
    for (const reviewer of REQUIRED_REVIEWERS) s.review(id, reviewer);
    s.artifact(id, 'round-2/consolidated.md');
    s.complete(id);
    s.start(id);
    s.rework(id, 'the export is still missing');
    expect(eventsOfTypes(store.db, id, ['job.blocked'])[0]?.payload['reason']).toBe(
      SCOPE_GAP_REASON,
    );
    s.release(id);

    s.factoryResume(id, 'build');
    expect(job(id)).toMatchObject({ stage: 'build', status: 'pending', ownerSession: null });
    s.claim(id, RUNNER_SESSION);
    s.start(id);
  });

  it('(10) a merge that leaves an accounted box unticked is finished from the dashboard', () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Measure', { body: '- [ ] ship it\n- [ ] measure a week\n' });
    const { id, merged } = deliverFull(
      s,
      t,
      ['- [ ] measure a week — needs a week of production data'],
      () => s.edit(t, { body: '- [x] ship it\n- [ ] measure a week\n' }),
    );
    expect(merged.ticket).toMatchObject({ completed: false, remaining: ['measure a week'] });
    expect(showTicket(store, t).finish).toMatchObject({ jobId: id, remaining: ['measure a week'] });

    // "They are done, close" on the ticket's finish panel.
    s.ticketDone(t, { tickAll: true, note: 'measured: fine' });
    expect(showTicket(store, t).ticket).toMatchObject({ status: 'done' });
  });

  it('every operation ticket 0297 added was used by a sequence above (AC4)', () => {
    expect(MULTI_OPS.filter((op) => !usedOps.has(op))).toEqual([]);
  });
});
