/** Ticket 0285: the deterministic duplicate keys, checked against real duplicate pairs. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  findDuplicates,
  normaliseTitle,
  pathLines,
  samePath,
  testRefs,
} from '../src/core/ticket-duplicates.ts';

interface Real {
  id: number;
  repo: string;
  duplicateOf: number | null;
  title: string;
  body: string;
}
// Copied from `orch ticket show <id> --json` (title, body, duplicateOf); never read from a store.
const REAL: Real[] = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures', 'duplicate-tickets.json'), 'utf8'),
) as Real[];
const real = (id: number): Real => {
  const t = REAL.find((r) => r.id === id);
  if (!t) throw new Error(`fixture ${String(id)} missing`);
  return t;
};
const match = (a: { title: string; body?: string }, b: Real) =>
  findDuplicates({ title: a.title, body: a.body ?? null }, [b]);

describe('real duplicate pairs', () => {
  // The recorded duplicates are semantic: different words for the same request, no shared file
  // reference. Deterministic keys do not see them; that is the stated limit, not tuned away.
  it.each([
    [20, 11],
    [23, 31],
    [24, 167],
    [25, 166],
    [29, 136],
    [46, 10],
    [49, 13],
  ])('%i -> %i is recorded but shares no deterministic key', (dup, of) => {
    expect(real(dup).duplicateOf).toBe(of);
    expect(match(real(dup), real(of))).toEqual([]);
  });

  // Three flaky e2e tickets about three different spec files: rightly not one another's duplicates.
  it.each([
    [205, 208],
    [205, 215],
    [208, 215],
  ])('%i and %i name different tests and do not match', (a, b) => {
    expect(match(real(a), real(b))).toEqual([]);
  });
});

describe('re-filings of 0215 match', () => {
  const t215 = real(215);
  it.each([
    'FLAKY E2E: studio-audio.spec.ts:21 Audio Lab heading not visible within 5s',
    'Flaky e2e studio-audio.spec.ts:21 -- Audio Lab heading not visible within 5s!',
    'Ticket 0215: Flaky e2e: studio-audio.spec.ts:21 Audio Lab heading not visible within 5s',
    'Flaky e2e (run 3): studio-audio.spec.ts:21 Audio Lab heading not visible within 5s',
    'Flaky e2e: studio-audio.spec.ts:21 Audio Lab heading not visible within 5s (job-034dc02e)',
  ])('by title: %s', (title) => {
    expect(match({ title }, t215)).toEqual([{ id: 215, key: 'title' }]);
  });

  it('by path:line from a body citing the longer path', () => {
    expect(
      match(
        { title: 'Audio lab e2e flakes again', body: 'Fails at e2e/studio-audio.spec.ts:21.' },
        t215,
      ),
    ).toEqual([{ id: 215, key: 'path:line studio-audio.spec.ts:21' }]);
  });

  it('by file > test name with different spacing, case, and separator', () => {
    // A title without the path:line, so only the test reference can match.
    const existing = {
      ...t215,
      title: 'Flaky e2e: Audio Lab heading not visible within 5s',
      body: 'e2e/studio-audio.spec.ts > Audio Lab > loads the heading',
    };
    expect(
      match(
        {
          title: 'Heading flake',
          body: '[chromium] › STUDIO-AUDIO.spec.ts:21:3 ›  audio lab  ›  Loads the heading',
        },
        existing,
      ),
    ).toEqual([{ id: 215, key: 'test e2e/studio-audio.spec.ts > audio lab > loads the heading' }]);
  });
});

describe('normaliser and extractors', () => {
  it('strips ticket numbers, run numbers, job ids, punctuation, and spacing', () => {
    expect(normaliseTitle('Ticket 205: Fix  the #12 thing, run 3 (0205) job-abc123')).toBe(
      'fix the thing',
    );
    expect(normaliseTitle('Retry attempt 2 / round 4')).toBe('retry');
    expect(normaliseTitle('0205')).toBe('');
    expect(
      findDuplicates({ title: '#1', body: null }, [{ id: 1, title: '#2', body: null }]),
    ).toEqual([]);
  });

  it('reads backslash paths, folds case, and needs a file extension', () => {
    expect(pathLines('see E2E\\Studio.spec.ts:7 and src/a.ts:12:4')).toEqual([
      { path: 'e2e/studio.spec.ts', line: 7 },
      { path: 'src/a.ts', line: 12 },
    ]);
    expect(pathLines('http://127.0.0.1:4173 and localhost:80 and 12:30')).toEqual([]);
    expect(testRefs('a.ts:3 > one >two')).toEqual([{ path: 'a.ts', test: 'one > two' }]);
    expect(testRefs('a.ts->b and x > y')).toEqual([]);
  });

  it('suffixes match only at a / boundary; a different line never matches', () => {
    expect(samePath('a.ts', 'src/a.ts')).toBe(true);
    expect(samePath('a.ts', 'data.ts')).toBe(false);
    const has = (body: string) =>
      findDuplicates({ title: 'x', body }, [{ id: 9, title: 'y', body: 'data.ts:1' }]);
    expect(has('a.ts:1')).toEqual([]);
    expect(has('src/data.ts:2')).toEqual([]);
    expect(has('src/data.ts:1')).toEqual([{ id: 9, key: 'path:line data.ts:1' }]);
    expect(
      findDuplicates({ title: 'x', body: 'a.ts > one' }, [
        { id: 9, title: 'y', body: 'a.ts > two' },
      ]),
    ).toEqual([]);
  });
});
