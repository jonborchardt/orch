/**
 * `busyReason`: when a failed verification run counts as run on a busy machine (decision
 * 2026-12-10-verify-reruns-once-under-load). Each side of each threshold, on explicit inputs.
 */
import { describe, expect, it } from 'vitest';

import { busyReason } from '../src/core/verification.ts';

const point = (busy: number, others = 0) => ({
  busy,
  freeMem: 1,
  claudeChildren: others,
  otherControllers: 0,
  otherChildRepos: Array.from({ length: others }, () => 'github.com/acme/beta'),
});
const load = (busy: number, startOthers = 0, endOthers = 0) => ({
  cpus: 8,
  start: point(busy, startOthers),
  end: point(0.99, endOthers), // `end.busy` covers the run's own checks and is never read
});

describe('busyReason', () => {
  it('counts a start at 80% busy CPUs, not one at 79%', () => {
    expect(busyReason(load(0.79), 'failed')).toBeNull();
    expect(busyReason(load(0.8), 'failed')).toBe('the CPUs were 80% busy when the run started');
  });

  it('counts another Claude child alive at the start or at the end', () => {
    expect(busyReason(load(0.1, 0, 0), 'failed')).toBeNull();
    expect(busyReason(load(0.1, 1, 0), 'failed')).toBe(
      '1 other Claude session(s) ran beside the run',
    );
    expect(busyReason(load(0.1, 0, 1), 'failed')).toBe(
      '1 other Claude session(s) ran beside the run',
    );
    expect(busyReason(load(0.1, 1, 2), 'error')).toBe(
      '2 other Claude session(s) ran beside the run',
    );
  });

  it('counts a timeout kill from 50% busy CPUs, and no other failure in that band', () => {
    expect(busyReason(load(0.49), 'timed-out')).toBeNull();
    expect(busyReason(load(0.5), 'timed-out')).toBe(
      'the check timed out with the CPUs 50% busy when the run started',
    );
    for (const busy of [0.5, 0.65, 0.79]) {
      expect(busyReason(load(busy), 'failed')).toBeNull();
      expect(busyReason(load(busy), 'pattern-missing')).toBeNull();
    }
  });

  it('is never busy without a failed required check or a well-formed load', () => {
    expect(busyReason(load(0.95, 1, 1), null)).toBeNull();
    expect(busyReason(load(0.95, 1, 1), 'passed')).toBeNull();
    for (const bad of [
      undefined,
      null,
      'busy',
      {},
      { start: point(0.95) },
      { start: { busy: '0.95', otherChildRepos: [] }, end: point(0.95) },
      { start: { busy: Number.NaN, otherChildRepos: [] }, end: point(0.95) },
      // An event from before `otherChildRepos` was recorded.
      { start: { busy: 0.95 }, end: { busy: 0.95 } },
      { start: point(0.95), end: { busy: 0.95, otherChildRepos: 1 } },
    ]) {
      expect(busyReason(bad, 'timed-out')).toBeNull();
    }
  });
});
