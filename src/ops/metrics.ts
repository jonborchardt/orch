/**
 * `orch metrics`: factory-level measurements computed from what orch already records (job rows,
 * job and ticket events, verification runs, base integrations). Read-only: nothing is written,
 * instrumented, or estimated. Every definition and denominator is in docs/metrics.md; a sample
 * whose input was not recorded is left out of the value and shown by `n of of`.
 */
import { FLAKY_EVENT } from '../core/flake.ts';
import type { TicketType } from '../core/tickets.ts';
import { type JobMode, type Stage, STAGES, TERMINAL_STATUSES } from '../core/workflow.ts';
import type { Store } from '../storage/client.ts';
import { eventsByJob, eventsOfType } from '../storage/events.ts';
import { listJobs } from '../storage/jobs.ts';
import type { Event, Job, TicketEvent } from '../storage/schema.ts';
import { allTickets, ticketEventsOfTypes } from '../storage/tickets.ts';
import { allIntegrations, allRuns } from '../storage/verification.ts';
import { RUNNER_SESSION } from './run.ts';
import { median, p90, span, terminalAt } from './stats.ts';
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
}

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
  perVisit: Dist;
  perJob: Dist;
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
  };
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
  };
  dependencyWait: { ticket: Dist; job: Dist };
  /** A point-in-time count: `since` does not apply. Derived from events when `filters.until` is set. */
  unfinished: { total: number; byStage: Record<string, number> };
}

const JOB_EVENTS = [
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
  FLAKY_EVENT,
];
const TICKET_EVENTS = [
  'ticket.created',
  'ticket.dependency-added',
  'ticket.dependency-removed',
  'ticket.started',
  'ticket.completed',
];
/** The stages a job works in; `needs-human` and `completed` are never visited. */
const WORK_STAGES = STAGES.filter((s) => s !== 'needs-human' && s !== 'completed');
/** Non-controller actions that count as an intervention, by event type. */
const ACTIONS: Record<string, string> = {
  'job.resumed': 'resume',
  'job.cancelled': 'cancel',
  'pr.merged': 'merge',
  'policy.authorized': 'policy-acceptance',
  'job.reopened': 'reopen',
};

const at = (e: { createdAt: string }) => Date.parse(e.createdAt);
const bump = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);

function dist(samples: readonly (number | null)[]): Dist {
  const xs = samples.filter((x) => x !== null);
  return { medianMs: median(xs), p90Ms: p90(xs), n: xs.length, of: samples.length };
}

const verifiedMerge = (e: Event) =>
  e.type === 'pr.merged' &&
  e.payload['ok'] === true &&
  typeof e.payload['mergeCommit'] === 'string';

