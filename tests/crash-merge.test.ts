/**
 * Crash consistency of `mergeJob` (ticket 0262, docs/development.md "Crash-consistency tests"):
 * each test runs the merge, crashes it at one boundary after the side effect happened, and runs it
 * again. The crash is `mergeJob`'s test-only `fault` parameter, or, inside a storage transaction,
 * a `RAISE(ABORT)` trigger in the test's own database. A thrown fault unwinds `withLease`, which a
 * dead process would not, so every re-run first re-claims the job as the crashed session.
 * Uses tests/ci-fixture.ts.
 */
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { resumeFactoryJob } from '../src/ops/factory.ts';
import { type MergeFault, mergeJob } from '../src/ops/merge.ts';
import { showTicket, ticketHistory } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, predecessorsOf } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { listIntegrations } from '../src/storage/verification.ts';
import { advanceBase, behind, clone, completed, ghCalls, job, shim, store } from './ci-fixture.ts';
import { type Ctx, head, SESSION } from './drive.ts';
import { gitIn } from './helpers.ts';

const crashAt = (at: MergeFault) => (point: MergeFault) => {
  if (point === at) throw new Error(`crash at ${at}`);
};
const merge = (c: Ctx, fault?: (at: MergeFault) => void) =>
  mergeJob(store, c.id, { session: 'merger' }, fault);
/** What a re-run starts from: the crashed session still holds the lease (a dead process never released it). */
const rerun = (c: Ctx) => {
  claimJob(store, c.id, { session: 'merger', leaseMinutes: 10 });
  return merge(c);
};
const events = (c: Ctx, type: string) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === type);
const ticketEvents = (id: number, type: string) =>
  ticketHistory(store, id, { limit: 1000 }).filter((e) => e.type === type);
const allJobs = () => store.db.select().from(jobs).all();
const integrated = (c: Ctx) =>
  listIntegrations(store.db, c.id).filter((i) => i.status === 'merged');

/** A transaction that does `when` aborts until the returned function drops the trigger. */
function abortOn(when: string): () => void {
  store.db.run(
    sql.raw(`CREATE TRIGGER crash BEFORE ${when} BEGIN SELECT RAISE(ABORT, 'crash'); END`),
  );
  return () => {
    store.db.run(sql.raw('DROP TRIGGER crash'));
  };
}

/** Boundary 1 up to the crash: the base's merge commit exists, the job was never reopened. */
function crashedAfterBaseMerge(): { c: Ctx; merged: string } {
  const { c, h1 } = completed();
  advanceBase();
  const tip = head(clone);
  behind(h1, 1);
  expect(() => merge(c, crashAt('base-integrated'))).toThrow('crash at base-integrated');
  const merged = head(c.wt);
  expect(gitIn(c.wt, 'rev-list', '--parents', '-n', '1', merged).split(' ')).toEqual([
    merged,
    h1,
    tip,
  ]);
  expect(integrated(c)).toHaveLength(1);
  expect(job(c)).toMatchObject({ stage: 'completed', status: 'completed' });
  expect(events(c, 'job.reopened')).toHaveLength(0);
  return { c, merged };
}

