/**
 * Dashboard read models and action dispatch. Reads go through storage and ops; writes go through
 * ops/actions.ts (which uses the same validated transitions as the CLI). No SQL here.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

import { ACCEPTANCE_EVENTS, awaitingMerge, isAcceptancePath } from '../core/acceptance.ts';
import { SPEC_REVIEW_PATH } from '../core/artifact-rules.ts';
import { UsageError, ValidationError } from '../core/errors.ts';
import {
  type Answer,
  attributedFindings,
  creditOf,
  type Finding,
  type FindingAnswer,
  findingOutcome,
} from '../core/findings.ts';
import { type RateGroup, rateNotes, tokenNotes } from '../core/model-notes.ts';
import { leaseExpired } from '../core/ownership.ts';
import { through } from '../core/memo.ts';
import { claudeHome, displayPath, jobArtifactDir } from '../core/paths.ts';
import {
  drawnModelsOf,
  fallbacksOf,
  judgeAt,
  modelAt,
  poolFor,
  roleInMode,
  ROLES,
  type RoleKind,
} from '../core/roles.ts';
import { SESSION_EVENT, sessionLinks, UUID } from '../core/session.ts';
import { ticketKey } from '../core/tickets.ts';
import { acceptsSkip } from '../core/verification.ts';
import {
  cannotRefreshPr,
  type JobMode,
  now,
  prPhase,
  STAGES,
  type Stage,
  TERMINAL_STATUSES,
} from '../core/workflow.ts';
import {
  afterAction,
  allowedActions,
  currentChoices,
  DASHBOARD_ACTIONS,
  type DashboardAction,
  dashboardAction,
  needsHuman,
  withoutToken,
} from '../ops/actions.ts';
import { acceptanceView } from '../ops/acceptance.ts';
import { listCheckouts } from '../ops/checkout.ts';
import { configPath, loadConfig, planJob } from '../ops/factory.ts';
import { gradedReadiness } from '../ops/init.ts';
import { mergeView, receiptFailure } from '../ops/merge-view.ts';
import { finishedAt, type Metrics, metrics } from '../ops/metrics.ts';
import {
  humanReviewStatus,
  shownSkip,
  skipLine,
  skippedRunFor,
  verifiedRun,
} from '../ops/receipt.ts';
import { runnerStatus, type StatusReads } from '../ops/run.ts';
import { median, span, terminalAt } from '../ops/stats.ts';
import { finishOptions, jobFinish } from '../ops/tickets.ts';
import { agentTokens, jobSeconds, jobTokens, storedUsage } from '../ops/token-usage.ts';
import { ENDS, visits } from '../ops/usage.ts';
import { currentFlakes, humanReviewRecords, runFailures } from '../ops/verify.ts';
import { baseConflicts } from '../ops/worktree.ts';
import { artifactsByJob, listArtifacts } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import { eventsByJob, eventsOfTypes, latestEventsByJob, listEvents } from '../storage/events.ts';
import {
  getJob,
  listJobs,
  listReviews,
  mergeRecordedFor,
  predecessorsOf,
  reviewsByJob,
  sessionOf,
} from '../storage/jobs.ts';
import type { Artifact, Event, Job, Review } from '../storage/schema.ts';
import { allTickets, listCauses, ticketsFiledBy, waitingOn } from '../storage/tickets.ts';
import { latestRunsByJob, listChecks, listRuns, runDetail } from '../storage/verification.ts';
import {
  BLOCKER_EVENTS,
  blockerOf,
  ciView,
  liveness,
  outcomeOf,
  progressOf,
  resumeOf,
  TIMELINE_EVENTS,
  TIMELINE_TYPES,
  timelineOf,
} from './status.ts';
import { add, readTokenUsage, spanEnd, USAGE_RANGES, zero } from './token-usage.ts';
import { jobKey, type ReadCaches } from './read-cache.ts';
import { readSessionLog } from './transcript.ts';
import type {
  ActionRequest,
  ActionResponse,
  AgentsView,
  AgentTiming,
  AuthorTotalRow,
  BuilderModelRow,
  ChallengerModelRow,
  ModelKey,
  ModelNoteView,
  ReviewerModelRow,
  ReviewerRow,
  BoardRow,
  BulkArchiveBody,
  ClaudeSession,
  RepoMergeBody,
  RepoPauseBody,
  StopRequestBody,
  JobDetailView,
  MergedTicketRow,
  ReadinessView,
  RoundView,
  RunsHeadline,
  RunningView,
  RunsView,
  SafeJob,
  SessionLogView,
  SessionView,
  StageRow,
  TokenCounts,
  TrustRow,
  UsageView,
} from './types.ts';

export const JOB_ID = /^job-[0-9a-f]{8}$/;
/** Artifact contents above this size are omitted from the detail view (fetch them individually). */
const INLINE_LIMIT = 512 * 1024;

export function safeJob(job: Job): SafeJob {
  return withoutToken(job);
}

function blockingOf(artifacts: Artifact[], round: number): number | null {
  const a = artifacts.find((x) => x.path === `round-${String(round)}/consolidated.md`);
  if (!a?.marker) return null;
  const n = Number(a.marker);
  return Number.isInteger(n) ? n : null;
}

/** `board`'s database reads: everything on a row except what the clock decides. */
function boardReads(store: Store, repo: string | undefined) {
  const jobs = listJobs(store.db, { repo });
  const ids = jobs.map((j) => j.id);
  // Whole-board queries rather than several per job: it is polled every few seconds.
  return {
    jobs,
    reviewsOf: reviewsByJob(store.db, ids),
    artifactsOf: artifactsByJob(store.db, ids),
    eventsOf: latestEventsByJob(store.db, ids, BLOCKER_EVENTS),
    mergeRecorded: mergeRecordedFor(store.db, ids),
    // Flags are shared across every job, so the board's own list serves only when unfiltered.
    flakes: currentFlakes(store, repo ? listJobs(store.db) : jobs),
    runsOf: latestRunsByJob(store.db, ids),
    acceptanceOfJob: eventsByJob(store.db, ids, ACCEPTANCE_EVENTS),
    waiting: new Map(jobs.map((j) => [j.id, waitingOn(store.db, j)])),
  };
}

/**
 * The jobs board. With the dashboard's `caches`, its database reads are reused while the database
 * is unchanged (`Store.dataVersion`); liveness, leases, and elapsed times are computed per call.
 */
