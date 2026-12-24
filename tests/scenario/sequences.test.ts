/**
 * Hand-written cross-feature sequences (ticket 0260): each is a list of vocabulary operations,
 * with every invariant checked after every one (`scenario` in ./ops.ts). The store, the policy
 * repository, and the scripted Claude child come from tests/run-fixture.ts; a sequence makes
 * at most one controller pass (and an `orch resume` of it), and everything else runs in-process.
 */
import { describe, expect, it } from 'vitest';

import { tickBoxes, ticketKey } from '../../src/core/tickets.ts';
import { REQUIRED_REVIEWERS } from '../../src/core/workflow.ts';
import { currentChoices } from '../../src/ops/actions.ts';
import { RUNNER_SESSION, stranded } from '../../src/ops/run.ts';
import { runnerSlots } from '../../src/ops/runner-state.ts';
import { listTickets, showTicket } from '../../src/ops/tickets.ts';
import { getJob } from '../../src/storage/jobs.ts';
import { waitingOn } from '../../src/storage/tickets.ts';
import {
  type Act,
  clone,
  done,
  jobsOf,
  launcher,
  OTHER,
  SHA,
  status,
  store,
} from '../run-fixture.ts';
import {
  CHILDREN_OPS,
  ENDING_OPS,
  MULTI_OPS,
  N_OPS,
  OP_NAMES,
  type Scenario,
  scenario,
  RETAKE_OPS,
  SETTING_OPS,
  TWO_OPS,
  usedOps,
} from './ops.ts';
import { TREE_MATCHES } from '../helpers.ts';
import { PR, stage } from './steps.ts';

/** GitHub merged the head the passing CI verdict was read for. */
const MERGE = { head: '', mergeCommit: OTHER, verified: true, reason: null, ...TREE_MATCHES };
const body = (ticket: number) => showTicket(store, ticket).ticket.body;
const job = (id: string) => getJob(store.db, id);

/** The delivery stages: a recorded PR, then GitHub's passing verdict for `SHA`. */
function deliver(s: Scenario, id: string) {
  s.start(id);
  s.artifact(id, 'pr.md');
  s.recordPr(id, PR);
  s.complete(id);
  s.start(id);
  s.recordCi(id, 'pending', SHA);
  s.recordCi(id, 'passing', SHA);
  return s.complete(id);
}

