/** Ticket 0384: the pure rule for orch's corrective tickets on recurring intervention causes. */
import { describe, expect, it } from 'vitest';

import {
  alongside,
  CORRECTIVE_DAYS,
  CORRECTIVE_JOBS,
  CORRECTIVE_OUTCOMES,
  correctiveDecision,
  type CorrectiveFacts,
  correctiveTitle,
  inWindow,
  OUTCOME_JOBS,
  outcomeSide as side,
  outcomeVerdict,
  type PlacedIncident,
  templateOf,
  TEMPLATES,
} from '../src/core/corrective-tickets.ts';
import { type FilingMatch, ORCH_FILING_DAILY_CAP } from '../src/core/flaky-tickets.ts';
import { CAUSE_CLASSES, CAUSES, classOf } from '../src/core/intervention.ts';
import { findDuplicates } from '../src/core/ticket-duplicates.ts';

const facts = (f: Partial<CorrectiveFacts> = {}): CorrectiveFacts => {
  const cause = f.cause ?? 'ci-not-reported';
  return { cause, class: classOf(cause), jobs: 3, matches: [], filedToday: 0, ...f };
};
const match = (m: Partial<FilingMatch> & Pick<FilingMatch, 'id' | 'status'>): FilingMatch => ({
  priority: 'P2',
  closedAt: null,
  postFix: false,
  ...m,
});

describe('corrective tickets rule', () => {
  it('has its constants and the outcomes it records', () => {
    expect([CORRECTIVE_JOBS, CORRECTIVE_DAYS, ORCH_FILING_DAILY_CAP]).toEqual([3, 7, 5]);
    expect(CORRECTIVE_OUTCOMES).toEqual(['none', 'file', 'note', 'not-filed']);
  });

  it('never files for an inherently-human cause', () => {
    for (const cause of CAUSES.filter((c) => CAUSE_CLASSES[c] === 'inherently-human')) {
      expect(correctiveDecision(facts({ cause, jobs: 99 }))).toEqual({
        kind: 'none',
        reason: 'class',
      });
    }
  });

  it('recoverable, system-defect and unnecessary: nothing at 2 jobs, a filing at 3', () => {
    const below = { kind: 'none', reason: 'below-threshold' };
    expect(correctiveDecision(facts({ jobs: 2 }))).toEqual(below);
    expect(correctiveDecision(facts())).toEqual({ kind: 'file', as: 'bug', related: null });
    expect(correctiveDecision(facts({ cause: 'review-budget', jobs: 2 }))).toEqual(below);
    expect(correctiveDecision(facts({ cause: 'review-budget' }))).toMatchObject({
      kind: 'file',
      as: 'question',
    });
    expect(correctiveDecision(facts({ cause: 'orch-defect', jobs: 2 }))).toEqual(below);
    expect(correctiveDecision(facts({ cause: 'orch-defect' }))).toMatchObject({
      kind: 'file',
      as: 'question',
    });
    // No code has the class yet, so it is given beside a cause.
    const unnecessary = { cause: 'scope-gap', class: 'unnecessary' } as const;
    expect(correctiveDecision(facts({ ...unnecessary, jobs: 2 }))).toEqual(below);
    expect(correctiveDecision(facts(unnecessary))).toMatchObject({ kind: 'file', as: 'question' });
  });

  it('external: only a cause its template calls routable', () => {
    for (const cause of ['ci-provider', 'environment'] as const) {
      expect(correctiveDecision(facts({ cause }))).toEqual({
        kind: 'file',
        as: 'bug',
        related: null,
      });
    }
    for (const cause of ['github', 'claude-service', 'claude-login', 'outside-change'] as const) {
      expect(correctiveDecision(facts({ cause, jobs: 99 }))).toEqual({
        kind: 'none',
        reason: 'not-routable',
      });
    }
  });

  it('unknown: only ever a question', () => {
    expect(correctiveDecision(facts({ cause: 'unknown' }))).toEqual({
      kind: 'file',
      as: 'question',
      related: null,
    });
    // Whatever the cause's template says.
    expect(correctiveDecision(facts({ class: 'unknown' }))).toMatchObject({ as: 'question' });
  });

  it('an occurrence is inside the 7-day window up to and including its edge', () => {
    const now = Date.parse('2026-12-08T00:00:00.000Z');
    const at = (ms: number) => new Date(ms).toISOString();
    const edge = now - CORRECTIVE_DAYS * 86_400_000;
    expect([edge, now, now - 1].map((ms) => inWindow(at(ms), now))).toEqual([true, true, true]);
    expect(inWindow(at(edge - 1), now)).toBe(false);
  });

  it('once qualified, decides as the shared filing decision does', () => {
    const open = [match({ id: 9, status: 'open' }), match({ id: 4, status: 'in-progress' })];
    expect(correctiveDecision(facts({ matches: open, filedToday: 5 }))).toEqual({
      kind: 'note',
      ticket: 4,
    });
    const done = (postFix: boolean) => [
      match({ id: 5, status: 'done', closedAt: '2026-12-01', postFix }),
    ];
    expect(correctiveDecision(facts({ matches: done(false) }))).toEqual({
      kind: 'not-filed',
      reason: 'not-post-fix',
      ticket: 5,
    });
    expect(correctiveDecision(facts({ matches: done(true) }))).toEqual({
      kind: 'file',
      as: 'bug',
      related: 5,
    });
    expect(correctiveDecision(facts({ matches: [match({ id: 3, status: 'dropped' })] }))).toEqual({
      kind: 'not-filed',
      reason: 'dropped-or-duplicate',
      ticket: null,
    });
    expect(correctiveDecision(facts({ filedToday: 4 }))).toMatchObject({ kind: 'file' });
    expect(correctiveDecision(facts({ filedToday: 5 }))).toEqual({
      kind: 'not-filed',
      reason: 'daily-cap',
      ticket: null,
    });
  });

  it('has one template per qualifying cause, a build fix only where it names boxes', () => {
    for (const cause of CAUSES) {
      const cls = classOf(cause);
      const t = TEMPLATES[cause];
      if (cls === 'inherently-human') expect(t).toBeUndefined();
      else if (cls !== 'external') expect(t?.wanted).toBeTruthy();
      if (t?.routable !== undefined) expect(cls).toBe('external');
      expect(t?.fix === 'build').toBe((t?.boxes?.length ?? 0) > 0);
    }
    const built = CAUSES.filter((c) => TEMPLATES[c]?.fix === 'build');
    expect(built).toEqual(['ci-not-reported', 'ci-provider', 'environment']);
    expect(templateOf('github').fix).toBe('question');
    for (const cause of [
      'regression-not-deterministic',
      'already-delivered',
      'artifact-write-denied',
    ] as const) {
      expect(TEMPLATES[cause]?.wanted).toBeTruthy();
      expect(TEMPLATES[cause]?.fix).toBe('question');
      expect(correctiveDecision(facts({ cause }))).toMatchObject({ kind: 'file', as: 'question' });
    }
  });

  it('the title is the matcher key, one per cause', () => {
    expect(correctiveTitle('ci-not-reported')).toBe('Recurring intervention: ci-not-reported');
    const existing = CAUSES.map((c, id) => ({ id, title: correctiveTitle(c), body: null }));
    for (const [id, c] of CAUSES.entries()) {
      expect(findDuplicates({ title: correctiveTitle(c), body: null }, existing)).toEqual([
        { id, key: 'title' },
      ]);
    }
  });
});

