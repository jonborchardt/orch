/**
 * Two-tier GitHub CI (decision 2026-12-16-two-tier-github-ci): with `verification.preReviewChecks`
 * the pre-review ci pass waits for the fast checks only and the PR stays a draft; an approved pr
 * pass marks the PR ready, and the final pass needs the base's required checks, counting only what
 * followed the pr completion and never taking a skipped required check as a pass.
 */
import { tmpdir } from 'node:os';

import { describe, expect, it } from 'vitest';
import { CI_GRACE_POLLS } from '../src/core/ci.ts';
import { ensureDraftPr, pushBranch } from '../src/ops/github.ts';
import { listEvents } from '../src/storage/events.ts';
import {
  add,
  approve,
  type Ctx,
  deliverPr,
  fastBuild,
  go,
  head,
  passRound,
  POLICY,
  prBody,
  prFile,
  simplify,
  start,
  startFast,
  toCi,
  toReview,
  verify,
} from './drive.ts';
import { commitFile, gitIn, orch, type ShimCheckRun, writeArtifact } from './helpers.ts';
import { checks, clone, job, reconcile, run, shim, store, workflowRun } from './ci-fixture.ts';

const REQUIRED = ['check', 'windows (1/6)'];
const isDraft = () => (shim.read().prs[0] as { isDraft: boolean }).isDraft;
const readyEvents = (c: Ctx) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === 'pr.ready');
const inSuite = (r: ShimCheckRun, suite: number): ShimCheckRun => ({
  ...r,
  check_suite: { id: suite },
});

/** The base requires the full suite's checks; the policy names `fast` for the pre-review pass. */
function useTwoTier(): void {
  shim.write({ protection: { contexts: REQUIRED } });
  const policy = {
    verification: {
      authority: 'ci',
      preReviewChecks: ['fast'],
      commands: POLICY.verification.commands,
    },
  };
  commitFile(clone, 'factory.json', JSON.stringify(policy, null, 2) + '\n', 'two-tier ci');
  gitIn(clone, 'push', '-q', 'origin', 'main');
}

/** A full job through build and simplify, then the pre-review pr pass: ci, running. */
function toPreReviewCi(): Ctx {
  useTwoTier();
  const c = start(store, clone);
  toReview(store, c);
  go(store, c, 'start');
  deliverPr(store, c);
  go(store, c, 'start');
  return c;
}

/**
 * A pre-review pass for HEAD with `CI_GRACE_POLLS` pending observations, one accepted `fast`
 * re-run, then a passing `fast`: the job is in review. The full suite's jobs report skipped.
 */
function preReviewWithHistory(c: Ctx): void {
  const sha = head(c.wt);
  const skipped = run('check', 'skipped');
  checks(sha, [run('fast', null, 'in_progress'), skipped]);
  for (let i = 0; i < CI_GRACE_POLLS; i++) expect(reconcile(c).action).toBe('wait');
  const failed = run('fast', 'failure');
  workflowRun(failed, 7);
  checks(sha, [failed, skipped]);
  expect(reconcile(c)).toMatchObject({ action: 'wait', reruns: 1 });
  checks(sha, [run('fast', 'success'), skipped]);
  expect(reconcile(c)).toMatchObject({ outcome: 'passing', action: 'complete', ready: null });
  expect(job(c).stage).toBe('review');
}

/** Review, approval, and the approved pr pass: ci, running. */
function approveAndDeliver(c: Ctx, replace = false): void {
  passRound(store, c);
  approve(store, c, replace);
  go(store, c, 'start');
  deliverPr(store, c);
  go(store, c, 'start');
}

describe('two-tier CI: the pre-review pass waits for the fast checks', () => {
  it('a passing fast moves the job to review and the PR stays a draft', () => {
    const c = toPreReviewCi();
    checks(head(c.wt), [run('fast', 'success'), run('check', 'skipped')]);
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'passing', action: 'complete', ready: null });
    expect(r.evaluation.required).toEqual(['fast']);
    expect(job(c)).toMatchObject({ stage: 'review', prState: 'draft' });
    expect(isDraft()).toBe(true);
    expect(readyEvents(c)).toHaveLength(0);
  });

  it('a failing fast is re-run once, then reworks', () => {
    const c = toPreReviewCi();
    const sha = head(c.wt);
    const first = run('fast', 'failure');
    workflowRun(first, 7);
    checks(sha, [first]);
    expect(reconcile(c)).toMatchObject({ outcome: 'pending', action: 'wait', reruns: 1 });
    checks(sha, [run('fast', 'failure')]);
    expect(reconcile(c)).toMatchObject({ outcome: 'failing', action: 'rework' });
    expect(job(c)).toMatchObject({ stage: 'build', ciRepairs: 1 });
  });

  it('a skipped fast in the pre-review pass is treated as today', () => {
    const c = toPreReviewCi();
    checks(head(c.wt), [run('fast', 'skipped')]);
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'pending', action: 'wait' });
    expect(r.evaluation.missing).toEqual([]);
    expect(r.reason).toContain('skipped');
  });
});