describe('cross-feature sequences', () => {
  it('a ticket with a checklist goes through a full job to a verified merge, which closes it (AC5 a)', () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Checklist', {
      body: '## What\n\n- [ ] ship it\n- [ ] old box\n- [ ] later box\n',
    });
    const id = s.createJob(t);
    s.claim(id);
    stage(s, id, 'spec.md', 'spec-review-1.md');
    stage(s, id, 'build.md');
    stage(s, id, 'round-1/simplify-review.md', 'round-1/simplify.md');
    s.start(id);
    for (const reviewer of REQUIRED_REVIEWERS) s.review(id, reviewer);
    s.artifact(id, 'round-1/consolidated.md');
    s.complete(id);

    // The three ways a box leaves the checklist before approval: ticked, not applicable (gone,
    // with the note approval looks for), deferred (gone, with a note naming the follow-up).
    s.edit(t, { body: tickBoxes(body(t), [1]) });
    s.edit(t, { body: body(t).replace('- [ ] old box\n', '') });
    s.note(t, 'old box: does not apply: the old page is gone');
    const later = s.addTicket('Later box', { body: '- [ ] later box\n' });
    s.edit(t, { body: body(t).replace('- [ ] later box\n', '') });
    s.note(t, `later box: deferred to ${ticketKey(later)}`);

    stage(s, id, 'decision.md');
    expect(deliver(s, id)).toMatchObject({ stage: 'completed', status: 'completed' });
    expect(status(t)).toBe('in-progress');

    s.claim(id);
    const merged = s.recordMerge(id, { ...MERGE, head: SHA });
    s.release(id);

    expect(merged.ticket).toMatchObject({ id: t, status: 'done', completed: true });
    expect(status(t)).toBe('done');
    expect(status(later)).toBe('open');
  });

  it('a job waits on another ticket, is stranded once that ticket is done, and resumes (AC5 b)', () => {
    const s = scenario(store, clone);
    const a = s.addTicket('Needs the flake fixed');
    const b = s.addTicket('Fix the flake');
    const c = s.addTicket('Also needs it');
    s.depAdd(c, b);
    const id = s.createJob(a, 'fast');
    s.claim(id);
    s.start(id);

    s.wait(id, [b], 'fix the flake first');
    expect(waitingOn(store.db, job(id))).toEqual([b]);
    expect(stranded(store, id)).toBe(false);
    s.depRemove(c, b);

    s.ticketDone(b, { note: 'fixed by hand' });
    expect(waitingOn(store.db, job(id))).toEqual([]);
    expect(stranded(store, id)).toBe(true);

    s.resumeJob(id);
    s.start(id);
    expect(job(id)).toMatchObject({ stage: 'build', status: 'running' });
  });

  it('a person answers a ticket decision: the job is cancelled and the ticket decided in one write (0374 AC17)', () => {
    const s = scenario(store, clone);
    const pick = (id: string, kind: string) =>
      currentChoices(store, job(id))?.findIndex((c) => c.kind === kind) ?? -1;
    const escalated = (t: number) => {
      const id = s.createJob(t);
      s.claim(id);
      s.start(id);
      // No choice recorded: the escalation still offers the ticket decisions.
      s.escalate(id, 'this is a manual exercise, not a code change');
      return id;
    };

    const split = s.addTicket('A manual exercise', {
      body: '- [x] written\n- [ ] run it by hand\n',
    });
    const first = escalated(split);
    s.answer(first, pick(first, 'split'));
    expect(job(first).status).toBe('cancelled');
    expect(showTicket(store, split).ticket.status).toBe('done');
    expect(body(split)).toMatch(/- \[x\] run it by hand \(moved to \d{4}\)/);

    const asked = s.addTicket('A decision');
    const second = escalated(asked);
    s.answer(second, pick(second, 'question'));
    expect(showTicket(store, asked).ticket).toMatchObject({ status: 'open', type: 'question' });
    expect(listTickets(store, { view: 'ready' }).tickets.map((x) => x.id)).not.toContain(asked);
  });

  it('a controller pass escalates with choices, a person answers on the dashboard, and the job continues (AC5 c)', async () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Two designs');
    const escalate: Act = (j) => {
      s.claim(j.id, RUNNER_SESSION);
      s.start(j.id);
      s.escalate(j.id, 'two designs are possible', [
        { kind: 'resume', to: 'spec', label: 'Rewrite the spec' },
        { kind: 'cancel', label: 'Drop the job' },
      ]);
    };

    const summary = await s.controllerPass(t, launcher(escalate).launch);

    expect(summary.tickets.map((r) => r.outcome)).toEqual(['needs-human']);
    const id = jobsOf(t)[0]?.id ?? '';
    // The recorded choices keep their indexes; the ticket decisions follow (ticket 0374).
    expect(currentChoices(store, job(id))?.map((c) => c.label)).toEqual([
      'Rewrite the spec',
      'Drop the job',
      `Close ticket ${ticketKey(t)} as done`,
      `Drop ticket ${ticketKey(t)}`,
      `Make ticket ${ticketKey(t)} a question for a person`,
    ]);

    s.answer(id, 0);
    expect(job(id)).toMatchObject({ stage: 'spec', status: 'pending', ownerSession: null });
    expect(stranded(store, id)).toBe(true);
    s.claim(id);
    s.start(id);
    expect(job(id)).toMatchObject({ stage: 'spec', status: 'running' });
    // The pass and the operations its child made are one numbered sequence.
    expect(s.steps.slice(1, 3)).toEqual([
      `2. controllerPass(${String(t)}, <fn>)`,
      `3. claim("${id}", "${RUNNER_SESSION}")`,
    ]);
  });

  it('a merge that leaves a box unticked keeps the ticket open until the box is split off', () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Two boxes', { body: '- [ ] shipped\n- [ ] not yet\n' });
    const id = s.createJob(t, 'fast');
    s.claim(id);
    stage(s, id, 'build.md');
    deliver(s, id);
    s.edit(t, { body: tickBoxes(body(t), [1]) });

    s.claim(id);
    const merged = s.recordMerge(id, { ...MERGE, head: SHA });
    s.release(id);
    expect(merged.ticket).toMatchObject({ completed: false, remaining: ['not yet'] });
    expect(showTicket(store, t).finish).toMatchObject({ jobId: id, remaining: ['not yet'] });

    const followUp = s.split(t) ?? 0;
    expect(status(t)).toBe('done');
    expect(showTicket(store, followUp).ticket).toMatchObject({ status: 'open', ready: true });
  });

  it('a lapsed lease, a failed stage, an escalation its owner resumes, and a cancel never strand the ticket', () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Rough ride');
    s.lifecycle(t, 'start');
    const id = s.createJob(t);
    s.claim(id, 'first');
    s.start(id);

    s.expireLease(id);
    expect(stranded(store, id)).toBe(true);
    s.resumeJob(id, 'second');
    expect(job(id)).toMatchObject({ status: 'pending', ownerSession: 'second' });

    s.start(id);
    s.fail(id, 'the build broke');
    s.resumeJob(id, 'second');
    s.start(id);
    s.escalate(id, 'needs a decision');
    s.resume(id, 'spec');
    expect(job(id)).toMatchObject({ stage: 'spec', status: 'pending' });

    s.cancel(id, 'not worth it');
    expect(status(t)).toBe('open');
    expect(listTickets(store, { view: 'ready' }).tickets.map((x) => x.id)).toContain(t);
  });

  it('a failed job its session released is still picked up (ticket 0305)', () => {
    const s = scenario(store, clone);
    const id = s.createJob(s.addTicket('Fails and lets go'));
    s.claim(id);
    s.start(id);
    s.fail(id, 'the build broke');
    s.release(id);
    expect(stranded(store, id)).toBe(true);
  });

  it('an interrupted job a second session released is still picked up (ticket 0305)', () => {
    const s = scenario(store, clone);
    const id = s.createJob(s.addTicket('Interrupted and let go'));
    s.claim(id, 'first');
    s.start(id);
    s.expireLease(id);
    s.claim(id, 'second');
    s.release(id);
    expect(job(id)).toMatchObject({ status: 'interrupted', ownerSession: null });
    expect(stranded(store, id)).toBe(true);
  });

  it('orch stop during a child keeps its ticket in flight; stop next and resume continue it (ticket 0288)', async () => {
    const s = scenario(store, clone);
    const t = s.addTicket('Stopped and resumed');
    // A child that runs until it is killed, while `orch stop` arrives from a terminal.
    const stopping = launcher();
    const hang = stopping.launch;
    stopping.launch = (input) => {
      const child = hang(input);
      s.stop('now');
      let end: (e: { code: null; signal: string; error: null }) => void = () => undefined;
      const done = new Promise<{ code: null; signal: string; error: null }>((r) => (end = r));
      return {
        ...child,
        done,
        kill: () => {
          end({ code: null, signal: 'SIGTERM', error: null });
        },
      };
    };
    const record = () => runnerSlots(store.paths).flatMap((x) => (x.session ? [x.session] : []));

    const stopped = await s.controllerPass(t, stopping.launch);

    const id = jobsOf(t)[0]?.id ?? '';
    expect(stopped).toMatchObject({ stopped: true });
    expect(record()).toMatchObject([
      { finished: null, inFlight: [{ ticketId: t, jobId: id }], children: [] },
    ]);

    // Recorded for the interrupted session; nothing changes in it.
    expect(s.stop('next').message).toMatch(/Recorded for the interrupted session/);
    expect(record()).toMatchObject([{ finished: null, inFlight: [{ ticketId: t, jobId: id }] }]);

    const l = launcher(done);
    const resumed = await s.resumePass(l.launch);

    expect(l.calls.map((c) => c.jobId)).toEqual([id]);
    expect(resumed.tickets.map((r) => [r.ticketId, r.outcome])).toEqual([[t, 'done']]);
    expect(record()).toMatchObject([{ inFlight: [], attempts: { [String(t)]: 1 } }]);
    expect(record()[0]?.finished).not.toBeNull();
  });

  it('every operation of the vocabulary was used by a sequence above (AC4)', () => {
    // The operations ticket 0297 added are used, and checked, in multi.test.ts.
    // And the one ticket 0352 added, in two.test.ts.
    // And the ones ticket 0317 added, in endings.test.ts; the one ticket 0482 added, in n.test.ts;
    // the one ticket 0483 added, in children.test.ts; the one ticket 0485 added, in setting.test.ts.
    const elsewhere = [
      ...MULTI_OPS,
      ...TWO_OPS,
      ...ENDING_OPS,
      ...N_OPS,
      ...CHILDREN_OPS,
      ...SETTING_OPS,
      ...RETAKE_OPS,
    ];
    const here = OP_NAMES.filter((op) => !elsewhere.includes(op));
    expect([...usedOps].sort()).toEqual(here.sort());
  });
});
