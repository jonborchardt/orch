/**
 * Verification runs, their checks, base integrations, and the authorized policy snapshot. Every
 * write is an owner mutation through `mutate` in jobs.ts, so a revoked token stops the record
 * mid-run and the run stays `running` (which never counts as evidence).
 */
import { and, desc, eq, inArray, max, sql } from 'drizzle-orm';

import { NotFoundError, ValidationError } from '../core/errors.ts';
import { type Flake, FLAKY_EVENT } from '../core/flake.ts';

import type {
  CheckStatus,
  IntegrationStatus,
  PolicySource,
  RunStatus,
  VerificationCheckSpec,
  VerificationPolicy,
} from '../core/verification.ts';
import { type ActionSource, attribution, type ChoiceTaken } from '../core/workflow.ts';
import type { Db, Store } from './client.ts';
import { type Auth, mutate, mutateReturning } from './jobs.ts';
import {
  events,
  type Integration,
  integrations,
  type Job,
  jobs,
  type RegressionRun,
  regressionRuns,
  type VerificationCheck,
  type VerificationFailure,
  verificationFailures,
  type VerificationRun,
  verificationChecks,
  verificationRuns,
} from './schema.ts';

function must<T>(row: T | undefined, what: string): T {
  if (row === undefined) throw new NotFoundError(`${what} not found`);
  return row;
}

export interface StartRunInput extends Auth {
  head: string;
  tree: string;
  dirty: string[];
  configFingerprint: string;
  policySource: PolicySource;
  policyHead: string | null;
  checks: VerificationCheckSpec[];
  /** How long the run waited for the verify lock, added to `verification.started` (evidence). */
  wait?: { requestedAt: string; waitedMs: number; waiters: number } | undefined;
  /** The failed run this one reruns under the same lock hold, and why (`busyReason`). */
  rerun?: { runId: number; reason: string } | undefined;
}

export interface RunDetail {
  run: VerificationRun;
  checks: VerificationCheck[];
}

/** Row up the run and every expected check (pending) before anything executes. */
export function startRun(store: Store, id: string, input: StartRunInput): RunDetail {
  return mutateReturning(store, id, input, (job, tx, ts) => {
    // A previous run that never finished is now known to be interrupted.
    tx.update(verificationRuns)
      .set({ status: 'interrupted', completedAt: ts })
      .where(and(eq(verificationRuns.jobId, id), eq(verificationRuns.status, 'running')))
      .run();
    const run = tx
      .insert(verificationRuns)
      .values({
        jobId: id,
        head: input.head,
        tree: input.tree,
        dirty: input.dirty,
        configFingerprint: input.configFingerprint,
        policySource: input.policySource,
        policyHead: input.policyHead,
        status: 'running',
        actor: job.ownerSession,
        startedAt: ts,
      })
      .returning()
      .get();
    const checks = input.checks.map((c) =>
      tx
        .insert(verificationChecks)
        .values({
          runId: run.id,
          checkId: c.id,
          command: c.command,
          args: c.args,
          cwd: c.cwd,
          required: c.required,
          timeoutMs: c.timeoutMs,
          status: 'pending',
        })
        .returning()
        .get(),
    );
    return {
      patch: {},
      events: [
        {
          type: 'verification.started',
          payload: {
            runId: run.id,
            head: input.head,
            configFingerprint: input.configFingerprint,
            checks: input.checks.map((c) => c.id),
            ...input.wait,
            ...(input.rerun ? { rerunOf: input.rerun.runId, rerunReason: input.rerun.reason } : {}),
          },
        },
      ],
      value: { run, checks },
    };
  });
}

export interface CheckResult {
  status: CheckStatus;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  exitCode: number | null;
  signal: string | null;
  outputPath: string | null;
  outputSha256: string | null;
  truncated: boolean;
  error: string | null;
  testsPassed?: number | null;
  testsFailed?: number | null;
  testsSkipped?: number | null;
}

