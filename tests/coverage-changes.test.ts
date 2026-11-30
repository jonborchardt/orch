/**
 * Ticket 0278: a full job that disables or removes a test justifies each one under
 * "Test coverage changes" in consolidated.md and decision.md; review and approve refuse
 * completion while an item has no entry, and the merge receipt lists the accepted items.
 */
import { rmSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { COVERAGE_HEADING, coverageLine } from '../src/core/sensitive.ts';
import { planJob } from '../src/ops/factory.ts';
import { buildReceipt, receiptMarkdown } from '../src/ops/receipt.ts';
import { getJob } from '../src/storage/jobs.ts';
import {
  add,
  type Ctx,
  consolidated,
  decision,
  go,
  makePolicyRepo,
  start,
  toReview,
  verdict,
} from './drive.ts';
import { commitFile, fixture, gitIn, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makePolicyRepo());
});
afterEach(() => {
  store.cleanup();
  for (const d of [clone, bare]) rmSync(d, { recursive: true, force: true });
});

/** `text` without its Test coverage changes section. */
const withoutCoverage = (text: string) =>
  text.replace(new RegExp(`\\n## ${COVERAGE_HEADING}\\n[\\s\\S]*?(?=\\n(BLOCKING|DECISION):)`), '');

/** The refusal `fn` throws, which must be a ValidationError (exit 1). */
function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ValidationError);
    return (err as Error).message;
  }
  throw new Error('expected a refusal');
}

/** Review started with every always-on verdict recorded. */
function reviewed(c: Ctx): void {
  go(store, c, 'start');
  for (const r of ['security', 'correctness', 'code-quality']) verdict(store, c, r);
}

const rel = 'round-1/consolidated.md';

describe('test coverage changes in a full job', () => {
  it('a skipped test is refused at review and approve until justified, and the receipt lists it (AC1, AC2, AC6, AC7)', () => {
    commitFile(clone, 'src/old.test.ts', "it('keeps', () => {});\n");
    gitIn(clone, 'push', '-q', 'origin', 'main');
    const c = start(store, clone);
    expect(planJob(store, c.id).sensitive?.coverage ?? []).toEqual([]);

    commitFile(c.wt, 'src/old.test.ts', "it('keeps', () => {});\nit.skip('flaky', () => {});\n");
    toReview(store, c);
    const item = "src/old.test.ts: disabled test: it.skip('flaky', () => {});";
    const plan = planJob(store, c.id);
    expect(plan.sensitive?.coverage).toEqual([item]);
    expect(plan.reason).toContain(coverageLine(item));

    reviewed(c);
    add(store, c, rel, withoutCoverage(consolidated(store, c)));
    const review = refusal(() => go(store, c, 'complete'));
    expect(review).toContain(rel);
    expect(review).toContain(`"${item}"`);
    expect(review).toContain(coverageLine(item));
    add(store, c, rel, consolidated(store, c), true);
    go(store, c, 'complete');
    expect(getJob(store.db, c.id).stage).toBe('approve');

    go(store, c, 'start');
    add(store, c, 'decision.md', fixture('decision.md'));
    expect(refusal(() => go(store, c, 'complete'))).toContain(`decision.md does not justify`);
    add(store, c, 'decision.md', decision(store, c), true);
    go(store, c, 'complete');
    expect(getJob(store.db, c.id).stage).toBe('pr');

    const receipt = buildReceipt(store, getJob(store.db, c.id));
    expect(receipt.coverage).toEqual([{ item, reason: 'accepted in test' }]);
    const md = receiptMarkdown(receipt);
    expect(md).toContain(`### ${COVERAGE_HEADING}`);
    expect(md).toContain(coverageLine(item, 'accepted in test'));
    // Legacy job without a reason, no items, and Git that could not answer.
    expect(receiptMarkdown({ ...receipt, coverage: [{ item, reason: null }] })).toContain(
      coverageLine(item, 'no reason recorded'),
    );
    expect(receiptMarkdown({ ...receipt, coverage: [] })).toMatch(
      new RegExp(`### ${COVERAGE_HEADING}\\n\\nNone\\.`),
    );
    expect(receiptMarkdown({ ...receipt, coverage: null })).toMatch(
      new RegExp(`### ${COVERAGE_HEADING}\\n\\nUnknown`),
    );
  });

  it('a deleted test file and removed test definitions each need an entry with a reason (AC3, AC4)', () => {
    commitFile(clone, 'src/gone.test.ts', "it('a', () => {});\n");
    commitFile(clone, 'src/old.test.ts', "it('keeps', () => {});\nit('goes', () => {});\n");
    gitIn(clone, 'push', '-q', 'origin', 'main');
    const c = start(store, clone);
    gitIn(c.wt, 'rm', '-q', 'src/gone.test.ts');
    gitIn(c.wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'rm');
    commitFile(c.wt, 'src/old.test.ts', "it('keeps', () => {});\n");
    toReview(store, c);
    const removed = 'src/old.test.ts: test definitions removed';
    const deleted = 'src/gone.test.ts: test file deleted';
    expect(planJob(store, c.id).sensitive?.coverage).toEqual([removed, deleted]);

    reviewed(c);
    // One entry with a reason, one with the label but an empty reason: only that one is named.
    const partial = withoutCoverage(consolidated(store, c)).replace(
      '\nBLOCKING:',
      `\n## ${COVERAGE_HEADING}\n\n${coverageLine(removed, 'merged into keeps')}\n${coverageLine(deleted, '')}\n\nBLOCKING:`,
    );
    add(store, c, rel, partial);
    const message = refusal(() => go(store, c, 'complete'));
    expect(message).toContain(`"${deleted}"`);
    expect(message).not.toContain(`"${removed}"`);
    add(store, c, rel, consolidated(store, c), true);
    go(store, c, 'complete');

    go(store, c, 'start');
    add(store, c, 'decision.md', fixture('decision.md'));
    const approve = refusal(() => go(store, c, 'complete'));
    expect(approve).toContain(`"${removed}"`);
    expect(approve).toContain(`"${deleted}"`);
    add(store, c, 'decision.md', decision(store, c), true);
    go(store, c, 'complete');
    expect(getJob(store.db, c.id).stage).toBe('pr');
  });
});
