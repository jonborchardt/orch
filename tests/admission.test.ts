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
    ['reopened', { reopened: true }],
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
    expect(inFlightSetting(whole, { 'github.com/o/b': 1 })).toEqual({
      limit: 1,
      children: 1,
      ignored: null,
    });
    expect(inFlightSetting(whole, {})).toEqual({
      limit: 1,
      children: 1,
      ignored: null,
    });
  });

  it('orch do whose repository is at 2: a notice; another repository at 2 is not its business', () => {
    const s = inFlightSetting(doIn('github.com/o/a'), at2);
    expect(s.limit).toBe(1);
    expect(s.ignored).toMatch(/orch do keeps one job in flight/);
    expect(s.ignored).toContain('orch start --repo');
    expect(inFlightSetting(doIn('github.com/o/b'), at2)).toEqual({
      limit: 1,
      children: 1,
      ignored: null,
    });
    expect(inFlightSetting(doIn('github.com/o/c'), at2)).toEqual({
      limit: 1,
      children: 1,
      ignored: null,
    });
  });

  it('repository-scoped queue: the setting applies, never a notice', () => {
    expect(inFlightSetting(repoQueue('github.com/o/a'), at2)).toEqual({
      limit: 2,
      children: 1,
      ignored: null,
    });
    expect(inFlightSetting(repoQueue('github.com/o/b'), at2)).toEqual({
      limit: 1,
      children: 1,
      ignored: null,
    });
    expect(inFlightSetting(repoQueue('github.com/o/c'), at2)).toEqual({
      limit: 1,
      children: 1,
      ignored: null,
    });
  });
});

describe('admission with a child alive (ticket 0485, docs/parallel-children.md "Admission")', () => {
  const ci = { stage: 'ci', status: 'running', prUrl: 'https://github.com/o/r/pull/2' };
  const inCi = { job: ci, lastCi: 'wait' } as const;
  const building = {
    job: { stage: 'build', status: 'running', prUrl: null },
    lastCi: null,
  } as const;
  // L 3, C 2: one entry has a live child, the other waits for CI, and a child slot is free.
  const N: AdmissionFacts = { ...OK, setting: 3, inFlight: 2, reopened: false };

  it('admits at L 3 and C 2 with one child alive and one entry waiting for CI', () => {
    expect(admissionRefusal(N)).toBeNull();
    expect(admits(N)).toBe(true);
  });

  it('admits with one entry in flight whose child is alive and no entry without one', () => {
    const only: AdmissionFacts = { ...N, inFlight: 1, allHaveChild: true };
    // `job` and `lastCi` are not read: whatever they say, nothing fails for them.
    expect(admits({ ...only, job: null, lastCi: null })).toBe(true);
    expect(admits({ ...only, ...building })).toBe(true);
    expect(admits({ ...only, setting: 2 })).toBe(true);
  });

  it('refuses as job an entry without a child whose job does not exist yet', () => {
    expect(admissionRefusal({ ...N, job: null })).toBe('job');
    expect(admissionRefusal({ ...N, others: [{ job: null, lastCi: null }] })).toBe('job');
  });

  it('refuses when one of two entries without a child is not waiting for CI', () => {
    const two: AdmissionFacts = { ...N, setting: 4, inFlight: 3, others: [inCi] };
    expect(admits(two)).toBe(true);
    expect(admissionRefusal({ ...two, others: [building] })).toBe('job.stage');
    expect(admissionRefusal({ ...two, ...building, others: [inCi] })).toBe('job.stage');
    expect(admissionRefusal({ ...two, others: [{ ...inCi, lastCi: 'unreadable' }] })).toBe(
      'lastCi',
    );
    const pending = { job: { ...ci, status: 'pending' }, lastCi: 'wait' } as const;
    expect(admissionRefusal({ ...two, others: [pending] })).toBe('job.status');
    const noPr = { job: { ...ci, prUrl: null }, lastCi: 'wait' } as const;
    expect(admissionRefusal({ ...two, others: [noPr] })).toBe('job.prUrl');
  });

  it("refuses reopened: a job orch's own merge reopened is in flight, at L 2 too", () => {
    expect(admissionRefusal({ ...N, reopened: true })).toBe('reopened');
    expect(admissionRefusal({ ...OK, reopened: true })).toBe('reopened');
    // Checked last, and read only then.
    let reads = 0;
    const lazy = (base: Partial<AdmissionFacts>): AdmissionFacts => ({
      ...N,
      ...base,
      get reopened() {
        reads += 1;
        return true;
      },
    });
    expect(admissionRefusal(lazy({ environmentOk: false }))).toBe('environmentOk');
    expect(reads).toBe(0);
    expect(admissionRefusal(lazy({}))).toBe('reopened');
    expect(reads).toBe(1);
  });

  it('counts in flight against L: at least one and fewer than L', () => {
    expect(admissionRefusal({ ...N, inFlight: 3 })).toBe('inFlight');
    expect(admissionRefusal({ ...N, inFlight: 0 })).toBe('inFlight');
    expect(admits({ ...N, setting: 4, inFlight: 3, allHaveChild: true })).toBe(true);
    expect(admissionRefusal({ ...N, setting: 4, inFlight: 4 })).toBe('inFlight');
  });

  it('refuses childAlive when no child slot is free, after the entries without a child', () => {
    expect(admissionRefusal({ ...N, childAlive: true })).toBe('childAlive');
    expect(admissionRefusal({ ...N, childAlive: true, allHaveChild: true })).toBe('childAlive');
    expect(admissionRefusal({ ...N, childAlive: true, ...building })).toBe('job.stage');
  });
});

