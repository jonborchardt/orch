/**
 * The retake rule (src/core/retake.ts, ticket 0263): for each code a passed-over ticket can carry,
 * the fact that takes it again and the one that leaves it passed over, under the attempt budget.
 */
import { describe, expect, it } from 'vitest';

import {
  acceptedUnmerged,
  attemptBudget,
  BASE_FAILING,
  budgetSpent,
  CI_PENDING_RETAKE_SECONDS,
  MAX_ATTEMPTS,
  type PassedOver,
  retake,
  SKIPPED,
  waitsFor,
} from '../src/core/retake.ts';
import { WAITING_ON_TICKET } from '../src/core/tickets.ts';

const NOW = '2026-11-29T12:00:00.000Z';
const job = (o: Partial<NonNullable<PassedOver['job']>> = {}): NonNullable<PassedOver['job']> => ({
  stage: 'build',
  status: 'pending',
  ownerSession: null,
  leaseExpiresAt: null,
  prState: 'ready',
  ciHead: 'a'.repeat(40),
  waits: false,
  dependencyLeased: false,
  unaccepted: 0,
  ...o,
});
const facts = (o: Partial<PassedOver>): PassedOver => ({
  outcome: 'blocked',
  attempts: 1,
  answeredAfter: false,
  endedAfter: false,
  doneAfter: false,
  ageSeconds: 0,
  ended: { prState: 'ready', ciHead: 'a'.repeat(40) },
  job: job(),
  mergeAuthorized: false,
  now: NOW,
  ...o,
});
const live = { ownerSession: 'someone', leaseExpiresAt: '2026-11-29T13:00:00.000Z' };
const expired = { ownerSession: 'someone', leaseExpiresAt: '2026-11-29T11:00:00.000Z' };
const taken = (f: PassedOver, ci?: number) => retake(f, ci).retake;