export function board(
  store: Store,
  filter: { repo?: string | undefined } = {},
  caches?: ReadCaches,
): BoardRow[] {
  const ts = now();
  const {
    jobs,
    reviewsOf,
    artifactsOf,
    eventsOf,
    mergeRecorded,
    flakes,
    runsOf,
    acceptanceOfJob,
    waiting,
  } = through(caches?.board, `${filter.repo ?? ''}\0${store.dataVersion()}`, () =>
    boardReads(store, filter.repo),
  );
  // Supersession stays within one repository, so the filtered list already holds both ends.
  const predecessors = new Map<string, string[]>();
  for (const j of jobs) {
    if (j.supersededBy) {
      predecessors.set(j.supersededBy, [...(predecessors.get(j.supersededBy) ?? []), j.id]);
    }
  }
  return jobs.map((job) => {
    const reviews = (reviewsOf.get(job.id) ?? []).filter((r) => r.round === job.round);
    const artifacts = artifactsOf.get(job.id) ?? [];
    const state = liveness(job);
    const evidence = {
      events: eventsOf.get(job.id) ?? new Map<string, Event>(),
      artifacts,
      latestRun: runsOf.get(job.id) ?? null,
      waitingOn: waiting.get(job.id) ?? [],
    };
    const owner = job.ownerSession
      ? {
          session: job.ownerSession,
          leaseExpiresAt: job.leaseExpiresAt,
          live: !leaseExpired(job, ts),
        }
      : null;
    const end = TERMINAL_STATUSES.includes(job.status) ? terminalAt(job, evidence.events) : ts;
    // The board does not inspect worktrees (one Git call per job); the detail view does.
    const ci = ciView(job, evidence.events, undefined);
    return {
      id: job.id,
      title: job.title,
      repo: job.repo,
      repoPath: job.repoPath,
      stage: job.stage,
      status: job.status,
      mode: job.mode,
      liveness: state,
      outcome: outcomeOf(state, job, ci.completion),
      round: job.round,
      maxRounds: job.maxRounds,
      owner,
      worktreePath: job.worktreePath,
      branch: job.branch,
      reviews: reviews.map((r) => ({ reviewer: r.reviewer, verdict: r.verdict })),
      // Current round only: a re-review must not wear the previous round's blocking chip.
      blocking: blockingOf(artifacts, job.round),
      blocker: blockerOf(job, state, evidence),
      resume: resumeOf(job, state),
      startedAt: job.startedAt,
      updatedAt: job.updatedAt,
      elapsedMs: span(job.createdAt, end),
      pr: {
        url: httpUrl(job.prUrl),
        state: job.prState,
        phase: prPhase(job, ci.completion, ci.outcome),
        refreshable: cannotRefreshPr(job, mergeRecorded.has(job.id)) === null,
      },
      supersededBy: job.supersededBy,
      ticketId: job.ticketId,
      archivedAt: job.archivedAt,
      supersedes: predecessors.get(job.id) ?? [],
      ci,
      progress: progressOf(job, evidence.events, artifacts),
      flake: flakes.get(job.id) ?? null,
      awaitingAcceptance: awaitingMerge(job, acceptanceOfJob.get(job.id) ?? [], artifacts).length,
    };
  });
}

export { median };

const average = (xs: readonly number[]) =>
  xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length;

/** Durations of finished runs; only intervals above zero are measured. */
export function timing(xs: readonly (number | null)[]): AgentTiming {
  const measured = xs.flatMap((ms) => (ms !== null && ms > 0 ? [ms] : []));
  return {
    unmeasured: xs.length - measured.length,
    averageMs: average(measured),
    medianMs: median(measured),
    totalMs: measured.length === 0 ? null : measured.reduce((a, b) => a + b, 0),
  };
}

/** The Runs headline's tooltips; tests/analytics.test.ts keeps each sentence in docs/metrics.md. */
export const HEADLINE_DEFINITIONS: RunsHeadline['definitions'] = {
  unattended:
    'Controller-run jobs the controller merged with no intervention, out of finished controller-run jobs.',
  adjustedUnattended:
    'Unattended controller-run jobs, out of finished controller-run jobs less the attended ones whose incidents are all inherently human; shown beside the unattended rate, never instead of it.',
  incidentsByClass:
    'Incidents of finished controller-run jobs per intervention class, and per finished controller-run job.',
  incidentsByCause:
    'Incidents of finished controller-run jobs per cause code, most first, with their repositories, stages, resolutions, corrective tickets, and up to five most recent jobs.',
  incidentTrend:
    'Incidents of finished controller-run jobs per intervention class, by the UTC week (its Monday) in which the job finished.',
  incidentOutcomes:
    "Per cause and linked corrective ticket, the cause's incidents in controller-run jobs created before and after the ticket's first merge, with a verdict once ten jobs follow the fix.",
  unattendedTrend:
    'Per UTC finish week, incidents per class raw and adjusted, and the unattended and adjusted unattended counts; adjusted leaves out the attended jobs whose incidents are all inherently human.',
  interventions: 'Finished controller-run jobs per intervention cause; a job may have several.',
  timeToMerge:
    'Median and P90 of the time from a job being created to its first verified merge, over completed jobs.',
  repeatBuildRate:
    'Build visits that are neither the first build of their job nor a delivery pass, out of all build visits.',
  verificationWait:
    'Median and P90 of the time a verification run waited before it started, over the runs that recorded a wait.',
  verificationFailureRate: 'Verification runs that failed, out of all verification runs.',
};

/**
 * The Runs section: counts and durations over every job (or one repository identity's), from
 * persisted rows and events. `window` (ISO instants from `parseWindow`) narrows the headline only.
 */
export function runs(
  store: Store,
  repo?: string,
  window: { since?: string | undefined; until?: string | undefined } = {},
  caches?: ReadCaches,
): RunsView {
  // Every repository's jobs: the dashboard's filter counts need them whatever `repo` is.
  const all = listJobs(store.db);
  const jobs = repo ? all.filter((j) => j.repo === repo) : all;
  const eventsOf = latestEventsByJob(
    store.db,
    all.map((j) => j.id),
    ['job.completed', 'job.cancelled', 'job.blocked', 'job.reworked'],
  );
  const completed = jobs.filter((j) => j.status === 'completed');
  const durations: number[] = [];
  let lastFinish = -Infinity;
  for (const j of completed) {
    const end = terminalAt(j, eventsOf.get(j.id) ?? new Map<string, Event>());
    const d = span(j.createdAt, end);
    if (d !== null) durations.push(d);
    const t = end === null ? NaN : Date.parse(end);
    if (!Number.isNaN(t)) lastFinish = Math.max(lastFinish, t);
  }
  const firstCreated = Math.min(...jobs.map((j) => Date.parse(j.createdAt)));
  const hours = (lastFinish - firstCreated) / 3_600_000;
  // The counts are the metrics read model's (docs/metrics.md); `repo` is a full identity.
  const m = metrics(store, { repo }, caches?.repoSlots);
  return {
    total: m.jobs.finished + m.unfinished.total,
    completed: m.jobs.completed,
    cancelled: m.jobs.cancelled,
    active: m.unfinished.total,
    completionRate: m.jobs.finished === 0 ? null : m.jobs.completed / m.jobs.finished,
    durationMs: { average: average(durations), median: median(durations) },
    durationUnknown: completed.length - durations.length,
    completedPerHour:
      completed.length > 0 && Number.isFinite(hours) && hours > 0 ? completed.length / hours : null,
    ...trust(store, jobs, eventsOf),
    jobs: all.map((j) => {
      const t = finishedAt(j, [...(eventsOf.get(j.id)?.values() ?? [])]);
      return {
        repo: j.repo,
        finishedAt: t === null || Number.isNaN(t) ? null : new Date(t).toISOString(),
      };
    }),
    headline: headline(
      window.since === undefined && window.until === undefined
        ? m
        : metrics(store, { repo, ...window }),
    ),
  };
}

function headline(m: Metrics): RunsHeadline {
  const build = m.stages.find((s) => s.stage === 'build');
  const [repeats, visits] = [build?.repeats ?? 0, build?.visits ?? 0];
  const { failed, runs: total } = m.verification;
  const { interventions, adjusted, ...unattended } = m.unattended;
  return {
    unattended,
    adjustedUnattended: adjusted,
    incidentsByClass: m.attribution.byClass,
    incidentsByCause: m.attribution.byCause,
    incidentTrend: m.attribution.trend,
    incidentOutcomes: m.attribution.outcomes,
    unattendedTrend: m.attribution.unattendedTrend,
    interventions,
    timeToMerge: m.timeToMerge,
    repeatBuildRate: { repeats, visits, rate: ratio(repeats, visits) },
    verificationWait: m.verificationWait,
    verificationFailureRate: { failed, runs: total, rate: ratio(failed, total) },
    definitions: HEADLINE_DEFINITIONS,
  };
}

