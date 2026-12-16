/**
 * Admission (tickets 0289 and 0485, docs/ci-overlap.md and docs/parallel-children.md "Admission",
 * decisions 2026-12-03-ci-overlap-mode and 2026-12-12-n-children-reachable-opt-in): whether a
 * repository's controller may take a further ticket beside those in flight. Pure: every fact is
 * read by the caller (`runLoop` in `src/ops/run.ts`), which then takes a ticket through the
 * queue's existing selection only.
 */
import type { InFlightLimit as Limit } from './roles.ts';
import { ticketKey } from './tickets.ts';

/** An entry in flight without a live Claude child, as admission reads it. */
export interface ChildlessEntry {
  /** Its job, from its row; null while the ticket is still being dispatched. */
  job: { stage: string; status: string; prUrl: string | null } | null;
  /**
   * What the last CI read of its current `ci` visit said: a pending verdict (`wait`), a base that
   * fails the same checks, or a GitHub read that failed; null before a read or outside a visit.
   */
  lastCi: 'wait' | 'base-failing' | 'unreadable' | null;
}

export interface AdmissionFacts extends ChildlessEntry {
  /** `maxJobsInFlight` for the run's repository (L), read once when the run started or resumed. */
  setting: number;
  /** A repository-scoped queue session (`orch start --repo`); never the whole queue or `orch do`. */
  repoQueue: boolean;
  /** Entries in flight. */
  inFlight: number;
  /**
   * `job` and `lastCi` above describe the first entry in flight without a live child, and
   * `others` the further ones, in admission order. An entry with a live child is exempt.
   */
  others?: readonly ChildlessEntry[];
  /** Every entry in flight has a live child: `job`, `lastCi`, and `others` are not read. */
  allHaveChild?: boolean;
  /** No child slot is free: as many children are alive as the run's `maxChildren` (C). */
  childAlive: boolean;
  /** A limit, outage, checkout, or empty-queue wait is under way. */
  waiting: boolean;
  stop: { next: boolean; now: boolean };
  /** No rebuilt `orch` and a valid user `factory.json` (the run's `environment` check). */
  environmentOk: boolean;
  /**
   * A job in flight has a `job.reopened` event of kind `expected`: orch's own merge moved the base
   * under it. Absent is false.
   */
  reopened?: boolean;
}

/**
 * The first admission condition that fails, as its `AdmissionFacts` field path, or null when a
 * further ticket may be admitted. The names are persisted on the controller's session log
 * (decision 2026-12-04-controller-records-waits-and-admission): never rename one. The conditions
 * are checked in order and stop at the first that fails, so a caller may pass the costly facts
 * (`environmentOk`, `reopened`) as getters that are read only when every cheaper one holds. Which
 * CI pass a job is in does not matter: a pre-review pass admits like a final one (ticket 0353,
 * decision 2026-12-04-pre-review-pass-admits). At a setting of 2 with one child slot this is the
 * CI-overlap rule, plus `reopened`.
 */
export function admissionRefusal(f: AdmissionFacts): AdmissionRefusal | null {
  if (f.setting < 2) return 'setting';
  if (!f.repoQueue) return 'repoQueue';
  if (f.inFlight < 1 || f.inFlight >= f.setting) return 'inFlight';
  // Every entry without a live child waits for a CI verdict; none waits for a slot or a step.
  const childless = f.allHaveChild === true ? [] : [f, ...(f.others ?? [])];
  if (childless.some((e) => e.job === null)) return 'job';
  if (childless.some((e) => e.job?.stage !== 'ci')) return 'job.stage';
  if (childless.some((e) => e.job?.status !== 'running')) return 'job.status';
  if (childless.some((e) => e.job?.prUrl === null)) return 'job.prUrl';
  if (childless.some((e) => e.lastCi !== 'wait')) return 'lastCi';
  if (f.childAlive) return 'childAlive';
  if (f.waiting) return 'waiting';
  if (f.stop.next) return 'stop.next';
  if (f.stop.now) return 'stop.now';
  if (!f.environmentOk) return 'environmentOk';
  if (f.reopened === true) return 'reopened';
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
  'reopened',
] as const;
export type AdmissionRefusal = (typeof ADMISSION_REFUSALS)[number];

/** Whether a further ticket may be admitted: no condition of `admissionRefusal` fails. */
export const admits = (f: AdmissionFacts): boolean => admissionRefusal(f) === null;

/** A session's effective limits, and why the user's settings are ignored (tickets 0356, 0485). */
export interface InFlightSetting {
  /** Tickets in flight (`maxJobsInFlight`, L). */
  limit: Limit;
  /** Claude children at once (`maxChildren`, C); never above `limit`. */
  children: Limit;
  /** The line the controller logs at start and `orch status` shortens; null when nothing is ignored. */
  ignored: string | null;
}

