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
  childAlive: boolean;
  /** A limit, outage, checkout, or empty-queue wait is under way. */
  waiting: boolean;
  stop: { next: boolean; now: boolean };
  /** No rebuilt `orch` and a valid user `factory.json` (the run's `environment` check). */
  environmentOk: boolean;
}

/**
 * The first admission condition that fails, as its `AdmissionFacts` field path, or null when a
 * second ticket may be admitted. The names are persisted on the controller's session log (decision
 * 2026-12-04-controller-records-waits-and-admission): never rename one. The conditions are
 * checked in order and stop at the first that fails, so a caller may pass the costly fact
 * (`environmentOk`) as a getter that is read only when every cheaper one holds. Which CI pass the
 * job is in does not matter: a pre-review pass admits like a final one (ticket 0353, decision
 * 2026-12-04-pre-review-pass-admits).
 */
export function admissionRefusal(f: AdmissionFacts): AdmissionRefusal | null {
  if (f.setting !== 2) return 'setting';
  if (!f.repoQueue) return 'repoQueue';
  if (f.inFlight !== 1) return 'inFlight';
  if (f.job === null) return 'job';
  if (f.job.stage !== 'ci') return 'job.stage';
  if (f.job.status !== 'running') return 'job.status';
  if (f.job.prUrl === null) return 'job.prUrl';
  if (f.lastCi !== 'wait') return 'lastCi';
  if (f.childAlive) return 'childAlive';
  if (f.waiting) return 'waiting';
  if (f.stop.next) return 'stop.next';
  if (f.stop.now) return 'stop.now';
  if (!f.environmentOk) return 'environmentOk';
  return null;
}

/** The conditions of `admissionRefusal`, in the order it checks them. */
export const ADMISSION_REFUSALS = [
  'setting',
  'repoQueue',
  'inFlight',
  'job',
  'job.stage',
  'job.status',
  'job.prUrl',
  'lastCi',
  'childAlive',
  'waiting',
  'stop.next',
  'stop.now',
  'environmentOk',
] as const;
export type AdmissionRefusal = (typeof ADMISSION_REFUSALS)[number];

/** Whether a second ticket may be admitted: no condition of `admissionRefusal` fails. */
export const admits = (f: AdmissionFacts): boolean => admissionRefusal(f) === null;

/** A session's effective `maxJobsInFlight`, and why the user's setting is ignored (ticket 0356). */
export interface InFlightSetting {
  limit: 1 | 2;
  /** The line the controller logs at start and `orch status` shortens; null when nothing is ignored. */
  ignored: string | null;
}

/**
 * The effective `maxJobsInFlight` of a session and, when a setting of 2 it may meet is ignored,
 * the notice that says so: only a repository-scoped queue (`orch start --repo`) honours it. A
 * whole-queue session is told when any repository is at 2; `orch do` when its ticket's
 * repository (`scope`) is. The only place that decides either.
 */
export function inFlightSetting(
  session: { mode: 'queue' | 'ticket'; repo: string | null; scope?: string | undefined },
  settings: Readonly<Record<string, 1 | 2>>,
): InFlightSetting {
  const { mode, repo, scope } = session;
  if (mode === 'queue' && repo !== null && scope !== undefined) {
    return { limit: settings[scope] ?? 1, ignored: null };
  }
  const at2 = Object.keys(settings).filter(
    (k) => settings[k] === 2 && (mode === 'queue' || k === scope),
  );
  if (at2.length === 0) return { limit: 1, ignored: null };
  const who = mode === 'ticket' ? 'orch do' : 'a whole-queue controller';
  return {
    limit: 1,
    ignored:
      `maxJobsInFlight is 2 for ${at2.join(', ')}, but ${who} keeps one job in flight: ` +
      'the setting applies only to orch start --repo <path>',
  };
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
