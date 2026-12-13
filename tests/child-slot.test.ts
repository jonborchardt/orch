/** The switching rule of the controller's one child slot (ticket 0352, docs/ci-overlap.md). */
import { describe, expect, it } from 'vitest';

import { childSlots, nextChild, type SlotEntry } from '../src/core/child-slot.ts';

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
      expect(nextChild([not], null)).toBeNull();
      expect(nextChild([not, B], null)).toBe(B);
      // Even right after the other job's child exited.
      expect(nextChild([not, B], 'job-b')).toBe(B);
    }
    expect(nextChild([A], null)).toBe(A);
  });
});

/** The slot rule for N children (ticket 0483, docs/parallel-children.md "The child slot rule"). */
describe('childSlots', () => {
  const ids = (entries: SlotEntry[]) => entries.map((e) => e.jobId);
  const at = (jobId: string, needAt: number | null, over: Partial<SlotEntry> = {}) =>
    entry(jobId, { needAt, ...over });

  it('of two candidates with the same needAt, the one whose child did not just exit goes first', () => {
    const [a, b] = [at('job-a', 5), at('job-b', 5)];
    expect(childSlots([a, b], ['job-a'], 1)).toEqual([b]);
    expect(childSlots([a, b], ['job-b'], 1)).toEqual([a]);
    // Even when the exited job has waited longer by the clock.
    expect(ids(childSlots([at('job-a', 1), b], ['job-a'], 2))).toEqual(['job-b', 'job-a']);
  });

  it('serves the longest-waiting first: the earliest needAt, whatever the admission order', () => {
    const entries = [at('job-a', 30), at('job-b', 10), at('job-c', 20)];
    expect(ids(childSlots(entries, [], 3))).toEqual(['job-b', 'job-c', 'job-a']);
    expect(ids(childSlots(entries, [], 1))).toEqual(['job-b']);
  });

  it('an unknown time goes before every known one, and ties go by admission order', () => {
    const entries = [at('job-a', 10), at('job-b', null), entry('job-c'), at('job-d', 10)];
    expect(ids(childSlots(entries, [], 4))).toEqual(['job-b', 'job-c', 'job-a', 'job-d']);
    // Among the exited too.
    expect(ids(childSlots(entries, ['job-b', 'job-a', 'job-d'], 4))).toEqual([
      'job-c',
      'job-b',
      'job-a',
      'job-d',
    ]);
  });

  it('returns at most the free slots: every candidate when there are more, none at zero', () => {
    const entries = [at('job-a', 1), at('job-b', 2)];
    expect(childSlots(entries, [], 5)).toEqual(entries);
    expect(childSlots(entries, [], 0)).toEqual([]);
    expect(childSlots(entries, [], -1)).toEqual([]);
    expect(childSlots([], [], 2)).toEqual([]);
  });

  it('never returns an entry with a child, or one that needs none', () => {
    const entries = [
      at('job-a', 1, { hasChild: true }),
      at('job-b', 2, { ciWithPr: true }),
      at('job-c', 3),
    ];
    expect(ids(childSlots(entries, [], 3))).toEqual(['job-c']);
    expect(childSlots([at('job-a', null, { hasChild: true })], [], 1)).toEqual([]);
    // nextChild is the rule at one slot, asked while no child is alive.
    expect(nextChild(entries, null)?.jobId).toBe('job-a');
    expect(nextChild([at('job-a', 30), at('job-b', 10)], null)?.jobId).toBe('job-b');
  });

  /**
   * L jobs that always need a session, C slots. The last job to start needing one is watched:
   * whichever running session exits next, every time, it has a slot after at most L - C exits.
   */
  const LIMITS = [2, 3, 4].flatMap((l) => Array.from({ length: l }, (_, i) => [l, i + 1] as const));
  it.each(LIMITS)('with %i entries and %i slots a job waits for at most L - C exits', (l, c) => {
    const WATCHED = 'job-x';
    interface Sim {
      entries: SlotEntry[];
      clock: number;
      exits: number;
    }
    const give = (sim: Sim, exited: string[]): void => {
      const free = c - sim.entries.filter((e) => e.hasChild).length;
      for (const e of childSlots(sim.entries, exited, free)) {
        e.hasChild = true;
        e.needAt = null;
      }
    };
    let worst = 0;
    const walk = (sim: Sim): void => {
      if (sim.entries.find((e) => e.jobId === WATCHED)?.hasChild) {
        worst = Math.max(worst, sim.exits);
        return;
      }
      expect(sim.exits).toBeLessThan(l);
      for (const running of sim.entries.filter((e) => e.hasChild)) {
        // That session exits, and its job needs another at once, in the same pass.
        const next: Sim = {
          entries: sim.entries.map((e) =>
            e.jobId === running.jobId ? { ...e, hasChild: false, needAt: sim.clock } : { ...e },
          ),
          clock: sim.clock + 1,
          exits: sim.exits + 1,
        };
        give(next, [running.jobId]);
        walk(next);
      }
    };
    // Every other job needed a session before the watched one did, wherever it was admitted.
    for (let position = 0; position < l; position++) {
      const entries = Array.from({ length: l }, (_, i) =>
        i === position ? at(WATCHED, 1) : at(`job-${String(i)}`, 0),
      );
      const sim: Sim = { entries, clock: 2, exits: 0 };
      give(sim, []);
      walk(sim);
    }
    expect(worst).toBe(l - c);
  });
});
