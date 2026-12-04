/**
 * Ticket 0279: `orch verify` records the test counts a check's output ends with, and a full job
 * whose passing run ran fewer tests (or skipped more) than its base run must justify the drop
 * under "Test coverage changes" at review and approve; the receipt lists it.
 */
import { rmSync } from 'node:fs';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { planJob } from '../src/ops/factory.ts';
import { buildReceipt } from '../src/ops/receipt.ts';
import { latestValidRun, testCountItems } from '../src/ops/verify.ts';
import { worktreeOf } from '../src/ops/tree.ts';
import { getJob } from '../src/storage/jobs.ts';
import { verificationChecks, verificationRuns } from '../src/storage/schema.ts';
import {
  add,
  approve,
  consolidated,
  type Ctx,
  go,
  makePolicyRepo,
  passSpec,
  start,
  simplify,
  verdict,
  verify,
} from './drive.ts';
import { commitFile, gitIn, type TempStore, tempStore } from './helpers.ts';

const POLICY = {
  verification: {
    commands: [
      { id: 'unit', command: 'node', args: ['summary.js'] },
      { id: 'other', command: 'node', args: ['-e', "console.log('lint ok')"] },
    ],
  },
};

/** A script printing a captured Vitest summary with these counts. */
const summary = (passed: number, skipped: number) =>
  `console.log(' ✓ tests/a.test.ts (${String(passed)} tests)\\n');\n` +
  `console.log(' Test Files  1 passed (1)');\n` +
  `console.log('      Tests  ${String(passed)} passed${skipped ? ` | ${String(skipped)} skipped` : ''} (${String(passed + skipped)})');\n` +
  `console.log('   Start at  10:00:00');\n` +
  `console.log('   Duration  1.00s (transform 10ms)');\n`;

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makePolicyRepo(undefined, POLICY));
  commitFile(clone, 'summary.js', summary(10, 1));
  gitIn(clone, 'push', '-q', 'origin', 'main');
});
afterEach(() => {
  store.cleanup();
  for (const d of [clone, bare]) rmSync(d, { recursive: true, force: true });
});

/** A full job in build, running. */
function inBuild(title: string): Ctx {
  const c = start(store, clone, title);
  passSpec(store, c);
  go(store, c, 'start');
  return c;
}

/** A job verified at the merge base itself: the base run every later job compares against. */
function baseRun(): Ctx {
  const c = inBuild('Base');
  expect(verify(store, c).status).toBe('passed');
  return c;
}

/** The items for job `c`'s current passing run, as the gates compute them. */
function items(c: Ctx): string[] {
  const job = getJob(store.db, c.id);
  const wt = worktreeOf(job);
  if (!wt) throw new Error('no worktree');
  const mergeBase = gitIn(wt.path, 'merge-base', 'origin/main', 'HEAD');
  return testCountItems(store, job, latestValidRun(store, job, wt), mergeBase, wt.path);
}

describe('test counts per check', () => {
  it('records the counts a check ends with, and nulls for other output (AC5)', () => {
    const c = baseRun();
    const checks = verify(store, c).checks;
    const unit = checks.find((x) => x.checkId === 'unit');
    const other = checks.find((x) => x.checkId === 'other');
    expect(unit).toMatchObject({ testsPassed: 10, testsFailed: 0, testsSkipped: 1 });
    expect(other).toMatchObject({ testsPassed: null, testsFailed: null, testsSkipped: null });
  });

  it('flags fewer tests run and more skipped than the base run, nothing otherwise (AC6, AC7)', () => {
    // No base run yet: nothing.
    const c = inBuild('Smaller');
    commitFile(c.wt, 'summary.js', summary(8, 3));
    verify(store, c);
    expect(items(c)).toEqual([]);

    baseRun();
    expect(items(c)).toEqual([
      'unit: tests run dropped from 10 to 8',
      'unit: skipped tests rose from 1 to 3',
    ]);
    commitFile(c.wt, 'summary.js', summary(12, 0));
    verify(store, c);
    expect(items(c)).toEqual([]);
    commitFile(c.wt, 'summary.js', summary(10, 1));
    verify(store, c);
    expect(items(c)).toEqual([]);
    commitFile(c.wt, 'summary.js', summary(10, 2));
    verify(store, c);
    expect(items(c)).toEqual(['unit: skipped tests rose from 1 to 2']);
  });

  it('ignores a base run under another policy, off the base ancestry, or without counts (AC7)', () => {
    const b = baseRun();
    const c = inBuild('Smaller');
    commitFile(c.wt, 'summary.js', summary(5, 0));
    verify(store, c);
    const drop = ['unit: tests run dropped from 10 to 5'];
    expect(items(c)).toEqual(drop);
    const [base] = store.db
      .select()
      .from(verificationRuns)
      .where(eq(verificationRuns.jobId, b.id))
      .all();
    if (!base) throw new Error('no base run');
    const setBase = (patch: Partial<typeof base>) =>
      store.db.update(verificationRuns).set(patch).where(eq(verificationRuns.id, base.id)).run();

    setBase({ configFingerprint: 'another policy' });
    expect(items(c)).toEqual([]);
    setBase({ configFingerprint: base.configFingerprint, head: gitIn(c.wt, 'rev-parse', 'HEAD') });
    expect(items(c)).toEqual([]);
    setBase({ head: base.head });
    expect(items(c)).toEqual(drop);
    store.db
      .update(verificationChecks)
      .set({ testsPassed: null, testsFailed: null, testsSkipped: null })
      .where(eq(verificationChecks.runId, base.id))
      .run();
    expect(items(c)).toEqual([]);
  });

  it('a full job must justify a drop at review; the receipt lists it (AC8, AC9)', () => {
    baseRun();
    const c = inBuild('Smaller');
    commitFile(c.wt, 'summary.js', summary(7, 1));
    expect(verify(store, c).status).toBe('passed');
    add(store, c, 'build.md');
    go(store, c, 'complete');
    simplify(store, c);
    const item = 'unit: tests run dropped from 10 to 7';
    expect(planJob(store, c.id).sensitive?.coverage).toEqual([item]);

    go(store, c, 'start');
    for (const r of ['security', 'correctness', 'code-quality']) verdict(store, c, r);
    const rel = 'round-1/consolidated.md';
    const without = consolidated(store, c).replace(
      /\n## Test coverage changes\n[\s\S]*?(?=\nBLOCKING:)/,
      '',
    );
    add(store, c, rel, without);
    let message = '';
    try {
      go(store, c, 'complete');
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      message = (err as Error).message;
    }
    expect(message).toContain('does not justify test coverage change(s)');
    expect(message).toContain(`"${item}"`);
    add(store, c, rel, consolidated(store, c), true);
    go(store, c, 'complete');
    expect(getJob(store.db, c.id).stage).toBe('approve');

    approve(store, c);
    expect(getJob(store.db, c.id).stage).toBe('pr');
    expect(buildReceipt(store, getJob(store.db, c.id)).coverage).toEqual([
      { item, reason: 'accepted in test' },
    ]);
  });
});