export function recordCheck(
  store: Store,
  id: string,
  auth: Auth,
  checkRowId: number,
  result: CheckResult,
): VerificationCheck {
  return mutateReturning(store, id, auth, (_job, tx) => {
    const run = tx
      .select({ id: verificationRuns.id, status: verificationRuns.status })
      .from(verificationChecks)
      .innerJoin(verificationRuns, eq(verificationRuns.id, verificationChecks.runId))
      .where(eq(verificationChecks.id, checkRowId))
      .get();
    if (run && run.status !== 'running') throw superseded(run.id, run.status);
    return {
      patch: {},
      events: [],
      value: must(
        tx
          .update(verificationChecks)
          .set(result)
          .where(eq(verificationChecks.id, checkRowId))
          .returning()
          .get(),
        `verification check ${String(checkRowId)}`,
      ),
    };
  });
}

/**
 * A run that is no longer `running` keeps its record: a newer `orch verify` marked it
 * interrupted, and the late process must not rewrite that history (its log is already saved).
 */
function superseded(runId: number, status: RunStatus): ValidationError {
  return new ValidationError(
    `Verification run ${String(runId)} is ${status}, not running (a newer orch verify superseded it); ` +
      'its result is not recorded. The newest run is the one that counts.',
  );
}

export function finishRun(
  store: Store,
  id: string,
  auth: Auth,
  runId: number,
  status: Exclude<RunStatus, 'running'>,
  /** The machine load the run ran under, added to `verification.completed` (evidence). */
  load?: unknown,
): VerificationRun {
  return mutateReturning(store, id, auth, (_job, tx, ts) => {
    const run = must(
      tx.select().from(verificationRuns).where(eq(verificationRuns.id, runId)).get(),
      `verification run ${String(runId)}`,
    );
    if (run.status !== 'running') throw superseded(runId, run.status);
    return {
      patch: {},
      events: [
        // JSON storage drops an undefined `load`, as `startRun` relies on for `wait`.
        { type: 'verification.completed', payload: { runId, status, load } },
      ],
      value: must(
        tx
          .update(verificationRuns)
          .set({ status, completedAt: ts })
          .where(and(eq(verificationRuns.id, runId), eq(verificationRuns.status, 'running')))
          .returning()
          .get(),
        `verification run ${String(runId)}`,
      ),
    };
  });
}

/**
 * Label a failed run as a likely flake. A label only: the run row is untouched. A run is flagged
 * at most once; the job's existing `verification.flaky` events decide, read in this transaction.
 */
export function markFlaky(
  store: Store,
  id: string,
  auth: Auth,
  flake: Omit<Flake, 'at' | 'sharedWith'> & { tree: string },
): boolean {
  return mutateReturning(store, id, auth, (_job, tx) => {
    const done = tx
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.jobId, id), eq(events.type, FLAKY_EVENT)))
      .all()
      .some((e) => e.payload['runId'] === flake.runId);
    return {
      patch: {},
      events: done ? [] : [{ type: FLAKY_EVENT, payload: { ...flake } }],
      value: !done,
    };
  });
}

/** Every run of every job, oldest first (the metrics read model filters by job). */
export function allRuns(db: Db): VerificationRun[] {
  return db.select().from(verificationRuns).orderBy(verificationRuns.id).all();
}

/** Every base integration of every job, oldest first. */
export function allIntegrations(db: Db): Integration[] {
  return db.select().from(integrations).orderBy(integrations.id).all();
}

export function listRuns(db: Db, jobId: string): VerificationRun[] {
  return db
    .select()
    .from(verificationRuns)
    .where(eq(verificationRuns.jobId, jobId))
    .orderBy(desc(verificationRuns.id))
    .all();
}

