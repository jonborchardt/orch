/**
 * Shared by tests/server-read-cache*.test.ts: a fake clock for `readCaches`, and the assertion
 * that a read runs Git once per cache lifetime. Each file records Git runs into its own `runs`
 * (its own `vi.mock` of `node:child_process`) and passes them here with its `canonicalPath`.
 */
import { expect } from 'vitest';

export interface GitRun {
  cwd: string;
  args: string;
}

export function gitCounter(runs: GitRun[], canonicalPath: (p: string) => string) {
  const clock = { t: 1_000_000 };
  const now = () => clock.t;
  /** The Git runs since the last reset whose working directory is under `dir`. */
  const under = (dir: string) => {
    const root = canonicalPath(dir).toLowerCase();
    return runs.filter((r) => r.cwd !== '' && canonicalPath(r.cwd).toLowerCase().startsWith(root));
  };
  /**
   * `read` runs Git under `dir` the first time, none again inside `ttl` (returning an equal
   * value), and Git again once `ttl` has passed.
   */
  const cachedFor = <V>(read: () => V, dir: string, ttl: number): V => {
    runs.length = 0;
    const first = read();
    expect(under(dir).length).toBeGreaterThan(0);
    runs.length = 0;
    clock.t += ttl - 1;
    expect(read()).toEqual(first);
    expect(under(dir)).toEqual([]);
    clock.t += 1;
    read();
    expect(under(dir).length).toBeGreaterThan(0);
    return first;
  };
  return { clock, now, under, cachedFor };
}
