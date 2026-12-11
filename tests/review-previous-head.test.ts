/**
 * Ticket 0463: from round 2 on, the review plan names the head the last reviewed round's verdicts
 * were recorded at, so reviewers judge `git diff <previousHead>..HEAD` and not the whole change.
 */
import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatPlan } from '../src/cli/output.ts';
import { planJob } from '../src/ops/factory.ts';
import { transitionGuarded } from '../src/ops/gates.ts';
import { integrateBase } from '../src/ops/worktree.ts';
import { getJob } from '../src/storage/jobs.ts';
import {
  add,
  consolidated,
  type Ctx,
  go,
  head,
  makePolicyRepo,
  simplify,
  start,
  toReview,
  verdict,
  verify,
} from './drive.ts';
import { answeredBuild, commitFile, gitIn, type TempStore, tempStore } from './helpers.ts';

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

/** Round in review: every always-on reviewer records, correctness asks for changes; back to build. */
function changesRound(c: Ctx): string {
  go(store, c, 'start');
  for (const r of ['security', 'code-quality']) verdict(store, c, r);
  verdict(store, c, 'correctness', 'CHANGES');
  const round = getJob(store.db, c.id).round;
  add(store, c, `round-${String(round)}/consolidated.md`, consolidated(store, c, '1'));
  go(store, c, 'complete');
  return head(c.wt);
}

/** A rework build answering finding `<round>.1`; `beforeVerify` runs after the builder's commit. */
function reworkBuild(c: Ctx, round: number, beforeVerify?: () => void): void {
  go(store, c, 'start');
  commitFile(c.wt, `src/r${String(round + 1)}.ts`, `// r${String(round + 1)}\n`);
  beforeVerify?.();
  verify(store, c);
  add(store, c, 'build.md', answeredBuild(`${String(round)}.1`), true);
  go(store, c, 'complete');
  simplify(store, c);
}

const previousLine = (c: Ctx) =>
  formatPlan(planJob(store, c.id))
    .split('\n')
    .find((l) => l.startsWith("Previous round's head:"));

describe("the review plan's previous round's head", () => {
  it('is null in round 1 and names round 1 verdicts head in round 2', () => {
    const c = start(store, clone);
    toReview(store, c);
    expect(planJob(store, c.id).previousHead).toBeNull();
    expect(previousLine(c)).toBeUndefined();

    const reviewed = changesRound(c);
    reworkBuild(c, 1);
    const plan = planJob(store, c.id);
    expect([plan.stage, plan.round]).toEqual(['review', 2]);
    expect(plan.previousHead).toBe(reviewed);
    expect(head(c.wt)).not.toBe(reviewed);
    expect(previousLine(c)).toMatch(new RegExp(`^Previous round's head:\\s+${reviewed}$`));
  });

  it('names the last reviewed head, not the merge, after a base integration', () => {
    const c = start(store, clone);
    toReview(store, c);
    const reviewed = changesRound(c);
    reworkBuild(c, 1, () => {
      commitFile(clone, 'docs/notes.md', 'upstream\n', 'base: notes');
      gitIn(clone, 'push', '-q', 'origin', 'main');
      expect(integrateBase(store, c.id, { token: c.token }).integration.status).toBe('merged');
    });
    const merge = head(c.wt);
    expect(gitIn(c.wt, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3);
    const plan = planJob(store, c.id);
    expect([plan.stage, plan.round]).toEqual(['review', 2]);
    expect(plan.previousHead).toBe(reviewed);
    expect(plan.previousHead).not.toBe(merge);
  });

  it('skips a round with no reviews, and is null when no earlier round recorded a head', () => {
    const c = start(store, clone);
    toReview(store, c);
    // Round 1 closes without verdicts: a human sends it back to review, which opens round 2.
    go(store, c, 'escalate', 'test');
    transitionGuarded(store, c.id, 'resume', { token: c.token, to: 'review' });
    expect(planJob(store, c.id)).toMatchObject({ stage: 'review', round: 2, previousHead: null });

    const reviewed = changesRound(c);
    // Round 3 is built but never reviewed: escalated from simplify and sent back to build.
    go(store, c, 'start');
    commitFile(c.wt, 'src/r3.ts', '// r3\n');
    verify(store, c);
    add(store, c, 'build.md', answeredBuild('2.1'), true);
    go(store, c, 'complete');
    go(store, c, 'escalate', 'test');
    transitionGuarded(store, c.id, 'resume', { token: c.token, to: 'build' });
    reworkBuild(c, 3);
    const plan = planJob(store, c.id);
    expect([plan.stage, plan.round]).toEqual(['review', 4]);
    expect(plan.previousHead).toBe(reviewed);
  });
});
