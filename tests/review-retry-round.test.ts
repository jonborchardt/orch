/**
 * Ticket 0490 (job-4c223904): a round opened by `resume --to review` has no simplify.md of its
 * own, so its verdicts are checked against the latest registered build or simplify head; an
 * earlier round's simplify commit no longer refuses a passing round.
 */
import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { transitionGuarded } from '../src/ops/gates.ts';
import { getJob } from '../src/storage/jobs.ts';
import {
  add,
  consolidated,
  type Ctx,
  go,
  head,
  makePolicyRepo,
  passRound,
  passSpec,
  start,
  verdict,
  verify,
} from './drive.ts';
import { commitFile, type TempStore, tempStore } from './helpers.ts';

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

/** Round 1: build, a simplify that commits, a blocking review at the limit; then Retry review. */
function retriedReview(c: Ctx): string {
  passSpec(store, c);
  go(store, c, 'start');
  commitFile(c.wt, 'src/export.ts', '// export\n');
  verify(store, c);
  add(store, c, 'build.md');
  go(store, c, 'complete');
  go(store, c, 'start');
  add(store, c, 'round-1/simplify-review.md');
  const simplified = commitFile(c.wt, 'src/export.ts', '// simpler\n', 'simplify');
  verify(store, c);
  add(store, c, 'round-1/simplify.md');
  go(store, c, 'complete');
  passRound(store, c, '1');
  expect(getJob(store.db, c.id)).toMatchObject({ stage: 'needs-human', round: 1 });
  transitionGuarded(store, c.id, 'resume', { token: c.token, to: 'review' });
  expect(getJob(store.db, c.id)).toMatchObject({ stage: 'review', round: 2 });
  expect(head(c.wt)).toBe(simplified);
  return simplified;
}

describe('a retried review round after a simplify commit', () => {
  it('completes against round-1/simplify.md with no build visit', () => {
    const c = start(store, clone, 'Add CSV export', 1);
    retriedReview(c);
    passRound(store, c);
    // Completing build would have opened round 3: still round 2, so no build visit.
    expect(getJob(store.db, c.id)).toMatchObject({ stage: 'approve', round: 2 });
  });

  it('still refuses verdicts at an own commit after the latest simplify head', () => {
    const c = start(store, clone, 'Add CSV export', 1);
    const simplified = retriedReview(c);
    const later = commitFile(c.wt, 'src/later.ts', '// later\n', 'later');
    go(store, c, 'start');
    for (const r of ['security', 'correctness', 'code-quality']) verdict(store, c, r);
    add(store, c, 'round-2/consolidated.md', consolidated(store, c));
    let error: unknown;
    try {
      go(store, c, 'complete');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain(
      `round 2 verdicts describe ${later.slice(0, 7)} but round-1/simplify.md describes ${simplified.slice(0, 7)}`,
    );
    expect((error as Error).message).toContain('the code changed after the build');
    expect(getJob(store.db, c.id).stage).toBe('review');
  });
});
