/**
 * Ticket 0621: a round with carried rows still needs every verdict at one head (AC6), and the
 * round after a carried round runs every reviewer (no chains, AC4).
 */
import { describe, expect, it } from 'vitest';

import { WorkflowError } from '../src/core/errors.ts';
import { planJob } from '../src/ops/factory.ts';
import { getJob, listReviews, transitionJob } from '../src/storage/jobs.ts';
import { add, go } from './drive.ts';
import { commitFile, type TempStore, useJobRepo } from './helpers.ts';
import { blames, carry, FILE, objects, rework, toRound2 } from './review-carry-fixture.ts';

let store: TempStore;
let clone: string;
useJobRepo({ shim: null, policy: true }, (s) => ({ store, clone } = s));

const rowOf = (id: string, round: number, reviewer: string) =>
  listReviews(store.db, id).find((r) => r.round === round && r.reviewer === reviewer);

describe('rounds around a carried round', () => {
  it('refuses a round whose carried rows are at an older head than the run verdict (AC6)', () => {
    const c = toRound2(store, clone);
    carry(store, c, 'security');
    carry(store, c, 'correctness');
    // A commit after the carried rows: the run verdict is at another head.
    commitFile(c.wt, FILE, '// later\n', 'later');
    objects(store, c);
    add(store, c, 'round-2/consolidated.md', blames(store, c));
    // The gate sees evidence for another commit; the transition itself names the mixed heads.
    expect(() => go(store, c, 'complete')).toThrow(/round 2 verdicts describe/);
    const complete = () => transitionJob(store, c.id, 'complete', { token: c.token });
    expect(complete).toThrow(WorkflowError);
    expect(complete).toThrow(/Reviewers evaluated different commits/);
    expect(getJob(store.db, c.id)).toMatchObject({ stage: 'review', status: 'running' });
  });

  it('does not chain: the round after a carried round runs every reviewer (AC4)', () => {
    const c = toRound2(store, clone);
    carry(store, c, 'security');
    carry(store, c, 'correctness');
    objects(store, c);
    add(store, c, 'round-2/consolidated.md', blames(store, c));
    go(store, c, 'complete');
    expect(getJob(store.db, c.id)).toMatchObject({ stage: 'build', round: 2 });

    rework(store, c, [FILE], '2.1');
    go(store, c, 'start');
    expect(getJob(store.db, c.id).round).toBe(3);
    const plan = planJob(store, c.id);
    expect(plan.carried).toEqual([]);
    expect(plan.agents.map((a) => a.role)).toEqual(['security', 'correctness', 'code-quality']);
    expect(() => carry(store, c, 'security')).toThrow(/carried verdicts itself/);
    expect(rowOf(c.id, 3, 'security')).toBeUndefined();
  });
});