describe('corrective outcome rule (ticket 0385)', () => {
  const N = OUTCOME_JOBS;
  const before = side(10, 4); // rate 0.4

  it('is too early under N after-jobs, then stopped, reduced, or persists (AC3)', () => {
    expect(N).toBe(10);
    expect(outcomeVerdict(before, side(N - 1, 0))).toBe('too early');
    expect(outcomeVerdict(before, side(0, 0))).toBe('too early');
    expect(outcomeVerdict(before, side(N, 0))).toBe('stopped');
    expect(outcomeVerdict(before, side(N, 3))).toBe('reduced');
    expect(outcomeVerdict(before, side(N, 4))).toBe('persists');
    expect(outcomeVerdict(before, side(N, 5))).toBe('persists');
    expect(outcomeVerdict(side(0, 0), side(N, 1))).toBe('persists');
    expect(outcomeVerdict(side(0, 0), side(N, 0))).toBe('stopped');
    expect(side(0, 0)).toEqual({ jobs: 0, incidents: 0, rate: null });
  });

  it('lists the causes that rose where the stopped one was, sorted', () => {
    const at = (
      cause: PlacedIncident['cause'],
      after: boolean,
      repo = 'r1',
      stage: string | null = 'review',
    ): PlacedIncident => ({ cause, repo, stage, after });
    const jobs = { before: 10, after: 10 };
    const incidents = [
      at('review-budget', false),
      // Rose from nothing, same repository and stage.
      at('scope-gap', true),
      // Same stage in another repository; before-rate 0.1, after 0.2.
      at('merge-conflict', false, 'r2', 'review'),
      at('merge-conflict', true, 'r2', 'review'),
      at('merge-conflict', true, 'r2', 'review'),
      // Did not rise: 1 before, 1 after.
      at('environment', false),
      at('environment', true),
      // Rose, but neither repository nor stage is shared.
      at('ci-provider', true, 'r3', 'ci'),
    ];
    expect(alongside('review-budget', incidents, jobs)).toEqual(['merge-conflict', 'scope-gap']);
    // A null before-rate counts as lower.
    expect(alongside('review-budget', incidents, { before: 0, after: 10 })).toEqual([
      'environment',
      'merge-conflict',
      'scope-gap',
    ]);
    expect(alongside('review-budget', [at('review-budget', false)], jobs)).toEqual([]);
  });
});