const tokenTotal = (c: TokenCounts) => c.input + c.output + c.cacheRead + c.cacheCreation;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const ratio = (n: number, of: number) => (of === 0 ? null : n / of);
const sumOrNull = (xs: readonly (number | null)[]) => {
  const known = xs.filter((x) => x !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
};

/** Trust and cost per merged ticket, fast against full (ticket 0084); see docs/dashboard.md. */
function trust(
  store: Store,
  jobs: readonly Job[],
  eventsOf: Map<string, Map<string, Event>>,
): Pick<RunsView, 'trust' | 'tickets'> {
  const ev = (j: Job) => eventsOf.get(j.id) ?? new Map<string, Event>();
  const finishKey = (j: Job) => `${terminalAt(j, ev(j)) ?? ''}\u0000${j.id}`;
  const titles = new Map(allTickets(store.db).map((t) => [t.id, t.title]));
  const byTicket = new Map<number, Job[]>();
  for (const j of jobs) if (j.ticketId !== null) getOr(byTicket, j.ticketId, () => []).push(j);
  const merged: [string, MergedTicketRow][] = [];
  for (const [id, list] of byTicket) {
    const job = list
      .filter((j) => j.prState === 'merged')
      .sort((a, b) => cmp(finishKey(a), finishKey(b)))
      .at(-1);
    if (!job) continue;
    const tokens = list.flatMap((j) => jobTokens(store, j.id) ?? []);
    const sum = zero();
    for (const t of tokens) add(sum, t);
    merged.push([
      finishKey(job),
      {
        ticketKey: ticketKey(id),
        title: titles.get(id) ?? '',
        jobId: job.id,
        mode: job.mode,
        jobCount: list.length,
        rounds: job.round,
        ciRepairs: job.ciRepairs,
        escalated: list.some((j) => ev(j).has('job.blocked')),
        elapsedMs: sumOrNull(list.map((j) => span(j.createdAt, terminalAt(j, ev(j))))),
        agentSeconds: sumOrNull(list.map((j) => jobSeconds(store, j.id))),
        tokens: tokens.length === 0 ? null : sum,
        tokenJobs: tokens.length,
      },
    ]);
  }
  const tickets = merged.sort((a, b) => cmp(b[0], a[0])).map(([, row]) => row);
  const row = (mode: JobMode): TrustRow => {
    const of = jobs.filter((j) => j.mode === mode);
    const finished = of.filter((j) => j.status === 'completed' || j.status === 'cancelled');
    const mergedJobs = of.filter((j) => j.prState === 'merged');
    const firstPass = mergedJobs.filter(
      (j) => j.round <= 1 && !ev(j).has('job.reworked') && !ev(j).has('job.blocked'),
    );
    const mine = tickets.filter((t) => t.mode === mode);
    const pick = (f: (t: MergedTicketRow) => number | null) =>
      mine.map(f).filter((x) => x !== null);
    const medianMax = (xs: number[]) => ({
      median: median(xs),
      max: xs.length === 0 ? null : Math.max(...xs),
    });
    return {
      finishedJobs: finished.length,
      escalationRate: ratio(
        finished.filter((j) => ev(j).has('job.blocked')).length,
        finished.length,
      ),
      firstPassRate: ratio(firstPass.length, mergedJobs.length),
      rounds: medianMax(pick((t) => t.rounds)),
      ciRepairs: medianMax(pick((t) => t.ciRepairs)),
      elapsedMs: median(pick((t) => t.elapsedMs)),
      agentSeconds: median(pick((t) => t.agentSeconds)),
      tokens: median(pick((t) => (t.tokens === null ? null : tokenTotal(t.tokens)))),
    };
  };
  return { trust: { full: row('full'), fast: row('fast') }, tickets };
}

/** Roles measured by their stage's visits; the builder pair is split by `jobs.mode`. */
const STAGE_OF: Record<
  Exclude<RoleKind, 'review' | 'spec-challenge'>,
  { stage: Stage; mode?: JobMode }
> = {
  spec: { stage: 'spec' },
  build: { stage: 'build', mode: 'full' },
  'fast-build': { stage: 'build', mode: 'fast' },
  simplify: { stage: 'simplify' },
  approve: { stage: 'approve' },
};

/** The Stages column each end event (`ENDS` in ops/usage.ts) counts in. */
const STAGE_COLUMN: Record<
  string,
  keyof Omit<StageRow, 'role' | 'runs' | 'tokens' | keyof AgentTiming>
> = {
  'stage.completed': 'completed',
  'stage.failed': 'failed',
  'job.blocked': 'escalated',
  'job.reworked': 'sentBack',
  'job.cancelled': 'cancelled',
  'job.interrupted': 'interrupted',
};

/**
 * Each `spec-review-N.md` pass's duration: from the latest `spec.md` registration at or before
 * it (and, for N > 1, after `spec-review-(N-1).md`) to its registration; null with no start.
 */
export function specChallengeMs(
  artifacts: readonly Artifact[],
  events: readonly Event[],
): Map<string, number | null> {
  const at = new Map(artifacts.map((a) => [a.path, a.createdAt]));
  const specAt = events
    .filter(
      (e) =>
        (e.type === 'artifact.registered' || e.type === 'artifact.replaced') &&
        e.payload['path'] === 'spec.md',
    )
    .map((e) => e.createdAt);
  const out = new Map<string, number | null>();
  for (const a of artifacts) {
    const n = Number(SPEC_REVIEW_PATH.exec(a.path)?.[1]);
    if (!n) continue;
    const after = n === 1 ? '' : at.get(`spec-review-${String(n - 1)}.md`);
    const start =
      after === undefined ? undefined : specAt.filter((t) => t <= a.createdAt && t > after).at(-1);
    out.set(a.path, start === undefined ? null : span(start, a.createdAt));
  }
  return out;
}

function reviewerRow(
  role: string,
  verdicts: { verdict: string; ms: number | null }[],
  tokens: TokenCounts | null,
): ReviewerRow {
  const count = (v: string) => verdicts.filter((x) => x.verdict === v).length;
  return {
    role,
    tokens,
    runs: verdicts.length,
    pass: count('pass'),
    changes: count('changes'),
    ...timing(verdicts.map((x) => x.ms)),
  };
}

/** The Agents section: reviewers and stage roles, each in `ROLES` order; unfinished runs skipped. */
export function agents(store: Store): AgentsView {
  const jobs = listJobs(store.db);
  const ids = jobs.map((j) => j.id);
  // Reviewer runs only: a carried row (`carriedFromRound`) is a recording of an earlier PASS.
  const reviewsOf = new Map(
    [...reviewsByJob(store.db, ids)].map(([id, rows]) => [
      id,
      rows.filter((r) => r.carriedFromRound === null),
    ]),
  );
  const eventsOf = eventsByJob(store.db, ids, ['stage.started', ...ENDS]);
  const allReviews = [...reviewsOf.values()].flat();
  const artifactsOf = artifactsByJob(store.db, ids);
  // The spec challenger records no review row; its verdicts are the registered spec reviews,
  // timed from spec.md's registration events (fetched apart so visits() sees only stages).
  const registeredOf = eventsByJob(store.db, ids, ['artifact.registered', 'artifact.replaced']);
  const specVerdicts = [...artifactsOf].flatMap(([id, artifacts]) => {
    const ms = specChallengeMs(artifacts, registeredOf.get(id) ?? []);
    return artifacts.flatMap((a) =>
      SPEC_REVIEW_PATH.test(a.path) && a.marker !== null
        ? [{ verdict: a.marker.toLowerCase(), ms: ms.get(a.path) ?? null }]
        : [],
    );
  });
  const jobVisits = jobs.map((j) => ({ mode: j.mode, visits: visits(eventsOf.get(j.id) ?? []) }));
  const used = agentTokens(store);
  // Null until a recorded session is attributed; then a key with no tokens reads zero.
  const tokensOf = (key: string) => (used.sessions === 0 ? null : (used.totals.get(key) ?? zero()));
  const pools = loadConfig(store).models;
  const view: AgentsView = {
    reviewers: [],
    stages: [],
    ...modelMetrics(store, jobs, reviewsOf, artifactsOf),
    coordinator: tokensOf('coordinator'),
    other: tokensOf('other'),
    attributed: { sessions: used.sessions, of: used.of },
    models: ROLES.map((r) => ({ role: r.name, pool: poolFor(pools, r) })),
    configFile: configPath(store),
  };
  for (const role of ROLES) {
    if (role.kind === 'spec-challenge' || role.kind === 'review') {
      const xs =
        role.kind === 'spec-challenge'
          ? specVerdicts
          : allReviews.flatMap((r) =>
              r.reviewer === role.name && r.verdict !== null
                ? [{ verdict: r.verdict, ms: span(r.createdAt, r.completedAt) }]
                : [],
            );
      view.reviewers.push(reviewerRow(role.name, xs, tokensOf(role.name)));
      continue;
    }
    const on = STAGE_OF[role.kind];
    const ended = jobVisits
      .filter((j) => on.mode === undefined || j.mode === on.mode)
      .flatMap((j) => j.visits.filter((v) => v.stage === on.stage && v.endedBy !== null));
    const row: StageRow = {
      role: role.name,
      runs: ended.length,
      completed: 0,
      failed: 0,
      escalated: 0,
      sentBack: 0,
      cancelled: 0,
      interrupted: 0,
      tokens: tokensOf(role.name),
      ...timing(ended.map((v) => v.durationMs)),
    };
    for (const v of ended) {
      const column = STAGE_COLUMN[v.endedBy ?? ''];
      if (column) row[column] += 1;
    }
    view.stages.push(row);
  }
  return view;
}

/** Events the per-model metrics read (decision 2026-11-25-attributed-findings). */
const MODEL_EVENTS = [
  'models.drawn',
  'models.fallback',
  'job.reworked',
  'job.blocked',
  'artifact.registered',
  'artifact.replaced',
];

type EscapeCause = 'ciRepair' | 'confirmed' | 'inferred' | 'suspected';

interface BuilderAcc extends ModelKey {
  jobs: number;
  verified: number;
  firstPass: number;
  rounds: number;
  ciRepairs: number;
  blocked: number;
  tokenJobs: number;
  tokens: number;
}

const keyOf = (k: ModelKey) => JSON.stringify([k.role, k.model, k.sameAsAuthor, k.fellBack]);
const rateOf = (x: number, n: number) => (n === 0 ? null : x / n);
const roleIndex = (role: string) => ROLES.findIndex((r) => r.name === role);
function ordered<T extends ModelKey>(rows: Iterable<T>): T[] {
  return [...rows].sort(
    (a, b) =>
      roleIndex(a.role) - roleIndex(b.role) ||
      String(a.model).localeCompare(String(b.model)) ||
      String(a.sameAsAuthor).localeCompare(String(b.sameAsAuthor)) ||
      Number(a.fellBack) - Number(b.fellBack),
  );
}

function getOr<K, T>(map: Map<K, T>, key: K, make: () => T): T {
  let v = map.get(key);
  if (v === undefined) {
    v = make();
    map.set(key, v);
  }
  return v;
}

/** The round's attributed findings; null when unreadable or legacy (not attributed). */
function findingsOf(store: Store, job: Job, rel: string, round: number): Finding[] | null {
  try {
    return attributedFindings(round, artifactContent(store, job.id, rel));
  } catch {
    return null;
  }
}

/** The builder's latest answer per finding id, from build.md's registration events. */
function answersOf(events: readonly Event[]): Map<string, { answer: Answer; at: string }> {
  const out = new Map<string, { answer: Answer; at: string }>();
  for (const e of events) {
    if (e.type !== 'artifact.registered' && e.type !== 'artifact.replaced') continue;
    const answers = e.payload['answers'];
    if (e.payload['path'] !== 'build.md' || !Array.isArray(answers)) continue;
    for (const a of answers as FindingAnswer[])
      out.set(a.id, { answer: a.answer, at: e.createdAt });
  }
  return out;
}

/**
 * The Agents section's per-model rows and notes: reviews and findings by each review row's
 * recorded model, spec challenges and job outcomes by the model the role had then (its draw, or
 * a fallback: `modelAt`). Rows from a job with a fallback are keyed `fellBack`. Artifacts are
 * parsed here, at read time; nothing is stored.
 */
function modelMetrics(
  store: Store,
  jobs: readonly Job[],
  reviewsOf: Map<string, Review[]>,
  artifactsOf: Map<string, Artifact[]>,
): Pick<AgentsView, 'byModel' | 'notes'> {
  const eventsOf = eventsByJob(
    store.db,
    jobs.map((j) => j.id),
    MODEL_EVENTS,
  );
  // Recorded causes, not text matches: a rejected cause marks nothing.
  const causesOf = new Map<string, Set<EscapeCause>>();
  for (const c of listCauses(store.db)) {
    if (c.status !== 'rejected') getOr(causesOf, c.jobId, () => new Set()).add(c.status);
  }
  const challengers = new Map<string, ChallengerModelRow & { ms: (number | null)[] }>();
  const reviewers = new Map<string, ReviewerModelRow & { ms: (number | null)[] }>();
  const builders = new Map<string, BuilderAcc>();
  const reviewerRow = (k: ModelKey) =>
    getOr(reviewers, keyOf(k), () => ({
      ...k,
      reviews: 0,
      objections: 0,
      objectionRate: null,
      onlyObjector: 0,
      realCatches: 0,
      fixed: 0,
      unresolved: 0,
      falseAlarms: { total: 0, declined: 0, overruled: 0, vanished: 0 },
      escapes: { total: 0, of: 0, ciRepair: 0, confirmed: 0, inferred: 0, suspected: 0 },
      medianMs: null,
      ms: [],
    }));

  for (const job of jobs) {
    const events = eventsOf.get(job.id) ?? [];
    const drawn = drawnModelsOf(events);
    const fallbacks = fallbacksOf(events);
    const fellBack = fallbacks.length > 0;
    const keyIn = (r: Review): ModelKey => ({
      role: r.reviewer,
      model: r.model,
      sameAsAuthor: r.sameAsAuthor,
      fellBack,
    });
    const artifacts = artifactsOf.get(job.id) ?? [];
    const reviews = reviewsOf.get(job.id) ?? [];
    const judged = reviews.filter((r) => r.verdict !== null);
    const rounds = [...new Set(judged.map((r) => r.round))].sort((a, b) => a - b);
    const inRound = (round: number) => judged.filter((r) => r.round === round);

    for (const r of judged) {
      const row = reviewerRow(keyIn(r));
      row.reviews += 1;
      row.ms.push(span(r.createdAt, r.completedAt));
      if (r.verdict !== 'changes') continue;
      row.objections += 1;
      if (inRound(r.round).filter((x) => x.verdict === 'changes').length === 1)
        row.onlyObjector += 1;
    }

    // Blocking findings: each raising reviewer is credited by the finding's outcome.
    const answers = answersOf(events);
    const decision = artifacts.find((a) => a.path === 'decision.md');
    const facts = {
      finished: TERMINAL_STATUSES.includes(job.status),
      approvedAt: decision?.marker === 'approve' ? decision.createdAt : null,
    };
    for (const a of artifacts) {
      const m = /^round-(\d+)\/consolidated\.md$/.exec(a.path);
      if (!m) continue;
      const round = Number(m[1]);
      const findings = findingsOf(store, job, a.path, round);
      if (!findings) continue;
      const next = rounds.find((r) => r > round);
      for (const f of findings) {
        const outcome = findingOutcome(answers.get(f.id), facts);
        for (const name of f.reviewers) {
          const raised = reviews.find((r) => r.round === round && r.reviewer === name);
          const nextVerdict =
            next === undefined
              ? null
              : (inRound(next).find((r) => r.reviewer === name)?.verdict ?? null);
          const credit = creditOf(outcome, nextVerdict);
          if (!credit) continue;
          const row = reviewerRow(
            raised ? keyIn(raised) : { role: name, model: null, sameAsAuthor: null, fellBack },
          );
          if (credit === 'real-catch') row.realCatches += 1;
          else if (credit === 'fixed' || credit === 'unresolved') row[credit] += 1;
          else {
            row.falseAlarms.total += 1;
            row.falseAlarms[credit] += 1;
          }
        }
      }
    }

    // Escapes: a PASS followed by a CI repair, or a recorded cause on the job. Each (job,
    // reviewer) pair with a PASS lands, with its escapes, on the row of its latest PASS.
    const latestPass = new Map<string, Review>();
    for (const r of judged) {
      const seen = latestPass.get(r.reviewer);
      if (r.verdict === 'pass' && (!seen || r.round >= seen.round)) latestPass.set(r.reviewer, r);
    }
    const escaped = new Map<string, Set<EscapeCause>>();
    const mark = (round: number | undefined, cause: EscapeCause) => {
      if (round === undefined) return;
      for (const r of inRound(round).filter((x) => x.verdict === 'pass')) {
        getOr(escaped, r.reviewer, () => new Set()).add(cause);
      }
    };
    for (const e of events) {
      if (e.type !== 'job.reworked' || e.payload['from'] !== 'ci' || e.payload['integration'])
        continue;
      // The last review round finished before the repair: the one that passed the failing code.
      mark(
        rounds
          .filter((n) => inRound(n).every((r) => (r.completedAt ?? r.createdAt) <= e.createdAt))
          .at(-1),
        'ciRepair',
      );
    }
    for (const c of causesOf.get(job.id) ?? []) mark(rounds.at(-1), c);
    for (const [name, review] of latestPass) {
      const e = reviewerRow(keyIn(review)).escapes;
      const causes = escaped.get(name) ?? new Set();
      e.of += 1;
      if (causes.has('ciRepair') || causes.has('confirmed') || causes.has('inferred')) e.total += 1;
      for (const c of causes) e[c] += 1;
    }

    // The spec challenger records no review row: its verdicts are the spec reviews.
    const challengeMs = specChallengeMs(artifacts, events);
    for (const a of artifacts) {
      if (!SPEC_REVIEW_PATH.test(a.path) || a.marker === null) continue;
      const k = {
        role: 'spec-challenger',
        ...judgeAt(drawn, fallbacks, 'spec-challenger', a.createdAt),
        fellBack,
      };
      const row = getOr(challengers, keyOf(k), () => ({
        ...k,
        reviews: 0,
        objections: 0,
        objectionRate: null,
        medianMs: null,
        ms: [],
      }));
      row.reviews += 1;
      row.ms.push(challengeMs.get(a.path) ?? null);
      if (a.marker === 'changes') row.objections += 1;
    }

    // Job outcomes by the building roles' models: the spec writer's when spec.md was registered,
    // the builder's at the job's end; tokens are whole-job.
    const specAt = artifacts.find((a) => a.path === 'spec.md')?.createdAt;
    const roles = [
      job.mode === 'fast' ? 'fast-builder' : 'builder',
      ...(specAt === undefined ? [] : ['spec-writer']),
    ];
    // listRuns is newest first, so the last finished run is the job's first.
    const first = listRuns(store.db, job.id)
      .filter((r) => r.status !== 'running')
      .at(-1);
    const t = jobTokens(store, job.id);
    const roundCount = new Set(reviews.map((r) => r.round)).size;
    const blocked = events.filter((e) => e.type === 'job.blocked').length;
    for (const role of roles) {
      const at = role === 'spec-writer' ? specAt : undefined;
      const k = { role, model: modelAt(drawn, fallbacks, role, at), sameAsAuthor: null, fellBack };
      const acc = getOr(builders, keyOf(k), () => ({
        ...k,
        jobs: 0,
        verified: 0,
        firstPass: 0,
        rounds: 0,
        ciRepairs: 0,
        blocked: 0,
        tokenJobs: 0,
        tokens: 0,
      }));
      acc.jobs += 1;
      if (first) acc.verified += 1;
      if (first?.status === 'passed') acc.firstPass += 1;
      acc.rounds += roundCount;
      acc.ciRepairs += job.ciRepairs;
      acc.blocked += blocked;
      if (t) {
        acc.tokenJobs += 1;
        acc.tokens += tokenTotal(t);
      }
    }
  }

  const challengerRows = ordered(challengers.values()).map(({ ms, ...r }) => ({
    ...r,
    objectionRate: rateOf(r.objections, r.reviews),
    medianMs: timing(ms).medianMs,
  }));
  const reviewerRows = ordered(reviewers.values()).map(({ ms, ...r }) => ({
    ...r,
    objectionRate: rateOf(r.objections, r.reviews),
    medianMs: timing(ms).medianMs,
  }));
  const builderRows: BuilderModelRow[] = ordered(builders.values()).map((a) => ({
    role: a.role,
    model: a.model,
    sameAsAuthor: null,
    fellBack: a.fellBack,
    jobs: a.jobs,
    firstPassRate: rateOf(a.firstPass, a.verified),
    meanRounds: rateOf(a.rounds, a.jobs),
    meanCiRepairs: rateOf(a.ciRepairs, a.jobs),
    escalationsPerJob: rateOf(a.blocked, a.jobs),
    tokenJobs: a.tokenJobs,
    meanTokens: rateOf(a.tokens, a.tokenJobs),
  }));

  const judging = [...challengerRows, ...reviewerRows];
  const authorTotals = new Map<string, AuthorTotalRow>();
  for (const r of judging) {
    const row = getOr(authorTotals, JSON.stringify([r.role, r.sameAsAuthor]), () => ({
      role: r.role,
      sameAsAuthor: r.sameAsAuthor,
      reviews: 0,
      objections: 0,
      objectionRate: null,
    }));
    row.reviews += r.reviews;
    row.objections += r.objections;
  }
  const totals = [...authorTotals.values()]
    .map((r) => ({ ...r, objectionRate: rateOf(r.objections, r.reviews) }))
    .sort(
      (a, b) =>
        roleIndex(a.role) - roleIndex(b.role) ||
        String(a.sameAsAuthor).localeCompare(String(b.sameAsAuthor)),
    );

  // Notes: models compared within each role (legacy "not recorded" rows are left out).
  const notes: ModelNoteView[] = [];
  for (const role of ROLES) {
    const mine = judging.filter((r) => r.role === role.name && r.model !== null);
    if (mine.length > 0) {
      const byModel = new Map<string, RateGroup>();
      for (const r of mine) {
        const g = getOr(byModel, r.model ?? '', () => ({
          label: r.model ?? '',
          objections: 0,
          reviews: 0,
        }));
        g.objections += r.objections;
        g.reviews += r.reviews;
      }
      notes.push(...rateNotes(role.name, [...byModel.values()]));
      const same = totals.find((r) => r.role === role.name && r.sameAsAuthor === true);
      const other = totals.find((r) => r.role === role.name && r.sameAsAuthor === false);
      if (same && other) {
        notes.push(
          ...rateNotes(role.name, [
            { label: "the author's model", ...same },
            { label: 'a different model', ...other },
          ]),
        );
      }
    }
    const built = builderRows.filter((r) => r.role === role.name && r.model !== null);
    if (built.length > 0) {
      notes.push(
        ...tokenNotes(
          role.name,
          built.map((r) => ({
            label: r.model ?? '',
            jobs: r.jobs,
            withTokens: r.tokenJobs,
            mean: r.meanTokens,
          })),
        ),
      );
    }
  }

  return {
    byModel: {
      challengers: challengerRows,
      reviewers: reviewerRows,
      builders: builderRows,
      authorTotals: totals,
    },
    notes,
  };
}

/**
 * The header's running dots (ticket 0519): live controllers and live checkout claims, and since
 * when nothing has run. Read-only; `GET /api/runner` stays `runnerStatus` alone.
 */
export function running(store: Store, reads: StatusReads = {}): RunningView {
  const status = runnerStatus(store, reads);
  const claims = listCheckouts(store.paths);
  const ended = claims.filter((c) => !c.live).map((c) => c.expiresAt);
  const sessionEnd = ended.length ? ended.reduce((a, b) => (b > a ? b : a)) : null;
  const lastAt = status.last?.at ?? null;
  const source =
    sessionEnd !== null && (lastAt === null || sessionEnd > lastAt)
      ? 'session'
      : lastAt !== null
        ? 'controller'
        : 'none';
  return {
    controllers: status.controllers
      .filter((c) => c.state === 'running')
      .sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))
      .map((c) => ({
        key: c.key,
        scope: c.scope,
        repo: c.repo,
        mode: c.mode,
        startedAt: c.startedAt,
        inFlight: c.inFlight,
      })),
    sessions: claims
      .filter((c) => c.live)
      .sort((a, b) => a.claimedAt.localeCompare(b.claimedAt))
      .map((c) => ({
        session: c.session,
        checkout: displayPath(c.root),
        claimedAt: c.claimedAt,
        // `expiresAt` is the later of the lease and the transcript's mtime, each plus the lease.
        activeAt: new Date(Date.parse(c.expiresAt) - c.leaseMinutes * 60_000).toISOString(),
      })),
    idle: {
      since: source === 'session' ? sessionEnd : lastAt,
      source,
      last: status.last,
    },
  };
}

