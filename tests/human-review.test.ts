import { describe, expect, it } from 'vitest';

import {
  EDITS_REVIEW_CHECK,
  humanReviewAnswer,
  type HumanReviewOutcome,
  REASON_MAX_CHARS,
  REASON_MAX_LINES,
  reasonOf,
} from '../src/core/human-review.ts';

const spec = { command: 'node', args: ['scripts/needs-human.mjs'], cwd: '.' };
const ran = (exitCode: number | null, stdout = ''): HumanReviewOutcome => ({
  exitCode,
  failure: null,
  stdout,
});

describe('humanReviewAnswer', () => {
  it('requires nobody only for a clean exit 0', () => {
    expect(humanReviewAnswer(['src/a.ts'], spec, ran(0, 'fine\n'))).toEqual({
      required: false,
      exitCode: 0,
      failure: null,
      reason: 'fine',
    });
    expect(humanReviewAnswer([], spec, ran(1, 'Guarded paths: infra/x\nmore\n'))).toEqual({
      required: true,
      exitCode: 1,
      failure: null,
      reason: 'Guarded paths: infra/x\nmore',
    });
    expect(humanReviewAnswer([], spec, ran(3)).reason).toBe('the review command exited 3');
    expect(humanReviewAnswer([], spec, ran(null))).toMatchObject({ required: true });
  });

  it('fails closed on every failure kind, naming the cause', () => {
    const of = (failure: HumanReviewOutcome['failure'], detail?: string) =>
      humanReviewAnswer([], spec, { exitCode: 0, failure, stdout: 'fine', detail });
    expect(of('timeout', 'after 1000 ms')).toMatchObject({
      required: true,
      failure: 'timeout',
      reason: 'the review command timed out: after 1000 ms',
    });
    expect(of('launch-error', 'nope not found on PATH').reason).toContain('could not start: nope');
    const dirty = of('dirty', 'left.txt');
    expect(dirty.required).toBe(true);
    expect(dirty.reason).toContain('left.txt');
    expect(dirty.reason).toContain('git checkout HEAD -- .');
    expect(of('head-moved')).toMatchObject({ required: true, failure: 'head-moved' });
    expect(of('no-merge-base')).toMatchObject({ required: true, failure: 'no-merge-base' });
  });

  it('requires a person when the change edits a path the command names, whatever it returned', () => {
    expect(
      humanReviewAnswer(['src/a.ts', 'scripts/needs-human.mjs'], spec, ran(0, 'fine')),
    ).toEqual({ required: true, exitCode: 0, failure: null, reason: EDITS_REVIEW_CHECK });
    const inCwd = { command: 'node', args: ['--import=./hook.mjs', 'rule.mjs'], cwd: 'tools' };
    expect(humanReviewAnswer(['tools/hook.mjs'], inCwd, ran(0)).reason).toBe(EDITS_REVIEW_CHECK);
    expect(humanReviewAnswer(['tools\\rule.mjs'], inCwd, ran(0)).reason).toBe(EDITS_REVIEW_CHECK);
    expect(humanReviewAnswer(['rule.mjs'], inCwd, ran(0)).required).toBe(false);
  });

  it('caps the reason at the first lines and characters', () => {
    const many = Array.from({ length: 50 }, (_, i) => `line ${String(i)}`).join('\r\n');
    expect(reasonOf(many).split('\n')).toHaveLength(REASON_MAX_LINES);
    expect(reasonOf(many).startsWith('line 0\nline 1\n')).toBe(true);
    expect(reasonOf('x'.repeat(5000))).toHaveLength(REASON_MAX_CHARS);
  });
});
