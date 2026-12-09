/**
 * Ticket 0410: a merge that completes a seeded ticket deletes the seed branch on origin, once and
 * best effort; a failure is recorded as `seed.kept` and the merge still counts. Ticket 0412: once
 * a merge is recorded, a later job on the ticket starts from the base, seed branch or not.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { dispatchJob } from '../src/ops/dispatch.ts';
import { planJob } from '../src/ops/factory.ts';
import { mergeJob, setMergeAuthorization } from '../src/ops/merge.ts';
import { adoptTicket, showTicket, ticketAction } from '../src/ops/tickets.ts';
import { createWorktree } from '../src/ops/worktree.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob } from '../src/storage/jobs.ts';
import { add, type Ctx, deliverPr, fastBuild, go, head, SESSION, startFast } from './drive.ts';
import { bare, checks, clone, job, reconcile, run, shim, store } from './ci-fixture.ts';
import { gitIn } from './helpers.ts';

/** A fast job on a seeded ticket, delivered and completed on passing checks. */
function completedSeeded(): { c: Ctx; ticket: number; seed: string } {
  setMergeAuthorization(store, clone, true);
  writeFileSync(join(clone, 'seed.txt'), 'from a person\n');
  const t = adoptTicket(store, { title: 'Finish it', body: '## What\n\nIt.\n', yes: true }, clone);
  if ('dryRun' in t || !t.seedBranch) throw new Error('expected a seeded ticket');
  const c = startFast(store, clone, t.id);
  fastBuild(store, c);
  go(store, c, 'start');
  deliverPr(store, c);
  go(store, c, 'start');
  checks(head(c.wt), [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ action: 'complete' });
  expect(job(c).stage).toBe('completed');
  return { c, ticket: t.id, seed: t.seedBranch };
}

const seedOnOrigin = (seed: string) => gitIn(bare, 'for-each-ref', `refs/heads/${seed}`) !== '';
const kept = (c: Ctx) =>
  listEvents(store.db, c.id, 1000)
    .filter((e) => e.type === 'seed.kept')
    .map((e) => e.payload);
const merge = (c: Ctx) => mergeJob(store, c.id, { session: 'merger' });

/** A full job for the ticket, claimed, without a worktree yet. */
function newJob(ticket: number): { id: string; token: string } {
  const { job: j } = dispatchJob(store, { ticket, session: SESSION, cwd: clone });
  return { id: j.id, token: claimJob(store, j.id, { session: SESSION }).token };
}

/** A new job for the ticket whose worktree starts at the base tip, as its event records. */
function fromBase(ticket: number): Ctx {
  const n = newJob(ticket);
  const r = createWorktree(store, n.id, { token: n.token });
  const from = { ref: 'origin/main', sha: gitIn(bare, 'rev-parse', 'refs/heads/main') };
  expect(r).toMatchObject({ created: true, from });
  const wt = r.job.worktreePath ?? '';
  expect(head(wt)).toBe(from.sha);
  const event = listEvents(store.db, n.id, 100).find((e) => e.type === 'worktree.created');
  expect(event?.payload['from']).toEqual(from);
  return { ...n, dir: planJob(store, n.id).artifactDir, wt };
}

describe('the seed branch after a merge completes its ticket', () => {
  it('is deleted on origin, once', () => {
    const { c, ticket, seed } = completedSeeded();
    expect(seedOnOrigin(seed)).toBe(true);
    const r = merge(c);
    expect(r).toMatchObject({ outcome: 'merged', ticket: { completed: true, changed: true } });
    expect(r.reason).toContain(` Deleted the seed branch ${seed}.`);
    expect(seedOnOrigin(seed)).toBe(false);
    expect(showTicket(store, ticket).ticket.status).toBe('done');
    expect(kept(c)).toEqual([]);

    // A repeat records nothing and does not try again (the branch is gone; a try would fail).
    const again = merge(c);
    expect(again).toMatchObject({ outcome: 'already_merged' });
    expect(again.reason).not.toContain('seed branch');
    expect(kept(c)).toEqual([]);
  });

  it('a reopened ticket whose merge deleted the seed gets a job that starts from the base', () => {
    const { c, ticket, seed } = completedSeeded();
    expect(merge(c)).toMatchObject({ outcome: 'merged' });
    expect(seedOnOrigin(seed)).toBe(false);
    ticketAction(store, ticket, { action: 'reopen' });
    const n = fromBase(ticket);
    go(store, n, 'start');
    expect(planJob(store, n.id).reason).not.toContain("a person's seed");
    add(store, n, 'spec.md');
    add(store, n, 'spec-review-1.md');
    go(store, n, 'complete');
    expect(planJob(store, n.id).reason).not.toContain("a person's seed");
  });

  it('a seed that survived the recorded merge is not the start either', () => {
    const { c, ticket, seed } = completedSeeded();
    const seedSha = gitIn(bare, 'rev-parse', `refs/heads/${seed}`);
    expect(merge(c)).toMatchObject({ outcome: 'merged' });
    // The deletion did not happen (or the ticket stayed open): the seed is on origin again.
    gitIn(bare, 'update-ref', `refs/heads/${seed}`, seedSha);
    ticketAction(store, ticket, { action: 'reopen' });
    expect(head(fromBase(ticket).wt)).not.toBe(seedSha);
  });

  it('a refused merge is not a recorded merge: the next job still starts from the seed', () => {
    const { c, ticket, seed } = completedSeeded();
    shim.write({ fail: 'pr merge' });
    expect(merge(c)).toMatchObject({ outcome: 'blocked', code: 'github-refused' });
    expect(listEvents(store.db, c.id, 1000).some((e) => e.type === 'pr.merged')).toBe(true);
    const n = newJob(ticket);
    const r = createWorktree(store, n.id, { token: n.token });
    expect(r.from?.ref).toBe(`origin/${seed}`);
  });

  it('a failed delete is recorded as seed.kept and the merge still counts', () => {
    const { c, ticket, seed } = completedSeeded();
    gitIn(bare, 'branch', '-q', '-D', seed);
    const r = merge(c);
    expect(r).toMatchObject({ outcome: 'merged', verified: true, ticket: { completed: true } });
    expect(r.reason).toContain(` Kept the seed branch ${seed}: `);
    expect(kept(c)).toEqual([{ branch: seed, reason: expect.stringMatching(/\S/) as string }]);
    expect(showTicket(store, ticket).ticket.status).toBe('done');
    expect(job(c).prState).toBe('merged');
  });
});