export function repos(store: Store): string[] {
  return [...new Set(listJobs(store.db).map((j) => j.repo))].sort();
}

/** The head a carried review's PASS was given at (its source row's); null for a run review. */
export function carriedFromHead(reviews: readonly Review[], r: Review): string | null {
  if (r.carriedFromRound === null) return null;
  const source = reviews.find((x) => x.round === r.carriedFromRound && x.reviewer === r.reviewer);
  return source?.head ?? null;
}

function rounds(reviews: Review[], artifacts: Artifact[]): RoundView[] {
  const byId = new Map(artifacts.map((a) => [a.id, a.path]));
  const numbers = new Set<number>(reviews.map((r) => r.round));
  for (const a of artifacts) {
    const m = /^round-(\d+)\//.exec(a.path);
    if (m) numbers.add(Number(m[1]));
  }
  return [...numbers]
    .sort((a, b) => a - b)
    .map((round) => ({
      round,
      reviews: reviews
        .filter((r) => r.round === round)
        .map((r) => ({
          ...r,
          path: r.artifactId === null ? null : (byId.get(r.artifactId) ?? null),
          carriedFromHead: carriedFromHead(reviews, r),
        })),
      consolidated: artifacts.some((a) => a.path === `round-${String(round)}/consolidated.md`)
        ? `round-${String(round)}/consolidated.md`
        : null,
      blocking: blockingOf(artifacts, round),
    }));
}

