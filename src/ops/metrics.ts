/**
 * `orch metrics`: factory-level measurements computed from what orch already records (job rows,
 * job and ticket events, verification runs, base integrations). Read-only: nothing is written,
 * instrumented, or estimated. Every definition and denominator is in docs/metrics.md; a sample
 * whose input was not recorded is left out of the value and shown by `n of of`.
 */
import {
  alongside,
  CORRECTIVE_EVENT,
  outcomeSide,
  type OutcomeSide,
  outcomeVerdict,
  type OutcomeVerdict,
  type PlacedIncident,
} from '../core/corrective-tickets.ts';
import { UsageError } from '../core/errors.ts';
import { FLAKY_EVENT } from '../core/flake.ts';
import {
  ACTIONS,
  attributeInterventions,
  type Cause,
  CAUSES,
  classOf,
  handedOffStops,
  HANDOFF_EVENT,
  type Intervention,
  INTERVENTION_CLASSES,
  type InterventionClass,
  type ResolutionTally,
  tallyResolution,
} from '../core/intervention.ts';
import {
  type Interruption,
  interruptions,
  type JobFacts,
  type RecoveryTotals,
  recoveryTotals,
} from '../core/interruption.ts';
import {
  type EligibleEnd,
  type IdleWait,
  liveness,
  LIVENESS_LIMITS,
  READINESS_EVENTS,
  readySpans,
  slotRuns,
  UNTAKEN_MS,
  type UntakenSpan,
} from '../core/liveness.ts';
import type { TicketType } from '../core/tickets.ts';
import { type JobMode, type Stage, STAGES, TERMINAL_STATUSES } from '../core/workflow.ts';
import type { Store } from '../storage/client.ts';
import { eventsByJob, eventsOfType } from '../storage/events.ts';
import { listJobs } from '../storage/jobs.ts';
import type { Event, Integration, Job, TicketEvent, VerificationRun } from '../storage/schema.ts';
import {
  allTickets,
  listCauses,
  mergedJobs,
  type TicketCause,
  ticketEventsOfTypes,
} from '../storage/tickets.ts';
import { allIntegrations, allRuns } from '../storage/verification.ts';
import type { RuntimePaths } from '../core/paths.ts';
import type { LoadPoint } from './load.ts';
import { repeatCauses, UNKNOWN_CAUSE } from './repeat-causes.ts';
import { repoSlots } from './repo.ts';
import { RUNNER_SESSION } from './run.ts';
import {
  readSessionEvidence,
  readSessionLog,
  runnerSlots,
  type SessionLogEntry,
} from './runner-state.ts';
import { median, p70, p90, span, terminalAt } from './stats.ts';
import { repoFilter } from './tickets.ts';
import { ENDS, type StageVisit, visits } from './usage.ts';

export interface MetricsFilter {
  /** A path, an identity, or a repository name, as `orch ticket list --repo` resolves it. */
  repo?: string | undefined;
  /** ISO instants: the cohort is the jobs that finished in `[since, until)`. */
  since?: string | undefined;
  until?: string | undefined;
  /** The type of the job's ticket; a job without a ticket matches none. */
  type?: TicketType | undefined;
  mode?: JobMode | undefined;
  /** A build-commit prefix: controller runs of that build, and jobs a controller of it ran. */
  build?: string | undefined;
  /**
   * Controller runs whose `maxJobsInFlight` was this, and jobs such a run gave a Claude session; a
   * record without the field counts as 1 (ticket 0289).
   */
  maxInFlight?: 1 | 2 | 3 | 4 | undefined;
}

/** A time cost: `count` items; `ms` sums the `n` samples measured out of `of` (null for none). */
export interface Cost {
  count: number;
  ms: number | null;
  n: number;
  of: number;
}

/** One controller run: a `start` or `resume` entry of a slot's session log and the next `end`. */
export interface RunRow {
  /** The slot's key; null for the unscoped slot. */
  slot: string | null;
  session: string | null;
  scope: string | null;
  mode: string;
  build: string | null;
  startedAt: string;
  /** Null while the run is open. */
  endedAt: string | null;
  /** End minus start, clipped to the window; null for an open run. */
  activeMs: number | null;
  /**
   * The overlap of the run's measured span with its session's children (`runner.session` events
   * matched by `controllerSession`); null for an open run or one without a session id.
   */
  childMs: number | null;
  /** `activeMs - childMs`, floored at 0; null when `childMs` is. */
  noChildMs: number | null;
  code: string | null;
}

/** Controller sessions from the slots' session logs; every value null when a repository is unresolved. */
export interface Sessions {
  /** The filters these values ignore: runs carry no ticket type or job mode. */
  filtersIgnored: ('type' | 'mode')[];
  /** Identities of `--repo` with no resolvable controller slot. */
  unresolved: string[];
  /** The first session log entry in scope: coverage starts here. */
  coverageFrom: string | null;
  count: number | null;
  runs: { count: number; open: number } | null;
  /** Closed runs only; null when no session log entry is in scope. */
  activeMs: number | null;
  ends: { count: number; byCode: Record<string, number>; byReason: Record<string, number> } | null;
  rows: RunRow[] | null;
  /**
   * Child and no-child time summed over the `runs.n` closed runs with a session id (of `runs.of`
   * closed runs), with the active time they share; `events`: `runner.session` events in the set,
   * `n` with a `controllerSession`. The sums are null when `runs.n` is 0.
   */
  child: {
    ms: number | null;
    noChildMs: number | null;
    activeMs: number | null;
    runs: { n: number; of: number };
    events: { n: number; of: number };
  } | null;
}

/** What both queue blocks say about themselves. */
interface QueueBlock {
  /** As `sessions.filtersIgnored`: the runs are those of `sessions`. */
  filtersIgnored: ('type' | 'mode')[];
  /** The earliest first `take` line of the slots in scope; null when none has one. */
  coverageFrom: string | null;
}

/** Queue liveness (docs/metrics.md "Queue liveness"); rules in core/liveness.ts. */
export interface Liveness extends QueueBlock {
  /** What the replayed readiness leaves out, in one sentence. */
  limits: string;
  /**
   * Queue waits in the window: `ms` over all `of`, `eligibleMs` over the `n` in covered runs.
   * Each is null with no wait to sum.
   */
  idle: { ms: number | null; eligibleMs: number | null; n: number; of: number; waits: IdleWait[] };
  /** Covered run ends with an eligible ticket, of the `of` run ends in the window (`n` covered). */
  ends: {
    byCode: Record<string, number>;
    n: number;
    of: number;
    rows: EligibleEnd[];
  };
  /** Ready spans longer than `thresholdMs`, longest first. */
  untaken: {
    thresholdMs: number;
    count: number;
    medianMs: number | null;
    p90Ms: number | null;
    rows: UntakenSpan[];
  };
}

/** Recovery cost (docs/metrics.md "Recovery"); rules in core/interruption.ts. */
export interface Recovery extends QueueBlock, RecoveryTotals {
  rows: Interruption[];
}

export const LOAD_BUCKETS = ['<0.5', '0.5-0.8', '>=0.8'] as const;
export type LoadBucket = (typeof LOAD_BUCKETS)[number];

/** A duration metric: `n` samples measured out of `of` that should have one. */
export interface Dist {
  medianMs: number | null;
  p90Ms: number | null;
  n: number;
  of: number;
}

export interface StageMetrics {
  stage: Stage;
  visits: number;
  /** Visits that are neither the stage's first in the job nor the delivery pass. */
  repeats: number;
  /** The sum of the stage's closed, measured visit durations; null when there is none. */
  totalMs: number | null;
  perVisit: Dist;
  perJob: Dist;
}

/** `n` of `of`, and 100 x n / of; `per100` null when `of` is 0. */
export interface Per100 {
  n: number;
  of: number;
  per100: number | null;
}

/** Distinct corrective tickets with a confirmed (or a confirmed or inferred) cause, per 100 merged jobs. */
export interface CorrectiveRates {
  confirmed: Per100;
  confirmedOrInferred: Per100;
}

export const OVERLAP_GROUPS = ['1', '2', '3', '4', 'manual'] as const;
/** A job's concurrency setting (docs/metrics.md "Overlap"). */
export type InFlightGroup = (typeof OVERLAP_GROUPS)[number];

/** Overlap among one group's merged deliveries, from their `job.overlap` events (docs/metrics.md). */
export interface OverlapGroup {
  /** Completed cohort jobs with a verified merge. */
  merged: number;
  /** Of those, the ones another job merged under: they carry a record. */
  recorded: number;
  /** Records with at least one shared file, of the records: the overlap rate. */
  shared: Per100;
  /** Records whose file lists Git could not read; counted in `shared.of`, never as shared. */
  unreadable: number;
  conflicts: number;
  material: number;
  repeated: number;
}

/** Least company first: a span counts in the last group either of its points is in. */
export const COMPANY_GROUPS = ['alone', 'other-repo', 'same-repo'] as const;
/** The company groups split by number of live Claude children. */
export const SPLIT_GROUPS = ['other-repo', 'same-repo'] as const;
/** Whose Claude children were alive beside a run or a child (docs/metrics.md "Company"). */
export type Company = (typeof COMPANY_GROUPS)[number];
/** `alone` as is; `other-repo` and `same-repo` split by number of live children. */
export interface CompanyGroups<T> {
  alone: T;
  'other-repo': ByChildren<T>;
  'same-repo': ByChildren<T>;
}

/** One group's covered verification runs; every value null when it has none. */
export interface CompanyRuns {
  runs: number | null;
  failed: number | null;
  /** Runs whose start and end points are in different groups. */
  changed: number | null;
  /** `n` flagged of the `covered` runs recorded since flags began; `n` null when `covered` is 0. */
  flaky: { n: number | null; covered: number } | null;
}

/**
 * A company group's values with the same values per number of live Claude children (`1` up to
 * `max(4, largest seen)`), each all null when that number has no covered member.
 */
export type ByChildren<T> = T & { byChildren: Record<string, T> };

