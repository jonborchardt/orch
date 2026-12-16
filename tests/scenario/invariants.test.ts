/**
 * `checkInvariants` (ticket 0260): each invariant reports the violating state, built with row
 * writes production would never make, and stays silent on the matching legal state; a broken
 * sequence names the invariant, the offender, and the operations that led to it.
 */
import { join } from 'node:path';

import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ticketKey } from '../../src/core/tickets.ts';
import { now } from '../../src/core/workflow.ts';
import { currentChoices } from '../../src/ops/actions.ts';
import { DISCARDED_REASON } from '../../src/ops/run.ts';
import { type RunnerSession, writeSession } from '../../src/ops/runner-state.ts';
import { appendEvent } from '../../src/storage/events.ts';
import { getJob, releaseJob, resumeJob } from '../../src/storage/jobs.ts';
import { jobs, tickets } from '../../src/storage/schema.ts';
import { makeRepo, type TempStore, tempStore } from '../helpers.ts';
import { checkInvariants, INVARIANTS, unansweredEscalation } from './invariants.ts';
import { type Scenario, scenario } from './ops.ts';
import { decision } from './steps.ts';

const HEAD = 'a'.repeat(40);
let repo: string;
let store: TempStore;
let s: Scenario;

beforeAll(() => {
  repo = makeRepo('git@github.com:acme/alpha.git');
});
beforeEach(() => {
  store = tempStore();
  s = scenario(store, repo);
});
afterEach(() => {
  store.cleanup();
});

const broken = () => checkInvariants(store).map((v) => [v.invariant, v.subject]);
const setJob = (id: string, patch: Partial<typeof jobs.$inferInsert>) =>
  store.db.update(jobs).set(patch).where(eq(jobs.id, id)).run();
const setTicket = (id: number, patch: Partial<typeof tickets.$inferInsert>) =>
  store.db.update(tickets).set(patch).where(eq(tickets.id, id)).run();
const subject = (ticket: number) => `ticket ${ticketKey(ticket)}`;
/** A finished job whose PR merged at the head its passing CI verdict was read for. */
const MERGED = {
  stage: 'completed',
  status: 'completed',
  prUrl: 'https://github.com/acme/alpha/pull/1',
  prState: 'merged',
  ciStatus: 'passing',
  ciHead: HEAD,
} as const;

