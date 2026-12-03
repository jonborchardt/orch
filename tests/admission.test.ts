import { describe, expect, it } from 'vitest';

import { type AdmissionFacts, admits } from '../src/core/admission.ts';

const OK: AdmissionFacts = {
  setting: 2,
  repoQueue: true,
  inFlight: 1,
  job: { stage: 'ci', status: 'running', prUrl: 'https://github.com/o/r/pull/1' },
  lastCi: 'wait',
  preReview: false,
  childAlive: false,
  waiting: false,
  stop: { next: false, now: false },
  environmentOk: true,
};

describe('CI-overlap admission (ticket 0289)', () => {
  it('admits a second ticket while the one job waits for a pending verdict', () => {
    expect(admits(OK)).toBe(true);
  });

  it.each<[string, Partial<AdmissionFacts>]>([
    ['the setting is 1', { setting: 1 }],
    ['the session is not repository-scoped (whole queue, orch do)', { repoQueue: false }],
    ['the job is in its pre-review pass', { preReview: true }],
    ['the last read was base-failing', { lastCi: 'base-failing' }],
    ['the last read could not read GitHub', { lastCi: 'unreadable' }],
    ['no read was made yet', { lastCi: null }],
    ['orch stop next was requested', { stop: { next: true, now: false } }],
    ['orch stop was requested', { stop: { next: false, now: true } }],
    ['a child is alive', { childAlive: true }],
    ['two entries are in flight already', { inFlight: 2 }],
    ['nothing is in flight', { inFlight: 0, job: null }],
    ['the environment check fails', { environmentOk: false }],
    ['the job is not in ci', { job: { stage: 'build', status: 'running', prUrl: null } }],
    ['the job is not running', { job: { stage: 'ci', status: 'pending', prUrl: 'u' } }],
    ['the job has no PR', { job: { stage: 'ci', status: 'running', prUrl: null } }],
    ['a limit, outage, or checkout wait is under way', { waiting: true }],
  ])('refuses when %s', (_, change) => {
    expect(admits({ ...OK, ...change })).toBe(false);
  });

  it('reads the costly facts only once every cheaper one holds', () => {
    let reads = 0;
    const lazy = (base: Partial<AdmissionFacts>): AdmissionFacts => ({
      ...OK,
      ...base,
      get preReview() {
        reads += 1;
        return false;
      },
      get environmentOk() {
        reads += 1;
        return true;
      },
    });
    expect(admits(lazy({ setting: 1 }))).toBe(false);
    expect(admits(lazy({ lastCi: 'base-failing' }))).toBe(false);
    expect(reads).toBe(0);
    expect(admits(lazy({}))).toBe(true);
    expect(reads).toBe(2);
  });
});