describe('the retake rule', () => {
  it('claimed and ownership: once no live lease holds the job', () => {
    for (const [outcome, code] of [
      ['claimed', 'claimed'],
      ['blocked', 'ownership'],
    ] as const) {
      expect(taken(facts({ outcome, code, job: job(live) }))).toBe(false);
      expect(taken(facts({ outcome, code, job: job(expired) }))).toBe(true);
      expect(taken(facts({ outcome, code, job: job() }))).toBe(true);
      expect(taken(facts({ outcome, code, job: null }))).toBe(false);
    }
  });

  it('awaiting-acceptance: once a person accepts every item, or a rejection reopens the job', () => {
    const code = 'awaiting-acceptance';
    const done = { stage: 'completed', status: 'completed' } as const;
    expect(taken(facts({ code, job: job({ ...done, unaccepted: 1 }) }))).toBe(false);
    expect(taken(facts({ code, job: job({ ...done, unaccepted: 0 }) }))).toBe(true);
    expect(taken(facts({ code, job: job({ ...done, ...live }) }))).toBe(false);
    expect(taken(facts({ code, job: job({ stage: 'build', status: 'pending' }) }))).toBe(true);
    expect(taken(facts({ code, job: job({ status: 'cancelled' }) }))).toBe(false);
  });

  it('a merge opt-in skip and not-authorized: once the repository is in mergeRepos', () => {
    expect(taken(facts({ outcome: SKIPPED, attempts: 0, job: null }))).toBe(false);
    expect(taken(facts({ outcome: SKIPPED, attempts: 0, job: null, mergeAuthorized: true }))).toBe(
      true,
    );
    const na = { outcome: 'needs-human', code: 'not-authorized' };
    const waiting = job({ stage: 'completed', status: 'completed' });
    expect(taken(facts({ ...na, job: waiting }))).toBe(false);
    expect(taken(facts({ ...na, job: waiting, mergeAuthorized: true }))).toBe(true);
  });

  it('not-authorized: once a dashboard Merge reopened its job for a moved base (ticket 0347)', () => {
    const na = { outcome: 'needs-human', code: 'not-authorized' };
    expect(retake(facts({ ...na, job: job({ stage: 'pr', status: 'pending' }) }))).toEqual({
      retake: true,
      reason: 'a Merge on the dashboard reopened its job for a moved base',
    });
    expect(retake(facts({ ...na, job: job({ stage: 'completed', status: 'completed' }) }))).toEqual(
      {
        retake: false,
        reason: 'its PR waits for a person to merge it',
      },
    );
    // Held by a live lease, cancelled, or with no job: still passed over.
    expect(taken(facts({ ...na, job: job({ stage: 'pr', ...live }) }))).toBe(false);
    expect(taken(facts({ ...na, job: job({ stage: 'pr', status: 'cancelled' }) }))).toBe(false);
    expect(taken(facts({ ...na, job: null }))).toBe(false);
    // A session file written before ticket 0347 may still carry a skipped ticket.
    expect(taken(facts({ outcome: SKIPPED, attempts: 0, job: job({ stage: 'pr' }) }))).toBe(false);
  });

  it('ci-pending: once another ticket ended after it, or the wait elapsed', () => {
    const ci = { code: 'ci-pending', ageSeconds: 10, job: job({ stage: 'ci' }) };
    expect(taken(facts(ci))).toBe(false);
    expect(taken(facts({ ...ci, endedAfter: true }))).toBe(true);
    expect(taken(facts({ ...ci, ageSeconds: CI_PENDING_RETAKE_SECONDS }))).toBe(true);
    expect(taken(facts(ci), 5)).toBe(true);
    expect(taken(facts({ ...ci, ageSeconds: null }), 0)).toBe(false);
    // Its job left ci (a read acted on it): taken at once, unless a live lease holds it.
    expect(retake(facts({ ...ci, job: job({ stage: 'completed' }) }))).toEqual({
      retake: true,
      reason: 'its job left ci',
    });
    expect(taken(facts({ ...ci, job: job({ stage: 'build', ...live }) }))).toBe(false);
  });

  it('pr-draft, head-changed, pr-closed: once prState or ciHead differs from the snapshot', () => {
    for (const code of ['pr-draft', 'head-changed', 'pr-closed']) {
      const f = { outcome: 'needs-human', code };
      expect(taken(facts(f))).toBe(false);
      expect(taken(facts({ ...f, job: job({ prState: 'draft' }) }))).toBe(true);
      expect(taken(facts({ ...f, job: job({ ciHead: 'b'.repeat(40) }) }))).toBe(true);
      // An older record has no snapshot to compare with.
      expect(taken(facts({ ...f, ended: null, job: job({ prState: 'draft' }) }))).toBe(false);
    }
  });

  it('no-progress and error: one more try after another ticket ended, two attempts at most', () => {
    for (const code of ['no-progress', 'error']) {
      expect(taken(facts({ code }))).toBe(false);
      expect(taken(facts({ code, endedAfter: true }))).toBe(true);
      expect(retake(facts({ code, endedAfter: true, attempts: 2 }))).toEqual({
        retake: false,
        reason: 'attempt budget spent',
      });
      expect(attemptBudget(code)).toBe(2);
    }
  });

  it('github-refused and merge-no-answer: on a changed PR or after another ticket, twice at most', () => {
    for (const code of ['github-refused', 'merge-no-answer']) {
      expect(taken(facts({ code }))).toBe(false);
      expect(taken(facts({ code, job: job({ prState: 'draft' }) }))).toBe(true);
      expect(taken(facts({ code, job: job({ ciHead: 'b'.repeat(40) }) }))).toBe(true);
      expect(taken(facts({ code, endedAfter: true }))).toBe(true);
      // An older record has no snapshot, and nothing ended since.
      expect(taken(facts({ code, ended: null, job: job({ prState: 'draft' }) }))).toBe(false);
      for (const f of [{ endedAfter: true }, { job: job({ prState: 'draft' }) }]) {
        expect(retake(facts({ code, ...f, attempts: 2 }))).toEqual({
          retake: false,
          reason: 'attempt budget spent',
        });
      }
      expect(attemptBudget(code)).toBe(2);
    }
  });

  it('claude-failed, github-unreadable, checkout-timeout: no retake condition', () => {
    for (const code of ['claude-failed', 'github-unreadable', 'checkout-timeout']) {
      const f = facts({ code, endedAfter: true, doneAfter: true, job: job({ prState: 'draft' }) });
      expect(retake(f)).toEqual({ retake: false, reason: `no retake condition for ${code}` });
    }
  });

  it('a decided escalation (awaitsPerson): once a person moved its job on', () => {
    const f = { outcome: 'needs-human', code: 'needs-human' };
    expect(taken(facts({ ...f, job: job({ stage: 'needs-human', status: 'blocked' }) }))).toBe(
      false,
    );
    expect(taken(facts({ ...f, job: job({ status: 'cancelled' }) }))).toBe(false);
    expect(taken(facts({ ...f, job: job(live) }))).toBe(false);
    expect(taken(facts({ ...f, job: job() }))).toBe(true);
    // A record written before codes reads as an escalation.
    expect(taken(facts({ outcome: 'needs-human', job: job() }))).toBe(true);
  });

  it('waiting-on-ticket: once the job no longer waits', () => {
    expect(taken(facts({ code: WAITING_ON_TICKET, job: job({ waits: true }) }))).toBe(false);
    expect(taken(facts({ code: WAITING_ON_TICKET, job: job() }))).toBe(true);
  });

  it('base-failing: once a done ended after it, not any ticket', () => {
    const base = { code: BASE_FAILING, endedAfter: true, job: job({ stage: 'ci' }) };
    expect(taken(facts(base))).toBe(false);
    expect(taken(facts({ ...base, doneAfter: true }))).toBe(true);
    // Its job left ci (a read acted on it): taken at once, unless a live lease holds it.
    expect(taken(facts({ ...base, job: job({ stage: 'build' }) }))).toBe(true);
    expect(taken(facts({ ...base, job: job({ stage: 'build', ...live }) }))).toBe(false);
  });

  it('an unlisted code, or a record without one, is never taken again', () => {
    expect(retake(facts({ code: 'ticket-open', endedAfter: true, doneAfter: true }))).toEqual({
      retake: false,
      reason: 'no retake condition for ticket-open',
    });
    expect(taken(facts({ endedAfter: true, doneAfter: true, mergeAuthorized: true }))).toBe(false);
  });

  it('no ticket is taken a fourth time, whatever the reason', () => {
    expect(MAX_ATTEMPTS).toBe(3);
    const free = facts({ outcome: 'claimed', code: 'claimed', attempts: MAX_ATTEMPTS - 1 });
    expect(taken(free)).toBe(true);
    expect(retake({ ...free, attempts: MAX_ATTEMPTS })).toEqual({
      retake: false,
      reason: 'attempt budget spent',
    });
  });

  it("a person's answer after the newest result gives one more attempt past the budget (ticket 0620)", () => {
    const escalation = {
      outcome: 'needs-human',
      code: 'needs-human',
      attempts: MAX_ATTEMPTS,
      job: job({ stage: 'pr', status: 'pending' }),
    };
    expect(retake(facts({ ...escalation, answeredAfter: true }))).toEqual({
      retake: true,
      reason: 'a person moved its job on',
    });
    expect(retake(facts(escalation))).toEqual({ retake: false, reason: 'attempt budget spent' });
    // Still bounded by the case: an answer does not take a job a person has not moved on.
    expect(
      taken(
        facts({ ...escalation, answeredAfter: true, job: job({ stage: 'needs-human', ...live }) }),
      ),
    ).toBe(false);
  });

  it('accepted acceptance items after the newest result take a budget-spent ticket (ticket 0620)', () => {
    const f = facts({
      code: 'awaiting-acceptance',
      attempts: MAX_ATTEMPTS,
      answeredAfter: true,
      job: job({ stage: 'completed', status: 'completed', unaccepted: 0 }),
    });
    expect(retake(f)).toEqual({ retake: true, reason: 'a person accepted its acceptance items' });
    expect(taken({ ...f, answeredAfter: false })).toBe(false);
  });

  it('budgetSpent is the one budget rule retake and waitsFor share', () => {
    for (const code of ['needs-human', 'no-progress', 'claimed', 'ci-pending']) {
      for (const attempts of [1, 2, 3]) {
        for (const answeredAfter of [false, true]) {
          const f = facts({ code, attempts, answeredAfter, job: job({ stage: 'ci', ...live }) });
          const spent = budgetSpent(f);
          expect(spent).toBe(attempts >= attemptBudget(code) && !answeredAfter);
          if (spent) {
            expect(retake(f).reason).toBe('attempt budget spent');
            expect(waitsFor({ ...f, ciOutcome: 'pending' })).toBeNull();
          } else expect(retake(f).reason).not.toBe('attempt budget spent');
        }
      }
    }
  });
});

