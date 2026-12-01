/**
 * The retake rule (src/core/retake.ts, ticket 0263): for each code a passed-over ticket can carry,
 * the fact that takes it again and the one that leaves it passed over, under the attempt budget.
 */
import { describe, expect, it } from 'vitest';

import {
  attemptBudget,
  BASE_FAILING,
  CI_PENDING_RETAKE_SECONDS,
  MAX_ATTEMPTS,
  type PassedOver,
  retake,
  SKIPPED,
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
  ...o,
});
const facts = (o: Partial<PassedOver>): PassedOver => ({
  outcome: 'blocked',
  attempts: 1,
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

  it('a merge opt-in skip and not-authorized: once the repository is in mergeRepos', () => {
    expect(taken(facts({ outcome: SKIPPED, attempts: 0, job: null }))).toBe(false);
    expect(taken(facts({ outcome: SKIPPED, attempts: 0, job: null, mergeAuthorized: true }))).toBe(
      true,
    );
    const na = { outcome: 'needs-human', code: 'not-authorized' };
    expect(taken(facts(na))).toBe(false);
    expect(taken(facts({ ...na, mergeAuthorized: true }))).toBe(true);
  });

  it('ci-pending: once another ticket ended after it, or the wait elapsed', () => {
    const ci = { code: 'ci-pending', ageSeconds: 10 };
    expect(taken(facts(ci))).toBe(false);
    expect(taken(facts({ ...ci, endedAfter: true }))).toBe(true);
    expect(taken(facts({ ...ci, ageSeconds: CI_PENDING_RETAKE_SECONDS }))).toBe(true);
    expect(taken(facts(ci), 5)).toBe(true);
    expect(taken(facts({ ...ci, ageSeconds: null }), 0)).toBe(false);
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
    expect(taken(facts({ code: BASE_FAILING, endedAfter: true }))).toBe(false);
    expect(taken(facts({ code: BASE_FAILING, endedAfter: true, doneAfter: true }))).toBe(true);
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
});