/** Why a controller-run job was not unattended; empty when it was. */
function interventions(events: readonly Event[]): Set<string> {
  const out = new Set<string>();
  for (const e of events) {
    if (e.type === 'job.blocked') out.add('needs-human');
    if (e.type === 'runner.stopped') out.add(`runner-stopped:${String(e.payload['code'])}`);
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

/**
 * The metrics for the jobs matching `filter`. `since` and `until` must already be ISO instants
 * (the CLI validates them).
 * ponytail: reads every matching job's events in one pass (about 20,000 rows today); narrow the
 * query to the cohort when that is slow.
 */
export function metrics(store: Store, filter: MetricsFilter = {}): Metrics {
  const { db } = store;
  const since = filter.since === undefined ? null : Date.parse(filter.since);
  const until = filter.until === undefined ? null : Date.parse(filter.until);

  let jobs = listJobs(db);
  if (filter.repo !== undefined) jobs = jobs.filter(repoFilter(jobs, filter.repo));
  if (filter.mode !== undefined) jobs = jobs.filter((j) => j.mode === filter.mode);
  if (filter.type !== undefined) {
    const types = new Map(allTickets(db).map((t) => [t.id, t.type]));
    jobs = jobs.filter((j) => j.ticketId !== null && types.get(j.ticketId) === filter.type);
  }
  const events = eventsByJob(
    db,
    jobs.map((j) => j.id),
    JOB_EVENTS,
  );
  const eventsOf = (j: Job) => events.get(j.id) ?? [];
  const finishOf = (j: Job): number | null => {
    if (!TERMINAL_STATUSES.includes(j.status)) return null;
    const t = terminalAt(j, new Map(eventsOf(j).map((e) => [e.type, e])));
    return t === null ? NaN : Date.parse(t);
  };
  const finish = new Map(jobs.map((j) => [j.id, finishOf(j)]));
  const finishedAt = (j: Job) => finish.get(j.id) ?? null;

  // A finished job with no recorded finish time (NaN) belongs to the whole history only.
  const cohort = jobs.filter((j) => {
    const t = finishedAt(j);
    if (t === null) return false;
    if (since === null && until === null) return true;
    return (since === null || t >= since) && (until === null || t < until);
  });
  const ids = new Set(cohort.map((j) => j.id));
  const completed = cohort.filter((j) => j.status === 'completed');

  const causes: Record<string, number> = {};
  let controllerRun = 0;
  let unattended = 0;
  for (const j of cohort) {
    if (!eventsOf(j).some((e) => e.type === 'runner.session')) continue;
    controllerRun += 1;
    const why = interventions(eventsOf(j));
    if (why.size === 0) unattended += 1;
    for (const c of why) bump(causes, c);
  }

  const perVisit = new Map<Stage, (number | null)[]>();
  const perJob = new Map<Stage, (number | null)[]>();
  const counts = new Map<Stage, { visits: number; repeats: number }>();
  const byRule: Record<string, number> = {};
  for (const j of cohort) {
    for (const e of eventsOf(j))
      if (e.type === FLAKY_EVENT) bump(byRule, String(e.payload['rule']));
    const vs = visits(eventsOf(j));
    const repeat = repeatFlags(vs);
    const total = new Map<Stage, number | null>();
    vs.forEach((v, i) => {
      perVisit.set(v.stage, [...(perVisit.get(v.stage) ?? []), v.durationMs]);
      const c = counts.get(v.stage) ?? { visits: 0, repeats: 0 };
      counts.set(v.stage, { visits: c.visits + 1, repeats: c.repeats + (repeat[i] ? 1 : 0) });
      const sum = total.get(v.stage) ?? null;
      total.set(v.stage, v.durationMs === null ? sum : (sum ?? 0) + v.durationMs);
    });
    for (const [stage, ms] of total) perJob.set(stage, [...(perJob.get(stage) ?? []), ms]);
  }

  const integrations = allIntegrations(db).filter((r) => ids.has(r.jobId));
  const byStatus: Record<string, number> = {};
  for (const r of integrations) bump(byStatus, r.status);

  const runs = allRuns(db).filter((r) => ids.has(r.jobId));
  const flagged = eventsOfType(db, FLAKY_EVENT).map((e) => Number(e.payload['runId']));
  const firstFlagged = Math.min(...flagged); // Infinity when nothing was ever flagged

  const byStage: Record<string, number> = {};
  for (const j of jobs) {
    const t = finishedAt(j);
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
    },
    timeToMerge: dist(
      completed.map((j) => span(j.createdAt, eventsOf(j).find(verifiedMerge)?.createdAt ?? null)),
    ),
    stages: WORK_STAGES.map((stage) => ({
      stage,
      visits: counts.get(stage)?.visits ?? 0,
      repeats: counts.get(stage)?.repeats ?? 0,
      perVisit: dist(perVisit.get(stage) ?? []),
      perJob: dist(perJob.get(stage) ?? []),
    })),
    ciWait: dist(perVisit.get('ci') ?? []),
    integration: {
      time: dist(integrations.map((r) => span(r.startedAt, r.completedAt))),
      byStatus,
    },
    verification: {
      runs: runs.length,
      duration: dist(runs.map((r) => span(r.startedAt, r.completedAt))),
      failed: runs.filter((r) => r.status === 'failed').length,
      flaky: {
        byRule,
        covered: runs.filter((r) => r.id >= firstFlagged).length,
        of: runs.length,
      },
      reused: { count: null, covered: 0 },
    },
    dependencyWait: dependencyWaits(cohort, events, ticketEventsOfTypes(db, TICKET_EVENTS)),
    unfinished: {
      total: Object.values(byStage).reduce((a, b) => a + b, 0),
      byStage,
    },
  };
}
