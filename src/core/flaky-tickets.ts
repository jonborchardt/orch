/**
 * When orch itself files a ticket for a recurring unreliable test, or notes the open one
 * (decision 2026-12-03-orch-files-recurring-flaky-tests). Pure: ops/flaky-tickets.ts supplies the
 * history, the matching tickets (`findDuplicates`), and the post-fix facts.
 */
import type { FailureClass } from './flake-history.ts';
import { type Priority, PRIORITIES, type TicketStatus } from './tickets.ts';

/** Distinct jobs a test must have failed in within the window. */
export const FLAKY_TICKET_JOBS = 3;
/** The window, in days, of both the class and the job count. */
export const FLAKY_TICKET_DAYS = 7;
/** New tickets this rule may file per repository in the last 24 hours. */
export const FLAKY_TICKET_DAILY_CAP = 5;

/** The filed ticket's title, which is also the text the matcher compares. */
export function flakyTicketTitle(file: string, name: string): string {
  return `Unreliable test: ${name ? `${file} > ${name}` : file}`;
}

/** P1 when it caused a needs-human stop, else P2 when it failed in two or more jobs, else P3. */
export function flakyPriority(needsHuman: boolean, jobs: number): Priority {
  return needsHuman ? 'P1' : jobs >= 2 ? 'P2' : 'P3';
}

/** A ticket `findDuplicates` matched to the test. */
export interface FlakyMatch {
  id: number;
  status: TicketStatus;
  priority: Priority;
  /** `done` only: the latest `ticket.completed`; null otherwise. */
  closedAt: string | null;
  /** `done` only: this sighting is after its fix (time and, when recorded, merge commit). */
  postFix: boolean;
}

export interface FlakyFacts {
  class: FailureClass;
  /** Distinct jobs it failed in within the window. */
  jobs: number;
  needsHuman: boolean;
  matches: readonly FlakyMatch[];
  /** Tickets this rule filed in the repository in the last 24 hours. */
  filedToday: number;
}

export type NotFiledReason = 'daily-cap' | 'dropped-or-duplicate' | 'not-post-fix';

export type FlakyDecision =
  | { kind: 'none' }
  | { kind: 'file'; priority: Priority; related: number | null }
  | { kind: 'note'; ticket: number; raise: boolean }
  | { kind: 'not-filed'; reason: NotFiledReason; ticket: number | null };

/** The open or in-progress ticket with the lowest id: the one that tracks the test. */
export function liveMatch<T extends { id: number; status: TicketStatus }>(
  matches: readonly T[],
): T | undefined {
  return matches
    .filter((m) => m.status === 'open' || m.status === 'in-progress')
    .sort((a, b) => a.id - b.id)[0];
}

/**
 * First rule that applies: not qualified; an open or in-progress match (lowest id) gets a note,
 * raised to P1 when the rule gives P1 and it is below; the most recently closed `done` match
 * files a related ticket only for a post-fix sighting; only dropped or duplicate matches file
 * nothing; no match files. A filing past the daily cap files nothing.
 */
export function flakyDecision(f: FlakyFacts): FlakyDecision {
  if (f.class !== 'intermittent' || f.jobs < FLAKY_TICKET_JOBS) return { kind: 'none' };
  const priority = flakyPriority(f.needsHuman, f.jobs);
  const live = liveMatch(f.matches);
  if (live) {
    const raise = priority === 'P1' && PRIORITIES.indexOf(live.priority) > PRIORITIES.indexOf('P1');
    return { kind: 'note', ticket: live.id, raise };
  }
  const done = f.matches
    .filter((m) => m.status === 'done')
    .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''))[0];
  if (done && !done.postFix) return { kind: 'not-filed', reason: 'not-post-fix', ticket: done.id };
  if (!done && f.matches.length > 0) {
    return { kind: 'not-filed', reason: 'dropped-or-duplicate', ticket: null };
  }
  if (f.filedToday >= FLAKY_TICKET_DAILY_CAP) {
    return { kind: 'not-filed', reason: 'daily-cap', ticket: done?.id ?? null };
  }
  return { kind: 'file', priority, related: done?.id ?? null };
}