/** One group's covered controller-run jobs; every value null when it has none. */
export interface CompanyJobs {
  jobs: number | null;
  /** Distinct tickets its completed jobs delivered. */
  delivered: number | null;
  /** The summed `seconds` of its jobs' `runner.session` events, in hours. */
  childHours: number | null;
  /** Null with no child hours. */
  perChildHour: number | null;
}

/** One group's covered deliveries, each value a mean per job; every value null when it has none. */
export interface BaseCost {
  jobs: number | null;
  expectedReopens: number | null;
  reverifications: number | null;
  /** The timed re-verifications' time per job; null when none is timed. */
  reverificationMs: number | null;
  /** `n` timed re-verifications of the group's `of` merged integrations. */
  reverificationTimed: { n: number; of: number } | null;
  conflicts: number | null;
  materialMerges: number | null;
  repeatedStages: number | null;
  correctives: number | null;
}

const NO_BASE_COST: BaseCost = {
  jobs: null,
  expectedReopens: null,
  reverifications: null,
  reverificationMs: null,
  reverificationTimed: null,
  conflicts: null,
  materialMerges: null,
  repeatedStages: null,
  correctives: null,
};

/** One effort value's merged ticket jobs: the estimate against start-to-merge time (docs/metrics.md). */
export interface EffortRow {
  /** The ticket's current effort, in days of 24 hours. */
  effort: number;
  estimateHours: number;
  /** Merged ticket jobs at this effort. */
  m: number;
  /** Of those, the ones with both `startedAt` and `completedAt`: the samples. */
  n: number;
  medianMs: number | null;
  /** Nearest rank. */
  p70Ms: number | null;
  /** Samples that took no longer than the estimate. */
  within: number;
}

/** One cause's incidents over the cohort's controller-run jobs (docs/metrics.md "Attribution readings"). */
export interface CauseIncidents {
  cause: Cause;
  class: InterventionClass;
  incidents: number;
  /** Sorted, distinct. */
  repos: string[];
  /** Sorted, distinct, without the incidents that name none. */
  stages: string[];
  /** `unchanged`: resolved by a `job.resumed` whose head did not change; `unresolved`: no resolution. */
  resolution: ResolutionTally;
  /** Sorted ids of the tickets with a non-rejected cause on, or `originJob` of, a job with the cause. */
  correctiveTickets: number[];
  /** At most five job ids, most recent finish first. */
  jobs: string[];
}

/** One cause against one linked ticket's fix (docs/metrics.md "Corrective outcome"). */
export interface CauseOutcome {
  cause: Cause;
  class: InterventionClass;
  ticket: number;
  /** The earliest merge of the ticket's jobs; null when none merged (every job is before). */
  fixedAt: string | null;
  /** Cohort controller-run jobs created before the fix, and the cause's incidents in them. */
  before: OutcomeSide;
  /** Created at or after it; `jobs` is the sample size. */
  after: OutcomeSide;
  verdict: OutcomeVerdict;
  /** `stopped` only: other causes that rose after the fix where this one was (sorted). */
  alongside: Cause[];
}

/** One finish week's raw and adjusted readings (docs/metrics.md "Unattended trend"). */
export interface WeekUnattended {
  /** `adjusted` leaves out the incidents of the jobs `unattended.adjusted` excludes. */
  byClass: Record<InterventionClass, { raw: number; adjusted: number }>;
  unattended: { n: number; of: number };
  adjusted: { n: number; of: number; excluded: number };
}

/** Incidents (`attributeInterventions`) of the cohort's controller-run jobs. */
export interface Attribution {
  /** `perJob`: incidents / `jobs.controllerRun`, null when that is 0. */
  byClass: Record<InterventionClass, { incidents: number; perJob: number | null }>;
  /** Incidents descending, then cause code. */
  byCause: CauseIncidents[];
  /** Per UTC week (its Monday) of the job's finish, ascending: incidents per class. */
  trend: Record<string, Record<InterventionClass, number>>;
  /** One entry per (cause, linked ticket), by cause then ticket. */
  outcomes: CauseOutcome[];
  /** Per UTC finish week (its Monday), ascending. */
  unattendedTrend: Record<string, WeekUnattended>;
}

export interface Metrics {
  filters: Required<{ [K in keyof MetricsFilter]: MetricsFilter[K] | null }>;
  /** The cohort: finished jobs matching the filters. */
  jobs: { finished: number; completed: number; cancelled: number; controllerRun: number };
  unattended: {
    n: number;
    of: number;
    rate: number | null;
    /** Jobs per cause; a job may have several. */
    interventions: Record<string, number>;
    /**
     * `n` over `of` less `excluded`: the attended jobs whose incidents are all `inherently-human`
     * (at least one). Never replaces the raw rate.
     */
    adjusted: { n: number; of: number; rate: number | null; excluded: number };
  };
  attribution: Attribution;
  timeToMerge: Dist;
  stages: StageMetrics[];
  ciWait: Dist;
  integration: { time: Dist; byStatus: Record<string, number> };
  verification: {
    runs: number;
    duration: Dist;
    failed: number;
    /** `covered`: runs recorded since the earliest flagged run in the store. */
    flaky: { byRule: Record<string, number>; covered: number; of: number };
    /** Not recorded: a reused run writes no row and no event. */
    reused: { count: null; covered: 0 };
    /**
     * Runs `orch verify` reran once because they failed on a busy machine (`rerunOf` on the
     * rerun's `verification.started`), and how many of those reruns passed.
     */
    rerunUnderLoad: { runs: number; passed: number };
  };
  dependencyWait: { ticket: Dist; job: Dist };
  /** A point-in-time count: `since` does not apply. Derived from events when `filters.until` is set. */
  unfinished: { total: number; byStage: Record<string, number> };
  sessions: Sessions;
  /** Null when `sessions.unresolved` names a repository, as the session values are. */
  liveness: Liveness | null;
  recovery: Recovery | null;
  /** Median and P90 of `childWaitMs` over the `runner.session` events in the set (docs/metrics.md). */
  childWait: Dist;
  /**
   * Distinct tickets of completed cohort jobs with a verified ticket merge; `covered` were merged
   * at or after `sessions.coverageFrom`, and only they are in the rate.
   */
  delivered: {
    tickets: number;
    covered: number | null;
    activeHours: number | null;
    perActiveHour: number | null;
  };
  /**
   * `verification.skipped` events of the cohort: heads pushed without a new local run after a
   * clean base merge (`baseMergeSkip`). Printed beside `costs.reverification`, which they avoid.
   */
  skippedRuns: number;
  costs: {
    integration: Cost;
    /** The first verification run of a job after each of its `merged` integrations. */
    reverification: Cost;
    repeats: Cost;
    /**
     * `repeats` split by what sent the job back (docs/metrics.md "Repeat visits by cause"); the
     * values sum to it. Only causes with a repeat, and `unknown` always.
     */
    repeatsByCause: Record<string, Cost>;
    /** Closed visit time of cohort jobs that are cancelled or superseded. */
    discarded: Cost;
    failedRuns: { failed: number; flaky: number; of: number };
    interventions: { count: number; covered: number };
  };
  /** `job.resumed`, `job.cancelled`, and `policy.authorized` events of the cohort, by `source`. */
  interventions: {
    events: number;
    /** Events that carry a `source`. */
    covered: number;
    finishedJobs: number;
    perFinishedJob: number | null;
    bySource: Record<string, { events: number; perFinishedJob: number | null }>;
    byChoice: Record<string, number>;
  };
  /** Sums over the `n` of `of` closed `build` visits whose verification runs are all measured. */
  buildSplit: {
    executionMs: number | null;
    waitMs: number | null;
    agentMs: number | null;
    n: number;
    of: number;
  };
  verificationWait: Dist;
  /** Verification runs by `load.start.busy`; `n` of `of` runs have a load. */
  failureByLoad: {
    buckets: Record<LoadBucket, { runs: number; failed: number; rate: number | null }>;
    n: number;
    of: number;
  };
  /**
   * By concurrency setting: the largest `maxJobsInFlight` among the job's `runner.session` events
   * (one missing or not 2 to 4 counts as 1), `manual` for a job with none.
   */
  overlap: Record<InFlightGroup, OverlapGroup>;
  /** Verification runs by company; `n` of `of` runs carry `otherChildRepos` at both points. */
  failureByCompany: { groups: CompanyGroups<CompanyRuns>; n: number; of: number };
  /** Controller-run jobs by company; `n` of `of` have it on every `runner.session`. */
  deliveredByCompany: { groups: CompanyGroups<CompanyJobs>; n: number; of: number };
  /**
   * Merged deliveries by whether another job merged under them; `n` of `of` merged at or after
   * `coverageFrom`, the store's earliest `job.overlap` event (null when it has none).
   */
  sharedBaseCost: {
    mergedUnder: BaseCost;
    notMergedUnder: BaseCost;
    /** The same two values per concurrency setting, by the grouping `overlap` uses. */
    byMaxInFlight: Record<InFlightGroup, { mergedUnder: BaseCost; notMergedUnder: BaseCost }>;
    n: number;
    of: number;
    coverageFrom: string | null;
  };
  /**
   * Corrective tickets per 100 merged cohort jobs, from recorded causes (`ticket_causes`).
   * `suspected` counts tickets with a suspected cause and is in no rate; rejected causes are ignored.
   */
  correctives: CorrectiveRates & {
    mergedJobs: number;
    suspected: number;
    /** By the cause's category (`uncategorized` when none), over every merged cohort job. */
    byCategory: Record<string, CorrectiveRates>;
    /** By the type of the corrected job's ticket (`none` without one), over that type's merged jobs. */
    byType: Record<string, CorrectiveRates>;
    /** By the UTC week (its Monday) of the corrected job's merge, over that week's merged jobs. */
    byPeriod: Record<string, CorrectiveRates>;
  };
  /** Effort against actual, ascending by effort; a row only for an effort with merged ticket jobs. */
  effort: EffortRow[];
}