/** `2 for a, b, 3 for c`: the identities of `settings` above 1 that `mine` keeps, by value. */
function above1(settings: Readonly<Record<string, Limit>>, mine: (id: string) => boolean): string {
  return ([2, 3, 4] as const)
    .map((n) => [n, Object.keys(settings).filter((k) => settings[k] === n && mine(k))] as const)
    .filter(([, ids]) => ids.length > 0)
    .map(([n, ids]) => `${String(n)} for ${ids.join(', ')}`)
    .join(', ');
}

/**
 * The effective `maxJobsInFlight` and `maxChildren` of a session and, when a setting above 1 it
 * may meet is ignored, the notice that says so: only a repository-scoped queue
 * (`orch start --repo`) honours either. A whole-queue session is told when any repository is
 * above 1; `orch do` when its ticket's repository (`scope`) is. The only place that decides
 * them. A `maxChildren` above the session's `maxJobsInFlight` (a file `parseConfig` refuses)
 * counts as that limit.
 */
export function inFlightSetting(
  session: { mode: 'queue' | 'ticket'; repo: string | null; scope?: string | undefined },
  settings: Readonly<Record<string, Limit>>,
  maxChildren: Readonly<Record<string, Limit>> = {},
): InFlightSetting {
  const { mode, repo, scope } = session;
  if (mode === 'queue' && repo !== null && scope !== undefined) {
    const limit = settings[scope] ?? 1;
    const children = Math.min(limit, maxChildren[scope] ?? 1) as Limit;
    return { limit, children, ignored: null };
  }
  const mine = (id: string) => mode === 'queue' || id === scope;
  const inFlight = above1(settings, mine);
  const children = above1(maxChildren, mine);
  if (inFlight === '' && children === '') return { limit: 1, children: 1, ignored: null };
  const who = mode === 'ticket' ? 'orch do' : 'a whole-queue controller';
  const what = [
    ...(inFlight === '' ? [] : [`maxJobsInFlight is ${inFlight}`]),
    ...(children === '' ? [] : [`maxChildren is ${children}`]),
  ];
  return {
    limit: 1,
    children: 1,
    ignored:
      `${what.join('; ')}, but ${who} keeps one job in flight` +
      `${children === '' ? '' : ' and one Claude child'}: ` +
      `the setting${what.length > 1 ? 's apply' : ' applies'} only to orch start --repo <path>`,
  };
}

/**
 * What the preference reads of a ticket: its area and its `related` links, as the ticket states
 * them. A candidate may carry its `body`, and a ticket in flight the repository paths its job
 * has changed (`changed`, read by the caller): absent, neither is compared.
 */
export interface AreaTicket {
  id: number;
  area: string;
  related: readonly number[];
  body?: string | null | undefined;
  changed?: readonly string[] | undefined;
}

/** A take that was not the first candidate: the tickets it went ahead of, and why they were passed. */
export interface OutOfOrder {
  ticketId: number;
  ahead: number[];
  reason: string;
}

/** Whether `body` holds exactly the repository path `file`: not as a part of a longer path or name. */
function names(body: string, file: string): boolean {
  for (let at = body.indexOf(file); at !== -1; at = body.indexOf(file, at + 1)) {
    const before = body.charAt(at - 1);
    const after = body.slice(at + file.length, at + file.length + 2);
    if (!/[\w./\\-]/.test(before) && !/^(?:[\w/\\-]|\.\w)/.test(after)) return true;
  }
  return false;
}

/** Why `t` is not independent of the tickets in flight; null when it is independent of all. */
function sameArea(t: AreaTicket, inFlight: readonly AreaTicket[]): string | null {
  for (const f of inFlight) {
    if (f.area === t.area) return `area ${t.area} is in flight (${ticketKey(f.id)})`;
    if (t.related.includes(f.id) || f.related.includes(t.id)) {
      return `related to ${ticketKey(f.id)}, which is in flight`;
    }
  }
  // After area and `related`: a file its body names that a job in flight has already changed.
  const body = t.body ?? '';
  for (const f of body === '' ? [] : inFlight) {
    const file = f.changed?.find((path) => path !== '' && names(body, path));
    if (file !== undefined) return `names ${file}, which ${ticketKey(f.id)} in flight has changed`;
  }
  return null;
}

/**
 * Which ready ticket to take while others are in flight (tickets 0290 and 0485, docs/ci-overlap.md
 * and docs/parallel-children.md "Admission"): in queue order, the first whose area differs from
 * every in-flight ticket's, that no `related` link (either direction) joins to one, and whose
 * body names no file a job in flight has changed; the first anyway when none is independent, so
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