/** Newest run per job, optionally of one status (checks not loaded); one query for the whole board. */
export function latestRunsByJob(
  db: Db,
  jobIds: readonly string[],
  status?: VerificationRun['status'],
): Map<string, VerificationRun> {
  const out = new Map<string, VerificationRun>();
  if (jobIds.length === 0) return out;
  // Only the highest id per job is read (`verification_runs_job_idx` answers the max).
  const newest = db
    .select({ id: max(verificationRuns.id) })
    .from(verificationRuns)
    .where(
      and(
        inArray(verificationRuns.jobId, [...jobIds]),
        status ? eq(verificationRuns.status, status) : undefined,
      ),
    )
    .groupBy(verificationRuns.jobId);
  const rows = db.select().from(verificationRuns).where(inArray(verificationRuns.id, newest)).all();
  for (const r of rows) out.set(r.jobId, r);
  return out;
}

export function listChecks(db: Db, runId: number): VerificationCheck[] {
  return db
    .select()
    .from(verificationChecks)
    .where(eq(verificationChecks.runId, runId))
    .orderBy(verificationChecks.id)
    .all();
}

/**
 * Passed runs of any job in `repo` under policy `fingerprint`, newest first, at most `limit`, with
 * their checks: the candidates for a job's base run (ops/verify.ts filters them by ancestry).
 */
export function baseRunCandidates(
  db: Db,
  repo: string,
  fingerprint: string,
  limit: number,
): RunDetail[] {
  return db
    .select({ run: verificationRuns })
    .from(verificationRuns)
    .innerJoin(jobs, eq(jobs.id, verificationRuns.jobId))
    .where(
      and(
        eq(jobs.repo, repo),
        eq(verificationRuns.status, 'passed'),
        eq(verificationRuns.configFingerprint, fingerprint),
      ),
    )
    .orderBy(desc(verificationRuns.id))
    .limit(limit)
    .all()
    .map(({ run }) => ({ run, checks: listChecks(db, run.id) }));
}

export function runDetail(db: Db, runId: number): RunDetail | undefined {
  const run = db.select().from(verificationRuns).where(eq(verificationRuns.id, runId)).get();
  return run ? { run, checks: listChecks(db, runId) } : undefined;
}

export function latestRun(db: Db, jobId: string): RunDetail | undefined {
  const run = listRuns(db, jobId)[0];
  return run ? { run, checks: listChecks(db, run.id) } : undefined;
}

/** A human accepted the worktree's factory.json at `head` as this job's policy; `by` is who. */
export function authorizePolicy(
  store: Store,
  id: string,
  auth: Auth,
  policy: VerificationPolicy,
  head: string,
  fingerprint: string,
  by: { source: ActionSource; choice?: ChoiceTaken | undefined },
): Job {
  return mutate(store, id, auth, () => ({
    patch: { policy, policyHead: head },
    events: [{ type: 'policy.authorized', payload: { head, fingerprint, ...attribution(by) } }],
  }));
}

export interface StartIntegrationInput extends Auth {
  fromHead: string;
  baseRef: string;
  baseSha: string;
  mergeBase: string | null;
  decisionHead: string | null;
  verificationRunId: number | null;
}

export function startIntegration(
  store: Store,
  id: string,
  input: StartIntegrationInput,
): Integration {
  return mutateReturning(store, id, input, (_job, tx, ts) => {
    const row = tx
      .insert(integrations)
      .values({
        jobId: id,
        status: 'started',
        fromHead: input.fromHead,
        baseRef: input.baseRef,
        baseSha: input.baseSha,
        mergeBase: input.mergeBase,
        decisionHead: input.decisionHead,
        verificationRunId: input.verificationRunId,
        startedAt: ts,
      })
      .returning()
      .get();
    return {
      patch: {},
      events: [
        {
          type: 'integration.started',
          payload: { integrationId: row.id, fromHead: input.fromHead, baseSha: input.baseSha },
        },
      ],
      value: row,
    };
  });
}

export interface FinishIntegrationInput {
  status: Exclude<IntegrationStatus, 'started'>;
  resultHead: string | null;
  conflicts: string[];
  changedFiles: string[];
  material: string[];
}

