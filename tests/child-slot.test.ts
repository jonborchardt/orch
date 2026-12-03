/** The switching rule of the controller's one child slot (ticket 0352, docs/ci-overlap.md). */
import { describe, expect, it } from 'vitest';

import { needsChild, nextChild, type SlotEntry } from '../src/core/child-slot.ts';

const entry = (jobId: string, over: Partial<SlotEntry> = {}): SlotEntry => ({
  jobId,
  terminal: false,
  needsHuman: false,
  waiting: false,
  ciWithPr: false,
  ...over,
});
const A = entry('job-a');
const B = entry('job-b');

describe('nextChild', () => {
  it('(a) gives the slot to the other job after a child exits, when it needs one', () => {
    expect(nextChild([A, B], 'job-a')).toBe(B);
    expect(nextChild([A, B], 'job-b')).toBe(A);
  });

  it('(b) takes the first candidate in admission order otherwise', () => {
    // No child exited.
    expect(nextChild([A, B], null)).toBe(A);
    expect(nextChild([B, A], null)).toBe(B);
    // The other job needs no session: the one that exited goes again.
    const inCi = entry('job-b', { ciWithPr: true });
    expect(nextChild([A, inCi], 'job-a')).toBe(A);
    expect(nextChild([inCi, A], 'job-a')).toBe(A);
    // The exited job is not in flight any more.
    expect(nextChild([A, B], 'job-gone')).toBe(A);
  });

  it('(c) gives the slot to nobody when no job needs it', () => {
    expect(nextChild([], null)).toBeNull();
    expect(
      nextChild([entry('job-a', { terminal: true }), entry('job-b', { ciWithPr: true })], 'job-a'),
    ).toBeNull();
  });

  it('(d) a terminal, needs-human, waiting, or ci-with-PR job is not a candidate', () => {
    const facts: Partial<SlotEntry>[] = [
      { terminal: true },
      { needsHuman: true },
      { waiting: true },
      { ciWithPr: true },
    ];
    for (const fact of facts) {
      const not = entry('job-a', fact);
      expect(needsChild(not)).toBe(false);
      expect(nextChild([not], null)).toBeNull();
      expect(nextChild([not, B], null)).toBe(B);
      // Even right after the other job's child exited.
      expect(nextChild([not, B], 'job-b')).toBe(B);
    }
    expect(needsChild(A)).toBe(true);
  });
});
