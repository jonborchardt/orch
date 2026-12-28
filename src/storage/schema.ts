/**
 * Database schema. The single source of truth; `npm run db:generate` turns changes into
 * versioned SQL migrations under `drizzle/`. Never edit generated SQL by hand.
 */
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

import type {
  CheckStatus,
  IntegrationStatus,
  PolicySource,
  RegressionStatus,
  RunStatus,
  VerificationPolicy,
} from '../core/verification.ts';
import type {
  CauseCategory,
  CauseStatus,
  Classified,
  LinkKind,
  Priority,
  TicketOrigin,
  TicketStatus,
  TicketType,
} from '../core/tickets.ts';
import type { CiStatus, JobMode, PrState, Stage, Status, Verdict } from '../core/workflow.ts';

/**
 * The global ticket queue: one number sequence for every repository. AUTOINCREMENT, so a number
 * is never reused, also after the highest ticket was imported with an explicit id.
 */
export const tickets = sqliteTable(
  'tickets',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    /** Repository identity and primary checkout, resolved like a job's (ops/repo.ts). */
    repo: text().notNull(),
    repoPath: text().notNull(),
    title: text().notNull(),
    status: text().$type<TicketStatus>().notNull(),
    type: text().$type<TicketType>().notNull(),
    area: text().notNull(),
    priority: text().$type<Priority>().notNull(),
    /** Days of elapsed wall-clock time (24 hours each), one of core/tickets.ts EFFORTS. */
    effort: real().notNull(),
    /** A person's explicit place in the global queue, lowest first; null is unranked. */
    rank: real(),
    /** Set exactly when status is `duplicate`. */
    duplicateOf: integer().references((): AnySQLiteColumn => tickets.id),
    classified: text().$type<Classified>().notNull(),
    /** The whole Markdown description: What, Why, checklists, Screenshot, imported Notes. */
    body: text().notNull(),
    /**
     * Who filed it (core/tickets.ts TICKET_ORIGINS); null for a ticket older than the column.
     * Written once at creation, never edited. The other four are set for `agent` (the job it was
     * filed from, that job's ticket, the job worktree's HEAD then, and the role when known) and,
     * without a role, for `orch`'s unreliable-test filings (the run's job, its ticket, its head).
     */
    origin: text().$type<TicketOrigin>(),
    originJob: text(),
    originTicket: integer(),
    originCommit: text(),
    originRole: text(),
    /**
     * The seed a person handed over with `orch ticket adopt`: a branch on origin and the commit a
     * job's branch starts at. Both set together at creation by that command only, never edited.
     */
    seedBranch: text(),
    seedSha: text(),
    revision: integer().notNull().default(1),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
  },
  (t) => [
    index('tickets_status_idx').on(t.status),
    index('tickets_repo_idx').on(t.repo),
    index('tickets_origin_job_idx').on(t.originJob),
  ],
);

/** `ticketId` depends on (or is related to) `targetId`; directed, as the ticket states it. */
export const ticketLinks = sqliteTable(
  'ticket_links',
  {
    ticketId: integer()
      .notNull()
      .references(() => tickets.id),
    targetId: integer()
      .notNull()
      .references(() => tickets.id),
    kind: text().$type<LinkKind>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ticketId, t.targetId, t.kind] }),
    index('ticket_links_target_idx').on(t.targetId),
  ],
);

/** Append-only ticket history. Separate from `events`, whose rows need a job and cascade with it. */
export const ticketEvents = sqliteTable(
  'ticket_events',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    ticketId: integer()
      .notNull()
      .references(() => tickets.id),
    type: text().notNull(),
    payload: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    actor: text(),
    createdAt: text().notNull(),
  },
  (t) => [index('ticket_events_ticket_idx').on(t.ticketId, t.id)],
);

/** Areas added after the built-in ones in core/tickets.ts DEFAULT_AREAS. */
export const ticketAreas = sqliteTable('ticket_areas', {
  name: text().primaryKey(),
  description: text().notNull(),
});

export type Ticket = typeof tickets.$inferSelect;
export type TicketEvent = typeof ticketEvents.$inferSelect;

