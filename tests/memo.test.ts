import { describe, expect, it } from 'vitest';

import { ttlMemo } from '../src/core/memo.ts';

describe('ttlMemo', () => {
  it('keeps a value for its lifetime, never a thrown or unkept one, and at most max keys', () => {
    const c = { t: 0 };
    const memo = ttlMemo(
      10,
      2,
      () => c.t,
      (v) => v !== 'skip',
    );
    let n = 0;
    const count = () => ++n;
    expect(memo.get('a', count)).toBe(1);
    c.t = 9;
    expect(memo.get('a', count)).toBe(1);
    c.t = 10;
    expect(memo.get('a', count)).toBe(2);
    expect(memo.get('s', () => 'skip')).toBe('skip');
    expect(memo.get('s', () => 'again')).toBe('again');
    expect(() =>
      memo.get('x', () => {
        throw new Error('no');
      }),
    ).toThrow('no');
    expect(memo.get('x', () => 'fresh')).toBe('fresh');
    // a (2), s (again), x (fresh) were stored; max 2 dropped the oldest, a.
    expect(memo.get('a', count)).toBe(3);
  });
});