describe('checkInvariants', () => {
  it('I1: a done ticket needs the event that closed it', () => {
    const closed = s.addTicket('Closed by a person');
    s.ticketDone(closed, { note: 'done by hand' });
    expect(broken()).toEqual([]);

    const flipped = s.addTicket('Flipped to done');
    setTicket(flipped, { status: 'done' });
    expect(broken()).toEqual([[INVARIANTS.I1, subject(flipped)]]);
  });

  it('I2: a merged job needs a pr.merged event for its passing CI head', () => {
    const id = s.createJob(s.addTicket('Merged'));
    setJob(id, {
      stage: 'completed',
      status: 'completed',
      prUrl: 'https://github.com/acme/alpha/pull/1',
      prState: 'merged',
      ciStatus: 'passing',
      ciHead: HEAD,
    });
    expect(broken()).toEqual([[INVARIANTS.I2, id]]);

    // Evidence of another head is not evidence of the verified one, whatever its flag claims.
    const merged = { ok: true, mergeCommit: 'c'.repeat(40), verified: true };
    appendEvent(store.db, id, 'pr.merged', { ...merged, head: 'b'.repeat(40) }, null, now());
    expect(broken()).toEqual([[INVARIANTS.I2, id]]);

    appendEvent(store.db, id, 'pr.merged', { ...merged, head: HEAD }, null, now());
    expect(broken()).toEqual([]);
  });

  it('I3: an unfinished job is picked up, waits on something named, or asks a person', () => {
    const id = s.createJob(s.addTicket('Parked nowhere'));
    // Pending and unowned: the queue takes it (`stranded`).
    expect(broken()).toEqual([]);
    s.claim(id);
    s.start(id);
    s.escalate(id, 'which way?');
    s.release(id);
    // Needs-human with the default choices.
    expect(broken()).toEqual([]);

    setJob(id, { stage: 'build', status: 'blocked' });
    expect(broken()).toEqual([[INVARIANTS.I3, id]]);
  });

  it('an in-progress ticket without an unfinished job breaks nothing (I4 retired, 0316)', () => {
    const started = s.addTicket('Started by hand');
    s.lifecycle(started, 'start');
    expect(broken()).toEqual([]);

    // Blocked after the start (0315): it waits as an open blocked ticket does.
    s.depAdd(started, s.addTicket('Arrives later'));
    expect(broken()).toEqual([]);

    const cancelled = s.addTicket('Cancelled under it');
    const id = s.createJob(cancelled);
    s.claim(id);
    s.cancel(id, 'no');
    expect(broken()).toEqual([]);
    // Started again by hand: `orch do` gives it a new job.
    setTicket(cancelled, { status: 'in-progress' });
    expect(broken()).toEqual([]);
  });

  it('I5: a lease is whole or absent, and a ticket has one unfinished job', () => {
    const t = s.addTicket('One owner');
    const id = s.createJob(t);
    s.claim(id);
    expect(broken()).toEqual([]);

    setJob(id, { ownerToken: null });
    expect(broken()).toEqual([[INVARIANTS.I5, id]]);
    s.claim(id);
    expect(broken()).toEqual([]);

    // A second unfinished job: the partial unique index refuses the row itself.
    const copy = { ...getJob(store.db, id), id: 'job-ffffffff' };
    let refused: unknown;
    try {
      store.db.insert(jobs).values(copy).run();
    } catch (err) {
      refused = (err as Error).cause;
    }
    expect(String(refused)).toMatch(/UNIQUE constraint failed: jobs\.ticketId/);
    // Without the index (this test's own database), the invariant is what reports it.
    store.db.run(sql`DROP INDEX jobs_active_ticket_idx`);
    store.db.insert(jobs).values(copy).run();
    expect(broken()).toEqual([[INVARIANTS.I5, subject(t)]]);
  });

  it('I6: an open ticket is blocked only by what an operation can remove', () => {
    const blocker = s.addTicket('Blocker');
    const blocked = s.addTicket('Blocked');
    s.depAdd(blocked, blocker);
    expect(broken()).toEqual([]);

    setTicket(blocker, { repoPath: join(repo, 'gone') });
    expect(broken()).toEqual([[INVARIANTS.I6, subject(blocker)]]);
  });

  it('I3 (0297): a needs-human job is offered a choice that continues it, not only Cancel', () => {
    const id = s.createJob(s.addTicket('Asks a person'));
    s.claim(id);
    s.start(id);
    s.escalate(id, 'which way?');
    const job = getJob(store.db, id);
    expect(unansweredEscalation(job, currentChoices(store, job))).toBeNull();
    expect(broken()).toEqual([]);

    expect(unansweredEscalation(job, [])).toMatchObject({ invariant: INVARIANTS.I3, subject: id });
    const onlyCancel = [{ kind: 'cancel' as const, label: 'Cancel' }];
    expect(unansweredEscalation(job, onlyCancel)).toMatchObject({ subject: id });
    // Outside needs-human nobody is asked, so no choice is needed.
    expect(unansweredEscalation({ ...job, stage: 'build' }, [])).toBeNull();
  });

  it('I7: a merged ticket checklist still passes the approval rule against decision.md', () => {
    const t = s.addTicket('Boxes', { body: '- [ ] shipped\n- [ ] later\n- [ ] moot\n' });
    const id = s.createJob(t);
    s.claim(id);
    setJob(id, { stage: 'approve', status: 'running' });
    const text = decision('- [ ] later — deferred to 0009', '- [ ] moot — does not apply: no');
    s.artifact(id, 'decision.md', undefined, { text });
    setJob(id, MERGED);
    const merged = { ok: true, mergeCommit: 'c'.repeat(40), verified: true, head: HEAD };
    appendEvent(store.db, id, 'pr.merged', merged, null, now());
    // "shipped" is neither ticked nor accounted for; "later" and "moot" should have left the body.
    expect(broken()).toEqual([[INVARIANTS.I7, subject(t)]]);
    expect(checkInvariants(store)[0]?.detail).toContain('"shipped", "later", "moot"');

    setTicket(t, { body: '- [x] shipped\n- [ ] moot\n' });
    expect(broken()).toEqual([[INVARIANTS.I7, subject(t)]]);
    s.edit(t, { body: '- [x] shipped\n' });
    expect(broken()).toEqual([]);
    // A job with no decision.md (a fast job's approval is build.md) is not checked.
    const fast = s.addTicket('Fast', { body: '- [ ] open\n' });
    const f = s.createJob(fast, 'fast');
    setJob(f, { ...MERGED, ownerSession: null, ownerToken: null, leaseExpiresAt: null });
    appendEvent(store.db, f, 'pr.merged', merged, null, now());
    expect(broken()).toEqual([]);
  });

  it('I8: a person answered escalation leaves needs-human and is released', () => {
    const policy = s.createJob(s.addTicket('Policy'), 'fast');
    s.claim(policy);
    s.start(policy);
    s.escalate(policy, 'the verification policy changed; a human accepts it');
    s.release(policy);
    expect(broken()).toEqual([]);
    appendEvent(
      store.db,
      policy,
      'policy.authorized',
      { head: HEAD, source: 'dashboard' },
      null,
      now(),
    );
    expect(broken()).toEqual([[INVARIANTS.I8, policy]]);
    // Answered for real: the job returns to build, released.
    s.answer(policy, 0);
    expect(getJob(store.db, policy)).toMatchObject({ stage: 'build', ownerSession: null });

    const spec = s.createJob(s.addTicket('Terminal'));
    s.claim(spec);
    s.start(spec);
    s.escalate(spec, 'the spec needs a person');
    s.release(spec);
    const { token } = resumeJob(store, spec, { session: 'terminal', to: 'spec', source: 'cli' });
    expect(broken()).toEqual([[INVARIANTS.I8, spec]]);
    releaseJob(store, spec, { token });
    expect(broken()).toEqual([]);
  });

  it('I9: needs-human only where production says a person must decide', () => {
    const H2 = 'c'.repeat(40);
    // From ci: a plain failure needs a person; one the base shares does not.
    const ci = (title: string, outcome: string) => {
      const id = s.createJob(s.addTicket(title), 'fast');
      s.claim(id);
      s.start(id);
      s.artifact(id, 'build.md');
      s.complete(id);
      s.start(id);
      s.artifact(id, 'pr.md');
      s.recordPr(id, `https://github.com/acme/alpha/pull/${title}`);
      s.complete(id);
      s.start(id);
      s.recordCi(id, 'failing', HEAD, { outcome });
      return id;
    };
    s.escalate(ci('1', 'failing'), 'rerun budget used');
    const base = ci('2', 'base-failing');
    // From review: verdicts for a head that follows simplify.md's by a clean or an edited merge.
    const review = (title: string, material: string[]) => {
      const id = s.createJob(s.addTicket(title));
      s.claim(id);
      setJob(id, { stage: 'simplify', status: 'running', round: 1 });
      s.artifact(id, 'round-1/simplify.md', undefined, { head: HEAD });
      setJob(id, { stage: 'review' });
      s.integrate(id, HEAD, H2, material);
      s.review(id, 'security', H2);
      return id;
    };
    s.escalate(review('edited', ['src/a.ts']), 'merge edits need a person');
    const clean = review('clean', []);
    // From approve: one clean integration carries the CI pass, a second does not.
    const approve = (title: string) => {
      const id = s.createJob(s.addTicket(title));
      s.claim(id);
      setJob(id, { stage: 'approve', status: 'running', ciStatus: 'passing', ciHead: HEAD });
      s.artifact(id, 'decision.md');
      s.integrate(id, HEAD, H2);
      return id;
    };
    const twice = approve('twice');
    s.integrate(twice, H2, 'e'.repeat(40));
    s.escalate(twice, 'CI passed for another head');
    const once = approve('once');
    expect(broken()).toEqual([]);

    for (const id of [base, clean, once]) {
      expect(() => {
        s.escalate(id, 'a person decides');
      }).toThrow(new RegExp(`Invariant ${INVARIANTS.I9} broken by ${id}`));
    }
    expect(broken().sort()).toEqual([base, clean, once].map((id) => [INVARIANTS.I9, id]).sort());
  });

  it('I10: a session holds at most two tickets in flight, and a finished one none', () => {
    const at = now();
    const session: RunnerSession = {
      pid: 2 ** 31 - 1,
      startedAt: at,
      beatAt: at,
      mode: 'queue',
      repo: null,
      ticket: null,
      inFlight: [{ ticketId: 1, pick: 'ready', jobId: null }],
      children: [],
      results: [],
      skipped: [],
      finished: null,
    };
    writeSession(store.paths, session);
    expect(broken()).toEqual([]);
    const two = [...session.inFlight, { ticketId: 2, pick: 'ready' as const, jobId: null }];
    writeSession(store.paths, { ...session, inFlight: two });
    expect(broken()).toEqual([]);
    const three = [...two, { ticketId: 3, pick: 'ready' as const, jobId: null }];
    writeSession(store.paths, { ...session, inFlight: three });
    expect(broken()).toEqual([[INVARIANTS.I10, 'session every repository']]);
    writeSession(store.paths, { ...session, finished: { at, reason: 'done' } });
    expect(broken()).toEqual([[INVARIANTS.I10, 'session every repository']]);
    // A session `orch stop` discarded keeps its entries: they never got a result.
    writeSession(store.paths, { ...session, finished: { at, reason: DISCARDED_REASON } });
    expect(broken()).toEqual([]);
    writeSession(store.paths, { ...session, inFlight: [], finished: { at, reason: 'done' } });
    expect(broken()).toEqual([]);
  });

  it('a broken sequence names the invariant, the offender, and the numbered operations (AC6)', () => {
    const t = s.addTicket('Breaks');
    const id = s.createJob(t);
    s.claim(id);
    // What no operation does: the job is parked in a status nothing reads.
    setJob(id, { status: 'blocked', ownerSession: null, ownerToken: null, leaseExpiresAt: null });

    let message = '';
    try {
      s.note(t, 'still fine?');
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message.split('\n')).toEqual([
      expect.stringMatching(
        new RegExp(`^Invariant ${INVARIANTS.I3} broken by ${id}: it is spec/blocked`),
      ),
      'Operations that led to it:',
      '1. addTicket("Breaks")',
      `2. createJob(${String(t)})`,
      `3. claim("${id}")`,
      `4. note(${String(t)}, "still fine?")`,
    ]);
  });
});