const JOB_EVENTS = [
  'job.overlap',
  'stage.started',
  ...ENDS,
  'job.completed',
  'job.resumed',
  'job.reopened',
  'job.waiting',
  'pr.merged',
  'policy.authorized',
  'runner.session',
  'runner.stopped',
  HANDOFF_EVENT,
  'verification.started',
  'verification.completed',
  'verification.skipped',
  FLAKY_EVENT,
];
/** The events an intervention by recorded source is counted from. */
const SOURCED = new Set(['job.resumed', 'job.cancelled', 'policy.authorized']);
/** The stages a job works in; `needs-human` and `completed` are never visited. */
const WORK_STAGES = STAGES.filter((s) => s !== 'needs-human' && s !== 'completed');

const at = (e: { createdAt: string }) => Date.parse(e.createdAt);
const bump = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);

function dist(samples: readonly (number | null)[]): Dist {
  const xs = samples.filter((x) => x !== null);
  return { medianMs: median(xs), p90Ms: p90(xs), n: xs.length, of: samples.length };
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

/** `count` items; `ms` sums the measured `samples`, out of `of`. */
function cost(count: number, samples: readonly (number | null)[], of = samples.length): Cost {
  const xs = samples.filter((x) => x !== null);
  return { count, ms: xs.length === 0 ? null : sum(xs), n: xs.length, of };
}

/** A `verification.started` of a rerun under load: it held the lock already, so it waited for nothing. */
const isRerun = (e: Event): boolean => typeof e.payload['rerunOf'] === 'number';

/** A `verification.started` event's wait for the machine-wide lock; null when not recorded. */
const waited = (e: Event): number | null =>
  typeof e.payload['waitedMs'] === 'number' ? e.payload['waitedMs'] : null;

const verifiedMerge = (e: Event) =>
  e.type === 'pr.merged' &&
  e.payload['ok'] === true &&
  typeof e.payload['mergeCommit'] === 'string';

// The per-sample definitions `metrics()` and the dashboard's `health()` share (docs/metrics.md).

/** A finished job's finish time (`terminalAt`), NaN when unrecorded; null for an unfinished job. */
export function finishedAt(job: Job, events: readonly Event[]): number | null {
  if (!TERMINAL_STATUSES.includes(job.status)) return null;
  const t = terminalAt(job, new Map(events.map((e) => [e.type, e])));
  return t === null ? NaN : Date.parse(t);
}

/** The event `recordMerge` writes for a verified merge of a ticket's job. */
export const deliveredTicketMerge = (e: Event): boolean =>
  verifiedMerge(e) && e.payload['verified'] === true && (e.payload['ticketId'] ?? null) !== null;

/** The closed `ci` visits among `events`, each with its end time and duration. */
export function ciWaitSamples(events: Event[]): { endedAt: string; durationMs: number }[] {
  return visits(events).flatMap((v) =>
    v.stage === 'ci' && v.endedAt !== null && v.durationMs !== null
      ? [{ endedAt: v.endedAt, durationMs: v.durationMs }]
      : [],
  );
}

/** A failed verification run; callers time it at its `completedAt`. */
export const failedRun = (row: VerificationRun): boolean => row.status === 'failed';

/** Whether a run, by its opening entry, is one `--build` and `--max-in-flight` keep. */
const runFilter =
  ({ build, maxInFlight }: Pick<MetricsFilter, 'build' | 'maxInFlight'>) =>
  (open: SessionLogEntry): boolean =>
    (build === undefined || (open.build ?? '').startsWith(build)) &&
    (maxInFlight === undefined || (open.maxJobsInFlight ?? 1) === maxInFlight);

/**
 * Controller runs, ends, and sessions of the slots `inScope` admits, in `[lo, hi)`; see
 * docs/metrics.md "Controller sessions" for the units.
 */
function sessionsOf(
  paths: RuntimePaths,
  inScope: (key: string | undefined) => boolean,
  filter: Pick<MetricsFilter, 'build' | 'maxInFlight'>,
  lo: number,
  hi: number,
  children: ReadonlyMap<string, readonly Event[]>,
  childSet: readonly Event[],
): Omit<Sessions, 'filtersIgnored' | 'unresolved'> {
  const { build, maxInFlight } = filter;
  const narrowed = build !== undefined || maxInFlight !== undefined;
  const ofRun = runFilter(filter);
  let first = Infinity;
  const rows: RunRow[] = [];
  const ends: SessionLogEntry[] = [];
  for (const { key } of runnerSlots(paths)) {
    if (!inScope(key)) continue;
    const runs: { open: SessionLogEntry; end: SessionLogEntry | null }[] = [];
    let open: SessionLogEntry | null = null;
    let last: SessionLogEntry | null = null;
    for (const e of readSessionLog(paths, key)) {
      first = Math.min(first, Date.parse(e.at));
      if (e.kind !== 'end') {
        if (open !== null) runs.push({ open, end: null });
        open = e;
      } else if (open !== null) {
        runs.push({ open, end: e });
        if (ofRun(open)) ends.push(e);
        last = open;
        open = null;
      } else {
        // An end with no run open (a discard after an interrupted run) follows the session's last run.
        const run = last !== null && last.session === e.session ? last : null;
        if (!narrowed || (run !== null && ofRun(run))) ends.push(e);
      }
    }
    if (open !== null) runs.push({ open, end: null });
    for (const r of runs) {
      const start = Date.parse(r.open.at);
      const end = r.end === null ? null : Date.parse(r.end.at);
      if (!ofRun(r.open) || start >= hi || (end !== null && end < lo)) continue;
      const activeMs = end === null ? null : Math.max(0, Math.min(end, hi) - Math.max(start, lo));
      const childMs =
        end === null || r.open.session === null
          ? null
          : childTime(children.get(r.open.session) ?? [], Math.max(start, lo), Math.min(end, hi));
      rows.push({
        slot: key ?? null,
        session: r.open.session,
        scope: r.open.scope,
        mode: r.open.mode,
        build: r.open.build,
        startedAt: r.open.at,
        endedAt: r.end?.at ?? null,
        activeMs,
        childMs,
        noChildMs: childMs === null || activeMs === null ? null : Math.max(0, activeMs - childMs),
        code: r.end?.code ?? null,
      });
    }
  }
  const inWindow = ends.filter((e) => Date.parse(e.at) >= lo && Date.parse(e.at) < hi);
  const byCode: Record<string, number> = {};
  const byReason: Record<string, number> = {};
  for (const e of inWindow) {
    bump(byCode, e.code ?? 'unrecorded');
    bump(byReason, e.reason ?? 'unrecorded');
  }
  const covered = Number.isFinite(first);
  // Each run without a session id is its own session; the rest are one per slot and id.
  const named = rows.flatMap((r) => (r.session === null ? [] : [`${r.slot ?? ''}\0${r.session}`]));
  // Child totals over the closed runs whose child time is known.
  const closed = rows.filter((r) => r.activeMs !== null);
  const known = closed.filter((r) => r.childMs !== null);
  const total = (f: (r: RunRow) => number | null) =>
    known.length === 0 ? null : sum(known.map((r) => f(r) ?? 0));
  return {
    coverageFrom: covered ? new Date(first).toISOString() : null,
    count: rows.length - named.length + new Set(named).size,
    runs: { count: rows.length, open: rows.filter((r) => r.endedAt === null).length },
    activeMs: covered ? rows.reduce((a, r) => a + (r.activeMs ?? 0), 0) : null,
    ends: { count: inWindow.length, byCode, byReason },
    rows,
    child: {
      ms: total((r) => r.childMs),
      noChildMs: total((r) => r.noChildMs),
      activeMs: total((r) => r.activeMs),
      runs: { n: known.length, of: closed.length },
      events: {
        n: childSet.filter((e) => typeof e.payload['controllerSession'] === 'string').length,
        of: childSet.length,
      },
    },
  };
}

/** The overlap of each child's `[createdAt - seconds, createdAt]` with `[from, to]`, summed. */
function childTime(events: readonly Event[], from: number, to: number): number {
  let ms = 0;
  for (const e of events) {
    const s = e.payload['seconds'];
    if (typeof s !== 'number') continue;
    ms += Math.max(0, Math.min(at(e), to) - Math.max(at(e) - s * 1000, from));
  }
  return ms;
}

/** Why a controller-run job was not unattended; empty when it was. */
function interventions(events: readonly Event[]): Set<string> {
  const out = new Set<string>();
  const handed = handedOffStops(events, RUNNER_SESSION);
  for (const e of events) {
    if (e.type === 'job.blocked') out.add('needs-human');
    if (e.type === 'runner.stopped' && !handed.has(e.id)) {
      out.add(`runner-stopped:${String(e.payload['code'])}`);
    }
    const action = ACTIONS[e.type];
    if (action !== undefined && e.actor !== RUNNER_SESSION) out.add(action);
  }
  if (!events.some((e) => verifiedMerge(e) && e.actor === RUNNER_SESSION)) {
    out.add('not-merged-by-controller');
  }
  return out;
}

/**
 * Which visits are repeat work: not the stage's first in the job, and not a delivery pass. Only a
 * CI-authoritative job (a `ci` visit before its first `review` visit) has delivery passes: the
 * first `pr` and the first `ci` visit after each `approve` visit that ended in `stage.completed`.
 */
function repeatFlags(vs: readonly StageVisit[]): boolean[] {
  const review = vs.findIndex((v) => v.stage === 'review');
  const ciFirst = vs.slice(0, Math.max(review, 0)).some((v) => v.stage === 'ci');
  const delivery = new Set<number>();
  vs.forEach((v, i) => {
    if (!ciFirst || v.stage !== 'approve' || v.endedBy !== 'stage.completed') return;
    for (const stage of ['pr', 'ci']) {
      const next = vs.findIndex((x, j) => j > i && x.stage === stage);
      if (next !== -1) delivery.add(next);
    }
  });
  const seen = new Set<Stage>();
  return vs.map((v, i) => {
    const first = !seen.has(v.stage);
    seen.add(v.stage);
    return !first && !delivery.has(i);
  });
}

/** Where an unfinished job stood just before `until`, from its events. */
function stageAt(events: readonly Event[], until: number): string {
  const before = events.filter((e) => at(e) < until);
  const started = before.findLastIndex((e) => e.type === 'stage.started');
  const blocked = before.findLastIndex((e) => e.type === 'job.blocked');
  if (blocked > started && !before.slice(blocked).some((e) => e.type === 'job.resumed')) {
    return 'needs-human';
  }
  return started === -1 ? 'not-started' : String(before[started]?.payload['stage']);
}

/** Ticket dependency waits; see docs/metrics.md "Dependency wait". */
function dependencyWaits(
  cohort: readonly Job[],
  jobEvents: Map<string, Event[]>,
  ticketEvents: readonly TicketEvent[],
): Metrics['dependencyWait'] {
  const byTicket = new Map<number, TicketEvent[]>();
  for (const e of ticketEvents) byTicket.set(e.ticketId, [...(byTicket.get(e.ticketId) ?? []), e]);
  const of = (id: number, type: string) => (byTicket.get(id) ?? []).filter((e) => e.type === type);
  /** When dependency `dep`, applied at `from`, was done: `already` when it was done before. */
  const doneAt = (dep: number, from: number, already: number): number | null => {
    const done = of(dep, 'ticket.completed').map(at);
    return done.some((t) => t < from) ? already : (done.find((t) => t >= from) ?? null);
  };

  const ticketSamples: (number | null)[] = [];
  for (const id of new Set(cohort.flatMap((j) => j.ticketId ?? []))) {
    const started = of(id, 'ticket.started').map(at)[0] ?? null;
    const applied = [
      ...of(id, 'ticket.created').flatMap((e) =>
        (Array.isArray(e.payload['dependsOn']) ? e.payload['dependsOn'] : []).map((dep) => ({
          dep: Number(dep),
          from: at(e),
        })),
      ),
      ...of(id, 'ticket.dependency-added').map((e) => ({
        dep: Number(e.payload['ticket']),
        from: at(e),
      })),
      // A dependency added after work began is a job wait (`job.waiting`), measured separately.
    ].filter((a) => started === null || a.from < started);
    if (applied.length === 0) continue;
    const start = Math.min(...applied.map((a) => a.from));
    const ends = applied.map((a) => {
      const removed = of(id, 'ticket.dependency-removed')
        .filter((e) => e.payload['ticket'] === a.dep && at(e) >= a.from)
        .map(at)[0];
      const done = doneAt(a.dep, a.from, start);
      return removed === undefined ? done : Math.min(removed, done ?? removed);
    });
    ticketSamples.push(
      started === null || ends.includes(null)
        ? null
        : Math.max(0, Math.min(Math.max(...(ends as number[])), started) - start),
    );
  }

  const jobSamples: (number | null)[] = [];
  for (const job of cohort) {
    for (const e of jobEvents.get(job.id) ?? []) {
      if (e.type !== 'job.waiting') continue;
      const on = Array.isArray(e.payload['on']) ? e.payload['on'].map(Number) : [];
      const ends = on.map((dep) => doneAt(dep, at(e), at(e)));
      jobSamples.push(ends.includes(null) ? null : Math.max(at(e), ...(ends as number[])) - at(e));
    }
  }
  return { ticket: dist(ticketSamples), job: dist(jobSamples) };
}

const per100 = (n: number, of: number): Per100 => ({
  n,
  of,
  per100: of === 0 ? null : (100 * n) / of,
});

/** The overlap counts of the merged deliveries among `completed`, by concurrency setting. */
function overlaps(
  completed: readonly Job[],
  eventsOf: (j: Job) => readonly Event[],
): Metrics['overlap'] {
  const tally = () => ({
    merged: 0,
    recorded: 0,
    shared: 0,
    unreadable: 0,
    conflicts: 0,
    material: 0,
    repeated: 0,
  });
  const by = byInFlight(tally);
  for (const j of completed) {
    const events = eventsOf(j);
    if (!events.some((e) => verifiedMerge(e) && e.payload['verified'] === true)) continue;
    const g = by[inFlightGroup(events)];
    g.merged += 1;
    const p = events.find((e) => e.type === 'job.overlap')?.payload;
    if (p === undefined) continue;
    g.recorded += 1;
    const files = p['files'];
    if (!Array.isArray(files)) g.unreadable += 1;
    else if (files.length > 0) g.shared += 1;
    if (p['integration'] === 'conflict') g.conflicts += 1;
    if (p['integration'] === 'material') g.material += 1;
    if (p['repeated'] === true) g.repeated += 1;
  }
  const group = (g: ReturnType<typeof tally>): OverlapGroup => ({
    ...g,
    shared: per100(g.shared, g.recorded),
  });
  return byInFlight((k) => group(by[k]));
}

const byInFlight = <T>(of: (g: InFlightGroup) => T) =>
  Object.fromEntries(OVERLAP_GROUPS.map((g) => [g, of(g)])) as Record<InFlightGroup, T>;

/** The largest `maxJobsInFlight` of the job's children (missing or not 2 to 4: 1); `manual` without one. */
function inFlightGroup(events: readonly Event[]): InFlightGroup {
  const settings = events
    .filter((e) => e.type === 'runner.session')
    .map((e) => e.payload['maxJobsInFlight'])
    .map((v) => (v === 2 || v === 3 || v === 4 ? v : 1));
  return settings.length === 0 ? 'manual' : (String(Math.max(...settings)) as InFlightGroup);
}

/** Distinct tickets among `causes` with a status `counts` admits. */
function tickets(causes: readonly TicketCause[], counts: readonly string[]): number {
  return new Set(causes.filter((c) => counts.includes(c.status)).map((c) => c.ticketId)).size;
}

function rates(causes: readonly TicketCause[], of: number): CorrectiveRates {
  return {
    confirmed: per100(tickets(causes, ['confirmed']), of),
    confirmedOrInferred: per100(tickets(causes, ['confirmed', 'inferred']), of),
  };
}

/** The Monday (`YYYY-MM-DD`) of the UTC week holding `iso`. */
function weekOf(iso: string): string {
  const d = new Date(iso);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back))
    .toISOString()
    .slice(0, 10);
}

