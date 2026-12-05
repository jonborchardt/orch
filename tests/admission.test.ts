import { describe, expect, it } from 'vitest';

import {
  ADMISSION_REFUSALS,
  type AdmissionFacts,
  type AdmissionRefusal,
  admissionRefusal,
  admits,
  type AreaTicket,
  inFlightSetting,
  outOfOrderLine,
  preferIndependent,
} from '../src/core/admission.ts';

const OK: AdmissionFacts = {
  setting: 2,
  repoQueue: true,
  inFlight: 1,
  job: { stage: 'ci', status: 'running', prUrl: 'https://github.com/o/r/pull/1' },
  lastCi: 'wait',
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

  // Ticket 0368: the name of the first failing condition, persisted on the session log.
  const ONLY: [AdmissionRefusal, Partial<AdmissionFacts>][] = [
    ['setting', { setting: 1 }],
    ['repoQueue', { repoQueue: false }],
    ['inFlight', { inFlight: 2 }],
    ['job', { job: null }],
    ['job.stage', { job: { stage: 'build', status: 'running', prUrl: 'u' } }],
    ['job.status', { job: { stage: 'ci', status: 'pending', prUrl: 'u' } }],
    ['job.prUrl', { job: { stage: 'ci', status: 'running', prUrl: null } }],
    ['lastCi', { lastCi: null }],
    ['childAlive', { childAlive: true }],
    ['waiting', { waiting: true }],
    ['stop.next', { stop: { next: true, now: false } }],
    ['stop.now', { stop: { next: false, now: true } }],
    ['environmentOk', { environmentOk: false }],
  ];
  it.each(ONLY)('names %s when only that condition fails', (name, change) => {
    const facts = { ...OK, ...change };
    expect(admissionRefusal(facts)).toBe(name);
    expect(admits(facts)).toBe(false);
  });

  it('names every condition once, in the order checked, and nothing when all hold', () => {
    expect(ONLY.map(([name]) => name)).toEqual([...ADMISSION_REFUSALS]);
    expect(admissionRefusal(OK)).toBeNull();
    expect(admits(OK)).toBe(true);
    // With everything failing, the first in order is the one named.
    const all = Object.assign({}, OK, ...ONLY.map(([, change]) => change).reverse(), {
      setting: 1,
    }) as AdmissionFacts;
    expect(admissionRefusal(all)).toBe('setting');
  });

  it('reads the costly fact only once every cheaper one holds', () => {
    let reads = 0;
    const lazy = (base: Partial<AdmissionFacts>): AdmissionFacts => ({
      ...OK,
      ...base,
      get environmentOk() {
        reads += 1;
        return true;
      },
    });
    expect(admits(lazy({ setting: 1 }))).toBe(false);
    expect(admits(lazy({ lastCi: 'base-failing' }))).toBe(false);
    expect(reads).toBe(0);
    expect(admits(lazy({}))).toBe(true);
    expect(reads).toBe(1);
  });
});

describe('admission preference: independent work first (ticket 0290)', () => {
  const t = (id: number, area: string, related: number[] = []): AreaTicket => ({
    id,
    area,
    related,
  });
  const flying = [t(405, 'cli')];

  it('(a) nothing in flight: the first candidate, no note', () => {
    expect(preferIndependent([t(410, 'cli'), t(412, 'docs')], [])).toEqual({
      chosen: t(410, 'cli'),
      note: null,
    });
  });

  it('(b) takes the first of another area and names what it passed and why', () => {
    const r = preferIndependent([t(410, 'cli'), t(411, 'cli'), t(412, 'docs')], flying);
    expect(r?.chosen.id).toBe(412);
    expect(r?.note).toEqual({
      ticketId: 412,
      ahead: [410, 411],
      reason: 'area cli is in flight (0405)',
    });
    expect(r?.note && outOfOrderLine(r.note)).toBe(
      '0412 went ahead of 0410, 0411: area cli is in flight (0405)',
    );
  });

  it('(c) a related link in either direction counts as the same area', () => {
    const mine = preferIndependent([t(410, 'docs', [405]), t(412, 'web')], flying);
    expect(mine?.note).toEqual({
      ticketId: 412,
      ahead: [410],
      reason: 'related to 0405, which is in flight',
    });
    const theirs = preferIndependent([t(410, 'docs'), t(412, 'web')], [t(405, 'cli', [410])]);
    expect(theirs?.chosen.id).toBe(412);
    expect(theirs?.note?.ahead).toEqual([410]);
  });

  it('(d) every candidate shares the area: the first, so nothing is refused or delayed', () => {
    expect(preferIndependent([t(410, 'cli'), t(411, 'cli', [405])], flying)).toEqual({
      chosen: t(410, 'cli'),
      note: null,
    });
  });

  it('(e) no candidates: nothing', () => {
    expect(preferIndependent([], flying)).toBeNull();
    expect(preferIndependent([], [])).toBeNull();
  });
});

describe('the effective maxJobsInFlight and its ignored notice (ticket 0356)', () => {
  const at2 = { 'github.com/o/a': 2, 'github.com/o/b': 1 } as const;
  const whole = { mode: 'queue', repo: null } as const;
  const repoQueue = (scope: string) => ({ mode: 'queue', repo: '/r', scope }) as const;
  const doIn = (scope: string) => ({ mode: 'ticket', repo: null, scope }) as const;

  it('whole queue with some repository at 2: effective 1, with a notice', () => {
    const s = inFlightSetting(whole, at2);
    expect(s.limit).toBe(1);
    expect(s.ignored).toContain('github.com/o/a');
    expect(s.ignored).toContain('orch start --repo');
  });

  it('whole queue with none at 2: no notice', () => {
    expect(inFlightSetting(whole, { 'github.com/o/b': 1 })).toEqual({ limit: 1, ignored: null });
    expect(inFlightSetting(whole, {})).toEqual({ limit: 1, ignored: null });
  });

  it('orch do whose repository is at 2: a notice; another repository at 2 is not its business', () => {
    const s = inFlightSetting(doIn('github.com/o/a'), at2);
    expect(s.limit).toBe(1);
    expect(s.ignored).toMatch(/orch do keeps one job in flight/);
    expect(s.ignored).toContain('orch start --repo');
    expect(inFlightSetting(doIn('github.com/o/b'), at2)).toEqual({ limit: 1, ignored: null });
    expect(inFlightSetting(doIn('github.com/o/c'), at2)).toEqual({ limit: 1, ignored: null });
  });

  it('repository-scoped queue: the setting applies, never a notice', () => {
    expect(inFlightSetting(repoQueue('github.com/o/a'), at2)).toEqual({ limit: 2, ignored: null });
    expect(inFlightSetting(repoQueue('github.com/o/b'), at2)).toEqual({ limit: 1, ignored: null });
    expect(inFlightSetting(repoQueue('github.com/o/c'), at2)).toEqual({ limit: 1, ignored: null });
  });
});