describe('admission preference: the files a job in flight changed (ticket 0485)', () => {
  const t = (id: number, area: string, body: string | null = null): AreaTicket => ({
    id,
    area,
    related: [],
    body,
  });
  const flying: AreaTicket[] = [
    { id: 405, area: 'cli', related: [], changed: ['src/ops/run.ts', 'README.md'] },
  ];

  it('passes over a candidate whose body names a changed file, with the reason in the note', () => {
    const r = preferIndependent(
      [t(410, 'docs', 'Change `src/ops/run.ts` so that it waits.'), t(412, 'web', 'Other work')],
      flying,
    );
    expect(r?.chosen.id).toBe(412);
    expect(r?.note).toEqual({
      ticketId: 412,
      ahead: [410],
      reason: 'names src/ops/run.ts, which 0405 in flight has changed',
    });
    expect(r?.note && outOfOrderLine(r.note)).toBe(
      '0412 went ahead of 0410: names src/ops/run.ts, which 0405 in flight has changed',
    );
  });

  it('gives the area and the related link first, then the file', () => {
    const r = preferIndependent(
      [
        t(410, 'cli', 'Names README.md too.'),
        { ...t(411, 'docs', 'See README.md.'), related: [405] },
        t(412, 'docs', 'Edit README.md, then stop.'),
        t(413, 'web'),
      ],
      flying,
    );
    expect(r?.chosen.id).toBe(413);
    expect(r?.note?.reason).toBe(
      'area cli is in flight (0405); related to 0405, which is in flight; ' +
        'names README.md, which 0405 in flight has changed',
    );
  });

  it('counts only exactly that path: not a longer path, another file, or a path in the title', () => {
    for (const body of [
      'web/src/ops/run.ts is another file',
      'src/ops/run.tsx and src/ops/run.ts.bak',
      'docs/README.md, not the one at the root',
      'src/ops/run',
      null,
    ]) {
      expect(preferIndependent([t(410, 'docs', body), t(412, 'web')], flying)).toMatchObject({
        chosen: { id: 410 },
        note: null,
      });
    }
    for (const body of ['src/ops/run.ts', 'In (src/ops/run.ts).', 'README.md: the limits']) {
      expect(preferIndependent([t(410, 'docs', body), t(412, 'web')], flying)?.chosen.id).toBe(412);
    }
  });

  it('none independent: the first, so nothing is refused or delayed', () => {
    expect(
      preferIndependent([t(410, 'docs', 'src/ops/run.ts'), t(411, 'web', 'README.md')], flying),
    ).toMatchObject({ chosen: { id: 410 }, note: null });
  });

  it('a read that failed names no file: no reason and no throw', () => {
    const unread: AreaTicket[] = [{ id: 405, area: 'cli', related: [], changed: [] }];
    const candidates = [t(410, 'docs', 'src/ops/run.ts'), t(412, 'web')];
    expect(preferIndependent(candidates, unread)).toMatchObject({
      chosen: { id: 410 },
      note: null,
    });
    expect(preferIndependent(candidates, [{ id: 405, area: 'cli', related: [] }])).toMatchObject({
      chosen: { id: 410 },
      note: null,
    });
  });
});