export function assertJobId(id: string | undefined): string {
  if (!id || !JOB_ID.test(id)) throw new ValidationError(`Invalid job id: ${id ?? ''}`);
  return id;
}

/**
 * The only shapes orch writes logs under: `verification/<runId>/<checkId>.log` (ops/verify.ts) and
 * `ci/<sha7>/<name>.log` (ops/github.ts). The dashboard links only the hrefs `logLinks` builds
 * from it, so the client holds no copy of this rule.
 */
const LOG_PATH = /^(?:verification\/\d+|ci\/[0-9a-f]{7})\/[A-Za-z0-9._-]+\.log$/;

export function isLogPath(p: unknown): p is string {
  return (
    typeof p === 'string' && LOG_PATH.test(p) && !p.split('/').some((s) => s === '.' || s === '..')
  );
}

/**
 * Whether orch recorded `rel` as a log of this job: a check `outputPath` of one of its verification
 * runs, or a `failures[].log` of one of its `ci.observed` events. Payload values that are not
 * strings or not log-shaped never match.
 */
function recordedLog(store: Store, id: string, rel: string): boolean {
  if (!isLogPath(rel)) return false;
  const run = /^verification\/(\d+)\//.exec(rel);
  if (run) {
    const d = runDetail(store.db, Number(run[1]));
    return (
      d?.run.jobId === id &&
      (d.checks.some((c) => c.outputPath === rel) ||
        humanReviewRecords(store, id).some((r) => r.log === rel))
    );
  }
  return eventsOfTypes(store.db, id, ['ci.observed']).some((e) => {
    const failures = e.payload['failures'];
    return (
      Array.isArray(failures) &&
      failures.some((f: unknown) => {
        const log = typeof f === 'object' && f !== null ? (f as { log?: unknown }).log : undefined;
        return isLogPath(log) && log === rel;
      })
    );
  });
}