/** Corrective tickets per 100 merged jobs of `ids`; see docs/metrics.md "Corrective tickets". */
function correctives(store: Store, ids: ReadonlySet<string>): Metrics['correctives'] {
  const merged = new Map(
    mergedJobs(store.db)
      .filter((m) => ids.has(m.job.id))
      .map((m) => [m.job.id, m]),
  );
  const causes = listCauses(store.db).filter((c) => merged.has(c.jobId));
  const types = new Map(allTickets(store.db).map((t) => [t.id, t.type]));
  /** Each group of merged jobs `key` names, with the causes on its jobs. */
  const grouped = (key: (m: { job: Job; mergedAt: string }) => string) => {
    const keys = new Map([...merged].map(([id, m]) => [id, key(m)]));
    const of = new Map<string, number>();
    for (const k of keys.values()) of.set(k, (of.get(k) ?? 0) + 1);
    return Object.fromEntries(
      [...of]
        .sort(([x], [y]) => x.localeCompare(y))
        .map(([k, n]) => [
          k,
          rates(
            causes.filter((c) => keys.get(c.jobId) === k),
            n,
          ),
        ]),
    );
  };
  const counted = causes.filter((c) => c.status === 'confirmed' || c.status === 'inferred');
  const category = (c: TicketCause) => c.category ?? 'uncategorized';
  return {
    mergedJobs: merged.size,
    ...rates(causes, merged.size),
    suspected: tickets(causes, ['suspected']),
    byCategory: Object.fromEntries(
      [...new Set(counted.map(category))].sort().map((k) => [
        k,
        rates(
          counted.filter((c) => category(c) === k),
          merged.size,
        ),
      ]),
    ),
    byType: grouped(({ job }) =>
      job.ticketId === null ? 'none' : (types.get(job.ticketId) ?? 'none'),
    ),
    byPeriod: grouped(({ mergedAt }) => weekOf(mergedAt)),
  };
}

/** The first run of a job that started after each of its `merged` integrations (`costs.reverification`). */
function rerunsAfter(
  merged: readonly Integration[],
  runs: readonly VerificationRun[],
): VerificationRun[] {
  return merged.flatMap((r) => {
    const from = r.completedAt ?? r.startedAt;
    return runs.find((x) => x.jobId === r.jobId && x.startedAt >= from) ?? [];
  });
}

/** The group of one recorded point of a job of `repo`; null when not recorded or a child is unknown. */
function companyAt(point: unknown, repo: string): Company | null {
  if (!Array.isArray(point) || point.some((r) => typeof r !== 'string')) return null;
  return point.includes(repo) ? 'same-repo' : point.length > 0 ? 'other-repo' : 'alone';
}

const most = (a: Company, b: Company): Company =>
  COMPANY_GROUPS.indexOf(a) >= COMPANY_GROUPS.indexOf(b) ? a : b;

/** The span rule: the point with the most company; null unless both points are covered. */
function companyOf(points: unknown, repo: string): { group: Company; changed: boolean } | null {
  const p = (points ?? {}) as { start?: unknown; end?: unknown };
  const [a, b] = [companyAt(p.start, repo), companyAt(p.end, repo)];
  return a === null || b === null ? null : { group: most(a, b), changed: a !== b };
}

/** Each company group's tally and, by number of live children, one per number. */
type Tallies<T> = Record<Company, { all: T; by: Map<number, T> }>;

function companyTallies<T>(tally: () => T): Tallies<T> {
  const split = () => ({ all: tally(), by: new Map<number, T>() });
  return { alone: split(), 'other-repo': split(), 'same-repo': split() };
}

/** Add to `group`'s tally and, beside other children, to its tally for `children`. */
function tallyOf<T>(t: Tallies<T>, group: Company, children: number, tally: () => T): T[] {
  const g = t[group];
  if (group === 'alone') return [g.all];
  const k = g.by.get(children) ?? tally();
  g.by.set(children, k);
  return [g.all, k];
}