describe('two-tier CI: after approval the full suite decides', () => {
  it('the pr pass marks the PR ready; the final pass needs the required checks', () => {
    const c = toPreReviewCi();
    const sha = head(c.wt);
    preReviewWithHistory(c);
    approveAndDeliver(c);
    expect(readyEvents(c).map((e) => e.payload)).toEqual([{ head: sha, ok: true, error: null }]);
    expect(isDraft()).toBe(false);
    expect(job(c)).toMatchObject({ stage: 'ci', prState: 'ready' });

    // GitHub has not started the full run yet: the draft's skipped `check`, no windows.
    checks(sha, [run('fast', 'success'), run('check', 'skipped')]);
    const first = reconcile(c);
    expect(first).toMatchObject({ outcome: 'pending', action: 'wait', reruns: 0, polls: 1 });
    expect(first.evaluation.required).toEqual(REQUIRED);
    // Both skipped, fast passed: still a wait, never a pass.
    checks(sha, [run('fast', 'success'), run('check', 'skipped'), run('windows (1/6)', 'skipped')]);
    expect(reconcile(c)).toMatchObject({ outcome: 'pending', action: 'wait', reruns: 0 });
    expect(job(c).stage).toBe('ci');
    // The skipped runs plus a later successful run of each name: that run alone decides.
    checks(sha, [
      run('fast', 'success'),
      inSuite(run('check', 'skipped'), 1),
      inSuite(run('windows (1/6)', 'skipped'), 2),
      inSuite(run('check', 'success'), 3),
      inSuite(run('windows (1/6)', 'success'), 4),
    ]);
    expect(reconcile(c)).toMatchObject({
      outcome: 'passing',
      action: 'complete',
      ready: 'already',
    });
    expect(job(c)).toMatchObject({ stage: 'completed', prState: 'ready' });
  });

  it('a failed ready write refuses pr completion; pr create again recovers', () => {
    const c = toPreReviewCi();
    checks(head(c.wt), [run('fast', 'success')]);
    reconcile(c);
    passRound(store, c);
    approve(store, c);
    go(store, c, 'start');
    pushBranch(store, c.id, { token: c.token });
    writeArtifact(c.dir, 'pr.md', prBody(store, c));
    shim.write({ fail: 'pr ready' });
    const failed = ensureDraftPr(store, c.id, { token: c.token, bodyFile: prFile(c) });
    expect(failed).toMatchObject({ ready: 'failed' });
    expect(readyEvents(c).map((e) => e.payload['ok'])).toEqual([false]);
    add(store, c, 'pr.md', prBody(store, c), true);
    const r = orch(store.home, tmpdir(), [
      'job',
      'transition',
      c.id,
      'complete',
      '--token',
      c.token,
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('orch gh pr create');
    expect(job(c)).toMatchObject({ stage: 'pr', prState: 'draft' });

    shim.write({ fail: undefined });
    expect(ensureDraftPr(store, c.id, { token: c.token, bodyFile: prFile(c) })).toMatchObject({
      ready: 'marked',
    });
    expect(job(c).prState).toBe('ready');
    expect(go(store, c, 'complete').stage).toBe('ci');
  });

  it('a rework after approval: the ready PR is not marked again, and the final pass starts afresh', () => {
    const c = toPreReviewCi();
    checks(head(c.wt), [run('fast', 'success')]);
    reconcile(c);
    approveAndDeliver(c);
    expect(readyEvents(c)).toHaveLength(1);
    go(store, c, 'rework', 'a defect found after approval');
    go(store, c, 'start');
    commitFile(c.wt, 'src/fix.ts', '// fixed\n');
    verify(store, c);
    add(store, c, 'build.md', undefined, true);
    go(store, c, 'complete');
    simplify(store, c);
    expect(job(c).stage).toBe('pr');
    go(store, c, 'start');
    deliverPr(store, c);
    go(store, c, 'start');
    const h2 = head(c.wt);
    preReviewWithHistory(c);
    approveAndDeliver(c, true);
    expect(readyEvents(c)).toHaveLength(1);
    checks(h2, [run('fast', 'success'), run('check', null, 'in_progress')]);
    expect(reconcile(c)).toMatchObject({
      outcome: 'pending',
      action: 'wait',
      reruns: 0,
      polls: 1,
    });
  });
});

describe('two-tier CI: other jobs', () => {
  it('a fast job counts as approved: its PR is marked ready and ci needs the required checks', () => {
    useTwoTier();
    const c = startFast(store, clone);
    fastBuild(store, c);
    go(store, c, 'start');
    pushBranch(store, c.id, { token: c.token });
    writeArtifact(c.dir, 'pr.md', prBody(store, c));
    shim.write({ fail: 'pr ready' });
    ensureDraftPr(store, c.id, { token: c.token, bodyFile: prFile(c) });
    add(store, c, 'pr.md', prBody(store, c), true);
    expect(() => go(store, c, 'complete')).toThrow(/orch gh pr create/);
    shim.write({ fail: undefined });
    deliverPr(store, c);
    expect(job(c)).toMatchObject({ stage: 'ci', prState: 'ready' });
    expect(isDraft()).toBe(false);
    go(store, c, 'start');
    checks(head(c.wt), [run('fast', 'success')]);
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'pending', action: 'wait' });
    expect(r.evaluation.required).toEqual(REQUIRED);
  });

  it('without preReviewChecks skipped required checks are treated as today', () => {
    shim.write({ protection: { contexts: REQUIRED } });
    const c = start(store, clone);
    toCi(store, c);
    checks(head(c.wt), [run('check', 'skipped'), run('windows (1/6)', 'skipped')]);
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'pending', action: 'wait' });
    expect(r.evaluation.missing).toEqual([]);
    expect(r.reason).toContain('skipped');
  });
});