/**
 * Content of a registered artifact or a log orch recorded for the job; anything else under the
 * directory is not served. The file's real path must lie inside the real artifact directory, so a
 * junction or symlink cannot lead out of it.
 */
export function artifactContent(store: Store, id: string, relPath: string): string {
  const registered = listArtifacts(store.db, id).some((a) => a.path === relPath);
  if (!registered && !recordedLog(store, id, relPath)) {
    throw new ValidationError(`Artifact ${relPath} is not registered for ${id}.`);
  }
  return containedRead(store, id, relPath);
}

/** Reads a file of the job's artifact directory whose real path lies inside the real directory. */
function containedRead(store: Store, id: string, relPath: string): string {
  const dir = jobArtifactDir(id, store.paths);
  let root: string;
  let file: string;
  try {
    root = realpathSync(dir);
    file = realpathSync(join(dir, ...relPath.split('/')));
  } catch {
    throw new ValidationError(`Artifact ${relPath} is missing on disk.`);
  }
  if (!file.startsWith(root + sep)) {
    throw new ValidationError(`Artifact ${relPath} is outside the job's artifact directory.`);
  }
  try {
    return readFileSync(file, 'utf8');
  } catch {
    throw new ValidationError(`Artifact ${relPath} is missing on disk.`);
  }
}

/** The newest attachment with documented links; earlier ones are counted, not shown. */
function sessionView(events: Event[]): SessionView | null {
  const attachments = events.filter((e) => e.type === SESSION_EVENT);
  const last = attachments.at(-1);
  const ref = sessionOf(last);
  if (!last || !ref) return null;
  return {
    ...ref,
    attachedAt: last.createdAt,
    by: last.actor,
    links: sessionLinks(ref),
    previous: attachments.length - 1,
  };
}

/**
 * Every claude-code session attached to the job, newest first, one per ref: the only tie between a
 * job and a transcript. Read from all `session.attached` events, not the timeline's capped list.
 */
function claudeSessions(store: Store, id: string): ClaudeSession[] {
  return claudeSessionsOf(eventsOfTypes(store.db, id, [SESSION_EVENT]));
}

function claudeSessionsOf(attached: readonly Event[]): ClaudeSession[] {
  const out: ClaudeSession[] = [];
  for (const e of attached) {
    const s = sessionOf(e);
    if (s?.provider !== 'claude-code' || !UUID.test(s.ref) || out.some((x) => x.ref === s.ref)) {
      continue;
    }
    out.push({ ref: s.ref, attachedAt: e.createdAt });
  }
  return out;
}

/**
 * The Usage section: tokens per UTC hour over the last `hours` (24, 168, or 720) of every job,
 * archived included: recorded sessions from the database, the rest read live from the
 * transcripts of its claude-code sessions (a finished job's are recorded on that read). A job's
 * live span starts at its first claude-code attach and ends now, or at
 * `max(updatedAt, completedAt)` once finished.
 */