export function finishIntegration(
  store: Store,
  id: string,
  auth: Auth,
  integrationId: number,
  input: FinishIntegrationInput,
): Integration {
  return mutateReturning(store, id, auth, (_job, tx, ts) => ({
    patch: {},
    events: [{ type: 'integration.completed', payload: { integrationId, ...input } }],
    value: must(
      tx
        .update(integrations)
        .set({ ...input, completedAt: ts })
        .where(eq(integrations.id, integrationId))
        .returning()
        .get(),
      `integration ${String(integrationId)}`,
    ),
  }));
}

export function listIntegrations(db: Db, jobId: string): Integration[] {
  return db
    .select()
    .from(integrations)
    .where(eq(integrations.jobId, jobId))
    .orderBy(desc(integrations.id))
    .all();
}

export type RegressionInput = Omit<RegressionRun, 'id' | 'jobId' | 'completedAt'>;

/** One bug-fix regression attempt, recorded once it finished; `verificationStatus` gates on it. */
export function recordRegression(
  store: Store,
  id: string,
  auth: Auth,
  input: RegressionInput,
): RegressionRun {
  return mutateReturning(store, id, auth, (_job, tx, ts) => {
    const row = tx
      .insert(regressionRuns)
      .values({ ...input, jobId: id, completedAt: ts })
      .returning()
      .get();
    return {
      patch: {},
      events: [
        {
          type: 'verification.regression',
          payload: { regressionId: row.id, runId: row.runId, status: row.status },
        },
      ],
      value: row,
    };
  });
}

/** The newest regression attempt recorded for this job at `head` under policy `fingerprint`. */
export function latestRegression(
  db: Db,
  jobId: string,
  head: string,
  fingerprint: string,
): RegressionRun | undefined {
  return db
    .select()
    .from(regressionRuns)
    .where(
      and(
        eq(regressionRuns.jobId, jobId),
        eq(regressionRuns.head, head),
        eq(regressionRuns.configFingerprint, fingerprint),
      ),
    )
    .orderBy(desc(regressionRuns.id))
    .get();
}

export type FailureInput = Omit<VerificationFailure, 'id'>;

/**
 * Record the failing tests of a failed run; a row already there is left alone. Returns how many
 * were added. Derived from saved logs, a label only: no job row, run row, or event is written, so
 * it takes no token.
 */
export function recordFailures(db: Db, rows: readonly FailureInput[]): number {
  let added = 0;
  // In slices, so a log full of failures stays under SQLite's bound-parameter limit.
  for (let i = 0; i < rows.length; i += 500) {
    added += db
      .insert(verificationFailures)
      .values(rows.slice(i, i + 500))
      .onConflictDoNothing()
      .returning({ id: verificationFailures.id })
      .all().length;
  }
  return added;
}

/** A recorded failure with what classifying it needs from its run and job. */
export interface FailureRow {
  runId: number;
  jobId: string;
  repo: string;
  repoPath: string;
  check: string;
  file: string;
  name: string;
  changed: boolean | null;
  head: string;
  tree: string;
  configFingerprint: string;
  policySource: PolicySource;
  policyHead: string | null;
  /** When the run finished. */
  at: string;
}

/** Every recorded failure of every job, oldest first. */
export function allFailures(db: Db): FailureRow[] {
  return db
    .select({
      runId: verificationFailures.runId,
      jobId: verificationRuns.jobId,
      repo: jobs.repo,
      repoPath: jobs.repoPath,
      check: verificationFailures.checkId,
      file: verificationFailures.file,
      name: verificationFailures.name,
      changed: verificationFailures.changed,
      head: verificationRuns.head,
      tree: verificationRuns.tree,
      configFingerprint: verificationRuns.configFingerprint,
      policySource: verificationRuns.policySource,
      policyHead: verificationRuns.policyHead,
      at: sql<string>`coalesce(${verificationRuns.completedAt}, ${verificationRuns.startedAt})`,
    })
    .from(verificationFailures)
    .innerJoin(verificationRuns, eq(verificationRuns.id, verificationFailures.runId))
    .innerJoin(jobs, eq(jobs.id, verificationRuns.jobId))
    .orderBy(verificationFailures.id)
    .all();
}
