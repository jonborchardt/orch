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
import { appendEvent } from '../../src/storage/events.ts';
import { getJob } from '../../src/storage/jobs.ts';
import { jobs, tickets } from '../../src/storage/schema.ts';
import { makeRepo, type TempStore, tempStore } from '../helpers.ts';
import { checkInvariants, INVARIANTS } from './invariants.ts';
import { type Scenario, scenario } from './ops.ts';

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

  it('I4: an in-progress ticket without an unfinished job is one orch do can take', () => {
    const started = s.addTicket('Started by hand');
    s.lifecycle(started, 'start');
    expect(broken()).toEqual([]);

    const cancelled = s.addTicket('Cancelled under it');
    const id = s.createJob(cancelled);
    s.claim(id);
    s.cancel(id, 'no');
    expect(broken()).toEqual([]);
    setTicket(cancelled, { status: 'in-progress' });
    expect(broken()).toEqual([[INVARIANTS.I4, subject(cancelled)]]);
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