describe('the effective maxChildren beside maxJobsInFlight (ticket 0485)', () => {
  const inFlight = { 'github.com/o/a': 3, 'github.com/o/b': 2, 'github.com/o/c': 4 } as const;
  const children = { 'github.com/o/a': 2, 'github.com/o/c': 4 } as const;
  const whole = { mode: 'queue', repo: null } as const;
  const repoQueue = (scope: string) => ({ mode: 'queue', repo: '/r', scope }) as const;
  const doIn = (scope: string) => ({ mode: 'ticket', repo: null, scope }) as const;

  it('repository-scoped queue: both apply, never a notice; absent maxChildren is 1', () => {
    expect(inFlightSetting(repoQueue('github.com/o/a'), inFlight, children)).toEqual({
      limit: 3,
      children: 2,
      ignored: null,
    });
    expect(inFlightSetting(repoQueue('github.com/o/b'), inFlight, children)).toEqual({
      limit: 2,
      children: 1,
      ignored: null,
    });
    expect(inFlightSetting(repoQueue('github.com/o/c'), inFlight, children)).toEqual({
      limit: 4,
      children: 4,
      ignored: null,
    });
    expect(inFlightSetting(repoQueue('github.com/o/d'), inFlight, children)).toEqual({
      limit: 1,
      children: 1,
      ignored: null,
    });
  });

  it('never more children than tickets in flight', () => {
    expect(inFlightSetting(repoQueue('github.com/o/b'), inFlight, { 'github.com/o/b': 4 })).toEqual(
      { limit: 2, children: 2, ignored: null },
    );
  });

  it('whole queue: 1 and 1, with a notice naming both settings and orch start --repo <path>', () => {
    const s = inFlightSetting(whole, inFlight, children);
    expect(s).toMatchObject({ limit: 1, children: 1 });
    expect(s.ignored).toBe(
      'maxJobsInFlight is 2 for github.com/o/b, 3 for github.com/o/a, 4 for github.com/o/c; ' +
        'maxChildren is 2 for github.com/o/a, 4 for github.com/o/c, but a whole-queue controller ' +
        'keeps one job in flight and one Claude child: the settings apply only to ' +
        'orch start --repo <path>',
    );
  });

  it('orch do: 1 and 1, a notice for its own repository only', () => {
    const s = inFlightSetting(doIn('github.com/o/a'), inFlight, children);
    expect(s).toMatchObject({ limit: 1, children: 1 });
    expect(s.ignored).toBe(
      'maxJobsInFlight is 3 for github.com/o/a; maxChildren is 2 for github.com/o/a, but orch do ' +
        'keeps one job in flight and one Claude child: the settings apply only to ' +
        'orch start --repo <path>',
    );
    // maxJobsInFlight alone above 1: the notice as it was.
    expect(inFlightSetting(doIn('github.com/o/b'), inFlight, children).ignored).toBe(
      'maxJobsInFlight is 2 for github.com/o/b, but orch do keeps one job in flight: ' +
        'the setting applies only to orch start --repo <path>',
    );
    expect(inFlightSetting(doIn('github.com/o/d'), inFlight, children)).toEqual({
      limit: 1,
      children: 1,
      ignored: null,
    });
  });
});
