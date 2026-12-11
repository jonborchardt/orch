/**
 * Shared setup for the base-merge-ci files (ticket 0457, decision
 * 2026-12-10-ci-proves-clean-disjoint-base-merge): a ci-authority job driven with real
 * repositories and the `gh` shim of ./ci-fixture.ts to the point where a base move meets the
 * delivery gate, and base moves that are, or are not, orch's own verified merges.
 */
import { expect } from 'vitest';

import { baseMergeCiOptIn } from '../src/ops/merge.ts';
import { integrateBase } from '../src/ops/worktree.ts';
import { appendEvent, listEvents } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { listRuns } from '../src/storage/verification.ts';
import { checks, clone, job, reconcile, run, store } from './ci-fixture.ts';
import {
  approve,
  type Ctx,
  deliverPr,
  go,
  head,
  passRound,
  start,
  toReview,
  useCiAuthority,
} from './drive.ts';
import { commitFile, gitIn } from './helpers.ts';

export { checks, clone, job, reconcile, run, shim, store } from './ci-fixture.ts';

/** A ci-authority job whose pre-review pr/ci pass and review passed: in approve, pending. */
export function reviewed(): Ctx {
  useCiAuthority(clone);
  const c = start(store, clone);
  toReview(store, c);
  go(store, c, 'start');
  deliverPr(store, c);
  go(store, c, 'start');
  checks(head(c.wt), [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ outcome: 'passing', action: 'complete' });
  passRound(store, c);
  expect(job(c)).toMatchObject({ stage: 'approve', status: 'pending' });
  return c;
}

/** As above, approved: in pr, running, with a run valid for the approved, CI-passed HEAD. */
export function approvedInPr(): Ctx {
  const c = reviewed();
  approve(store, c);
  go(store, c, 'start');
  expect(job(c)).toMatchObject({ stage: 'pr', status: 'running', ciHead: head(c.wt) });
  return c;
}

/** The repository opts in; the base policy is `ci` and the shim requires `test` (`useCiAuthority`). */
export const enable = () => baseMergeCiOptIn(store, clone, 'enable');

/** The base gains one commit on origin, which orch did not make: an external move. */
export function externalMove(file = 'docs/notes.md', body = 'upstream\n'): string {
  const sha = commitFile(clone, file, body, `base: ${file}`);
  gitIn(clone, 'push', '-q', 'origin', 'main');
  return sha;
}

/** The base gains one commit that is another job's verified merge: an expected move. */
export function expectedMove(file?: string, body?: string): string {
  const sha = externalMove(file, body);
  const other = createJob(store, {
    title: 'Other',
    description: 'Request',
    repo: 'github.com/acme/alpha',
    repoPath: clone,
    baseBranch: 'main',
  });
  appendEvent(
    store.db,
    other.id,
    'pr.merged',
    { ok: true, verified: true, mergeCommit: sha },
    null,
    '',
  );
  return sha;
}

/** `orch worktree integrate`, expected to merge cleanly and leave the job in its stage. */
export function integrateClean(c: Ctx): string {
  const stage = job(c).stage;
  const r = integrateBase(store, c.id, { token: c.token });
  expect(r.integration).toMatchObject({ status: 'merged', material: [] });
  expect(job(c).stage).toBe(stage);
  return head(c.wt);
}

export const skips = (c: Ctx) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === 'verification.skipped');
export const runCount = (c: Ctx) => listRuns(store.db, c.id).length;

/**
 * A job delivered through a skip: approved at `h1`, an expected, clean, disjoint base move merged
 * in as `h2`, pushed without a new run, and completed once CI passed for `h2`.
 */
export function deliveredThroughSkip(): { c: Ctx; h1: string; h2: string; tip: string } {
  const c = approvedInPr();
  const h1 = head(c.wt);
  enable();
  const tip = expectedMove();
  const h2 = integrateClean(c);
  const runs = runCount(c);
  deliverPr(store, c);
  go(store, c, 'start');
  checks(h2, [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ outcome: 'passing', action: 'complete' });
  expect(job(c)).toMatchObject({ stage: 'completed', ciStatus: 'passing', ciHead: h2 });
  expect(runCount(c)).toBe(runs);
  return { c, h1, h2, tip };
}
