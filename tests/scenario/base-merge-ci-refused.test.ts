/**
 * Opt-in base-merge-ci, the base moves that still need a local run (ticket 0457): with the
 * setting on, an external move, a shared file, a material merge, and a conflict each leave the
 * push refused. Split from ./base-merge-ci.test.ts so the driven jobs run in parallel.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { pushBranch } from '../../src/ops/github.ts';
import { baseMergeDecision, effectivePolicy, showVerification } from '../../src/ops/verify.ts';
import { worktreeOf } from '../../src/ops/tree.ts';
import { integrateBase } from '../../src/ops/worktree.ts';
import {
  approvedInPr,
  enable,
  expectedMove,
  externalMove,
  integrateClean,
  job,
  runCount,
  skips,
  store,
} from '../base-merge-ci-fixture.ts';
import { type Ctx, verify } from '../drive.ts';
import { commitFile, gitIn } from '../helpers.ts';

const NO_RUN = /No valid verification run for HEAD/;
/** After the rework the job is in build, where nothing is pushed at all. */
const NOT_IN_PR = /Pushing is allowed in the pr stage only \(job is in build\)/;

/** The condition the rule names for the job's HEAD. */
function condition(c: Ctx): string {
  const j = job(c);
  const wt = worktreeOf(j);
  if (!wt) throw new Error('no worktree');
  const d = baseMergeDecision(store, j, wt, effectivePolicy(j, wt));
  return d.skip === null ? d.condition : 'skip';
}

/** The push is refused, `orch verify` runs the checks, and then the push goes through unskipped. */
function refusedUntilVerified(c: Ctx, why: RegExp): void {
  expect(showVerification(store, c.id)).toMatchObject({ valid: false, skip: null });
  expect(() => pushBranch(store, c.id, { token: c.token })).toThrow(NO_RUN);
  // The refusal says why the clean-merge rule did not apply.
  expect(() => pushBranch(store, c.id, { token: c.token })).toThrow(why);
  const runs = runCount(c);
  const r = verify(store, c);
  expect(r).toMatchObject({ status: 'passed', reused: false });
  expect(r.skipped).toBeUndefined();
  expect(runCount(c)).toBe(runs + 1);
  expect(pushBranch(store, c.id, { token: c.token }).pushed).toBe(true);
  expect(skips(c)).toEqual([]);
}

describe('base-merge-ci on: base moves that still need a local run', () => {
  it('an external base move', () => {
    const c = approvedInPr();
    enable();
    externalMove();
    integrateClean(c);
    expect(condition(c)).toBe('base-move');
    refusedUntilVerified(
      c,
      /base-merge-ci did not apply: the base gained commits that are not verified orch merges\.$/,
    );
  });

  it('a file both the base and the job changed, merged cleanly', () => {
    const c = approvedInPr();
    enable();
    // The base adds the job's file with the same content: a clean merge of a shared file.
    expectedMove('src/export.ts', '// src/export.ts\n');
    integrateClean(c);
    expect(condition(c)).toBe('files');
    refusedUntilVerified(
      c,
      /base-merge-ci did not apply: the base and the job both changed src\/export\.ts\.$/,
    );
  });

  it('a material merge: the job reworks, and nothing is skipped', () => {
    const c = approvedInPr();
    enable();
    // Both sides add the same file; a union merge keeps both, which matches neither parent.
    const common = gitIn(c.wt, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    writeFileSync(join(common, 'info', 'attributes'), 'src/export.ts merge=union\n');
    expectedMove('src/export.ts', '// from the base\n');
    const r = integrateBase(store, c.id, { token: c.token });
    expect(r.integration).toMatchObject({ status: 'merged', material: ['src/export.ts'] });
    expect(job(c)).toMatchObject({ stage: 'build', status: 'pending' });
    expect(condition(c)).toBe('integration');
    expect(showVerification(store, c.id)).toMatchObject({ valid: false, skip: null });
    expect(() => pushBranch(store, c.id, { token: c.token })).toThrow(NOT_IN_PR);
    expect(skips(c)).toEqual([]);
  });

  it('a conflict: the job reworks, and nothing is skipped', () => {
    const c = approvedInPr();
    enable();
    expectedMove('src/export.ts', '// from the base\n');
    const r = integrateBase(store, c.id, { token: c.token });
    expect(r.integration).toMatchObject({ status: 'conflict' });
    expect(job(c)).toMatchObject({ stage: 'build', status: 'pending' });
    expect(condition(c)).toBe('integration');
    expect(showVerification(store, c.id)?.skip).toBeNull();
    expect(() => pushBranch(store, c.id, { token: c.token })).toThrow(NOT_IN_PR);
    expect(skips(c)).toEqual([]);
  });

  it('a head the base was never merged into: the refusal says nothing of base-merge-ci', () => {
    const c = approvedInPr();
    enable();
    commitFile(c.wt, 'src/late.ts', '// late\n', 'late change');
    expect(condition(c)).toBe('integration');
    // The rule was not in play, so its reason would answer a question nobody asked.
    expect(showVerification(store, c.id)).toMatchObject({
      valid: false,
      skip: null,
      skipRefused: null,
    });
    expect(() => pushBranch(store, c.id, { token: c.token })).toThrow(/Run orch verify \S+\.$/);
  });
});
