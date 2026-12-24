/**
 * Ticket 0621: a review round sent back by one reviewer, fixed inside the file it named, runs only
 * that reviewer again. The plan, the review rows and events, the receipt, the job page's read
 * model, and the run counts say which verdicts were carried and from which head.
 */
import { describe, expect, it } from 'vitest';

import { formatPlan } from '../src/cli/output.ts';
import { ValidationError } from '../src/core/errors.ts';
import { planJob } from '../src/ops/factory.ts';
import { buildReceipt, receiptMarkdown } from '../src/ops/receipt.ts';
import { jobUsage } from '../src/ops/usage.ts';
import { agents, detail } from '../src/server/api.ts';
import { eventsOfTypes } from '../src/storage/events.ts';
import { getJob, listReviews } from '../src/storage/jobs.ts';
import { add, consolidated, go, head, verdict } from './drive.ts';
import { type TempStore, useJobRepo } from './helpers.ts';
import { carry, toRound2 } from './review-carry-fixture.ts';

let store: TempStore;
let clone: string;
useJobRepo({ shim: null, policy: true }, (s) => ({ store, clone } = s));

const rowOf = (id: string, round: number, reviewer: string) =>
  listReviews(store.db, id).find((r) => r.round === round && r.reviewer === reviewer);

describe('a one-reviewer rework round carries the other verdicts', () => {
  it('plans, records, completes, and reports the carried verdicts (AC2, AC3, AC5, AC7, AC8, AC10)', () => {
    const c = toRound2(store, clone);
    const reviewed = rowOf(c.id, 1, 'security')?.head ?? '';
    const now = head(c.wt);
    expect(reviewed).not.toBe(now);

    // AC2: the plan runs code-quality only and names the carried verdicts and their head.
    const plan = planJob(store, c.id);
    expect(plan.agents.map((a) => a.role)).toEqual(['code-quality']);
    expect(plan.carried).toEqual([
      { reviewer: 'security', fromRound: 1, fromHead: reviewed },
      { reviewer: 'correctness', fromRound: 1, fromHead: reviewed },
    ]);
    // The reason names each carried reviewer once, under "Do not run", and only the reviewer to
    // run under "Pending".
    expect(plan.reason).toBe(
      'Review round 2 of 3: run 1 reviewer, record verdicts, consolidate. ' +
        'Do not run security, correctness: the fix stays within the files the one CHANGES review ' +
        `named, so each PASS of round 1 (at ${reviewed.slice(0, 7)}) is carried forward with ` +
        'review record --carry. Pending: code-quality.',
    );
    const tok = ' --token <token>';
    expect(plan.commands).toContain(
      `orch job review record ${c.id} --reviewer security --carry${tok}`,
    );
    expect(plan.commands).toContain(
      `orch job review record ${c.id} --reviewer correctness --carry${tok}`,
    );
    expect(plan.commands.filter((x) => x.includes('--verdict'))).toHaveLength(1);
    expect(formatPlan(plan)).toContain(
      `security (round 1 at ${reviewed.slice(0, 7)}), correctness (round 1 at ${reviewed.slice(0, 7)})`,
    );

    // AC5: the reviewer that asked for the changes is never carried.
    expect(() => carry(store, c, 'code-quality')).toThrow(ValidationError);
    expect(() => carry(store, c, 'code-quality')).toThrow(/asked for the changes/);
    expect(rowOf(c.id, 2, 'code-quality')).toBeUndefined();

    // AC3: the carried row is a PASS of this round at HEAD, naming its source.
    const source = rowOf(c.id, 1, 'security');
    expect(carry(store, c, 'security')).toMatchObject({
      round: 2,
      verdict: 'pass',
      head: now,
      carriedFromRound: 1,
      artifactId: source?.artifactId,
      model: source?.model,
      sameAsAuthor: source?.sameAsAuthor,
    });
    expect(eventsOfTypes(store.db, c.id, ['review.recorded'])[0]?.payload).toEqual({
      round: 2,
      reviewer: 'security',
      verdict: 'pass',
      carriedFromRound: 1,
      carriedFromHead: reviewed,
    });
    // Carrying over a carried or a pending row is allowed.
    carry(store, c, 'security');
    carry(store, c, 'correctness');
    expect(planJob(store, c.id).carried.map((x) => x.reviewer)).toEqual([
      'security',
      'correctness',
    ]);

    // A run verdict for a carried reviewer makes its row a run review again; AC5: it is then no
    // longer carried, and --carry leaves the row alone.
    verdict(store, c, 'correctness');
    const ran = rowOf(c.id, 2, 'correctness');
    expect(ran).toMatchObject({ verdict: 'pass', carriedFromRound: null });
    expect(() => carry(store, c, 'correctness')).toThrow(/already recorded a verdict this round/);
    expect(rowOf(c.id, 2, 'correctness')).toEqual(ran);
    expect(planJob(store, c.id)).toMatchObject({ carried: [{ reviewer: 'security' }] });
    expect(planJob(store, c.id).agents.map((a) => a.role)).toEqual(['correctness', 'code-quality']);

    // AC7: a blocking finding of this round cannot name a carried reviewer.
    verdict(store, c, 'code-quality');
    expect(planJob(store, c.id).reason).toMatch(/Do not run security: .* All verdicts recorded\.$/);
    expect(() => add(store, c, 'round-2/consolidated.md', consolidated(store, c, '1'))).toThrow(
      /security, whose verdict this round is carried/,
    );
    add(store, c, 'round-2/consolidated.md', consolidated(store, c, '0'));
    go(store, c, 'complete');
    expect(getJob(store.db, c.id)).toMatchObject({ stage: 'approve', round: 2 });

    // AC8: the receipt marks the carried review, in JSON and in Markdown.
    const receipt = buildReceipt(store, getJob(store.db, c.id));
    expect(receipt.reviews.filter((r) => r.round === 2)).toEqual([
      expect.objectContaining({
        reviewer: 'security',
        carriedFromRound: 1,
        carriedFromHead: reviewed,
      }),
      expect.objectContaining({
        reviewer: 'correctness',
        carriedFromRound: null,
        carriedFromHead: null,
      }),
      expect.objectContaining({
        reviewer: 'code-quality',
        carriedFromRound: null,
        carriedFromHead: null,
      }),
    ]);
    expect(receiptMarkdown(receipt)).toContain(
      `security pass (carried from round 1 at ${reviewed.slice(0, 7)})`,
    );
    // The job page's read model carries the same two facts.
    const shown = detail(store, c.id).rounds.find((r) => r.round === 2)?.reviews;
    expect(shown?.find((r) => r.reviewer === 'security')).toMatchObject({
      carriedFromRound: 1,
      carriedFromHead: reviewed,
    });
    expect(shown?.find((r) => r.reviewer === 'correctness')?.carriedFromHead).toBeNull();

    // AC10: a carried row is not a reviewer run.
    expect(
      jobUsage(store, c.id)
        .reviews.filter((r) => r.round === 2)
        .map((r) => r.reviewer),
    ).toEqual(['correctness', 'code-quality']);
    const view = agents(store);
    expect(view.reviewers.find((r) => r.role === 'security')).toMatchObject({ runs: 1, pass: 1 });
    expect(view.reviewers.find((r) => r.role === 'code-quality')).toMatchObject({ runs: 2 });
    const byModel = (role: string) =>
      view.byModel.reviewers.filter((r) => r.role === role).reduce((n, r) => n + r.reviews, 0);
    expect([byModel('security'), byModel('correctness'), byModel('code-quality')]).toEqual([
      1, 2, 2,
    ]);
  });
});
