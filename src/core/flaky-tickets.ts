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
/**
 * New tickets orch may file per repository in the last 24 hours, over every rule that files with
 * an `originJob` (this one and core/corrective-tickets.ts).
 */
export const ORCH_FILING_DAILY_CAP = 5;
export const FLAKY_TICKET_DAILY_CAP = ORCH_FILING_DAILY_CAP;

/** The filed ticket's title, which is also the text the matcher compares. */
export function flakyTicketTitle(file: string, name: string): string {
  return `Unreliable test: ${name ? `${file} > ${name}` : file}`;
}

/** P1 when it caused a needs-human stop, else P2 when it failed in two or more jobs, else P3. */
export function flakyPriority(needsHuman: boolean, jobs: number): Priority {
  return needsHuman ? 'P1' : jobs >= 2 ? 'P2' : 'P3';
}

/** A ticket `findDuplicates` matched to the filing's title. */
export interface FilingMatch {
  id: number;
  status: TicketStatus;
  priority: Priority;
  /** `done` only: the latest `ticket.completed`; null otherwise. */
  closedAt: string | null;
  /** `done` only: this sighting is after its fix (time and, when recorded, merge commit). */
  postFix: boolean;
}
export type FlakyMatch = FilingMatch;

export interface FlakyFacts {
  class: FailureClass;
  /** Distinct jobs it failed in within the window. */
  jobs: number;
  needsHuman: boolean;
  matches: readonly FilingMatch[];
  /** Tickets orch filed in the repository in the last 24 hours. */
  filedToday: number;
}

export type NotFiledReason = 'daily-cap' | 'dropped-or-duplicate' | 'not-post-fix';

/** What a qualified sighting does, for every rule by which orch files a ticket. */
export type FilingDecision =
  | { kind: 'file'; related: number | null }
  | { kind: 'note'; ticket: number }
  | { kind: 'not-filed'; reason: NotFiledReason; ticket: number | null };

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
 * First rule that applies to a qualified sighting: an open or in-progress match (lowest id) gets
 * a note; the most recently closed `done` match files a related ticket only for a post-fix
 * sighting; only dropped or duplicate matches file nothing; no match files. A filing past the
 * daily cap files nothing.
 */
export function filingDecision(
  matches: readonly FilingMatch[],
  filedToday: number,
): FilingDecision {
  const live = liveMatch(matches);
  if (live) return { kind: 'note', ticket: live.id };
  const done = matches
    .filter((m) => m.status === 'done')
    .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''))[0];
  if (done && !done.postFix) return { kind: 'not-filed', reason: 'not-post-fix', ticket: done.id };
  if (!done && matches.length > 0) {
    return { kind: 'not-filed', reason: 'dropped-or-duplicate', ticket: null };
  }
  if (filedToday >= ORCH_FILING_DAILY_CAP) {
    return { kind: 'not-filed', reason: 'daily-cap', ticket: done?.id ?? null };
  }
  return { kind: 'file', related: done?.id ?? null };
}

/**
 * Not qualified: nothing. Else `filingDecision`, with the rule's priority on a filing and the
 * noted ticket raised to P1 when the rule gives P1 and it is below.
 */
export function flakyDecision(f: FlakyFacts): FlakyDecision {
  if (f.class !== 'intermittent' || f.jobs < FLAKY_TICKET_JOBS) return { kind: 'none' };
  const priority = flakyPriority(f.needsHuman, f.jobs);
  const d = filingDecision(f.matches, f.filedToday);
  if (d.kind === 'file') return { ...d, priority };
  if (d.kind !== 'note') return d;
  const live = f.matches.find((m) => m.id === d.ticket);
  const raise =
    priority === 'P1' &&
    live !== undefined &&
    PRIORITIES.indexOf(live.priority) > PRIORITIES.indexOf('P1');
  return { ...d, raise };
}
