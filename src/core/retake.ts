/**
 * Whether the factory controller's queue takes a passed-over ticket again in the same session
 * (decision 2026-11-29-passed-over-tickets-are-reconsidered): one rule per code, from facts the
 * caller read from SQLite and configuration only, under a per-ticket attempt budget that a
 * person's answer after the ticket's last result reopens for one more attempt (decision
 * docs/decisions/2026-12-24-an-answer-reopens-a-spent-budget.md). Pure.
 */
import { leaseExpired } from './ownership.ts';
import { WAITING_ON_TICKET } from './tickets.ts';
import type { Job } from '../storage/schema.ts';

/**
 * The ticket code of a job whose failing checks fail on its base branch too: it waits in ci for a
 * green base, which needs no person (decision 2026-11-28-base-failures-wait-not-escalate).
 */
export const BASE_FAILING = 'base-failing';

/**
 * The outcome standing for a ticket the queue skipped for a missing merge opt-in, which only
 * session files written before decision 2026-12-02-merge-permission-does-not-gate-dispatch carry.
 */
export const SKIPPED = 'skipped';

/** Attempts of one ticket per session, whatever the reason. */
export const MAX_ATTEMPTS = 3;
/**
 * Codes that get two attempts: no progress, an error, and a merge GitHub refused or did not
 * answer (decision 2026-11-30-narrowed-run-ending-outcomes).
 */
const RETRY_ONCE = ['no-progress', 'error', 'github-refused', 'merge-no-answer'];

/** A `ci-pending` ticket is taken again this long after it ended, if nothing ended after it. */
export const CI_PENDING_RETAKE_SECONDS = 30 * 60;

/** The attempts a ticket that ended with `code` gets in one session. */
export function attemptBudget(code: string | undefined): number {
  return code !== undefined && RETRY_ONCE.includes(code) ? 2 : MAX_ATTEMPTS;
}

/**
 * Whether a passed-over ticket's attempts in the session are spent: at its code's budget, unless a
 * person answered after its newest result. The one budget rule `retake`, `waitsFor`, and the
 * controller's reports decide from.
 */
export function budgetSpent(
  f: Pick<PassedOver, 'outcome' | 'code' | 'attempts' | 'answeredAfter'>,
): boolean {
  return f.attempts >= attemptBudget(codeOf(f)) && !f.answeredAfter;
}

export interface PassedOver {
  /** The result's outcome, or `SKIPPED`. */
  outcome: string;
  /** The result's code; absent in older records. */
  code?: string | undefined;
  /** Attempts of this ticket in the session so far. */
  attempts: number;
  /**
   * Whether this is the ticket's newest result in the session and a person answered its job after
   * it ended (a `job.resumed` carrying `to`, or an acceptance accept): one more attempt whatever
   * `attempts` says (`budgetSpent`).
   */
  answeredAfter: boolean;
  /** Whether any result ended after this one in the session, and whether one of them `done`. */
  endedAfter: boolean;
  doneAfter: boolean;
  /** Seconds since the result was recorded; null when the record has no time. */
  ageSeconds: number | null;
  /** The job row's `prState` and `ciHead` when the result was recorded; null when not recorded. */
  ended: { prState: string | null; ciHead: string | null } | null;
  /**
   * The result's job now, with whether it waits on another ticket, whether some ticket it waits on
   * has an unfinished job a live lease holds, and how many of its acceptance items a person has not
   * accepted; null for no job.
   */
  job:
    | (Pick<Job, 'stage' | 'status' | 'ownerSession' | 'leaseExpiresAt' | 'prState' | 'ciHead'> & {
        waits: boolean;
        dependencyLeased: boolean;
        unaccepted: number;
      })
    | null;
  /** Whether the ticket's repository is in `mergeRepos` now. */
  mergeAuthorized: boolean;
  /** The current time, ISO. */
  now: string;
}

/** `retake`'s reason for a ticket whose attempts are spent (`budgetSpent`). */
export const BUDGET_SPENT = 'attempt budget spent';

export interface Retake {
  retake: boolean;
  reason: string;
}

/** A result's code; older records carry none, and an outcome is its own code, as `out` in ops/run.ts records it. */
export function codeOf(r: { outcome: string; code?: string | undefined }): string {
  return r.code ?? r.outcome;
}