export const jobs = sqliteTable(
  'jobs',
  {
    id: text().primaryKey(),
    title: text().notNull(),
    description: text(),
    /** Repository identity (normalized remote URL or directory name), shared across clones. */
    repo: text().notNull(),
    repoPath: text().notNull(),
    /** Original issue/request reference, e.g. "#42" or a URL. Jobs need not have one. */
    issueRef: text(),
    baseBranch: text().notNull(),
    branch: text(),
    worktreePath: text(),
    stage: text().$type<Stage>().notNull(),
    status: text().$type<Status>().notNull(),
    /**
     * `full` (the whole workflow) or `fast` (created in build, then pr, ci, completed; chosen only
     * by `orch do --fast`). Fixed at creation: nothing converts a job between modes.
     */
    mode: text().$type<JobMode>().notNull().default('full'),
    /** Current review round; 0 until the first review starts. */
    round: integer().notNull().default(0),
    maxRounds: integer().notNull().default(3),
    /** Stage to return to when a job blocked in needs-human is resumed. */
    returnStage: text().$type<Stage>(),
    ownerSession: text(),
    ownerToken: text(),
    leaseExpiresAt: text(),
    /** Lease length chosen at claim time; every owner mutation renews by this much. */
    leaseMinutes: integer().notNull().default(30),
    prUrl: text(),
    prState: text().$type<PrState>(),
    /** Last observed CI rollup for the PR; null until `orch gh pr status` or `orch gh ci` has run. */
    ciStatus: text().$type<CiStatus>(),
    ciCheckedAt: text(),
    /** PR head commit the rollup was read for; a result counts only while HEAD is this commit. */
    ciHead: text(),
    /** CI repair cycles taken (`rework` from the ci stage); bounded by `maxCiRepairs`. */
    ciRepairs: integer().notNull().default(0),
    maxCiRepairs: integer().notNull().default(2),
    /** Scope-gap reworks taken (`rework` from approve on REWORK-BUILD/SPEC); the second escalates. */
    scopeReworks: integer().notNull().default(0),
    /**
     * Verification policy a human authorized for this job (dashboard `accept-policy`), replacing
     * the baseline read from the merge base. Null means the baseline applies.
     */
    policy: text({ mode: 'json' }).$type<VerificationPolicy>(),
    /** Commit whose factory.json was authorized. */
    policyHead: text(),
    /** Job that replaced this one (`orch job supersede`); both histories are kept. */
    supersededBy: text().references((): AnySQLiteColumn => jobs.id),
    /** The ticket this job works on; null for a job started without one. */
    ticketId: integer().references(() => tickets.id),
    /** When a human archived this finished job (dashboard); null when it is not archived. */
    archivedAt: text(),
    /**
     * Status mail (ops/mail.ts): the last event id a report was claimed for, the thread's first
     * and latest Message-IDs, and its subject. Metadata, not workflow state: never bumps revision.
     */
    mailCursor: integer(),
    mailThreadId: text(),
    mailSubject: text(),
    mailLastId: text(),
    /** Incremented on every mutation; optimistic concurrency check for callers. */
    revision: integer().notNull().default(1),
    createdAt: text().notNull(),
    /** The first `start` transition (not creation); later starts keep it. Null until then. */
    startedAt: text(),
    updatedAt: text().notNull(),
    completedAt: text(),
  },
  (t) => [
    index('jobs_repo_idx').on(t.repo),
    index('jobs_status_idx').on(t.status),
    // A managed worktree and a branch within a repository belong to at most one job.
    uniqueIndex('jobs_worktree_idx').on(t.worktreePath),
    uniqueIndex('jobs_repo_branch_idx').on(t.repo, t.branch),
    // At most one unfinished job per ticket, whatever races to create it.
    uniqueIndex('jobs_active_ticket_idx')
      .on(t.ticketId)
      .where(sql`${t.status} not in ('completed', 'cancelled')`),
  ],
);

export const events = sqliteTable(
  'events',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    jobId: text()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    type: text().notNull(),
    payload: text({ mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    actor: text(),
    createdAt: text().notNull(),
  },
  (t) => [
    index('events_job_idx').on(t.jobId, t.id),
    // Newest event per job and type (`latestEventsByJob`): the board's reads by type.
    index('events_job_type_idx').on(t.jobId, t.type, t.id),
  ],
);

/**
 * Ticket `ticketId` corrects work delivered by job `jobId` (and through it, the job's ticket).
 * Evidence only: nothing orders, gates, or merges by it.
 */
export const ticketCauses = sqliteTable(
  'ticket_causes',
  {
    ticketId: integer()
      .notNull()
      .references(() => tickets.id),
    jobId: text()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    status: text().$type<CauseStatus>().notNull(),
    /** Why: free text or the name of the rule that proposed it. */
    basis: text().notNull(),
    category: text().$type<CauseCategory>(),
    recordedBy: text(),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ticketId, t.jobId] }),
    index('ticket_causes_job_idx').on(t.jobId),
  ],
);
export type TicketCauseRow = typeof ticketCauses.$inferSelect;

export const artifacts = sqliteTable(
  'artifacts',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    jobId: text()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    stage: text().$type<Stage>().notNull(),
    round: integer(),
    /** Path relative to the job's artifact directory, forward slashes. */
    path: text().notNull(),
    bytes: integer().notNull(),
    /** Content hash; replacing a registered artifact with different content needs --replace. */
    sha256: text(),
    /** Value parsed from the content by core/artifact-rules.ts (e.g. review verdict, decision). */
    marker: text(),
    /** Worktree HEAD when the artifact was registered; null when the job had no worktree. */
    head: text(),
    /**
     * For spec-review-N.md and decision.md: sha256 of the spec.md registered when this artifact
     * was; else null.
     */
    specSha256: text(),
    createdAt: text().notNull(),
  },
  (t) => [uniqueIndex('artifacts_job_path_idx').on(t.jobId, t.path)],
);