export function tokenUsage(store: Store, hours: string | null, at = Date.now()): UsageView {
  const range = USAGE_RANGES.find((r) => String(r) === hours);
  if (range === undefined) throw new UsageError('hours must be one of 24, 168, or 720');
  const jobs = listJobs(store.db).flatMap((j) => {
    const attached = eventsOfTypes(store.db, j.id, [SESSION_EVENT]);
    // Newest attach per ref, ordered oldest first.
    const sessions = claudeSessionsOf(attached).sort((a, b) =>
      a.attachedAt < b.attachedAt ? -1 : a.attachedAt > b.attachedAt ? 1 : 0,
    );
    // The first attach of any claude-code session (events are newest first); none: no live span.
    const firstAttach = attached
      .filter((e) => sessionOf(e)?.provider === 'claude-code')
      .reduce((t, e) => Math.min(t, Date.parse(e.createdAt)), Infinity);
    const terminal = TERMINAL_STATUSES.includes(j.status);
    const end = spanEnd(j, terminal, at);
    return [
      {
        id: j.id,
        title: j.title,
        refs: sessions.map((s) => s.ref),
        start: firstAttach,
        end,
        terminal,
      },
    ];
  });
  const stored = storedUsage(store, jobs, range, at);
  return readTokenUsage(claudeHome(), jobs, range, at, {}, stored);
}

/** The Session tab: the bounded tail of the newest attached claude-code session's transcript. */
export function sessionLog(store: Store, id: string): SessionLogView {
  getJob(store.db, id);
  // What the job's own session runs (the /factory skill); never an instruction to the dashboard user.
  const attach = `orch job session attach ${id} --provider claude-code`;
  return readSessionLog(claudeHome(), claudeSessions(store, id)[0]?.ref ?? null, attach);
}

/**
 * The readiness grade for the job's repository and base branch. Reads Git and GitHub; writes
 * nothing. With the dashboard's `caches`, a grade is reused for `REPO_READ_TTL_MS`.
 */
export function readiness(store: Store, id: string, caches?: ReadCaches): ReadinessView {
  const job = getJob(store.db, id);
  return {
    grade: through(
      caches?.repo,
      `readiness:${job.repoPath}:${job.baseBranch}`,
      () => gradedReadiness(job.repoPath, undefined, job.baseBranch).grade,
    ),
  };
}

/**
 * The job page. Its Git reads (the plan, base conflicts, review status, merge history) are
 * reused for `JOB_READ_TTL_MS` with the dashboard's `caches`, until the job row changes.
 */
export function detail(store: Store, id: string, caches?: ReadCaches): JobDetailView {
  const job = getJob(store.db, id);
  const artifacts = listArtifacts(store.db, id);
  const reviews = listReviews(store.db, id);
  const events = listEvents(store.db, id, TIMELINE_EVENTS);
  const contents: Record<string, string> = {};
  for (const a of artifacts) {
    // Acceptance files may be binary; the panel reads them from their own route.
    if (a.bytes > INLINE_LIMIT || isAcceptancePath(a.path)) continue;
    try {
      contents[a.path] = artifactContent(store, id, a.path);
    } catch {
      /* missing on disk: shown as absent */
    }
  }
  // What GitHub shows is ci/pr-body.md (`writeReceipt`), unless GitHub refused the edit.
  let published: string | null = null;
  if (!receiptFailure(store, id)) {
    try {
      const body = containedRead(store, id, 'ci/pr-body.md');
      if (Buffer.byteLength(body) <= INLINE_LIMIT) published = body;
    } catch {
      /* never written: the draft below */
    }
  }
  const draft = contents['pr.md'];
  const prBody =
    published !== null
      ? { text: published, published: true }
      : draft !== undefined
        ? { text: draft, published: false }
        : null;
  const git = through(caches?.job, jobKey('detail', job), () => {
    let plan = null;
    let planError: string | null = null;
    try {
      plan = planJob(store, id);
    } catch (err) {
      planError = (err as Error).message;
    }
    return {
      plan,
      planError,
      conflicts: baseConflicts(store, job, plan?.worktree ?? null),
      // The plan's value when there is one: the policy is read from Git once per call.
      review: plan?.humanReview ?? humanReviewStatus(store, job, job.ciHead),
      merge: mergeView(store, job, plan?.worktree ?? null),
    };
  });
  const { plan, planError, conflicts, review, merge } = git;
  const state = liveness(job);
  const failures = runFailures(store, id);
  const verificationRuns = listRuns(store.db, id).map((run) => ({
    ...run,
    checks: listChecks(store.db, run.id),
    failures: failures.get(run.id) ?? [],
  }));
  const evidence = {
    events: latestEventsByJob(store.db, [id], BLOCKER_EVENTS).get(id) ?? new Map<string, Event>(),
    artifacts,
    latestRun: verificationRuns[0] ?? null,
    waitingOn: waitingOn(store.db, job),
  };
  // Without a readable worktree HEAD there is nothing to compare the verdict against.
  const ci = ciView(job, evidence.events, plan?.worktree?.head ?? undefined);
  const actions = allowedActions(
    job,
    plan?.verification?.policy.authorization === 'required',
    ci.completion,
    conflicts,
    currentChoices(store, job) !== null,
    mergeRecordedFor(store.db, [id]).has(id),
  );
  const human = needsHuman(
    store,
    job,
    actions,
    undefined,
    plan?.verification?.policy.candidateError ?? null,
  );
  const finish = jobFinish(store, job);
  // Uncapped: on a long job the push falls out of the timeline window (ticket 0079).
  const pushes = eventsOfTypes(store.db, id, ['branch.pushed']);
  // Before the push there is no event yet: the plan's skip, where the delivery gate accepts it.
  // Not once a passed run is recorded at that head (`shownSkip`).
  const skipped = shownSkip(
    (acceptsSkip(job.stage) ? plan?.verification?.skip : null) ??
      skippedRunFor(store, id, plan?.worktree?.head ?? job.ciHead),
    verificationRuns,
  );
  const drawn = drawnModelsOf(eventsOfTypes(store.db, id, ['models.drawn']));
  const verified = verifiedRun(store, job, verificationRuns).run;
  const phase = prPhase(job, ci.completion, ci.outcome);
  return {
    job: safeJob(job),
    models:
      drawn &&
      Object.fromEntries(Object.entries(drawn).filter(([role]) => roleInMode(role, job.mode))),
    verifiedRun: verified
      ? { id: verified.id, status: verified.status, head: verified.head }
      : null,
    liveness: state,
    outcome: outcomeOf(state, job, ci.completion),
    artifacts,
    contents,
    prBody,
    rounds: rounds(reviews, artifacts),
    events,
    eventsCapped: events.length >= TIMELINE_EVENTS,
    plan,
    planError,
    verificationRuns,
    verificationSkip: skipped && skipLine(job, skipped, false),
    verificationSkipRun: skipped?.run ?? null,
    blocker: blockerOf(job, state, evidence),
    ci,
    progress: progressOf(job, evidence.events, artifacts),
    // Uncapped, oldest first: the first stage survives any number of later events.
    timeline: timelineOf(eventsOfTypes(store.db, id, TIMELINE_TYPES).reverse()),
    flake: plan ? plan.flake : (currentFlakes(store).get(id) ?? null),
    prPhase: phase,
    humanReview: {
      ...review,
      mergeWaits: review.declared && review.required && phase === 'ready-to-merge',
    },
    actions,
    choices: human?.choices ?? null,
    needed: human?.needed ?? null,
    brief: human?.brief ?? null,
    afterAction: human === null ? null : afterAction(store, job),
    finish,
    finishOptions:
      finish === null || job.ticketId === null ? [] : finishOptions(job.ticketId, finish),
    filedTickets: ticketsFiledBy(store.db, id).map((t) => ({ ...t, key: ticketKey(t.id) })),
    conflicts,
    links: {
      vscode: job.worktreePath ? vscodeLink(job.worktreePath) : null,
      checkout: vscodeLink(job.repoPath),
      pr: httpUrl(job.prUrl),
      repo: githubRepo(job.repo),
      branch: branchLink(job, pushes.length > 0),
      branchUnpushed: !job.prUrl && pushes.length === 0 && githubRepo(job.repo) !== null,
      pushedHeads: pushes.flatMap((e) =>
        typeof e.payload['head'] === 'string' ? [e.payload['head']] : [],
      ),
      logs: logLinks(id, [
        ...verificationRuns.flatMap((r) => r.checks.map((c) => c.outputPath)),
        ...ci.failures.map((f) => f.log),
        review.log,
      ]),
    },
    session: sessionView(events),
    claudeSessions: claudeSessions(store, id),
    resume: resumeOf(job, state),
    resumeCommand: `orch factory resume ${id} --session <name>`,
    supersedes: predecessorsOf(store.db, id).map((j) => j.id),
    merge,
    acceptance: acceptanceView(store, job),
  };
}

