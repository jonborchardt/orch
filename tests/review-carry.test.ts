/**
 * The carry rule (ticket 0621, decision 2026-12-24-carried-review-verdicts), pure: each condition
 * failing alone, the passing case, and what counts as naming a file.
 */
import { describe, expect, it } from 'vitest';

import {
  type CarryFacts,
  type CarryReview,
  carryDecision,
  namesPath,
} from '../src/core/review-carry.ts';

const H = 'a'.repeat(40);

const row = (
  round: number,
  reviewer: string,
  verdict: CarryReview['verdict'] = 'pass',
  over: Partial<CarryReview> = {},
): CarryReview => ({
  round,
  reviewer,
  verdict,
  head: H,
  carriedFromRound: null,
  completedAt: '2026-12-24T10:00:00.000Z',
  ...over,
});

const round1 = [row(1, 'security'), row(1, 'correctness'), row(1, 'code-quality', 'changes')];

const facts = (over: Partial<CarryFacts> = {}): CarryFacts => ({
  round: 2,
  reviews: round1,
  completed: { proceededAtLimit: false },
  findings: [{ id: '1.1', reviewers: ['code-quality'] }],
  reviewText: '# Review\n\n## Findings\n1. [MAJOR] src/x.ts:42 — wrong → fix\n\nVERDICT: CHANGES\n',
  ancestor: true,
  changed: ['src/x.ts'],
  sensitive: [],
  specRegisteredAt: '2026-12-24T09:00:00.000Z',
  ...over,
});

const carried = (f: CarryFacts) => carryDecision(f).carried.map((c) => c.reviewer);

describe('carryDecision', () => {
  it('carries every other PASS of the previous round, naming the round and head', () => {
    expect(carryDecision(facts())).toEqual({
      reason: null,
      changesBy: 'code-quality',
      carried: [
        { reviewer: 'security', fromRound: 1, fromHead: H },
        { reviewer: 'correctness', fromRound: 1, fromHead: H },
      ],
    });
  });

  it('condition 1: exactly one reviewer at CHANGES, a completed round, not proceeded at the limit', () => {
    const two = [row(1, 'security', 'changes'), ...round1.slice(1)];
    expect(carryDecision(facts({ reviews: two })).reason).toContain('not exactly one');
    const none = round1.map((r) => ({ ...r, verdict: 'pass' as const }));
    expect(carryDecision(facts({ reviews: none })).reason).toContain('not exactly one');
    expect(carryDecision(facts({ completed: null })).reason).toContain('did not complete');
    expect(carryDecision(facts({ completed: { proceededAtLimit: true } })).reason).toContain(
      'round limit',
    );
    expect(carryDecision(facts({ round: 1 })).reason).toContain('no earlier review round');
  });

  it('condition 2: the consolidation is attributed and blames the one reviewer alone', () => {
    expect(carryDecision(facts({ findings: null })).reason).toContain('not fully attributed');
    const shared = [{ id: '1.1', reviewers: ['code-quality', 'security'] }];
    expect(carryDecision(facts({ findings: shared }))).toMatchObject({
      reason: expect.stringContaining('names security') as string,
      carried: [],
    });
    // No blocking line at all is still that reviewer's round.
    expect(carried(facts({ findings: [] }))).toEqual(['security', 'correctness']);
  });

  it('condition 3: only a PASS at the round head that was not itself carried; no chains', () => {
    const other = [row(1, 'security', 'pass', { head: 'b'.repeat(40) }), ...round1.slice(1)];
    expect(carried(facts({ reviews: other }))).toEqual(['correctness']);
    const pending = [row(1, 'security', null), ...round1.slice(1)];
    expect(carried(facts({ reviews: pending }))).toEqual(['correctness']);
    const chained = [row(1, 'security', 'pass', { carriedFromRound: 0 }), ...round1.slice(1)];
    expect(carryDecision(facts({ reviews: chained }))).toMatchObject({
      reason: expect.stringContaining('carried verdicts itself') as string,
      carried: [],
    });
  });

  it('condition 4: the head is an ancestor and every changed path is named under Findings', () => {
    expect(carryDecision(facts({ ancestor: false })).reason).toContain('not an ancestor');
    expect(carryDecision(facts({ changed: null })).reason).toContain('could not be read');
    expect(carryDecision(facts({ reviewText: null })).reason).toContain('missing or changed');
    expect(carryDecision(facts({ changed: ['src/x.ts', 'src/y.ts'] })).reason).toContain(
      'touches src/y.ts',
    );
    // Named outside the Findings section does not count.
    const elsewhere = '# Review\n\n## Findings\nnone\n\n## Scope checked\nsrc/x.ts\n';
    expect(carryDecision(facts({ reviewText: elsewhere })).reason).toContain('touches src/x.ts');
  });

  it('condition 5: no changed path is sensitive', () => {
    expect(carryDecision(facts({ sensitive: ['src/x.ts'] })).reason).toContain('sensitive');
  });

  it('condition 6: spec.md was not registered since the verdicts; a tie counts as later', () => {
    expect(carryDecision(facts({ specRegisteredAt: '2026-12-24T11:00:00.000Z' })).reason).toContain(
      'spec.md',
    );
    expect(carryDecision(facts({ specRegisteredAt: '2026-12-24T10:00:00.000Z' })).reason).toContain(
      'spec.md',
    );
    expect(carried(facts({ specRegisteredAt: null }))).toEqual(['security', 'correctness']);
  });

  it('per reviewer: the one that asked for changes, and one that already ran this round, are not carried', () => {
    const ran = [...round1, row(2, 'security', 'changes')];
    expect(carryDecision(facts({ reviews: ran }))).toMatchObject({
      reason: null,
      carried: [{ reviewer: 'correctness' }],
    });
    // A row carried or pending this round can be carried (again).
    const again = [
      ...round1,
      row(2, 'security', 'pass', { carriedFromRound: 1 }),
      row(2, 'correctness', null),
    ];
    expect(carried(facts({ reviews: again }))).toEqual(['security', 'correctness']);
  });
});

describe('namesPath', () => {
  it('matches a path with a line, a range, backticks, brackets, and punctuation', () => {
    expect(namesPath('1. src/x.ts:42 — wrong', 'src/x.ts')).toBe(true);
    expect(namesPath('see docs/development.md:12-14 for it', 'docs/development.md')).toBe(true);
    expect(namesPath('in `src/x.ts` the helper', 'src/x.ts')).toBe(true);
    expect(namesPath('(src/x.ts), [src/y.ts]; "src/z.ts"', 'src/x.ts')).toBe(true);
    expect(namesPath('(src/x.ts), [src/y.ts]; "src/z.ts"', 'src/y.ts')).toBe(true);
    expect(namesPath('(src/x.ts), [src/y.ts]; "src/z.ts"', 'src/z.ts')).toBe(true);
    expect(namesPath('first line\nsrc/x.ts', 'src/x.ts')).toBe(true);
  });

  it('does not match a longer path, a suffix of one, another case, or a trailing dot', () => {
    expect(namesPath('docs/README.md:3', 'README.md')).toBe(false);
    expect(namesPath('src/x.tsx:3', 'src/x.ts')).toBe(false);
    expect(namesPath('src/x.ts:3', 'x.ts')).toBe(false);
    expect(namesPath('SRC/X.ts:3', 'src/x.ts')).toBe(false);
    expect(namesPath('fix src/x.ts.', 'src/x.ts')).toBe(false);
    expect(namesPath('srcXx.ts', 'src.x.ts')).toBe(false);
  });
});