describe('mergeJob crashed at a boundary and run again', () => {
  it('boundary 1: a crash after the base merge never merges twice, and the re-run strands the job', () => {
    const { c, merged } = crashedAfterBaseMerge();
    const r = rerun(c);
    // Invariants.
    expect(head(c.wt)).toBe(merged);
    expect(integrated(c)).toHaveLength(1);
    expect(ghCalls('merge')).toHaveLength(0);
    expect(job(c).ownerToken).toBeNull();
    // What the re-run did: stranded. The merge commit stays unpushed and the job completed.
    expect(listIntegrations(store.db, c.id)[0]?.status).toBe('up-to-date');
    expect(r.outcome).toBe('error');
    expect(r.reason).toMatch(/GitHub and origin disagree/);
    expect(job(c)).toMatchObject({ stage: 'completed', status: 'completed' });
    expect(events(c, 'job.reopened')).toHaveLength(0);
  });

  // Expected to fail until ticket 0306 is fixed; that fix turns this into a plain `it`.
  it.fails('boundary 1: the re-run reopens the job at the merge commit (ticket 0306)', () => {
    const { c, merged } = crashedAfterBaseMerge();
    const r = rerun(c);
    expect(r.outcome).toBe('base-moved');
    expect(job(c)).toMatchObject({ stage: 'pr', status: 'pending' });
    const reopened = events(c, 'job.reopened');
    expect(reopened).toHaveLength(1);
    expect(reopened[0]?.payload['mergeHead']).toBe(merged);
  });

  it('boundary 2: a crash after the re-land job was created leaves one re-land, resumable', () => {
    const { c, h1, ticketId } = completed();
    shim.write({ prs: shim.read().prs.map((p) => ({ ...p, mergeable: 'CONFLICTING' })) });
    expect(() => merge(c, crashAt('reland-created'))).toThrow('crash at reland-created');
    expect(allJobs()).toHaveLength(2);
    const created = allJobs().find((j) => j.id !== c.id);
    expect(job(c).supersededBy).toBe(created?.id);
    expect(predecessorsOf(store.db, created?.id ?? '').map((j) => j.id)).toEqual([c.id]);
    expect(created).toMatchObject({ ticketId, worktreePath: null, ownerToken: null });

    const r = rerun(c);
    expect(r).toMatchObject({ outcome: 'blocked', code: 'superseded', relandJob: created?.id });
    expect(allJobs()).toHaveLength(2);
    expect(ghCalls('merge')).toHaveLength(0);
    // A refusal writes nothing, the lease included: the dead session's lease lapses on its own.
    expect(job(c).ownerSession).toBe('merger');

    const resume = () =>
      resumeFactoryJob(store, created?.id ?? '', { source: 'cli', session: SESSION }).job
        .worktreePath ?? '';
    const wt = resume();
    expect(head(wt)).toBe(h1);
    const worktrees = gitIn(clone, 'worktree', 'list', '--porcelain');
    expect(resume()).toBe(wt);
    expect(gitIn(clone, 'worktree', 'list', '--porcelain')).toBe(worktrees);
  });

  it('boundary 2: the supersede and the new job cannot be split', () => {
    const { c, ticketId } = completed();
    shim.write({ prs: shim.read().prs.map((p) => ({ ...p, mergeable: 'CONFLICTING' })) });
    const drop = abortOn('UPDATE OF supersededBy ON jobs');
    expect(() => merge(c)).toThrow();
    // Neither half: the only job is the old one, so the ticket is held by no missing job.
    expect(allJobs().map((j) => j.id)).toEqual([c.id]);
    expect(job(c).supersededBy).toBeNull();
    expect(showTicket(store, ticketId).jobs.map((j) => j.id)).toEqual([c.id]);
    drop();

    const r = rerun(c);
    expect(r.outcome).toBe('reland');
    expect(allJobs()).toHaveLength(2);
    expect(predecessorsOf(store.db, r.relandJob ?? '').map((j) => j.id)).toEqual([c.id]);
    expect(job(c).ownerToken).toBeNull();
  });

  it('boundary 3: a merge GitHub made is recorded once, job and ticket together', () => {
    const { c, h1, ticketId } = completed();
    behind(h1, 0);
    const ticketDone = () => showTicket(store, ticketId).ticket.status === 'done';
    expect(() => merge(c, crashAt('github-merged'))).toThrow('crash at github-merged');
    expect(shim.read().prs[0]?.['state']).toBe('MERGED');
    expect(job(c).prState).not.toBe('merged');
    expect(ticketDone()).toBe(false);

    // The job side aborts: the ticket side is unwritten too.
    let drop = abortOn("INSERT ON events WHEN NEW.type = 'pr.merged'");
    expect(() => rerun(c)).toThrow();
    expect(ticketDone()).toBe(false);
    expect(ticketEvents(ticketId, 'ticket.completed')).toHaveLength(0);
    drop();

    // The ticket side aborts: the job side is unwritten too.
    drop = abortOn("INSERT ON ticket_events WHEN NEW.type = 'ticket.completed'");
    expect(() => rerun(c)).toThrow();
    expect(job(c).prState).not.toBe('merged');
    expect(events(c, 'pr.merged')).toHaveLength(0);
    drop();

    expect(rerun(c)).toMatchObject({ outcome: 'already_merged', verified: true });
    expect(ghCalls('merge')).toHaveLength(1);
    expect(events(c, 'pr.merged')).toHaveLength(1);
    expect(ticketEvents(ticketId, 'ticket.completed')).toHaveLength(1);
    expect(ticketDone()).toBe(true);
    expect(job(c).ownerToken).toBeNull();
  });
});