describe('the wait rule', () => {
  const inCi = job({ stage: 'ci', status: 'running' });
  const waits = (o: Partial<PassedOver>, ciOutcome: string | null = 'pending') =>
    waitsFor({ ...facts(o), ciOutcome });

  it('ci-pending: while its job is in ci', () => {
    expect(waits({ code: 'ci-pending', job: inCi })).toBe('CI checks');
    expect(waits({ code: 'ci-pending', job: inCi }, null)).toBe('CI checks');
    expect(waits({ code: 'ci-pending', job: job({ stage: 'ci', ...live }) })).toBe('CI checks');
    // The read found the base red with nothing running, the job left ci, or it was cancelled.
    expect(waits({ code: 'ci-pending', job: inCi }, BASE_FAILING)).toBeNull();
    expect(waits({ code: 'ci-pending', job: job({ stage: 'build' }) })).toBeNull();
    expect(
      waits({ code: 'ci-pending', job: job({ stage: 'ci', status: 'cancelled' }) }),
    ).toBeNull();
    expect(waits({ code: 'ci-pending', job: null })).toBeNull();
  });

  it('base-failing: only while the newest observation shows checks in progress', () => {
    expect(waits({ code: BASE_FAILING, job: inCi })).toBe('the base branch checks');
    // A red base with nothing running, or no observation at all.
    expect(waits({ code: BASE_FAILING, job: inCi }, BASE_FAILING)).toBeNull();
    expect(waits({ code: BASE_FAILING, job: inCi }, null)).toBeNull();
    expect(waits({ code: BASE_FAILING, job: job({ stage: 'needs-human' }) })).toBeNull();
  });

  it('claimed and ownership: while a lease with a future expiry holds the job', () => {
    for (const [outcome, code] of [
      ['claimed', 'claimed'],
      ['blocked', 'ownership'],
    ] as const) {
      expect(waits({ outcome, code, job: job(live) })).toBe("another session's lease");
      expect(waits({ outcome, code, job: job(expired) })).toBeNull();
      expect(waits({ outcome, code, job: job() })).toBeNull();
      expect(waits({ outcome, code, job: null })).toBeNull();
    }
  });

  it('never for a person, a refusal, or a code with no condition of its own', () => {
    const held = job({ stage: 'ci', status: 'running', ...live });
    expect(waits({ outcome: 'needs-human', code: 'needs-human', job: held })).toBeNull();
    expect(waits({ outcome: SKIPPED, attempts: 0, job: null })).toBeNull();
    expect(waits({ outcome: 'needs-human', code: 'not-authorized', job: held })).toBeNull();
    for (const code of [
      'github-refused',
      'merge-no-answer',
      'no-progress',
      'error',
      'pr-draft',
      'head-changed',
      'pr-closed',
      'claude-failed',
      'ticket-open',
    ]) {
      expect(waits({ code, job: held })).toBeNull();
    }
    // A record without a code is its outcome.
    expect(waits({ job: held })).toBeNull();
  });

  it('waiting-on-ticket: while it waits and a live lease holds a ticket it waits on', () => {
    const parked = (o: Partial<NonNullable<PassedOver['job']>>) =>
      waits({ code: WAITING_ON_TICKET, job: job({ stage: 'spec', ...o }) });
    expect(parked({ waits: true, dependencyLeased: true })).toBe(
      "another session's lease on a ticket it waits on",
    );
    // It no longer waits (retake takes it), or no dependency's job is held: a person's work.
    expect(parked({ waits: false, dependencyLeased: true })).toBeNull();
    expect(parked({ waits: true, dependencyLeased: false })).toBeNull();
    expect(waits({ code: WAITING_ON_TICKET, job: null })).toBeNull();
    const f = { code: WAITING_ON_TICKET, job: job({ waits: true, dependencyLeased: true }) };
    expect(waits({ ...f, attempts: MAX_ATTEMPTS - 1 })).not.toBeNull();
    expect(waits({ ...f, attempts: MAX_ATTEMPTS })).toBeNull();
  });

  it('never once the attempts of its code are spent', () => {
    for (const code of ['ci-pending', BASE_FAILING, 'claimed', 'ownership']) {
      const f = { code, job: job({ stage: 'ci', status: 'running', ...live }) };
      expect(waits({ ...f, attempts: MAX_ATTEMPTS - 1 })).not.toBeNull();
      expect(waits({ ...f, attempts: MAX_ATTEMPTS })).toBeNull();
    }
    expect(waits({ code: 'no-progress', attempts: 2 })).toBeNull();
  });
});