export const reviews = sqliteTable(
  'reviews',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    jobId: text()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    round: integer().notNull(),
    reviewer: text().notNull(),
    /** Null while the reviewer is still running. */
    verdict: text().$type<Verdict>(),
    artifactId: integer().references(() => artifacts.id),
    /** Worktree HEAD the verdict was recorded against; every reviewer in a round must match. */
    head: text(),
    summary: text(),
    /** The reviewer's drawn model from the job's `models.drawn` event; null for legacy jobs. */
    model: text(),
    /** Whether `model` equals the builder's drawn model; null for legacy jobs. */
    sameAsAuthor: integer({ mode: 'boolean' }),
    /**
     * The round whose PASS this row carries forward instead of a reviewer run (`carryDecision` in
     * core/review-carry.ts; written only by `review record --carry`); null for a run review.
     */
    carriedFromRound: integer(),
    createdAt: text().notNull(),
    completedAt: text(),
  },
  (t) => [uniqueIndex('reviews_job_round_reviewer_idx').on(t.jobId, t.round, t.reviewer)],
);

export type Job = typeof jobs.$inferSelect;
export type Event = typeof events.$inferSelect;
export type Artifact = typeof artifacts.$inferSelect;
export type Review = typeof reviews.$inferSelect;

/** One `orch verify` invocation: the expected checks are rowed up front, then run in order. */
export const verificationRuns = sqliteTable(
  'verification_runs',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    jobId: text()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    /** Commit and tree the checks ran against; the worktree was clean (see `dirty`). */
    head: text().notNull(),
    tree: text().notNull(),
    dirty: text({ mode: 'json' }).$type<string[]>().notNull(),
    /** Hash of the effective verification policy (core/verification.ts fingerprint). */
    configFingerprint: text().notNull(),
    policySource: text().$type<PolicySource>().notNull(),
    /** Commit the policy was read from (merge base, or the authorized head). */
    policyHead: text(),
    status: text().$type<RunStatus>().notNull(),
    actor: text(),
    startedAt: text().notNull(),
    completedAt: text(),
  },
  (t) => [index('verification_runs_job_idx').on(t.jobId, t.id)],
);

export const verificationChecks = sqliteTable(
  'verification_checks',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    runId: integer()
      .notNull()
      .references(() => verificationRuns.id, { onDelete: 'cascade' }),
    checkId: text().notNull(),
    command: text().notNull(),
    args: text({ mode: 'json' }).$type<string[]>().notNull(),
    /** Working directory relative to the worktree ('.' for the root). */
    cwd: text().notNull(),
    required: integer({ mode: 'boolean' }).notNull(),
    timeoutMs: integer().notNull(),
    status: text().$type<CheckStatus>().notNull(),
    startedAt: text(),
    completedAt: text(),
    durationMs: integer(),
    exitCode: integer(),
    signal: text(),
    /** Captured output, relative to the job artifact directory, and its hash. */
    outputPath: text(),
    outputSha256: text(),
    truncated: integer({ mode: 'boolean' }).notNull().default(false),
    /** Launch or capture problem, when status is `error`. */
    error: text(),
    /** Tests counted from a Vitest or Playwright summary ending the output; null otherwise. */
    testsPassed: integer(),
    testsFailed: integer(),
    testsSkipped: integer(),
  },
  (t) => [uniqueIndex('verification_checks_run_check_idx').on(t.runId, t.checkId)],
);

/** One base-branch integration attempt, recorded before Git runs so a crash leaves a trace. */
export const integrations = sqliteTable(
  'integrations',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    jobId: text()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    status: text().$type<IntegrationStatus>().notNull(),
    /** Inputs: job HEAD, base tip, their merge base, approval commit, valid pre-run. */
    fromHead: text().notNull(),
    baseRef: text().notNull(),
    baseSha: text().notNull(),
    mergeBase: text(),
    decisionHead: text(),
    verificationRunId: integer(),
    /** Outcome. */
    resultHead: text(),
    conflicts: text({ mode: 'json' }).$type<string[]>(),
    /** Files that differ between fromHead and resultHead (what taking the base changed). */
    changedFiles: text({ mode: 'json' }).$type<string[]>(),
    /** Files whose merge result matches neither parent: conflict resolution or manual edits. */
    material: text({ mode: 'json' }).$type<string[]>(),
    startedAt: text().notNull(),
    completedAt: text(),
  },
  (t) => [index('integrations_job_idx').on(t.jobId, t.id)],
);