/** The groups' values, `other-repo` and `same-repo` with theirs for `1` to `max(4, seen)` children. */
function companyGroups<T, V>(t: Tallies<T>, value: (g: T | undefined) => V): CompanyGroups<V> {
  const split = (g: { all: T; by: Map<number, T> }): ByChildren<V> => ({
    ...value(g.all),
    byChildren: Object.fromEntries(
      Array.from({ length: Math.max(4, ...g.by.keys()) }, (_, i) => [
        String(i + 1),
        value(g.by.get(i + 1)),
      ]),
    ),
  });
  return {
    alone: value(t.alone.all),
    'other-repo': split(t['other-repo']),
    'same-repo': split(t['same-repo']),
  };
}

/** Other live Claude children at one covered point. */
const others = (x: unknown): number => (Array.isArray(x) ? x.length : 0);

/** A verification point has its own child when more children were alive than other ones. */
const verifyLiveAt = (p: Partial<LoadPoint> | undefined): number => {
  const n = others(p?.otherChildRepos);
  return n + (typeof p?.claudeChildren === 'number' && p.claudeChildren > n ? 1 : 0);
};

/**
 * Verification runs by company (docs/metrics.md "Company"): each run's two points, from its
 * `verification.completed` (`completed`). A run without them is in `of`, never in a group.
 * Beside other children a run also counts at the larger number of live children of its points.
 */
function failureByCompany(
  cohort: readonly Job[],
  completed: readonly Event[],
  runs: readonly VerificationRun[],
  flagged: ReadonlySet<number>,
  firstFlagged: number,
): Metrics['failureByCompany'] {
  const repoOf = new Map(cohort.map((j) => [j.id, j.repo]));
  const loadOf = new Map<number, unknown>(
    completed.map((e) => [Number(e.payload['runId']), e.payload['load']]),
  );
  const tally = () => ({ runs: 0, failed: 0, changed: 0, flaky: 0, covered: 0 });
  const ran = companyTallies(tally);
  let covered = 0;
  for (const r of runs) {
    const repo = repoOf.get(r.jobId);
    if (repo === undefined) continue;
    const load = (loadOf.get(r.id) ?? {}) as {
      start?: Partial<LoadPoint>;
      end?: Partial<LoadPoint>;
    };
    const c = companyOf(
      { start: load.start?.otherChildRepos, end: load.end?.otherChildRepos },
      repo,
    );
    if (c === null) continue;
    covered += 1;
    const [a, b] = [verifyLiveAt(load.start), verifyLiveAt(load.end)];
    // The group's `changed` is a change of group; a number's, a change of number.
    const [group, number] = tallyOf(ran, c.group, Math.max(a, b), tally);
    for (const [g, changed] of [
      [group, c.changed],
      [number, a !== b],
    ] as const) {
      if (g === undefined) continue;
      g.runs += 1;
      if (failedRun(r)) g.failed += 1;
      if (changed) g.changed += 1;
      if (r.id >= firstFlagged) {
        g.covered += 1;
        if (flagged.has(r.id)) g.flaky += 1;
      }
    }
  }
  return {
    groups: companyGroups(ran, (g) =>
      g === undefined || g.runs === 0
        ? { runs: null, failed: null, changed: null, flaky: null }
        : {
            runs: g.runs,
            failed: g.failed,
            changed: g.changed,
            flaky: { n: g.covered === 0 ? null : g.flaky, covered: g.covered },
          },
    ),
    n: covered,
    of: runs.length,
  };
}

/**
 * Controller-run jobs by company (docs/metrics.md "Company"), each in the group of its child
 * with the most company and, beside other children, at the largest number of live children
 * among its children. A job with a child that lacks the payload is in `of`, never in a group.
 */
function deliveredByCompany(
  cohort: readonly Job[],
  eventsOf: (j: Job) => Event[],
): Metrics['deliveredByCompany'] {
  const tally = () => ({ jobs: 0, seconds: 0, tickets: new Set<number>() });
  const did = companyTallies(tally);
  let covered = 0;
  let of = 0;
  for (const j of cohort) {
    const children = eventsOf(j).filter((e) => e.type === 'runner.session');
    if (children.length === 0) continue;
    of += 1;
    const groups = children.flatMap(
      (e) => companyOf(e.payload['otherChildRepos'], j.repo)?.group ?? [],
    );
    if (groups.length < children.length) continue;
    covered += 1;
    const live = children.map((e) => {
      const p = e.payload['otherChildRepos'] as { start: unknown; end: unknown };
      return Math.max(others(p.start), others(p.end)) + 1;
    });
    for (const g of tallyOf(did, groups.reduce(most), Math.max(...live), tally)) {
      g.jobs += 1;
      for (const e of children) {
        if (typeof e.payload['seconds'] === 'number') g.seconds += e.payload['seconds'];
      }
      if (j.status !== 'completed') continue;
      for (const e of eventsOf(j)) {
        if (deliveredTicketMerge(e)) g.tickets.add(Number(e.payload['ticketId']));
      }
    }
  }
  return {
    groups: companyGroups(did, (g) => {
      if (g === undefined || g.jobs === 0)
        return { jobs: null, delivered: null, childHours: null, perChildHour: null };
      const childHours = g.seconds / 3600;
      return {
        jobs: g.jobs,
        delivered: g.tickets.size,
        childHours,
        perChildHour: childHours === 0 ? null : g.tickets.size / childHours,
      };
    }),
    n: covered,
    of,
  };
}

/**
 * Shared-base cost per delivered job (docs/metrics.md "Shared-base cost"): deliveries merged
 * since `job.overlap` was first recorded, grouped by its presence; an older one is in `of` only.
 */
function sharedBaseCost(
  db: Store['db'],
  cohort: readonly Job[],
  eventsOf: (j: Job) => Event[],
  runs: readonly VerificationRun[],
  integrations: readonly Integration[],
): Metrics['sharedBaseCost'] {
  const overlapFrom = Math.min(...eventsOfType(db, 'job.overlap').map(at)); // Infinity when none
  const integrationsOf = Map.groupBy(integrations, (r) => r.jobId);
  const causesOf = Map.groupBy(listCauses(db), (c) => c.jobId);
  const tally = () => ({
    jobs: 0,
    expectedReopens: 0,
    reverifications: 0,
    reverificationMs: [] as (number | null)[],
    mergedIntegrations: 0,
    conflicts: 0,
    materialMerges: 0,
    repeatedStages: 0,
    correctives: 0,
  });
  const pair = () => ({ mergedUnder: tally(), notMergedUnder: tally() });
  const cost = pair();
  const inFlight = byInFlight(pair);
  let deliveries = 0;
  for (const j of cohort) {
    if (j.status !== 'completed') continue;
    const events = eventsOf(j);
    const merge = events.find((e) => verifiedMerge(e) && e.payload['verified'] === true);
    if (merge === undefined) continue;
    deliveries += 1;
    if (at(merge) < overlapFrom) continue;
    const k = events.some((e) => e.type === 'job.overlap') ? 'mergedUnder' : 'notMergedUnder';
    const own = integrationsOf.get(j.id) ?? [];
    const merged = own.filter((r) => r.status === 'merged');
    const reruns = rerunsAfter(merged, runs);
    for (const g of [cost[k], inFlight[inFlightGroup(events)][k]]) {
      g.jobs += 1;
      g.expectedReopens += events.filter(
        (e) => e.type === 'job.reopened' && e.payload['kind'] === 'expected',
      ).length;
      g.reverifications += reruns.length;
      g.reverificationMs.push(...reruns.map((r) => span(r.startedAt, r.completedAt)));
      g.mergedIntegrations += merged.length;
      g.conflicts += own.filter((r) => r.status === 'conflict').length;
      g.materialMerges += merged.filter((r) => (r.material ?? []).length > 0).length;
      g.repeatedStages += repeatFlags(visits(events)).filter(Boolean).length;
      g.correctives += tickets(causesOf.get(j.id) ?? [], ['confirmed', 'inferred']);
    }
  }
  const baseCost = (g: ReturnType<typeof tally>): BaseCost => {
    if (g.jobs === 0) return NO_BASE_COST;
    const timed = g.reverificationMs.filter((x) => x !== null);
    return {
      jobs: g.jobs,
      expectedReopens: g.expectedReopens / g.jobs,
      reverifications: g.reverifications / g.jobs,
      reverificationMs: timed.length === 0 ? null : sum(timed) / g.jobs,
      reverificationTimed: { n: timed.length, of: g.mergedIntegrations },
      conflicts: g.conflicts / g.jobs,
      materialMerges: g.materialMerges / g.jobs,
      repeatedStages: g.repeatedStages / g.jobs,
      correctives: g.correctives / g.jobs,
    };
  };

  return {
    mergedUnder: baseCost(cost.mergedUnder),
    notMergedUnder: baseCost(cost.notMergedUnder),
    byMaxInFlight: byInFlight((g) => ({
      mergedUnder: baseCost(inFlight[g].mergedUnder),
      notMergedUnder: baseCost(inFlight[g].notMergedUnder),
    })),
    n: cost.mergedUnder.jobs + cost.notMergedUnder.jobs,
    of: deliveries,
    coverageFrom: Number.isFinite(overlapFrom) ? new Date(overlapFrom).toISOString() : null,
  };
}

const EVIDENCE_JOBS = 5;
const perClass = () =>
  Object.fromEntries(INTERVENTION_CLASSES.map((c) => [c, 0])) as Record<InterventionClass, number>;

/**
 * The incidents of controller-run jobs `runs`, each with its finish time (NaN when unrecorded)
 * and its full event list; see docs/metrics.md "Attribution readings".
 */
