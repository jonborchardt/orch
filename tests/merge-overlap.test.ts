/**
 * The overlap record of a delivery (ticket 0290): job A merges while job B is under way, B takes
 * the moved base and delivers, and `mergeJob` writes one `job.overlap` event on B with the files
 * both changed. Real repositories and the `gh` shim; uses tests/ci-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { mergeJob, setMergeAuthorization } from '../src/ops/merge.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { integrateBase } from '../src/ops/worktree.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, recordedMerge, recordMerge } from '../src/storage/jobs.ts';
import { bare, checks, clone, job, reconcile, run, shim, store } from './ci-fixture.ts';
import { add, type Ctx, deliverPr, go, head, startFast, verify } from './drive.ts';
import { commitFile, fixture, gitIn } from './helpers.ts';

const overlaps = (c: Ctx) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === 'job.overlap');
const lines = (first: string, last: string) => `${first}\nb\nc\nd\n${last}\n`;

/** A fast build that commits `files`. */
function build(c: Ctx, files: Record<string, string>): void {
  go(store, c, 'start');
  for (const [rel, body] of Object.entries(files)) commitFile(c.wt, rel, body);
  verify(store, c);
  add(store, c, 'build.md', fixture('build.md'));
  go(store, c, 'complete');
}

/** Deliver from a running pr stage and complete on a passing verdict; returns the verified head. */
function deliver(c: Ctx): string {
  deliverPr(store, c);
  go(store, c, 'start');
  const h = head(c.wt);
  checks(h, [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ action: 'complete' });
  return h;
}

describe('overlap record on a delivery', () => {
  it('records the shared files on the job another merged under, once (AC5)', () => {
    setMergeAuthorization(store, clone, true);
    commitFile(clone, 'src/shared.ts', lines('a', 'e'));
    gitIn(clone, 'push', '-q', 'origin', 'main');
    const start = () =>
      startFast(store, clone, addTicket(store, { title: 'Overlapping', repo: clone }).id);
    // B is under way before A merges.
    const b = start();
    const a = start();

    build(a, { 'src/shared.ts': lines('A', 'e') });
    go(store, a, 'start');
    const hA = deliver(a);
    // GitHub's merge commit of A, which origin's main gets.
    const main = gitIn(clone, 'rev-parse', 'main');
    const m = gitIn(clone, 'commit-tree', `${hA}^{tree}`, '-p', main, '-p', hA, '-m', 'Merge A');
    shim.write({ mergeOid: m });
    expect(mergeJob(store, a.id, { session: 'merger' })).toMatchObject({
      outcome: 'merged',
      verified: true,
    });
    gitIn(clone, 'push', '-q', bare, `${m}:refs/heads/main`);
    // Nothing merged under A.
    expect(overlaps(a)).toEqual([]);

    // B edits the file A edited (another line) and one A did not, then takes the moved base.
    build(b, { 'src/shared.ts': lines('a', 'E'), 'src/only-b.ts': '// b\n' });
    go(store, b, 'start');
    integrateBase(store, b.id, { token: b.token });
    verify(store, b);
    deliver(b);
    const mB = 'b'.repeat(40);
    shim.write({ mergeOid: mB });
    expect(mergeJob(store, b.id, { session: 'merger' })).toMatchObject({
      outcome: 'merged',
      verified: true,
    });

    expect(overlaps(b).map((e) => e.payload)).toEqual([
      {
        merges: [{ jobId: a.id, ticketId: job(a).ticketId, mergeCommit: m }],
        files: ['src/shared.ts'],
        integration: 'clean',
        repeated: false,
      },
    ]);

    // Recording the same merge again adds nothing, through `mergeJob` or `recordMerge` itself.
    expect(mergeJob(store, b.id, { session: 'merger' }).outcome).toBe('already_merged');
    const again = recordedMerge(store.db, b.id, mB);
    if (again === null) throw new Error('no recorded merge');
    const { token } = claimJob(store, b.id, { session: 'again' });
    const other = { merges: [], files: null, integration: 'none' as const, repeated: false };
    expect(recordMerge(store, b.id, { token }, again, other).recorded).toBe(false);
    expect(overlaps(b)).toHaveLength(1);
  });
});