/** Retake now, or still passed over, and why. `ciWaitSeconds` defaults to `CI_PENDING_RETAKE_SECONDS`. */
export function retake(f: PassedOver, ciWaitSeconds = CI_PENDING_RETAKE_SECONDS): Retake {
  const take = (reason: string): Retake => ({ retake: true, reason });
  const still = (reason: string): Retake => ({ retake: false, reason });
  const code = codeOf(f);
  if (budgetSpent(f)) return still(BUDGET_SPENT);
  const job = f.job;
  const prChanged =
    f.ended !== null &&
    job !== null &&
    (job.prState !== f.ended.prState || job.ciHead !== f.ended.ciHead);
  const free = job !== null && (job.ownerSession === null || leaseExpired(job, f.now));
  switch (code) {
    case 'needs-human':
      return free && job.stage !== 'needs-human' && job.status !== 'cancelled'
        ? take('a person moved its job on')
        : still('its job still waits for a person');
    case 'claimed':
    case 'ownership':
      return free ? take('no live lease holds its job') : still('another session holds its job');
    case SKIPPED:
      return f.mergeAuthorized
        ? take('merging is now enabled for its repository')
        : still('merging is not enabled for its repository');
    case 'not-authorized':
      if (f.mergeAuthorized) return take('merging is now enabled for its repository');
      // A person's Merge on a moved base reopened the job (decision
      // 2026-12-02-merge-permission-does-not-gate-dispatch): it goes back to a ready PR.
      return free && job.stage !== 'completed' && job.status !== 'cancelled'
        ? take('a Merge on the dashboard reopened its job for a moved base')
        : still('its PR waits for a person to merge it');
    case 'awaiting-acceptance':
      // Accepted: the merge can go ahead. Rejected: the job went back to build.
      if (!free || job.status === 'cancelled') return still('its job is held or cancelled');
      if (job.stage !== 'completed') return take('a rejected acceptance item reopened its job');
      return job.unaccepted === 0
        ? take('a person accepted its acceptance items')
        : still('its acceptance items still wait for a person');
    case 'ci-pending':
      if (free && job.stage !== 'ci') return take('its job left ci');
      return f.endedAfter || (f.ageSeconds !== null && f.ageSeconds >= ciWaitSeconds)
        ? take('CI is read once more')
        : still('CI was pending, and nothing ended since');
    case 'pr-draft':
    case 'head-changed':
    case 'pr-closed':
      return prChanged ? take('its PR changed on record') : still('its PR is unchanged on record');
    case 'github-refused':
    case 'merge-no-answer':
      if (prChanged) return take('its PR changed on record');
      return f.endedAfter
        ? take('one more merge attempt after another ticket ended')
        : still('its PR is unchanged on record, and no other ticket ended since');
    case 'no-progress':
    case 'error':
      return f.endedAfter
        ? take('one more try after another ticket ended')
        : still('no other ticket ended since');
    case WAITING_ON_TICKET:
      return !job?.waits
        ? take('it no longer waits on another ticket')
        : still('it still waits on another ticket');
    case BASE_FAILING:
      if (free && job.stage !== 'ci') return take('its job left ci');
      return f.doneAfter ? take('another ticket landed since') : still('no ticket landed since');
    default:
      return still(`no retake condition for ${code}`);
  }
}

/**
 * What a passed-over ticket that `retake` leaves alone waits for when that changes without a
 * person, or null (decision 2026-12-01-controller-waits-for-self-clearing-work): CI still running
 * for a job in ci, a live lease on its job, or, for a job parked on another ticket, a live lease
 * on that ticket's job (decision 2026-12-27-parked-jobs-need-no-person). `ciOutcome` is the outcome of the job's newest CI
 * observation; a red base with nothing running (`base-failing`) is never waited for.
 */
export function waitsFor(f: PassedOver & { ciOutcome: string | null }): string | null {
  const code = codeOf(f);
  const job = f.job;
  if (job === null || budgetSpent(f)) return null;
  const inCi = job.stage === 'ci' && job.status !== 'cancelled';
  switch (code) {
    case 'claimed':
    case 'ownership':
      return job.ownerSession !== null && !leaseExpired(job, f.now)
        ? "another session's lease"
        : null;
    case 'ci-pending':
      return inCi && f.ciOutcome !== BASE_FAILING ? 'CI checks' : null;
    case BASE_FAILING:
      return inCi && f.ciOutcome === 'pending' ? 'the base branch checks' : null;
    case WAITING_ON_TICKET:
      return job.waits && job.dependencyLeased
        ? "another session's lease on a ticket it waits on"
        : null;
    default:
      return null;
  }
}

/**
 * Whether a new session's queue takes an in-progress ticket whose last job is this one (decision
 * 2026-12-07-queue-takes-accepted-unmerged-tickets): completed on an unmerged PR, not superseded,
 * unheld, with at least one acceptance item and every item accepted for its CI-verified head.
 * The same facts as the `awaiting-acceptance` case of `retake`, without a session record.
 */
export function acceptedUnmerged(
  job: Pick<
    Job,
    'stage' | 'status' | 'prState' | 'supersededBy' | 'ownerSession' | 'leaseExpiresAt'
  >,
  items: { total: number; unaccepted: number },
  now: string,
): boolean {
  return (
    job.stage === 'completed' &&
    job.status === 'completed' &&
    job.prState !== 'merged' &&
    job.supersededBy === null &&
    (job.ownerSession === null || leaseExpired(job, now)) &&
    items.total > 0 &&
    items.unaccepted === 0
  );
}