function attribution(
  store: Store,
  runs: readonly { job: Job; attended: boolean; finish: number; events: readonly Event[] }[],
  inRepo: ReadonlyMap<string, Job>,
): { attribution: Attribution; excluded: number } {
  let excluded = 0;
  const byClass = perClass();
  const trend: Record<string, Record<InterventionClass, number>> = {};
  const unattendedTrend: Record<string, WeekUnattended> = {};
  const placed: { job: Job; ivs: Intervention[] }[] = [];
  const byCause = new Map<
    Cause,
    {
      ivs: number;
      repos: Set<string>;
      stages: Set<string>;
      resolution: ResolutionTally;
      jobs: Map<string, number>;
    }
  >();
  for (const { job, attended, finish, events } of runs) {
    const ivs = attributeInterventions(job, events, RUNNER_SESSION);
    placed.push({ job, ivs });
    const out = attended && ivs.length > 0 && ivs.every((iv) => iv.class === 'inherently-human');
    if (out) excluded += 1;
    const week = Number.isNaN(finish) ? null : weekOf(new Date(finish).toISOString());
    const w =
      week === null
        ? null
        : (unattendedTrend[week] ??= {
            byClass: Object.fromEntries(
              INTERVENTION_CLASSES.map((k) => [k, { raw: 0, adjusted: 0 }]),
            ) as WeekUnattended['byClass'],
            unattended: { n: 0, of: 0 },
            adjusted: { n: 0, of: 0, excluded: 0 },
          });
    if (w !== null) {
      w.unattended.of += 1;
      if (!attended) w.unattended.n += 1;
      if (out) w.adjusted.excluded += 1;
      w.adjusted.n = w.unattended.n;
      w.adjusted.of = w.unattended.of - w.adjusted.excluded;
    }
    for (const iv of ivs) {
      byClass[iv.class] += 1;
      if (week !== null) (trend[week] ??= perClass())[iv.class] += 1;
      if (w !== null) {
        w.byClass[iv.class].raw += 1;
        if (!out) w.byClass[iv.class].adjusted += 1;
      }
      let c = byCause.get(iv.cause);
      if (c === undefined) {
        c = {
          ivs: 0,
          repos: new Set(),
          stages: new Set(),
          resolution: { choices: {}, unchanged: 0, unresolved: 0 },
          jobs: new Map(),
        };
        byCause.set(iv.cause, c);
      }
      c.ivs += 1;
      c.repos.add(iv.repo);
      if (iv.stage !== null) c.stages.add(iv.stage);
      c.jobs.set(job.id, finish);
      tallyResolution(c.resolution, iv, events);
    }
  }
  const causes = listCauses(store.db).filter((c) => c.status !== 'rejected');
  const origins = allTickets(store.db).flatMap((t) =>
    t.originJob === null ? [] : [{ ticketId: t.id, jobId: t.originJob }],
  );
  const recent = (x: number) => (Number.isNaN(x) ? -Infinity : x);
  const of = runs.length;
  return {
    excluded,
    attribution: {
      byClass: Object.fromEntries(
        INTERVENTION_CLASSES.map((k) => [
          k,
          { incidents: byClass[k], perJob: of === 0 ? null : byClass[k] / of },
        ]),
      ) as Attribution['byClass'],
      byCause: [...byCause]
        .map(([cause, c]) => ({
          cause,
          class: classOf(cause),
          incidents: c.ivs,
          repos: [...c.repos].sort(),
          stages: [...c.stages].sort(),
          resolution: c.resolution,
          correctiveTickets: [
            ...new Set(
              [...causes, ...origins].filter((x) => c.jobs.has(x.jobId)).map((x) => x.ticketId),
            ),
          ].sort((a, b) => a - b),
          jobs: [...c.jobs]
            .sort(([a, x], [b, y]) => recent(y) - recent(x) || a.localeCompare(b))
            .slice(0, EVIDENCE_JOBS)
            .map(([id]) => id),
        }))
        .sort((a, b) => b.incidents - a.incidents || (a.cause < b.cause ? -1 : 1)),
      trend: Object.fromEntries(Object.entries(trend).sort(([a], [b]) => a.localeCompare(b))),
      outcomes: outcomes(store, inRepo, placed),
      unattendedTrend: Object.fromEntries(
        Object.entries(unattendedTrend).sort(([a], [b]) => a.localeCompare(b)),
      ),
    },
  };
}

/**
 * Each (cause, linked ticket) of the `--repo` jobs `inRepo`, whatever their finish, with the
 * cause's incidents among the cohort's controller-run jobs `placed` before and after the ticket's
 * first merge; see docs/metrics.md "Corrective outcome".
 */
function outcomes(
  store: Store,
  inRepo: ReadonlyMap<string, Job>,
  placed: readonly { job: Job; ivs: readonly Intervention[] }[],
): CauseOutcome[] {
  const links = new Map<string, { cause: Cause; ticket: number }>();
  const link = (cause: Cause, ticket: number) =>
    links.set(`${cause} ${String(ticket)}`, { cause, ticket });
  for (const e of eventsOfType(store.db, CORRECTIVE_EVENT)) {
    const { cause, ticket } = e.payload;
    if (inRepo.has(e.jobId) && typeof ticket === 'number' && CAUSES.includes(cause as Cause)) {
      link(cause as Cause, ticket);
    }
  }
  const rows = listCauses(store.db).filter((c) => c.status !== 'rejected' && inRepo.has(c.jobId));
  const named = eventsByJob(store.db, [...new Set(rows.map((r) => r.jobId))]);
  for (const r of rows) {
    const job = inRepo.get(r.jobId);
    const events = named.get(r.jobId) ?? [];
    if (job === undefined || !events.some((e) => e.type === 'runner.session')) continue;
    for (const iv of attributeInterventions(job, events, RUNNER_SESSION))
      link(iv.cause, r.ticketId);
  }
  if (links.size === 0) return [];

  const fixed = new Map<number, string>();
  for (const { job, mergedAt } of mergedJobs(store.db)) {
    if (job.ticketId === null) continue;
    const was = fixed.get(job.ticketId);
    if (was === undefined || Date.parse(mergedAt) < Date.parse(was))
      fixed.set(job.ticketId, mergedAt);
  }
  return [...links.values()]
    .sort((a, b) => (a.cause < b.cause ? -1 : a.cause > b.cause ? 1 : a.ticket - b.ticket))
    .map(({ cause, ticket }) => {
      const fixedAt = fixed.get(ticket) ?? null;
      const fix = fixedAt === null ? Infinity : Date.parse(fixedAt);
      const isAfter = (job: Job) => Date.parse(job.createdAt) >= fix;
      const jobs = { before: 0, after: 0 };
      const incidents: PlacedIncident[] = [];
      for (const { job, ivs } of placed) {
        const after = isAfter(job);
        jobs[after ? 'after' : 'before'] += 1;
        for (const iv of ivs)
          incidents.push({ cause: iv.cause, repo: iv.repo, stage: iv.stage, after });
      }
      const of = (after: boolean) =>
        incidents.filter((i) => i.cause === cause && i.after === after).length;
      const before = outcomeSide(jobs.before, of(false));
      const after = outcomeSide(jobs.after, of(true));
      const verdict = outcomeVerdict(before, after);
      return {
        cause,
        class: classOf(cause),
        ticket,
        fixedAt,
        before,
        after,
        verdict,
        alongside: verdict === 'stopped' ? alongside(cause, incidents, jobs) : [],
      };
    });
}

/**
 * Effort against actual: one sample per merged ticket job among `completed`, its `startedAt` to
 * `completedAt` against its ticket's current effort.
 */
function efforts(
  store: Store,
  completed: readonly Job[],
  eventsOf: (j: Job) => readonly Event[],
): EffortRow[] {
  const effortOf = new Map(allTickets(store.db).map((t) => [t.id, t.effort]));
  const by = new Map<number, (number | null)[]>();
  for (const j of completed) {
    const effort = j.ticketId === null ? undefined : effortOf.get(j.ticketId);
    if (effort === undefined || !eventsOf(j).some(deliveredTicketMerge)) continue;
    const ms = j.startedAt === null ? null : span(j.startedAt, j.completedAt);
    by.set(effort, [...(by.get(effort) ?? []), ms]);
  }
  return [...by]
    .sort(([a], [b]) => a - b)
    .map(([effort, samples]) => {
      const xs = samples.filter((x) => x !== null);
      const estimateMs = effort * 24 * 3_600_000;
      return {
        effort,
        estimateHours: effort * 24,
        m: samples.length,
        n: xs.length,
        medianMs: median(xs),
        p70Ms: p70(xs),
        within: xs.filter((x) => x <= estimateMs).length,
      };
    });
}

/**
 * Both queue blocks over the runs `sessions` counts: the slots `inScope` admits, the runs
 * `filter` keeps, in `[lo, hi)`. `repos` narrows the tickets (null for every repository).
 */
