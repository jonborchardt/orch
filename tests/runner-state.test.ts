/** Telling the dead controller's Claude child from a process that reused its PID (ticket 0097). */
import { describe, expect, it } from 'vitest';

import {
  childIdentity,
  classifyStart,
  type RunnerChild,
  START_SLACK_AFTER_MS,
  START_SLACK_BEFORE_MS,
} from '../src/ops/runner-state.ts';

const T = Date.parse('2026-11-23T10:00:00.000Z');

describe('classifyStart', () => {
  it('is original inside the window, reused outside it, unknown without a reading', () => {
    expect(classifyStart(T, T)).toBe('original');
    expect(classifyStart(T, T - START_SLACK_BEFORE_MS)).toBe('original');
    expect(classifyStart(T, T + START_SLACK_AFTER_MS)).toBe('original');
    expect(classifyStart(T, T - START_SLACK_BEFORE_MS - 1)).toBe('reused');
    expect(classifyStart(T, T + START_SLACK_AFTER_MS + 1)).toBe('reused');
    expect(classifyStart(T, null)).toBe('unknown');
    expect(classifyStart(Number.NaN, T)).toBe('unknown');
  });
});

describe('childIdentity', () => {
  const now = new Date().toISOString();
  const never = (): number => {
    throw new Error('no lookup for a child that is gone');
  };

  it('is gone with a dead PID, and never looks it up then', () => {
    expect(childIdentity({ pid: 2 ** 31 - 1, startedAt: now, jobId: 'job-0000000a' }, never)).toBe(
      'gone',
    );
  });

  it('asks the lookup about a live PID', () => {
    const live: RunnerChild = { pid: process.pid, startedAt: now, jobId: 'job-0000000a' };
    expect(childIdentity(live, () => Date.parse(now))).toBe('original');
    expect(childIdentity(live, () => Date.parse(now) - 3_600_000)).toBe('reused');
    expect(childIdentity(live, () => null)).toBe('unknown');
  });
});
