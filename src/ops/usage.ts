/**
 * Usage report for a job: what the recorded events, reviews, and verification runs measure
 * about where the job's time went. Wall-clock per stage visit and per reviewer run, the models
 * the plan assigned, verification time, CI repairs and re-runs. Token counts and money are not
 * measured here, and the report says so instead of estimating; the dashboard Usage section sums
 * tokens from transcripts.
 */
import { drawnModelsOf, type Fallback, fallbacksOf, resolveRoles } from '../core/roles.ts';
import type { JobMode, Stage } from '../core/workflow.ts';
import type { Store } from '../storage/client.ts';
import { listEvents } from '../storage/events.ts';
import { getJob, listReviews } from '../storage/jobs.ts';
import type { Event } from '../storage/schema.ts';
import { listChecks, listRuns } from '../storage/verification.ts';
import { loadConfig } from './factory.ts';

export interface StageVisit {
  stage: Stage;
  /** Review round in effect during the visit (0 before the first review). */
  round: number;
  startedAt: string;
  /** Null while the visit is still open (the stage is running or was abandoned). */
  endedAt: string | null;
  /** How the visit ended: stage.completed, stage.failed, job.blocked, job.reworked, ... */
  endedBy: string | null;
  durationMs: number | null;
}

export interface ReviewerRun {
  round: number;
  reviewer: string;
  /**
   * The model the review row recorded (the role's draw, or its fallback at the time); for a row
   * without one, the role's current model.
   */
  configuredModel: string | null;
  verdict: string | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
}

export interface UsageReport {
  jobId: string;
  /** `fast` jobs visit only build, pr, and ci (core/workflow.ts JOB_MODES). */
  mode: JobMode;
  /** From job creation to completion, or to now while unfinished. */
  wallMs: number;
  stages: StageVisit[];
  /** Closed-visit time per stage. */
  stageMs: Partial<Record<Stage, number>>;
  reviews: ReviewerRun[];
  reviewMs: number;
  /**
   * `totalMs` sums check durations (execution); `waitMs` sums the `waitedMs` the job's
   * `verification.started` events recorded for the machine-wide lock (0 for older events).
   */
  verification: { runs: number; checks: number; totalMs: number; waitMs: number };
  ci: { repairs: number; reruns: number; observations: number };
  /** What is not measured, stated rather than estimated. */
  tokens: { measured: false; reason: string };
  /** Role to its model now: the draw, or its latest fallback. */
  models: Record<string, string>;
  /** The job's `models.fallback` events, oldest first; empty when every role ran its draw. */
  fallbacks: Fallback[];
}

/** Events that close a stage visit. */
export const ENDS = new Set([
  'stage.completed',
  'stage.failed',
  'job.blocked',
  'job.reworked',
  'job.cancelled',
  'job.interrupted',
]);

const ms = (from: string, to: string) => Math.max(0, Date.parse(to) - Date.parse(from));

/** Pairs each `stage.started` with the next event in `ENDS`; reused by the Agents read model. */
export function visits(events: Event[]): StageVisit[] {
  const out: StageVisit[] = [];
  let round = 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e) continue;
    if (e.type === 'stage.completed' && e.payload['stage'] === 'build') round += 1;
    if (e.type !== 'stage.started') continue;
    const end = events.slice(i + 1).find((x) => ENDS.has(x.type));
    out.push({
      stage: e.payload['stage'] as Stage,
      round,
      startedAt: e.createdAt,
      endedAt: end?.createdAt ?? null,
      endedBy: end?.type ?? null,
      durationMs: end ? ms(e.createdAt, end.createdAt) : null,
    });
  }
  return out;
}

export function jobUsage(store: Store, id: string): UsageReport {
  const job = getJob(store.db, id);
  const events = listEvents(store.db, id, 10_000);
  const fallbacks = fallbacksOf(events);
  const roles = resolveRoles(loadConfig(store), id, drawnModelsOf(events), fallbacks);
  const models = Object.fromEntries(roles.map((r) => [r.name, r.model]));
  const stages = visits(events);
  const stageMs: Partial<Record<Stage, number>> = {};
  for (const v of stages) {
    if (v.durationMs !== null) stageMs[v.stage] = (stageMs[v.stage] ?? 0) + v.durationMs;
  }
  // A carried row is a recording, not a reviewer run.
  const ran = listReviews(store.db, id).filter((r) => r.carriedFromRound === null);
  const reviews: ReviewerRun[] = ran.map((r) => ({
    round: r.round,
    reviewer: r.reviewer,
    configuredModel: r.model ?? models[r.reviewer] ?? null,
    verdict: r.verdict,
    startedAt: r.createdAt,
    completedAt: r.completedAt,
    durationMs: r.completedAt ? ms(r.createdAt, r.completedAt) : null,
  }));
  const runs = listRuns(store.db, id);
  let checks = 0;
  let totalMs = 0;
  for (const run of runs) {
    for (const c of listChecks(store.db, run.id)) {
      checks += 1;
      totalMs += c.durationMs ?? 0;
    }
  }
  const waitMs = events
    .filter((e) => e.type === 'verification.started')
    .reduce((a, e) => {
      const w = e.payload['waitedMs'];
      return a + (typeof w === 'number' && w > 0 ? w : 0);
    }, 0);
  return {
    jobId: id,
    mode: job.mode,
    wallMs: ms(job.createdAt, job.completedAt ?? new Date().toISOString()),
    stages,
    stageMs,
    reviews,
    reviewMs: reviews.reduce((a, r) => a + (r.durationMs ?? 0), 0),
    verification: { runs: runs.length, checks, totalMs, waitMs },
    ci: {
      repairs: job.ciRepairs,
      reruns: events.filter((e) => e.type === 'ci.rerun' && e.payload['ok'] === true).length,
      observations: events.filter((e) => e.type === 'ci.observed').length,
    },
    tokens: {
      measured: false,
      reason:
        'Claude Code does not expose subagent token counts or cost to the coordinating session or ' +
        'to orch through a supported interface; durations and configured models are the measured ' +
        'cost drivers here. Tokens per hour and per job, read from the Claude Code transcripts, ' +
        'are in the dashboard Usage section (orch ui, #/usage). See decision 61 and decision ' +
        '2026-11-24-dashboard-token-usage-from-transcripts under docs/decisions/.',
    },
    models,
    fallbacks,
  };
}