/**
 * The branch on the web host, derived from the repository identity or the PR URL (no network
 * call). Only once the branch is known to be on the remote: a recorded PR or a `branch.pushed`
 * event (the only push orch makes); before that the link would be a 404.
 */
function branchLink(job: Job, pushed: boolean): string | null {
  if (!job.branch || (!job.prUrl && !pushed)) return null;
  const base =
    githubRepo(job.repo) ??
    /^(https?:\/\/[^/]+\/[^/]+\/[^/]+)\/pull\/\d+/.exec(job.prUrl ?? '')?.[1] ??
    null;
  return base && `${base}/tree/${job.branch.split('/').map(encodeURIComponent).join('/')}`;
}

/** The artifact route of each log-shaped path, each segment encoded; other paths get none. */
function logLinks(id: string, paths: unknown[]): Record<string, string> {
  return Object.fromEntries(
    paths
      .filter(isLogPath)
      .map((p) => [
        p,
        `/api/jobs/${id}/artifacts/${p.split('/').map(encodeURIComponent).join('/')}`,
      ]),
  );
}

/** `https://github.com/<owner>/<repo>` for a github.com identity; null for any other remote. */
function githubRepo(repo: string): string | null {
  return /^github\.com\/[^/]+\/[^/]+$/.test(repo) ? `https://${repo}` : null;
}

/** The URL itself when it parses with an http(s) scheme, else null; stored URLs are not trusted. */
function httpUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

function vscodeLink(dir: string): string {
  return `vscode://file/${dir.split('\\').join('/')}`;
}

/** Validate an action request body from the network before it reaches the domain layer. */
export function parseAction(body: unknown): ActionRequest & { to?: Stage } {
  const b = objectBody(body, [
    'action',
    'reason',
    'force',
    'to',
    'choice',
    'content',
    'item',
    'digest',
    'answer',
  ]);
  const action = b['action'];
  if (typeof action !== 'string' || !DASHBOARD_ACTIONS.includes(action as DashboardAction)) {
    throw new ValidationError(`action must be one of ${DASHBOARD_ACTIONS.join(', ')}`);
  }
  const out: ActionRequest & { to?: Stage } = { action: action as DashboardAction };
  if (b['reason'] !== undefined) {
    if (typeof b['reason'] !== 'string' || b['reason'].length > 500) {
      throw new ValidationError('reason must be a string of at most 500 characters');
    }
    out.reason = b['reason'];
  }
  if (b['force'] !== undefined) {
    if (typeof b['force'] !== 'boolean') throw new ValidationError('force must be a boolean');
    out.force = b['force'];
  }
  if (b['to'] !== undefined) {
    if (typeof b['to'] !== 'string' || !STAGES.includes(b['to'] as Stage)) {
      throw new ValidationError(`to must be one of ${STAGES.join(', ')}`);
    }
    out.to = b['to'] as Stage;
  }
  const choice = b['choice'];
  if ((choice !== undefined) !== (action === 'answer')) {
    throw new ValidationError('choice is required with action answer, and only with it');
  }
  if (choice !== undefined) {
    if (typeof choice !== 'number' || !Number.isInteger(choice) || choice < 0) {
      throw new ValidationError('choice must be a non-negative integer');
    }
    out.choice = choice;
  }
  const content = b['content'];
  if ((content !== undefined) !== (action === 'edit-spec')) {
    throw new ValidationError('content is required with action edit-spec, and only with it');
  }
  if (content !== undefined) {
    if (typeof content !== 'string') throw new ValidationError('content must be a string');
    out.content = content;
  }
  // The acceptance panel's answers: the item, the digest it was shown with, a question's own answer.
  const decides = action === 'accept-item' || action === 'reject-item';
  for (const key of ['item', 'digest', 'answer'] as const) {
    const value = b[key];
    if (value === undefined) continue;
    if (!decides || (key === 'answer' && action !== 'reject-item')) {
      throw new ValidationError(`${key} does not go with action ${action}`);
    }
    if (typeof value !== 'string' || value === '' || value.length > 1000) {
      throw new ValidationError(`${key} must be a non-empty string of at most 1000 characters`);
    }
    out[key] = value;
  }
  if (decides && (out.item === undefined || out.digest === undefined)) {
    throw new ValidationError(`item and digest are required with action ${action}`);
  }
  return out;
}

/** A JSON object body with no keys outside `allowed`. */
function objectBody(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError('Body must be a JSON object.');
  }
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) {
    if (!allowed.includes(k)) throw new ValidationError(`Unknown field: ${k}`);
  }
  return b;
}

/** A JSON object body with only `allowed` keys, every one of them present. */
function exactly(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  const b = objectBody(body, allowed);
  for (const k of allowed) if (!(k in b)) throw new ValidationError(`Missing field: ${k}`);
  return b;
}

/** `POST /api/controllers/stop`: `{ action: 'stop', which: 'next'|'now', slot: <key>|null }`. */
export function parseStop(body: unknown): StopRequestBody {
  const b = exactly(body, ['action', 'which', 'slot']);
  if (b['action'] !== 'stop') throw new ValidationError('action must be stop');
  const which = b['which'];
  if (which !== 'next' && which !== 'now') throw new ValidationError('which must be next or now');
  const slot = b['slot'];
  if (slot !== null && (typeof slot !== 'string' || slot.length > 64)) {
    throw new ValidationError('slot must be a slot key or null');
  }
  return { action: 'stop', which, slot };
}

/** `POST /api/repos/merge`: `{ repo: <identity>, enabled: boolean }`. */
export function parseRepoMerge(body: unknown): RepoMergeBody {
  const b = exactly(body, ['repo', 'enabled']);
  const repo = b['repo'];
  if (typeof repo !== 'string' || repo === '' || repo.length > 200) {
    throw new ValidationError('repo must be a repository identity');
  }
  if (typeof b['enabled'] !== 'boolean') throw new ValidationError('enabled must be a boolean');
  return { repo, enabled: b['enabled'] };
}

/** `POST /api/repos/pause`: `{ repo: <identity>, paused: boolean }`; anything else is a 400. */
export function parseRepoPause(body: unknown): RepoPauseBody {
  const bad = new UsageError('Body must be { repo: <repository identity>, paused: <boolean> }');
  let b: Record<string, unknown>;
  try {
    b = exactly(body, ['repo', 'paused']);
  } catch {
    throw bad;
  }
  const { repo, paused } = b;
  if (typeof repo !== 'string' || repo === '' || repo.length > 200 || typeof paused !== 'boolean') {
    throw bad;
  }
  return { repo, paused };
}

/** `POST /api/jobs/archive`: `{ days: <integer of at least 1> }`. */
export function parseBulkArchive(body: unknown): BulkArchiveBody {
  const days = exactly(body, ['days'])['days'];
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 100_000) {
    throw new ValidationError('days must be an integer of at least 1');
  }
  return { days };
}

export function act(store: Store, id: string, body: unknown): ActionResponse {
  const req = parseAction(body);
  const r = dashboardAction(store, id, {
    action: req.action,
    reason: req.reason,
    force: req.force,
    to: req.to,
    choice: req.choice,
    content: req.content,
    item: req.item,
    digest: req.digest,
    answer: req.answer,
  });
  return r.resumeCommand
    ? { job: r.job, message: r.message, resumeCommand: r.resumeCommand }
    : { job: r.job, message: r.message };
}
