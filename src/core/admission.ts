/**
 * CI-overlap admission (ticket 0289, docs/ci-overlap.md "Admission", decision
 * 2026-12-03-ci-overlap-mode): whether a repository's controller may take a second ticket while
 * its one job waits for a CI verdict. Pure: every fact is read by the caller (`runLoop` in
 * `src/ops/run.ts`), which then takes a ticket through the queue's existing selection only.
 */
import { ticketKey } from './tickets.ts';

export interface AdmissionFacts {
  /** `maxJobsInFlight` for the run's repository, read once when the run started or resumed. */
  setting: number;
  /** A repository-scoped queue session (`orch start --repo`); never the whole queue or `orch do`. */
  repoQueue: boolean;
  /** Entries in flight. */
  inFlight: number;
  /** The one job in flight, from its row. */
  job: { stage: string; status: string; prUrl: string | null } | null;
  /**
   * What the last CI read of its current `ci` visit said: a pending verdict (`wait`), a base that
   * fails the same checks, or a GitHub read that failed; null before a read or outside a visit.
   */
  lastCi: 'wait' | 'base-failing' | 'unreadable' | null;
  /** The job is in its pre-review CI pass (`isPreReview`); a failure to tell counts as true. */
  preReview: boolean;
  childAlive: boolean;
  /** A limit, outage, checkout, or empty-queue wait is under way. */
  waiting: boolean;
  stop: { next: boolean; now: boolean };
  /** No rebuilt `orch` and a valid user `factory.json` (the run's `environment` check). */
  environmentOk: boolean;
}

/**
 * Whether a second ticket may be admitted. The conditions are checked in order and stop at the
 * first that fails, so a caller may pass the costly facts (`preReview`, `environmentOk`) as
 * getters that are read only when every cheaper one holds.
 */
export function admits(f: AdmissionFacts): boolean {
  return (
    f.setting === 2 &&
    f.repoQueue &&
    f.inFlight === 1 &&
    f.job !== null &&
    f.job.stage === 'ci' &&
    f.job.status === 'running' &&
    f.job.prUrl !== null &&
    f.lastCi === 'wait' &&
    !f.childAlive &&
    !f.waiting &&
    !f.stop.next &&
    !f.stop.now &&
    !f.preReview &&
    f.environmentOk
  );
}

/** What the preference reads of a ticket: its area and its `related` links, as the ticket states them. */
export interface AreaTicket {
  id: number;
  area: string;
  related: readonly number[];
}

/** A take that was not the first candidate: the tickets it went ahead of, and why they were passed. */
export interface OutOfOrder {
  ticketId: number;
  ahead: number[];
  reason: string;
}

/** Why `t` counts as the same area as a ticket in flight; null when it is independent of all. */
function sameArea(t: AreaTicket, inFlight: readonly AreaTicket[]): string | null {
  for (const f of inFlight) {
    if (f.area === t.area) return `area ${t.area} is in flight (${ticketKey(f.id)})`;
    if (t.related.includes(f.id) || f.related.includes(t.id)) {
      return `related to ${ticketKey(f.id)}, which is in flight`;
    }
  }
  return null;
}

/**
 * Which ready ticket to take while others are in flight (ticket 0290, docs/ci-overlap.md
 * "Admission"): in queue order, the first whose area differs from every in-flight ticket's and
 * that no `related` link (either direction) joins to one; the first anyway when none differs, so
 * nothing is refused or delayed. With nothing in flight it is the first, as before. `note` is set
 * only when the choice is not the first candidate. Null for no candidates.
 */
export function preferIndependent<T extends AreaTicket>(
  candidates: readonly T[],
  inFlight: readonly AreaTicket[],
): { chosen: T; note: OutOfOrder | null } | null {
  const [first] = candidates;
  if (first === undefined) return null;
  const why = candidates.map((t) => sameArea(t, inFlight));
  const at = why.indexOf(null);
  const chosen = candidates[at];
  if (at <= 0 || chosen === undefined) return { chosen: first, note: null };
  const passed = candidates.slice(0, at);
  const reasons = [...new Set(why.slice(0, at).filter((r) => r !== null))];
  return {
    chosen,
    note: { ticketId: chosen.id, ahead: passed.map((t) => t.id), reason: reasons.join('; ') },
  };
}

/** An out-of-order take as the log and the session summary print it. */
export const outOfOrderLine = (o: OutOfOrder): string =>
  `${ticketKey(o.ticketId)} went ahead of ${o.ahead.map(ticketKey).join(', ')}: ${o.reason}`;