/**
 * One bug-fix regression attempt inside a passed `orch verify` run: the job's changed tests run
 * with its other changes reverted to the merge base (red), then at HEAD (green). The regression
 * gate reads it: `orch verify` turns a passed run into `failed` when `regressionReason` refuses it
 * (`regressionRefusal` in `ops/verify.ts`, decision 2026-11-25-bug-regression-evidence).
 */
export const regressionRuns = sqliteTable(
  'regression_runs',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    jobId: text()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    runId: integer()
      .notNull()
      .references(() => verificationRuns.id, { onDelete: 'cascade' }),
    mergeBase: text().notNull(),
    head: text().notNull(),
    tree: text().notNull(),
    configFingerprint: text().notNull(),
    testFiles: text({ mode: 'json' }).$type<string[]>().notNull(),
    redExit: integer(),
    greenExit: integer(),
    /** Logs relative to the job artifact directory. */
    redLog: text(),
    greenLog: text(),
    status: text().$type<RegressionStatus>().notNull(),
    startedAt: text().notNull(),
    completedAt: text().notNull(),
  },
  (t) => [index('regression_runs_job_idx').on(t.jobId, t.id)],
);

/**
 * One failing test of one check of a failed `orch verify` run, parsed from its saved log
 * (decision 2026-12-01-verification-failure-history). A label for a human: nothing decides from it.
 */
export const verificationFailures = sqliteTable(
  'verification_failures',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    runId: integer()
      .notNull()
      .references(() => verificationRuns.id, { onDelete: 'cascade' }),
    checkId: text().notNull(),
    /** Worktree-relative POSIX path when it could be normalised, else as the runner printed it. */
    file: text().notNull(),
    /** Empty for a whole-file failure. */
    name: text().notNull(),
    /** Whether the job changed the test file or its subject; null when that is not known. */
    changed: integer({ mode: 'boolean' }),
  },
  (t) => [uniqueIndex('verification_failures_run_test_idx').on(t.runId, t.checkId, t.file, t.name)],
);

/**
 * A paused repository, by the identity its tickets carry in `tickets.repo` (decision
 * 2026-12-09-pause-stops-only-new-work). A row blocks that repository's `open` tickets; resuming
 * deletes it. Written only by `setRepoPaused` in storage/tickets.ts.
 */
export const repoPauses = sqliteTable('repo_pauses', {
  repo: text().primaryKey(),
  pausedAt: text().notNull(),
});

/**
 * A repository's short alias, by identity (decision 2026-12-27-repository-aliases): assigned once
 * by `assignRepoAlias` in storage/tickets.ts, its only writer, and never changed. `repoPath` is
 * the checkout seen when it was assigned (null when none was).
 */
export const repoAliases = sqliteTable(
  'repo_aliases',
  {
    repo: text().primaryKey(),
    alias: text().notNull(),
    repoPath: text(),
    assignedAt: text().notNull(),
  },
  (t) => [uniqueIndex('repo_aliases_alias_idx').on(t.alias)],
);
export type RepoAlias = typeof repoAliases.$inferSelect;

export type VerificationRun = typeof verificationRuns.$inferSelect;
export type VerificationFailure = typeof verificationFailures.$inferSelect;
export type VerificationCheck = typeof verificationChecks.$inferSelect;
export type Integration = typeof integrations.$inferSelect;
export type RegressionRun = typeof regressionRuns.$inferSelect;

/** One UTC hour's token counts of a recorded session; `hour` is the hour's start in epoch ms. */
export interface HourUsage {
  hour: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

/**
 * Token counts of one Claude Code session, recorded once from its whole transcript (decision
 * 2026-11-24-recorded-token-usage). Keyed by the session ref, so a session counts once. Display
 * evidence only: nothing decides from it. Rows are never rewritten.
 */
export const tokenUsage = sqliteTable(
  'token_usage',
  {
    ref: text().primaryKey(),
    jobId: text()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    source: text().$type<'runner' | 'read' | 'backfill'>().notNull(),
    /** First and last hour in `hours` (epoch ms); null for a session without assistant usage. */
    firstHour: integer(),
    lastHour: integer(),
    hours: text({ mode: 'json' }).$type<HourUsage[]>().notNull(),
    /**
     * The same counts split per agent: a `ROLES` name, `coordinator` (the main transcript), or
     * `other`. Null on rows recorded before the split existed; never filled in later.
     */
    agents: text({ mode: 'json' }).$type<Record<string, Omit<HourUsage, 'hour'>>>(),
    recordedAt: text().notNull(),
  },
  (t) => [index('token_usage_hours_idx').on(t.lastHour, t.firstHour)],
);

export type TokenUsageRow = typeof tokenUsage.$inferSelect;
