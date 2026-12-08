/**
 * Ticket 0410: a merge that completes a seeded ticket deletes the seed branch on origin, once and
 * best effort; a failure is recorded as `seed.kept` and the merge still counts.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { mergeJob, setMergeAuthorization } from '../src/ops/merge.ts';
import { adoptTicket, showTicket } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { type Ctx, deliverPr, fastBuild, go, head, startFast } from './drive.ts';
import { bare, checks, clone, job, reconcile, run, store } from './ci-fixture.ts';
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