function queueBlocks(
  store: Store,
  all: readonly Job[],
  eventsOf: (j: Job) => Event[],
  ticketEvents: readonly TicketEvent[],
  inScope: (key: string | undefined) => boolean,
  repos: ReadonlySet<string> | null,
  filter: MetricsFilter,
  lo: number,
  hi: number,
  slotsFor: typeof repoSlots,
): Pick<Metrics, 'liveness' | 'recovery'> {
  const keep = runFilter(filter);
  const slots = runnerSlots(store.paths)
    .filter(({ key }) => inScope(key))
    .map(({ key }) =>
      slotRuns(
        key ?? null,
        readSessionLog(store.paths, key),
        readSessionEvidence(store.paths, key),
        keep,
      ),
    );
  const tickets = allTickets(store.db);
  const jobs: JobFacts[] = all.map((j) => {
    const events = eventsOf(j);
    const finished = finishedAt(j, events);
    const createdAt = Date.parse(j.createdAt);
    return {
      id: j.id,
      ticketId: j.ticketId,
      createdAt,
      // A finished job with no recorded finish time was never seen unfinished.
      finishedAt: Number.isNaN(finished) ? createdAt : finished,
      cancelled: j.status === 'cancelled',
      merged: events.some(verifiedMerge),
      visits: visits(events),
    };
  });
  // A span still open is measured to the cut-off: `--until`, else the time of this read.
  const cutoff = Math.min(hi, Date.now());
  const ready = readySpans(tickets, ticketEvents, jobs, cutoff);
  // Which slot a repository's tickets belong to, as `--repo` resolves it; asked once each.
  const slotOf = new Map<string, ReturnType<typeof repoSlots>>();
  const inSlot = (repo: string, slot: string | null): boolean => {
    if (slot === null) return true;
    let s = slotOf.get(repo);
    if (s === undefined) slotOf.set(repo, (s = slotsFor([...tickets, ...all], [repo])));
    return s.inScope(slot);
  };
  const rows = liveness({
    slots,
    tickets: repos === null ? tickets : tickets.filter((t) => repos.has(t.repo)),
    ready,
    inSlot,
    lo,
    hi,
    cutoff,
  });
  const firstTake = Math.min(...slots.flatMap((s) => s.firstTakeAt ?? []));
  const block: QueueBlock = {
    filtersIgnored: (['type', 'mode'] as const).filter((k) => filter[k] !== undefined),
    coverageFrom: Number.isFinite(firstTake) ? new Date(firstTake).toISOString() : null,
  };
  const covered = rows.waits.filter((w) => w.eligibleMs !== null);
  const byCode: Record<string, number> = {};
  for (const r of rows.ends.rows) bump(byCode, r.code ?? 'unrecorded');
  const untakenMs = rows.untaken.map((u) => u.ms);
  const interrupted = interruptions(slots, jobs, lo, hi);
  return {
    liveness: {
      ...block,
      limits: LIVENESS_LIMITS,
      idle: {
        ms: rows.waits.length === 0 ? null : sum(rows.waits.map((w) => w.ms)),
        eligibleMs: covered.length === 0 ? null : sum(covered.map((w) => w.eligibleMs ?? 0)),
        n: covered.length,
        of: rows.waits.length,
        waits: rows.waits,
      },
      ends: { byCode, ...rows.ends },
      untaken: {
        thresholdMs: UNTAKEN_MS,
        count: untakenMs.length,
        medianMs: median(untakenMs),
        p90Ms: p90(untakenMs),
        rows: rows.untaken,
      },
    },
    recovery: { ...block, ...recoveryTotals(interrupted), rows: interrupted },
  };
}

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * `[since, until)` as ISO instants, for `orch metrics` and `GET /api/metrics` alike. Each is an
 * ISO date or datetime; `prefix` names them in the error (`--` for the CLI's flags).
 */
export function parseWindow(
  since: string | undefined,
  until: string | undefined,
  prefix = '',
): { since: string | undefined; until: string | undefined } {
  const instant = (value: string | undefined, name: string) => {
    if (value === undefined) return undefined;
    if (!ISO.test(value) || Number.isNaN(Date.parse(value))) {
      throw new UsageError(`${prefix}${name} must be an ISO date or datetime, such as 2026-11-28`);
    }
    return new Date(value).toISOString();
  };
  const window = { since: instant(since, 'since'), until: instant(until, 'until') };
  if (window.since !== undefined && window.until !== undefined && window.since >= window.until) {
    throw new UsageError(`${prefix}since must be before ${prefix}until`);
  }
  return window;
}

/**
 * The metrics for the jobs matching `filter`. `since` and `until` must already be ISO instants
 * (`parseWindow` validates them).
 * ponytail: reads every matching job's events in one pass (about 20,000 rows today); narrow the
 * query to the cohort when that is slow.
 */
export function metrics(
  store: Store,
  filter: MetricsFilter = {},
  // Only the dashboard passes a cached one (decision 2026-12-13-dashboard-read-caches).
  slotsFor: typeof repoSlots = repoSlots,
): Metrics {
  const { db } = store;
  const since = filter.since === undefined ? null : Date.parse(filter.since);
  const until = filter.until === undefined ? null : Date.parse(filter.until);

  const all = listJobs(db);
  let jobs = all;
  // Without --repo every slot counts.
  let slots: ReturnType<typeof repoSlots> = { inScope: () => true, unresolved: [] };
  let repos: Set<string> | null = null;
  if (filter.repo !== undefined) {
    jobs = jobs.filter(repoFilter(jobs, filter.repo));
    repos = new Set(jobs.map((j) => j.repo));
    slots = slotsFor([...allTickets(db), ...all], [...repos].sort());
  }
  const inRepo = new Map(jobs.map((j) => [j.id, j]));
  if (filter.mode !== undefined) jobs = jobs.filter((j) => j.mode === filter.mode);
  if (filter.type !== undefined) {
    const types = new Map(allTickets(db).map((t) => [t.id, t.type]));
    jobs = jobs.filter((j) => j.ticketId !== null && types.get(j.ticketId) === filter.type);
  }
  // Every job's: an interruption's affected jobs are not narrowed by the cohort's filters.
  const events = eventsByJob(
    db,
    all.map((j) => j.id),
    JOB_EVENTS,
  );
  const eventsOf = (j: Job) => events.get(j.id) ?? [];
  const build = filter.build;
  if (build !== undefined) {
    jobs = jobs.filter((j) =>
      eventsOf(j).some(
        (e) =>
          e.type === 'runner.session' &&
          typeof e.payload['buildCommit'] === 'string' &&
          e.payload['buildCommit'].startsWith(build),
      ),
    );
  }
  const max = filter.maxInFlight;
  if (max !== undefined) {
    jobs = jobs.filter((j) =>
      eventsOf(j).some(
        (e) => e.type === 'runner.session' && (e.payload['maxJobsInFlight'] ?? 1) === max,
      ),
    );
  }
  // A finished job with no recorded finish time (NaN) belongs to the whole history only.
  const cohort = jobs.filter((j) => {
    const t = finishedAt(j, eventsOf(j));
    if (t === null) return false;
    if (since === null && until === null) return true;
    return (since === null || t >= since) && (until === null || t < until);
  });
  const ids = new Set(cohort.map((j) => j.id));
  const completed = cohort.filter((j) => j.status === 'completed');

  const causes: Record<string, number> = {};
  const controlled = cohort.filter((j) => eventsOf(j).some((e) => e.type === 'runner.session'));
  const controllerRun = controlled.length;
  // Attribution reads each job's full event list, so `headChanged` sees every recorded `head`.
  const full = eventsByJob(
    db,
    controlled.map((j) => j.id),
  );
  let unattended = 0;
  const attributed = attribution(
    store,
    controlled.map((job) => {
      const why = interventions(eventsOf(job));
      if (why.size === 0) unattended += 1;
      for (const c of why) bump(causes, c);
      return {
        job,
        attended: why.size > 0,
        finish: finishedAt(job, eventsOf(job)) ?? NaN,
        events: full.get(job.id) ?? [],
      };
    }),
    inRepo,
  );
  const { excluded } = attributed;
  const adjustedOf = controllerRun - excluded;

  const perVisit = new Map<Stage, (number | null)[]>();
  const perJob = new Map<Stage, (number | null)[]>();
  const counts = new Map<Stage, { visits: number; repeats: number }>();
  const byRule: Record<string, number> = {};
  const repeatMs: (number | null)[] = [];
  const byCause = new Map<string, (number | null)[]>([[UNKNOWN_CAUSE, []]]);
  const discardedMs: (number | null)[] = [];
  let discardedJobs = 0;
  const integrations = allIntegrations(db).filter((r) => ids.has(r.jobId));
  const integrationsOf = Map.groupBy(integrations, (r) => r.jobId);
  const flagged = new Set(eventsOfType(db, FLAKY_EVENT).map((e) => Number(e.payload['runId'])));
  for (const j of cohort) {
    for (const e of eventsOf(j))
      if (e.type === FLAKY_EVENT) bump(byRule, String(e.payload['rule']));
    const vs = visits(eventsOf(j));
    const repeat = repeatFlags(vs);
    const causes = repeatCauses(eventsOf(j), integrationsOf.get(j.id) ?? [], flagged);
    const discarded = j.status === 'cancelled' || j.supersededBy !== null;
    if (discarded) discardedJobs += 1;
    const total = new Map<Stage, number | null>();
    vs.forEach((v, i) => {
      const cause = causes[i];
      if (repeat[i]) {
        repeatMs.push(v.durationMs);
        if (cause !== undefined) byCause.set(cause, [...(byCause.get(cause) ?? []), v.durationMs]);
      }
      if (discarded) discardedMs.push(v.durationMs);
      perVisit.set(v.stage, [...(perVisit.get(v.stage) ?? []), v.durationMs]);
      const c = counts.get(v.stage) ?? { visits: 0, repeats: 0 };
      counts.set(v.stage, { visits: c.visits + 1, repeats: c.repeats + (repeat[i] ? 1 : 0) });
      const sum = total.get(v.stage) ?? null;
      total.set(v.stage, v.durationMs === null ? sum : (sum ?? 0) + v.durationMs);
    });
    for (const [stage, ms] of total) perJob.set(stage, [...(perJob.get(stage) ?? []), ms]);
  }

  const byStatus: Record<string, number> = {};
  for (const r of integrations) bump(byStatus, r.status);

  const runs = allRuns(db).filter((r) => ids.has(r.jobId));
  const firstFlagged = Math.min(...flagged); // Infinity when nothing was ever flagged
  const cohortEvents = cohort.flatMap(eventsOf);
  const ofType = (type: string) => cohortEvents.filter((e) => e.type === type);

  // Re-verification: the first run of a job that started after each of its merged integrations.
  const mergedIntegrations = integrations.filter((r) => r.status === 'merged');
  const reruns = rerunsAfter(mergedIntegrations, runs);
  const underLoad = ofType('verification.started').filter(isRerun);
  const passedRuns = new Set(runs.filter((r) => r.status === 'passed').map((r) => r.id));

  // Interventions by recorded source.
  const sourced = cohortEvents.filter((e) => SOURCED.has(e.type));
  const bySource: Record<string, number> = {};
  const byChoice: Record<string, number> = {};
  for (const e of sourced) {
    const source = e.payload['source'];
    bump(bySource, typeof source === 'string' ? source : 'unrecorded');
    const kind = (e.payload['choice'] as { kind?: unknown } | null | undefined)?.kind;
    if (typeof kind === 'string') bump(byChoice, kind);
  }
  const perFinishedJob = (k: number) => (cohort.length === 0 ? null : k / cohort.length);
  const recordedSource = sourced.filter((e) => typeof e.payload['source'] === 'string').length;

  // Build split: closed build visits, with the verification runs started inside each.
  const runById = new Map(runs.map((r) => [r.id, r]));
  const split = { executionMs: 0, waitMs: 0, agentMs: 0, n: 0, of: 0 };
  for (const j of cohort) {
    const started = eventsOf(j).filter((e) => e.type === 'verification.started');
    for (const v of visits(eventsOf(j))) {
      if (v.stage !== 'build' || v.endedAt === null || v.durationMs === null) continue;
      split.of += 1;
      const [from, to] = [Date.parse(v.startedAt), Date.parse(v.endedAt)];
      const inside = started.filter((e) => at(e) >= from && at(e) <= to);
      const exec = inside.map((e) => {
        const r = runById.get(Number(e.payload['runId']));
        return r === undefined ? null : span(r.startedAt, r.completedAt);
      });
      const wait = inside.map((e) => waited(e));
      if (exec.includes(null) || wait.includes(null)) continue;
      const [x, w] = [sum(exec as number[]), sum(wait as number[])];
      split.n += 1;
      split.executionMs += x;
      split.waitMs += w;
      split.agentMs += v.durationMs - x - w;
    }
  }
  const splitValue = (ms: number) => (split.n === 0 ? null : ms);

  // Failure by load: each run's `load.start.busy` from its `verification.completed` event.
  const busyOf = new Map<number, number>();
  for (const e of ofType('verification.completed')) {
    const busy = (e.payload['load'] as { start?: { busy?: unknown } } | null | undefined)?.start
      ?.busy;
    if (typeof busy === 'number') busyOf.set(Number(e.payload['runId']), busy);
  }
  const buckets = Object.fromEntries(
    LOAD_BUCKETS.map((b) => [b, { runs: 0, failed: 0, rate: null as number | null }]),
  ) as Metrics['failureByLoad']['buckets'];
  let loaded = 0;
  for (const r of runs) {
    const busy = busyOf.get(r.id);
    if (busy === undefined) continue;
    loaded += 1;
    const b = buckets[busy < 0.5 ? '<0.5' : busy < 0.8 ? '0.5-0.8' : '>=0.8'];
    b.runs += 1;
    if (failedRun(r)) b.failed += 1;
    b.rate = b.failed / b.runs;
  }

  // Children: every `runner.session` event, matched to runs by session id whatever its repository;
  // the set (coverage, child wait) is the window's events on `--repo` jobs, by build and setting.
  const children = new Map<string, Event[]>();
  const childSet: Event[] = [];
  for (const e of eventsOfType(db, 'runner.session')) {
    const id = e.payload['controllerSession'];
    if (typeof id === 'string') {
      const l = children.get(id) ?? [];
      l.push(e);
      children.set(id, l);
    }
    const commit = e.payload['buildCommit'];
    if (
      inRepo.has(e.jobId) &&
      (since === null || at(e) >= since) &&
      (until === null || at(e) < until) &&
      (build === undefined || (typeof commit === 'string' && commit.startsWith(build))) &&
      (max === undefined || (e.payload['maxJobsInFlight'] ?? 1) === max)
    ) {
      childSet.push(e);
    }
  }
  const filtersIgnored = (['type', 'mode'] as const).filter((k) => filter[k] !== undefined);
  const sessions: Sessions =
    slots.unresolved.length > 0
      ? {
          filtersIgnored,
          unresolved: slots.unresolved,
          coverageFrom: null,
          count: null,
          runs: null,
          activeMs: null,
          ends: null,
          rows: null,
          child: null,
        }
      : {
          filtersIgnored,
          unresolved: [],
          ...sessionsOf(
            store.paths,
            slots.inScope,
            filter,
            since ?? -Infinity,
            until ?? Infinity,
            children,
            childSet,
          ),
        };

  const ticketEvents = ticketEventsOfTypes(db, READINESS_EVENTS);
  const queue =
    slots.unresolved.length > 0
      ? { liveness: null, recovery: null }
      : queueBlocks(
          store,
          all,
          eventsOf,
          ticketEvents,
          slots.inScope,
          repos,
          filter,
          since ?? -Infinity,
          until ?? Infinity,
          slotsFor,
        );

  // Delivered tickets: each one's first verified ticket merge among completed cohort jobs.
  const mergedAt = new Map<number, number>();
  for (const e of completed.flatMap(eventsOf)) {
    if (!deliveredTicketMerge(e)) continue;
    const t = Number(e.payload['ticketId']);
    mergedAt.set(t, Math.min(mergedAt.get(t) ?? Infinity, at(e)));
  }
  const from = sessions.coverageFrom === null ? null : Date.parse(sessions.coverageFrom);
  const deliveredCovered =
    sessions.unresolved.length > 0
      ? null
      : [...mergedAt.values()].filter((t) => from !== null && t >= from).length;
  const activeHours = sessions.activeMs === null ? null : sessions.activeMs / 3_600_000;

  const byStage: Record<string, number> = {};
  for (const j of jobs) {
    const t = finishedAt(j, eventsOf(j));
    if (until === null) {
      if (t === null) bump(byStage, j.stage);
    } else if (Date.parse(j.createdAt) < until && (t === null || t >= until)) {
      bump(byStage, stageAt(eventsOf(j), until));
    }
  }

  return {
    filters: {
      repo: filter.repo ?? null,
      since: filter.since ?? null,
      until: filter.until ?? null,
      type: filter.type ?? null,
      mode: filter.mode ?? null,
      build: filter.build ?? null,
      maxInFlight: filter.maxInFlight ?? null,
    },
    jobs: {
      finished: cohort.length,
      completed: completed.length,
      cancelled: cohort.length - completed.length,
      controllerRun,
    },
    unattended: {
      n: unattended,
      of: controllerRun,
      rate: controllerRun === 0 ? null : unattended / controllerRun,
      interventions: causes,
      adjusted: {
        n: unattended,
        of: adjustedOf,
        rate: adjustedOf === 0 ? null : unattended / adjustedOf,
        excluded,
      },
    },
    attribution: attributed.attribution,
    timeToMerge: dist(
      completed.map((j) => span(j.createdAt, eventsOf(j).find(verifiedMerge)?.createdAt ?? null)),
    ),
    stages: WORK_STAGES.map((stage) => ({
      stage,
      visits: counts.get(stage)?.visits ?? 0,
      repeats: counts.get(stage)?.repeats ?? 0,
      totalMs: cost(0, perVisit.get(stage) ?? []).ms,
      perVisit: dist(perVisit.get(stage) ?? []),
      perJob: dist(perJob.get(stage) ?? []),
    })),
    // Closed samples measured out of every `ci` visit (an open visit is not measured).
    ciWait: {
      ...dist(cohort.flatMap((j) => ciWaitSamples(eventsOf(j)).map((s) => s.durationMs))),
      of: counts.get('ci')?.visits ?? 0,
    },
    integration: {
      time: dist(integrations.map((r) => span(r.startedAt, r.completedAt))),
      byStatus,
    },
    verification: {
      runs: runs.length,
      duration: dist(runs.map((r) => span(r.startedAt, r.completedAt))),
      failed: runs.filter(failedRun).length,
      flaky: {
        byRule,
        covered: runs.filter((r) => r.id >= firstFlagged).length,
        of: runs.length,
      },
      reused: { count: null, covered: 0 },
      rerunUnderLoad: {
        runs: underLoad.length,
        passed: underLoad.filter((e) => passedRuns.has(Number(e.payload['runId']))).length,
      },
    },
    dependencyWait: dependencyWaits(cohort, events, ticketEvents),
    unfinished: {
      total: Object.values(byStage).reduce((a, b) => a + b, 0),
      byStage,
    },
    sessions,
    ...queue,
    childWait: dist(
      childSet.map((e) =>
        typeof e.payload['childWaitMs'] === 'number' ? e.payload['childWaitMs'] : null,
      ),
    ),
    delivered: {
      tickets: mergedAt.size,
      covered: deliveredCovered,
      activeHours,
      perActiveHour:
        deliveredCovered === null || activeHours === null || activeHours === 0
          ? null
          : deliveredCovered / activeHours,
    },
    skippedRuns: ofType('verification.skipped').length,
    costs: {
      integration: cost(
        integrations.length,
        integrations.map((r) => span(r.startedAt, r.completedAt)),
      ),
      reverification: cost(
        reruns.length,
        reruns.map((r) => span(r.startedAt, r.completedAt)),
        mergedIntegrations.length,
      ),
      repeats: cost(repeatMs.length, repeatMs),
      repeatsByCause: Object.fromEntries(
        [...byCause].map(([k, samples]) => [k, cost(samples.length, samples)]),
      ),
      discarded: cost(discardedJobs, discardedMs),
      failedRuns: {
        failed: runs.filter(failedRun).length,
        flaky: sum(Object.values(byRule)),
        of: runs.length,
      },
      interventions: { count: sourced.length, covered: recordedSource },
    },
    interventions: {
      events: sourced.length,
      covered: recordedSource,
      finishedJobs: cohort.length,
      perFinishedJob: perFinishedJob(sourced.length),
      bySource: Object.fromEntries(
        Object.entries(bySource).map(([k, v]) => [
          k,
          { events: v, perFinishedJob: perFinishedJob(v) },
        ]),
      ),
      byChoice,
    },
    buildSplit: {
      executionMs: splitValue(split.executionMs),
      waitMs: splitValue(split.waitMs),
      agentMs: splitValue(split.agentMs),
      n: split.n,
      of: split.of,
    },
    verificationWait: dist(
      ofType('verification.started')
        .filter((e) => !isRerun(e))
        .map(waited),
    ),
    failureByLoad: { buckets, n: loaded, of: runs.length },
    overlap: overlaps(completed, eventsOf),
    failureByCompany: failureByCompany(
      cohort,
      ofType('verification.completed'),
      runs,
      flagged,
      firstFlagged,
    ),
    deliveredByCompany: deliveredByCompany(cohort, eventsOf),
    sharedBaseCost: sharedBaseCost(db, cohort, eventsOf, runs, integrations),
    correctives: correctives(store, ids),
    effort: efforts(store, completed, eventsOf),
  };
}