describe('acceptedUnmerged: a completed job a new session takes to its merge (ticket 0398)', () => {
  const done = {
    stage: 'completed',
    status: 'completed',
    prState: 'ready',
    supersededBy: null,
    ownerSession: null,
    leaseExpiresAt: null,
  } as const;
  const all = { total: 2, unaccepted: 0 };

  it('holds once every item is accepted, also under an expired lease', () => {
    expect(acceptedUnmerged(done, all, NOW)).toBe(true);
    expect(acceptedUnmerged({ ...done, ...expired }, all, NOW)).toBe(true);
  });

  it('each condition alone turns it false', () => {
    expect(acceptedUnmerged({ ...done, stage: 'ci', status: 'pending' }, all, NOW)).toBe(false);
    expect(acceptedUnmerged({ ...done, status: 'cancelled' }, all, NOW)).toBe(false);
    expect(acceptedUnmerged({ ...done, prState: 'merged' }, all, NOW)).toBe(false);
    expect(acceptedUnmerged({ ...done, supersededBy: 'job-00000000' }, all, NOW)).toBe(false);
    expect(acceptedUnmerged(done, { total: 0, unaccepted: 0 }, NOW)).toBe(false);
    expect(acceptedUnmerged(done, { total: 2, unaccepted: 1 }, NOW)).toBe(false);
    expect(acceptedUnmerged({ ...done, ...live }, all, NOW)).toBe(false);
  });
});
