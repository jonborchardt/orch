/**
 * Ticket 0409: at the review-round limit a round with no blocking finding goes on to approve, and
 * the approve plan hands the approver the remaining findings.
 */
import { describe, expect, it } from 'vitest';
import { resumeFactoryJob } from '../src/ops/factory.ts';
import { type Ctx, next, reviewRound, runStage, SESSION, start, store } from './factory-fixture.ts';
import { commitFile } from './helpers.ts';

function toReview(c: Ctx): void {
  runStage(c, 'spec.md');
  commitFile(c.wt, 'src/export.ts', '// src/export.ts');
  runStage(c, 'build.md');
}

const SENTENCE = 'counts no blocking finding';

describe('factory: the last allowed review round', () => {
  it('CHANGES with BLOCKING: 0 proceeds to approve; the plan names the findings for the approver', () => {
    const c = start('Tight budget', undefined, 1);
    toReview(c);
    const done = reviewRound(c, { security: 'CHANGES' });
    expect([done.stage, done.status, done.round]).toEqual(['approve', 'pending', 1]);
    const plan = next(c.id);
    expect(plan.agents[0]?.agent).toBe('factory-approver');
    expect(plan.reason).toContain(SENTENCE);
    expect(plan.reason).toContain('round-1/consolidated.md');
    expect(plan.reason).toContain('security asked for changes');
    expect(plan.reason).toContain('Outstanding findings');
  });

  it('an all-PASS round gets no such sentence', () => {
    const c = start('Tight budget', undefined, 1);
    toReview(c);
    expect(reviewRound(c, {}).stage).toBe('approve');
    expect(next(c.id).reason).not.toContain(SENTENCE);
  });

  it('a job stopped on blocking findings and resumed to approve by a person gets none either', () => {
    const c = start('Tight budget', undefined, 1);
    toReview(c);
    expect(reviewRound(c, { security: 'CHANGES' }, 2).stage).toBe('needs-human');
    expect(next(c.id).blockedReason).toBe('max review rounds reached');
    const r = resumeFactoryJob(store, c.id, { source: 'cli', session: SESSION, to: 'approve' });
    expect(r.plan.stage).toBe('approve');
    expect(r.plan.reason).not.toContain(SENTENCE);
  });
});
