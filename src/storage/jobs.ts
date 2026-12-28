/**
 * Every job mutation goes through here: one immediate transaction that loads the job, checks
 * ownership and revision, applies a pure domain decision, bumps the revision, renews the lease,
 * and appends events. Concurrent CLI processes serialize on SQLite's write lock.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import {
  ACCEPTANCE_EVENTS,
  type AcceptanceEntry,
  acceptanceFile,
  type AcceptanceItem,
  acceptanceOf,
  answerProblem,
  fileProblem,
  type ItemSpec,
  itemProblem,
  itemsOf,
  MAX_PROPOSALS,
  parseAcceptanceItems,
  viewHead,
} from '../core/acceptance.ts';
import { assertStageOwns, ruleFor } from '../core/artifact-rules.ts';
import {
  NotFoundError,
  OwnershipError,
  UsageError,
  ValidationError,
  WorkflowError,
} from '../core/errors.ts';
import {
  assertOwner,
  decideClaim,
  DEFAULT_LEASE_MINUTES,
  leaseExpired,
  leaseUntil,
  newToken,
} from '../core/ownership.ts';
import { stripControl } from '../core/flake.ts';
import type { Cause } from '../core/intervention.ts';
import type { FindingAnswer } from '../core/findings.ts';
import { displayPath, jobArtifactDir } from '../core/paths.ts';
import {
  DEFAULT_CONFIG,
  drawModels,
  drawnModelsOf,
  type FactoryConfig,
  fallbacksOf,
  judgeAt,
} from '../core/roles.ts';
import { SESSION_EVENT, type SessionRef } from '../core/session.ts';
import type { OtherMerge, OverlapRecord } from '../core/overlap.ts';
import type { Authority } from '../core/verification.ts';
import {
  type Action,
  type ActionSource,
  approvalPath,
  type BaseMoveKind,
  type BoxArg,
  type BoxNote,
  boxNotes,
  challengeSpecHash,
  completionOf,
  type Choice,
  type ChoiceTaken,
  type CiStatus,
  type DispositionKind,
  isDisposition,
  isSpecChallenge,
  type JobMode,
  looksLikeSpecChallenge,
  type MergedTree,
  now,
  type PrState,
  requiredArtifact,
  reopenForBase,
  reopenForRejection,
  RESUMABLE_STATUSES,
  reviewArtifact,
  type Stage,
  type Status,
  TERMINAL_STATUSES,
  transition,
  type Verdict,
  VERDICTS,
} from '../core/workflow.ts';
import {
  type CheckedArtifact,
  findArtifact,
  listArtifacts,
  upsertArtifact,
  validateArtifact,
} from './artifacts.ts';
import type { Db, Store } from './client.ts';
import {
  appendEvent,
  eventsByJob,
  eventsOfTypes,
  latestEventsByJob,
  listEvents,
} from './events.ts';
import {
  type Artifact,
  type Event,
  events,
  type Job,
  jobs,
  type Review,
  reviews,
} from './schema.ts';
import { assertMayWait, ticketKey } from '../core/tickets.ts';
import {
  activeJobOf,
  addWaitDependencies,
  assignRepoAlias,
  claimTicketForJob,
  getTicket,
  type MergeSource,
  closeTicketAsDuplicateForCancel,
  disposeTicketForCancel,
  releaseTicketForCancel,
  settleTicketForMerge,
  type TicketMergeOutcome,
} from './tickets.ts';

export interface CreateJobInput {
  title: string;
  /** Required and non-blank; optional in the type only so `createJob` can reject it as a usage error. */
  description?: string | null | undefined;
  repo: string;
  repoPath: string;
  issueRef?: string | undefined;
  baseBranch: string;
  maxRounds?: number | undefined;
  maxCiRepairs?: number | undefined;
  actor?: string | undefined;
  /** Ticket the job works on: claimed (checked, marked in progress, linked) in the same transaction. */
  ticketId?: number | undefined;
  /** `fast` starts in build (core/workflow.ts JOB_MODES); default `full`, starting in spec. */
  mode?: JobMode | undefined;
  /**
   * The finished job this one re-lands (same repository, not superseded yet): marked superseded by
   * the new job in the same transaction, as its owner, so neither exists without the other.
   */
  supersedes?: { id: string; token: string | undefined } | undefined;
  /** The config's role models; the job's per-role draw (`models.drawn`) is made from them. */
  models?: FactoryConfig['models'] | undefined;
}

export interface Auth {
  token: string | undefined;
  /** Optimistic concurrency: reject if the job's revision differs. */
  expectRevision?: number | undefined;
  /**
   * Keep the lease through a write that finishes the job, because the same operation writes once
   * more (`orch gh ci` recording `pr.ready`); that last write releases it.
   */
  holdLease?: boolean | undefined;
}

const RELEASED = { ownerSession: null, ownerToken: null, leaseExpiresAt: null } as const;

export function createJob(store: Store, input: CreateJobInput): Job {
  // No job row without a request: checked before the insert and the artifact directory.
  if (!input.description?.trim()) {
    throw new UsageError(
      'A job needs a non-empty description: pass --description "<request>" (or --issue so it can be fetched). Nothing was created.',
    );
  }
  const ts = now();
  const id = `job-${randomBytes(4).toString('hex')}`;
  const mode = input.mode ?? 'full';
  const job = store.db.transaction(
    (tx) => {
      assignRepoAlias(tx, input.repo, input.repoPath, ts);
      // The ticket's acceptance items as they are now: later ticket edits never change this job's.
      let declared: ItemSpec[] = [];
      if (input.ticketId !== undefined) {
        claimTicketForJob(tx, input.ticketId, { id, ...input }, input.actor ?? null, ts);
        try {
          declared = parseAcceptanceItems(getTicket(tx, input.ticketId).body);
        } catch (err) {
          if (!(err instanceof ValidationError)) throw err;
          const key = ticketKey(input.ticketId);
          throw new ValidationError(
            `Ticket ${key} cannot get a job: ${err.message} Fix it with orch ticket edit ${key}. Nothing was created.`,
          );
        }
      }
      const row = tx
        .insert(jobs)
        .values({
          id,
          ticketId: input.ticketId ?? null,
          title: input.title,
          description: input.description ?? null,
          repo: input.repo,
          repoPath: input.repoPath,
          issueRef: input.issueRef ?? null,
          baseBranch: input.baseBranch,
          stage: mode === 'fast' ? 'build' : 'spec',
          status: 'pending',
          mode,
          maxRounds: input.maxRounds ?? DEFAULT_CONFIG.maxRounds,
          maxCiRepairs: input.maxCiRepairs ?? DEFAULT_CONFIG.maxCiRepairs,
          createdAt: ts,
          updatedAt: ts,
        })
        .returning()
        .get();
      appendEvent(
        tx,
        id,
        'job.created',
        { title: input.title, repo: input.repo, mode },
        input.actor ?? null,
        ts,
      );
      // Drawn once, here, where the id is made; the plan and review rows read this event.
      const roles = drawModels(id, input.models ?? {});
      appendEvent(tx, id, 'models.drawn', { roles }, input.actor ?? null, ts);
      if (declared.length > 0) {
        const items = declared.map((d, i) => ({ id: `a${String(i + 1)}`, ...d }));
        appendEvent(
          tx,
          id,
          'acceptance.declared',
          { ticket: input.ticketId, items },
          input.actor ?? null,
          ts,
        );
      }
      if (input.supersedes) {
        const old = getJob(tx, input.supersedes.id);
        checkAuth(old, { token: input.supersedes.token });
        if (old.repo !== input.repo) {
          throw new ValidationError(
            `${old.id} belongs to ${old.repo}, not ${input.repo}. Nothing was created.`,
          );
        }
        if (old.supersededBy !== null) {
          throw new ValidationError(
            `${old.id} is already superseded by ${old.supersededBy}. Nothing was created.`,
          );
        }
        const superseded = { type: 'job.superseded', payload: { by: id, previous: null } };
        apply(tx, old, { supersededBy: id }, ts, [superseded], old.ownerSession);
      }
      return row;
    },
    { behavior: 'immediate' },
  );
  mkdirSync(jobArtifactDir(id, store.paths), { recursive: true });
  return job;
}

/**
 * Associate an existing ticketless job with a ticket (the register import). Metadata: no revision
 * bump, no lease. False when the job is missing or already has a ticket.
 */
export function linkJobToTicket(tx: Db, jobId: string, ticketId: number): boolean {
  return (
    tx
      .update(jobs)
      .set({ ticketId })
      .where(and(eq(jobs.id, jobId), isNull(jobs.ticketId)))
      .returning({ id: jobs.id })
      .all().length === 1
  );
}

export function getJob(db: Db, id: string): Job {
  const job = db.select().from(jobs).where(eq(jobs.id, id)).get();
  if (!job) throw new NotFoundError(`No job with id ${id}`);
  return job;
}

export interface JobFilter {
  repo?: string | undefined;
  status?: Status | undefined;
  stage?: Stage | undefined;
}

export function listJobs(db: Db, filter: JobFilter = {}): Job[] {
  const where = [
    filter.repo ? eq(jobs.repo, filter.repo) : undefined,
    filter.status ? eq(jobs.status, filter.status) : undefined,
    filter.stage ? eq(jobs.stage, filter.stage) : undefined,
  ].filter((c) => c !== undefined);
  // createdAt has millisecond resolution; the implicit rowid breaks ties by insertion order.
  return db
    .select()
    .from(jobs)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(jobs.createdAt), sql`rowid desc`)
    .all();
}

export function listReviews(db: Db, jobId: string): Review[] {
  return db.select().from(reviews).where(eq(reviews.jobId, jobId)).orderBy(reviews.id).all();
}

/** Reviews of several jobs in one query (the dashboard board), grouped by job id. */
export function reviewsByJob(db: Db, jobIds: readonly string[]): Map<string, Review[]> {
  const out = new Map<string, Review[]>(jobIds.map((id) => [id, []]));
  if (jobIds.length === 0) return out;
  // The jobId index returns each job's rows in index-key order, not id order; sorting each
  // job's few rows by id after the read is cheaper than an SQL ORDER BY over them all.
  const rows = db
    .select()
    .from(reviews)
    .where(inArray(reviews.jobId, [...jobIds]))
    .all();
  for (const r of rows) out.get(r.jobId)?.push(r);
  for (const list of out.values()) list.sort((a, b) => a.id - b.id);
  return out;
}

export interface JobDetail {
  job: Job;
  artifacts: Artifact[];
  reviews: Review[];
  events: Event[];
  artifactDir: string;
  /** Ids of the jobs this one replaced. */
  supersedes: string[];
}

export function jobDetail(store: Store, id: string, eventLimit = 20): JobDetail {
  const job = getJob(store.db, id);
  return {
    job,
    artifacts: listArtifacts(store.db, id),
    reviews: listReviews(store.db, id),
    events: listEvents(store.db, id, eventLimit),
    artifactDir: jobArtifactDir(id, store.paths),
    supersedes: predecessorsOf(store.db, id).map((j) => j.id),
  };
}

/** Jobs that record `id` as their replacement. */
export function predecessorsOf(db: Db, id: string): Job[] {
  return db.select().from(jobs).where(eq(jobs.supersededBy, id)).all();
}

/**
 * Record that `by` replaced job `id`. Nothing is deleted or merged: both jobs keep their rows,
 * events, and artifacts. The two must belong to the same repository and must not form a loop.
 */
export function supersedeJob(store: Store, id: string, auth: Auth, by: string): Job {
  return mutate(store, id, auth, (job, tx) => {
    if (by === id) throw new ValidationError('A job cannot supersede itself.');
    const next = getJob(tx, by);
    if (next.repo !== job.repo) {
      throw new ValidationError(`${by} belongs to ${next.repo}; ${id} belongs to ${job.repo}.`);
    }
    for (let cur: Job | undefined = next; cur?.supersededBy;) {
      if (cur.supersededBy === id) {
        throw new ValidationError(`${by} is already superseded by ${id}; refusing a loop.`);
      }
      cur = tx.select().from(jobs).where(eq(jobs.id, cur.supersededBy)).get();
    }
    return {
      patch: { supersededBy: by },
      events: [{ type: 'job.superseded', payload: { by, previous: job.supersededBy } }],
    };
  });
}

/**
 * Archive (or unarchive) a finished job: it only hides the job from the dashboard's default views.
 * Workflow state is untouched; only completed or cancelled jobs qualify.
 */
export function setArchived(
  store: Store,
  id: string,
  auth: Auth,
  archived: boolean,
  reason?: string,
): Job {
  return mutate(store, id, auth, (job, _tx, ts) => {
    if (!TERMINAL_STATUSES.includes(job.status)) {
      throw new ValidationError(`Only a finished job can be archived; ${id} is ${job.status}.`);
    }
    if (archived && job.archivedAt !== null) {
      throw new ValidationError(`${id} is already archived.`);
    }
    if (!archived && job.archivedAt === null) throw new ValidationError(`${id} is not archived.`);
    return archived
      ? { patch: { archivedAt: ts }, events: [{ type: 'job.archived', payload: { reason } }] }
      : {
          patch: { archivedAt: null },
          events: [{ type: 'job.unarchived', payload: { reason, archivedAt: job.archivedAt } }],
        };
  });
}

export interface ClaimOptions {
  session: string;
  leaseMinutes?: number | undefined;
  force?: boolean | undefined;
}

/** Atomically take or renew ownership. A running job whose lease lapsed becomes `interrupted`. */
export function claimJob(
  store: Store,
  id: string,
  opts: ClaimOptions,
): { job: Job; token: string } {
  const minutes = opts.leaseMinutes ?? DEFAULT_LEASE_MINUTES;
  return store.db.transaction(
    (tx) => {
      const ts = now();
      const job = getJob(tx, id);
      const kind = decideClaim(job, opts.session, ts, opts.force);
      // Every claim issues a fresh token, so a second process resuming under the same session
      // name takes the job over instead of sharing it; the earlier holder fails with exit 4.
      const token = newToken();
      const patch: Partial<Job> = {
        ownerSession: opts.session,
        ownerToken: token,
        leaseExpiresAt: leaseUntil(ts, minutes),
        leaseMinutes: minutes,
      };
      const extra: { type: string; payload: Record<string, unknown> }[] = [];
      if (kind === 'reclaim' && job.status === 'running') {
        patch.status = 'interrupted';
        extra.push({
          type: 'job.interrupted',
          payload: { previousSession: job.ownerSession, expired: leaseExpired(job, ts) },
        });
      }
      const updated = apply(
        tx,
        job,
        patch,
        ts,
        [{ type: 'job.claimed', payload: { kind, previousSession: job.ownerSession } }, ...extra],
        opts.session,
      );
      return { job: updated, token };
    },
    { behavior: 'immediate' },
  );
}

export function releaseJob(store: Store, id: string, auth: Auth): Job {
  return mutate(store, id, auth, (job) => ({
    patch: RELEASED,
    events: [{ type: 'job.released', payload: { session: job.ownerSession } }],
  }));
}

/**
 * `orch job wait`: as the owner, make the job's ticket depend on each of `on` and park the job in
 * its stage, `pending` and released, with a `job.waiting` event. One transaction: a refusal (a
 * missing ticket, the rule `assertMayWait`, a cycle) writes nothing.
 */
export function waitJob(
  store: Store,
  id: string,
  auth: Auth,
  input: { on: readonly number[]; reason: string },
): Job {
  return mutate(store, id, auth, (job, tx, ts) => {
    const on = [...new Set(input.on)];
    // Job-state refusals (exit 1) first, before a missing --on ticket (exit 3) can mask them.
    assertMayWait(job, []);
    assertMayWait(
      job,
      on.map((t) => ({ id: t, status: getTicket(tx, t).status })),
    );
    // assertMayWait refused a job without a ticket.
    addWaitDependencies(tx, job.ticketId ?? 0, on, job.ownerSession, ts);
    return {
      patch: { status: 'pending', ...RELEASED },
      events: [{ type: 'job.waiting', payload: { stage: job.stage, on, reason: input.reason } }],
    };
  });
}

export interface TransitionOptions extends Auth {
  to?: Stage | undefined;
  reason?: string | undefined;
  /** See `TransitionContext.mergedByHuman`; only `completeCi` sets it. */
  mergedByHuman?: boolean | undefined;
  /** See `TransitionContext.integration`; set by base integration (`integrateBase`, `reconcileCi`). */
  integration?: boolean | undefined;
  /** See `TransitionContext.authority`; computed by `ops/gates.ts` from the effective policy. */
  authority?: Authority | undefined;
  /** See `TransitionContext.approved`; only `completeCi` sets it. */
  approved?: boolean | undefined;
  /** See `TransitionContext.choices`; only `orch job transition ... escalate --choice` sets it. */
  choices?: Choice[] | undefined;
  /** See `TransitionContext.source`. */
  source?: ActionSource | undefined;
  /** See `TransitionContext.choice`. */
  choice?: ChoiceTaken | undefined;
  /** `cancel` only: close the job's ticket as a duplicate of this one instead of reopening it. */
  duplicateOf?: number | undefined;
  /** `cancel` only: a person's disposition answer, applied to the job's ticket instead of reopening it. */
  disposition?: DispositionKind | undefined;
  /** `escalate` only: `--box` values (`parseBoxes`), resolved against the ticket's body here. */
  boxes?: BoxArg[] | undefined;
  /** See `TransitionContext.cause`. */
  cause?: Cause | undefined;
  /**
   * `pr` complete only: the worktree HEAD (ops/gates.ts supplies it) the job's acceptance items
   * must be produced for. Absent, a job with items cannot complete pr.
   */
  head?: string | undefined;
}

export function transitionJob(
  store: Store,
  id: string,
  action: Action,
  opts: TransitionOptions,
): Job {
  return mutate(store, id, opts, (job, tx, ts) => {
    const artifacts = listArtifacts(tx, id);
    const dir = jobArtifactDir(id, store.paths);
    if (action === 'complete') verifyOnDisk(dir, job, job.stage, artifacts);
    // Leaving a spec escalation for a later stage relies on the challenge as much as completion.
    const target = opts.to ?? job.returnStage;
    if (
      action === 'resume' &&
      job.stage === 'needs-human' &&
      job.returnStage === 'spec' &&
      target !== 'spec'
    ) {
      verifyOnDisk(dir, job, 'spec', artifacts);
    }
    // What an escalation says of its ticket is checked against the ticket in the same write.
    let boxes: BoxNote[] | undefined;
    if (action === 'escalate' && job.ticketId === null) {
      if (opts.boxes !== undefined) {
        throw new ValidationError('The job has no ticket, so there is no box for --box.');
      }
      const decides = opts.choices?.find((c) => isDisposition(c.kind));
      if (decides !== undefined) {
        throw new ValidationError(
          `Choice "${decides.label}" (${decides.kind}) decides a ticket, and the job has none.`,
        );
      }
    } else if (action === 'escalate' && opts.boxes !== undefined && job.ticketId !== null) {
      const notes = boxNotes(getTicket(tx, job.ticketId).body, opts.boxes);
      if (typeof notes === 'string') throw new ValidationError(`${notes}.`);
      boxes = notes;
    }
    const unproduced =
      action === 'complete' && job.stage === 'pr'
        ? acceptanceEntries(tx, job, opts.head ?? null).filter((e) => e.state === 'missing')
        : undefined;
    const decided = transition(job, action, {
      artifacts,
      reviews: listReviews(tx, id),
      unproduced,
      boxes,
      to: opts.to,
      reason: opts.reason,
      mergedByHuman: opts.mergedByHuman,
      integration: opts.integration,
      authority: opts.authority,
      approved: opts.approved,
      choices: opts.choices,
      cause: opts.cause,
      source: opts.source,
      choice: opts.choice,
    });
    // Same transaction as the cancel: a cancelled job never leaves its ticket in progress.
    if (decided.patch.status === 'cancelled') {
      if (opts.disposition !== undefined) {
        if (job.ticketId === null) {
          throw new ValidationError('The job has no ticket to decide.');
        }
        const blocked = eventsOfTypes(tx, id, ['job.blocked'])[0]?.payload ?? {};
        const noted = blocked['boxes'];
        const escalated = blocked['reason'];
        disposeTicketForCancel(tx, job.ticketId, opts.disposition, {
          notes: Array.isArray(noted) ? (noted as BoxNote[]) : [],
          jobId: id,
          reason: opts.reason,
          escalated: typeof escalated === 'string' ? escalated : undefined,
          actor: job.ownerSession,
          ts,
        });
      } else if (opts.duplicateOf !== undefined) {
        if (job.ticketId === null) {
          throw new ValidationError('The job has no ticket to mark as a duplicate.');
        }
        closeTicketAsDuplicateForCancel(
          tx,
          job.ticketId,
          opts.duplicateOf,
          id,
          opts.reason,
          job.ownerSession,
          ts,
        );
      } else if (job.ticketId !== null) {
        releaseTicketForCancel(tx, job.ticketId, id, opts.reason, job.ownerSession, ts);
      }
    }
    return decided;
  });
}

/** Another unfinished job working on `job`'s ticket, or null. */
export function siblingOnTicket(db: Db, job: Pick<Job, 'id' | 'ticketId'>): string | null {
  if (job.ticketId === null) return null;
  const other = activeJobOf(db, job.ticketId);
  return other === job.id ? null : other;
}

/** How many times the job was reopened for a moved base, by kind; no or an unknown `kind` is external. */
export function baseReopens(db: Db, id: string): Record<BaseMoveKind, number> {
  const counts = { expected: 0, external: 0 };
  for (const e of eventsOfTypes(db, id, ['job.reopened'])) {
    // A person's rejection of an acceptance item is no base move (`reopenForRejection`).
    if (e.payload['kind'] === 'rejected') continue;
    counts[e.payload['kind'] === 'expected' ? 'expected' : 'external'] += 1;
  }
  return counts;
}

/** The verified `pr.merged` evidence (`ok` and `verified`) of the jobs of `repo`. */
export function verifiedMerges(db: Db, repo: string): OtherMerge[] {
  const rows = db
    .select({ jobId: events.jobId, payload: events.payload, at: events.createdAt })
    .from(events)
    .innerJoin(jobs, eq(events.jobId, jobs.id))
    .where(and(eq(jobs.repo, repo), eq(events.type, 'pr.merged')))
    .all();
  return rows.flatMap(({ jobId, payload: p, at }) => {
    const commit = p['mergeCommit'];
    const ticketId = typeof p['ticketId'] === 'number' ? p['ticketId'] : null;
    return p['ok'] === true && p['verified'] === true && typeof commit === 'string'
      ? [{ jobId, ticketId, mergeCommit: commit, at }]
      : [];
  });
}

/** The merge commits of the verified merges of the jobs of `repo` (`verifiedMerges`). */
export function verifiedMergeCommits(db: Db, repo: string): Set<string> {
  return new Set(verifiedMerges(db, repo).map((m) => m.mergeCommit));
}

/**
 * Reopen a completed job into pr for a moved base (`reopenForBase`), as the owner. Refused in the
 * same transaction when another unfinished job holds the ticket, which `jobs_active_ticket_idx`
 * would otherwise reject as a raw constraint failure.
 */
export function reopenJob(
  store: Store,
  id: string,
  auth: Auth,
  ctx: { reason: string; mergeHead: string; baseSha: string; kind: BaseMoveKind },
): Job {
  return mutate(store, id, auth, (job, tx) => {
    const other = siblingOnTicket(tx, job);
    if (other !== null) {
      throw new WorkflowError(
        `Cannot reopen job for a moved base: ${other} is already working on its ticket`,
      );
    }
    const completed = latestEventsByJob(tx, [id], ['job.completed']).get(id)?.get('job.completed');
    return reopenForBase(job, completionOf(job.stage, completed?.payload), ctx);
  });
}

/**
 * A registered row is only evidence while the file still matches it: the stage's required
 * artifact and, in review, the round's files (in spec, the challenges) are re-read before
 * completion counts them; in pr, so is the approval artifact (`approvalPath`).
 */
function verifyOnDisk(
  dir: string,
  job: Pick<Job, 'round' | 'mode'>,
  stage: Stage,
  artifacts: Artifact[],
): void {
  const required = requiredArtifact(stage, job.round);
  const prefix = `round-${String(job.round)}/`;
  for (const a of artifacts) {
    const relevant =
      a.path === required ||
      ((stage === 'review' || stage === 'simplify') && a.path.startsWith(prefix)) ||
      (stage === 'spec' && isSpecChallenge(a.path)) ||
      (stage === 'pr' && (a.path === approvalPath(job.mode) || acceptanceFile(a.path) !== null));
    if (!relevant) continue;
    let checked;
    try {
      checked = validateArtifact(dir, a.path);
    } catch (err) {
      throw new ValidationError(`${a.path} no longer verifies: ${(err as Error).message}`);
    }
    if (checked.sha256 !== a.sha256) {
      throw new ValidationError(
        `${a.path} changed on disk since it was registered; register it again (--replace) first.`,
      );
    }
  }
}

/** Claim and, if the job was interrupted/failed/blocked, put it back to `pending`. */
export function resumeJob(
  store: Store,
  id: string,
  opts: ClaimOptions & { to?: Stage | undefined; source?: ActionSource | undefined },
): { token: string; detail: JobDetail } {
  const { job, token } = claimJob(store, id, opts);
  const resumable = job.stage === 'needs-human' || RESUMABLE_STATUSES.includes(job.status);
  if (resumable) transitionJob(store, id, 'resume', { token, to: opts.to, source: opts.source });
  return { token, detail: jobDetail(store, id) };
}

export interface RegisterOptions extends Auth {
  /** Required to replace an already registered artifact whose content changed. */
  replace?: boolean | undefined;
  /** Worktree HEAD the artifact describes (ops/gates.ts supplies it). */
  head?: string | null | undefined;
  /** build.md's checked answers to blocking findings, kept on its event (ops/gates.ts). */
  answers?: readonly FindingAnswer[] | undefined;
}

/**
 * Validate and register an artifact. Re-registering identical content is a no-op; changed
 * content is refused unless `replace` is set, and then recorded as `artifact.replaced` with the
 * previous hash so the history of what was accepted is preserved in the event log.
 */
export function registerArtifact(
  store: Store,
  id: string,
  relPath: string,
  opts: RegisterOptions,
): Artifact {
  return mutateReturning(store, id, opts, (job, tx, ts) => {
    const checked = validateArtifact(jobArtifactDir(id, store.paths), relPath);
    assertStageOwns(checked.path, job.stage, job.round, job.returnStage);
    const existing = findArtifact(tx, id, checked.path);
    const head = opts.head ?? null;
    const accepts = acceptanceFile(checked.path);
    if (accepts !== null) {
      const item = acceptanceItems(tx, id).find((i) => i.id === accepts.id);
      if (item === undefined) {
        throw new ValidationError(
          `${id} has no acceptance item ${accepts.id}; orch factory plan ${id} lists its items.`,
        );
      }
      const others = listArtifacts(tx, id).flatMap((a) => {
        const f = acceptanceFile(a.path);
        return f?.id === accepts.id && f.name !== accepts.name ? [f.name] : [];
      });
      const problem =
        fileProblem(item, accepts.name, others) ??
        (item.kind === 'question'
          ? answerProblem(readFileSync(join(jobArtifactDir(id, store.paths), checked.path), 'utf8'))
          : null);
      if (problem !== null) throw new ValidationError(`${checked.path}: ${problem}.`);
      if (head === null) {
        throw new ValidationError(`${checked.path} must describe a commit of the job's worktree.`);
      }
    }
    // A spec challenge is bound to the spec.md registered now (core/workflow.ts); so is a decision,
    // so a REWORK-SPEC can tell whether spec.md has been revised since.
    const specSha256 = looksLikeSpecChallenge(checked.path)
      ? challengeSpecHash(checked.path, listArtifacts(tx, id))
      : checked.path === 'decision.md'
        ? (findArtifact(tx, id, 'spec.md')?.sha256 ?? null)
        : null;
    // The commit (or spec) an artifact describes is part of what was registered: re-binding
    // unchanged text to a new one is a replacement too, and leaves the same audit trail.
    const replaced =
      existing !== undefined &&
      (existing.sha256 !== checked.sha256 ||
        existing.head !== head ||
        existing.specSha256 !== specSha256);
    if (replaced && !opts.replace) {
      const what =
        existing.sha256 !== checked.sha256
          ? 'different content'
          : existing.head !== head
            ? 'a different commit'
            : 'a different spec.md';
      throw new ValidationError(
        `${checked.path} is already registered for ${what}; pass --replace to replace it.`,
      );
    }
    const artifact = upsertArtifact(tx, {
      jobId: id,
      // A ruled artifact keeps its own stage (spec.md registered during a spec escalation).
      stage: ruleFor(checked.path)?.stage ?? job.stage,
      round: job.stage === 'review' || job.stage === 'simplify' ? job.round : null,
      path: checked.path,
      bytes: checked.bytes,
      sha256: checked.sha256,
      marker: checked.marker,
      head,
      specSha256,
      createdAt: ts,
    });
    const payload = {
      path: checked.path,
      stage: job.stage,
      sha256: checked.sha256,
      head,
      ...(specSha256 ? { specSha256 } : {}),
      // build.md is replaced each round; its event keeps that round's answers for the Agents tab.
      ...(opts.answers ? { answers: opts.answers } : {}),
    };
    return {
      patch: {},
      events: [
        replaced
          ? {
              type: 'artifact.replaced',
              payload: { ...payload, previousSha256: existing.sha256, previousHead: existing.head },
            }
          : { type: 'artifact.registered', payload },
      ],
      value: artifact,
    };
  });
}

/** The job's acceptance items: the ticket's snapshot, then what its sessions proposed. */
export function acceptanceItems(db: Db, id: string): AcceptanceItem[] {
  return itemsOf(eventsOfTypes(db, id, ACCEPTANCE_EVENTS));
}

/**
 * Each acceptance item's state for `head` (`acceptanceOf`); for the head a view shows
 * (`viewHead`) when none is given.
 */
export function acceptanceEntries(
  db: Db,
  job: Pick<Job, 'id' | 'stage' | 'ciHead'>,
  head?: string | null,
): AcceptanceEntry[] {
  const events = eventsOfTypes(db, job.id, ACCEPTANCE_EVENTS);
  // Most jobs have no items: skip the artifact read.
  if (events.length === 0) return [];
  const artifacts = listArtifacts(db, job.id);
  return acceptanceOf(events, artifacts, head === undefined ? viewHead(job, artifacts) : head);
}

/**
 * A session of the job proposes one more acceptance item (`acceptance.proposed`), as its owner:
 * the next id, `source: agent`, gating like a declared one. Nothing removes or edits an item.
 */
export function proposeAcceptance(
  store: Store,
  id: string,
  auth: Auth,
  spec: { kind: string; target: string | null; instruction: string },
): AcceptanceItem {
  return mutateReturning(store, id, auth, (job, tx) => {
    if (TERMINAL_STATUSES.includes(job.status)) {
      throw new ValidationError(`${id} is ${job.status}; nothing is proposed on a finished job.`);
    }
    const problem = itemProblem(spec);
    if (problem !== null) throw new ValidationError(`Not an acceptance item: ${problem}.`);
    const items = acceptanceItems(tx, id);
    if (items.filter((i) => i.source === 'agent').length >= MAX_PROPOSALS) {
      throw new ValidationError(
        `${id} already has ${String(MAX_PROPOSALS)} proposed acceptance items, the most a job may propose.`,
      );
    }
    const item = {
      id: `a${String(items.length + 1)}`,
      kind: spec.kind as ItemSpec['kind'],
      target: spec.target,
      instruction: spec.instruction.trim(),
    };
    return {
      patch: {},
      events: [{ type: 'acceptance.proposed', payload: { item } }],
      value: { ...item, source: 'agent' },
    };
  });
}

export interface AcceptanceAnswer {
  item: string;
  /** The digest the person was shown; absent (a terminal), the current one is taken. */
  digest?: string | undefined;
  note?: string | undefined;
  /** `reject` of a `question` item: the person's own answer. */
  answer?: string | undefined;
  source: ActionSource;
}

/** The entry a person decides on: it exists, is produced, and is still what they were shown. */
function decidable(tx: Db, job: Job, a: AcceptanceAnswer): AcceptanceEntry & { digest: string } {
  if (job.status === 'cancelled' || job.prState === 'merged' || job.supersededBy !== null) {
    const why =
      job.status === 'cancelled'
        ? 'is cancelled'
        : job.prState === 'merged'
          ? 'has a merged PR'
          : `was superseded by ${String(job.supersededBy)}`;
    throw new ValidationError(`${job.id} ${why}; its acceptance items are no longer decided.`);
  }
  const entry = acceptanceEntries(tx, job).find((e) => e.id === a.item);
  if (entry === undefined) {
    throw new NotFoundError(`${job.id} has no acceptance item ${a.item}.`);
  }
  if (entry.state === 'missing' || entry.digest === null) {
    throw new ValidationError(
      `Acceptance item ${a.item} is not produced for the job's current head; there is nothing to decide yet.`,
    );
  }
  if (a.digest !== undefined && a.digest !== entry.digest) {
    throw new ValidationError(
      `Acceptance item ${a.item} changed since it was shown (its evidence is now ${entry.digest.slice(0, 12)}); reload and look again.`,
    );
  }
  return { ...entry, digest: entry.digest };
}

const nonBlank = (s: string | undefined): string | null => {
  const t = s?.trim() ?? '';
  return t === '' ? null : t;
};

const decided = (
  e: AcceptanceEntry & { digest: string },
  a: AcceptanceAnswer,
  accept: boolean,
) => ({
  type: 'acceptance.decided',
  payload: {
    item: e.id,
    kind: e.kind,
    decision: accept ? 'accept' : 'reject',
    digest: e.digest,
    head: e.files[0]?.head ?? null,
    note: nonBlank(a.note),
    ...(nonBlank(a.answer) === null ? {} : { answer: nonBlank(a.answer) }),
    source: a.source,
  },
});

/**
 * A person accepts an item's evidence (`acceptance.decided`). The person is not the job's owner
 * and nothing about the job changes, so no token, revision, or lease, like `postNotice`; the
 * check that the evidence is current and the event are one transaction.
 */
export function acceptAcceptance(
  store: Store,
  id: string,
  a: AcceptanceAnswer & { actor: string },
): AcceptanceEntry {
  return store.db.transaction(
    (tx) => {
      const job = getJob(tx, id);
      const { type, payload } = decided(decidable(tx, job, a), a, true);
      appendEvent(tx, id, type, payload, stripControl(a.actor).trim() || 'human', now());
      const after = acceptanceEntries(tx, job).find((e) => e.id === a.item);
      if (after === undefined) throw new NotFoundError(`${id} has no acceptance item ${a.item}.`);
      return after;
    },
    { behavior: 'immediate' },
  );
}

/** What a rejection tells the next session: the note, and a question's own answer as the person's. */
export function rejectionReason(a: Pick<AcceptanceAnswer, 'item' | 'note' | 'answer'>): string {
  const note = a.note?.trim() ?? '';
  const answer = a.answer?.trim() ?? '';
  return (
    `acceptance item ${a.item} rejected by a person` +
    (answer === '' ? '' : `; the person's own answer: ${answer}`) +
    (note === '' ? '' : `; note: ${note}`)
  );
}

/**
 * A person rejects an item's evidence, as the holder of a short lease: the decision and the
 * job's return to build/pending are one write. An unfinished job goes by the rework a human
 * requests (escalate, then resume to build, with their refusals); a job completed on CI is
 * reopened (`reopenForRejection`), refused while another unfinished job holds its ticket.
 */
export function rejectAcceptance(store: Store, id: string, auth: Auth, a: AcceptanceAnswer): Job {
  return mutate(store, id, auth, (job, tx) => {
    if (!a.note?.trim() && !a.answer?.trim()) {
      throw new ValidationError('Rejecting needs a note (or, for a question, your own answer).');
    }
    const event = decided(decidable(tx, job, a), a, false);
    const reason = rejectionReason(a);
    if (job.status === 'completed') {
      const other = siblingOnTicket(tx, job);
      if (other !== null) {
        throw new WorkflowError(
          `Cannot reopen job for a rejected acceptance item: ${other} is already working on its ticket`,
        );
      }
      const completed = latestEventsByJob(tx, [id], ['job.completed'])
        .get(id)
        ?.get('job.completed');
      const reopened = reopenForRejection(job, completionOf(job.stage, completed?.payload), {
        reason,
        item: a.item,
      });
      return { patch: reopened.patch, events: [event, ...reopened.events] };
    }
    const ctx = { artifacts: listArtifacts(tx, id), reviews: listReviews(tx, id), reason };
    const escalated =
      job.stage === 'needs-human' ? { patch: {}, events: [] } : transition(job, 'escalate', ctx);
    const resumed = transition({ ...job, ...escalated.patch }, 'resume', {
      ...ctx,
      to: 'build',
      source: a.source,
    });
    return {
      patch: { ...escalated.patch, ...resumed.patch },
      events: [event, ...escalated.events, ...resumed.events],
    };
  });
}

/**
 * What `orch job artifact resync` would do, read-only: the registered row and the file as it is
 * now. Only a finished job (an unfinished one uses `artifact add --replace` in its stage), only
 * a registered path, and only a file that still validates and keeps the registered marker.
 */
export function checkResync(
  db: Db,
  store: Store,
  id: string,
  relPath: string,
): { existing: Artifact; checked: CheckedArtifact } {
  const job = getJob(db, id);
  const rel = relPath.split('\\').join('/');
  if (!TERMINAL_STATUSES.includes(job.status)) {
    throw new ValidationError(
      `Job ${id} is not finished (${job.status}); register the file in its stage with ` +
        `orch job artifact add ${id} ${rel} --token <t> --replace.`,
    );
  }
  // Evidence a person accepts is bound to a commit by `artifact add` alone; a resync has no head.
  if (acceptanceFile(rel) !== null) {
    throw new ValidationError(
      `${rel} is acceptance evidence: it is registered for a commit in the job's pr stage, never resynced.`,
    );
  }
  const existing = findArtifact(db, id, rel);
  if (!existing) throw new NotFoundError(`${rel} is not a registered artifact of job ${id}`);
  const checked = validateArtifact(jobArtifactDir(id, store.paths), rel);
  if (checked.marker !== existing.marker) {
    throw new ValidationError(
      `${rel} now reads ${checked.marker ?? 'no marker'}, but was registered as ` +
        `${existing.marker ?? 'no marker'}; a resync never changes what an artifact decided.`,
    );
  }
  return { existing, checked };
}

/**
 * Re-register the current file of an artifact a finished job already registered: only bytes,
 * sha256, and createdAt change, and `artifact.resynced` keeps the previous hash. The caller
 * (`resyncArtifact` in `ops/gates.ts`) returns early on identical content, before any lease.
 */
export function resyncArtifact(store: Store, id: string, relPath: string, auth: Auth): Artifact {
  return mutateReturning(store, id, auth, (_job, tx, ts) => {
    const { existing, checked } = checkResync(tx, store, id, relPath);
    const value = upsertArtifact(tx, {
      ...existing,
      bytes: checked.bytes,
      sha256: checked.sha256,
      createdAt: ts,
    });
    return {
      patch: {},
      events: [
        {
          type: 'artifact.resynced',
          payload: {
            path: existing.path,
            sha256: checked.sha256,
            previousSha256: existing.sha256,
          },
        },
      ],
      value,
    };
  });
}

export interface WorktreeInput extends Auth {
  path: string;
  branch: string;
  /** `created` for a managed worktree, `adopted` for an existing directory. */
  how: 'created' | 'adopted';
  /** Current clone the worktree was made from, when it differs from the recorded one. */
  repoPath?: string | undefined;
  /** Where a created worktree's branch started (recorded on the `worktree.created` event). */
  from?: { ref: string; sha: string } | undefined;
}

/** Record a job's worktree and branch. The unique indexes refuse a path or branch in use. */
export function setWorktree(store: Store, id: string, input: WorktreeInput): Job {
  return mutate(store, id, input, (job, tx) => {
    const other = tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.worktreePath, input.path), eq(jobs.repo, job.repo)))
      .get();
    if (other && other.id !== id) {
      throw new ValidationError(
        `Worktree ${displayPath(input.path)} is already assigned to job ${other.id}.`,
      );
    }
    const branchOwner = tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.repo, job.repo), eq(jobs.branch, input.branch)))
      .get();
    if (branchOwner && branchOwner.id !== id) {
      throw new ValidationError(
        `Branch ${input.branch} already belongs to job ${branchOwner.id} in ${job.repo}.`,
      );
    }
    const patch: Partial<Job> = { worktreePath: input.path, branch: input.branch };
    if (input.repoPath) patch.repoPath = input.repoPath;
    return {
      patch,
      events: [
        {
          type: `worktree.${input.how}`,
          payload: {
            path: input.path,
            branch: input.branch,
            ...(input.from ? { from: input.from } : {}),
          },
        },
      ],
    };
  });
}

/**
 * Move a job to a new repository identity (the checkout gained or changed its `origin`). The
 * caller has already proven `repoPath` is the directory the job records.
 */
export function setRepo(
  store: Store,
  id: string,
  auth: Auth,
  input: { repo: string; repoPath: string },
): Job {
  return mutate(store, id, auth, (job, tx, ts) => {
    if (job.repo === input.repo) return { patch: {}, events: [] };
    const branchOwner = job.branch
      ? tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.repo, input.repo), eq(jobs.branch, job.branch)))
          .get()
      : undefined;
    if (branchOwner && branchOwner.id !== id) {
      throw new ValidationError(
        `Branch ${job.branch ?? ''} already belongs to job ${branchOwner.id} in ${input.repo}.`,
      );
    }
    assignRepoAlias(tx, input.repo, input.repoPath, ts);
    return {
      patch: { repo: input.repo, repoPath: input.repoPath },
      events: [{ type: 'repo.repointed', payload: { from: job.repo, to: input.repo } }],
    };
  });
}

/** Forget a worktree after it was removed from disk. The branch stays recorded. */
export function clearWorktree(store: Store, id: string, auth: Auth, reason: string): Job {
  return mutate(store, id, auth, (job) => ({
    patch: { worktreePath: null },
    events: [{ type: 'worktree.removed', payload: { path: job.worktreePath, reason } }],
  }));
}

export interface CiInput extends Auth {
  ciStatus: CiStatus;
  prState?: PrState | undefined;
  /** Commit the verdict was read for. Only `orch gh ci` supplies one; `pr create` and `pr status` pass null. */
  head: string | null;
  /** Further detail for the `ci.observed` event (outcome, checks, diagnostics). */
  detail?: Record<string, unknown> | undefined;
}

/** Record the latest observed PR state and CI rollup (from `orch gh pr status` or `orch gh ci`). */
export function recordCi(store: Store, id: string, input: CiInput): Job {
  return mutate(store, id, input, (job, _tx, ts) => {
    if (!job.prUrl) throw new ValidationError('No PR recorded for this job.');
    const patch: Partial<Job> = { ciStatus: input.ciStatus, ciCheckedAt: ts };
    if (input.prState) patch.prState = input.prState;
    patch.ciHead = input.head;
    return {
      patch,
      events: [
        {
          type: 'ci.observed',
          payload: {
            ciStatus: input.ciStatus,
            prState: input.prState,
            head: input.head,
            ...input.detail,
          },
        },
      ],
    };
  });
}

export interface ReviewInput extends Auth {
  reviewer: string;
  verdict?: Verdict | undefined;
  summary?: string | undefined;
  /** Worktree HEAD the verdict was given against (ops/gates.ts supplies it). */
  head?: string | null | undefined;
  /**
   * Record round `fromRound`'s PASS as this round's row instead of a run verdict. Only
   * `recordVerdict` in ops/gates.ts sets it, after recomputing `carryDecision` at HEAD.
   */
  carry?: { fromRound: number; fromHead: string } | undefined;
}

/**
 * Upsert a reviewer's row for the current round. Without a verdict the reviewer is pending; with
 * one it is read from that reviewer's own file, round-N/review-<reviewer>.md, and must agree.
 */
export function recordReview(store: Store, id: string, input: ReviewInput): Review {
  if (!/^[a-z0-9-]+$/.test(input.reviewer)) {
    throw new ValidationError('Reviewer name must be lowercase letters, digits, or hyphens.');
  }
  if (input.verdict !== undefined && !VERDICTS.includes(input.verdict)) {
    throw new ValidationError(`Verdict must be one of ${VERDICTS.join(', ')}.`);
  }
  return mutateReturning(store, id, input, (job, tx, ts) => {
    if (job.stage !== 'review' || job.status !== 'running') {
      throw new ValidationError('Reviews can only be recorded while the review stage is running.');
    }
    let artifactId: number | null = null;
    if (input.verdict) {
      const rel = reviewArtifact(job.round, input.reviewer);
      const checked = validateArtifact(jobArtifactDir(id, store.paths), rel);
      assertStageOwns(checked.path, job.stage, job.round);
      if (checked.marker !== null && checked.marker !== input.verdict) {
        throw new ValidationError(
          `Verdict ${input.verdict} does not match ${checked.path}, which says VERDICT: ${checked.marker.toUpperCase()}.`,
        );
      }
      artifactId = upsertArtifact(tx, {
        jobId: id,
        stage: 'review',
        round: job.round,
        path: checked.path,
        bytes: checked.bytes,
        sha256: checked.sha256,
        marker: checked.marker,
        head: input.head ?? null,
        specSha256: null,
        createdAt: ts,
      }).id;
    }
    // A carried row is the source round's PASS, bound to the head it is recorded at.
    const source = input.carry
      ? tx
          .select()
          .from(reviews)
          .where(
            and(
              eq(reviews.jobId, id),
              eq(reviews.round, input.carry.fromRound),
              eq(reviews.reviewer, input.reviewer),
            ),
          )
          .get()
      : undefined;
    if (input.carry && !source) {
      throw new ValidationError(
        `${input.reviewer} has no review in round ${String(input.carry.fromRound)} to carry.`,
      );
    }
    const verdict = source ? 'pass' : (input.verdict ?? null);
    if (source) artifactId = source.artifactId;
    const head = verdict ? (input.head ?? null) : null;
    // The model the reviewer has now: its draw, or its latest fallback (decision
    // 2026-11-26-per-model-limit-falls-back), compared with its author's model now.
    const modelEvents = eventsOfTypes(tx, id, ['models.drawn', 'models.fallback']);
    const { model, sameAsAuthor } =
      source ?? judgeAt(drawnModelsOf(modelEvents), fallbacksOf(modelEvents), input.reviewer);
    const carriedFromRound = input.carry?.fromRound ?? null;
    const review = tx
      .insert(reviews)
      .values({
        jobId: id,
        round: job.round,
        reviewer: input.reviewer,
        verdict,
        artifactId,
        head,
        summary: input.summary ?? null,
        model,
        sameAsAuthor,
        carriedFromRound,
        createdAt: ts,
        completedAt: verdict ? ts : null,
      })
      .onConflictDoUpdate({
        target: [reviews.jobId, reviews.round, reviews.reviewer],
        set: {
          verdict,
          artifactId,
          head,
          summary: input.summary ?? null,
          model,
          sameAsAuthor,
          carriedFromRound,
          completedAt: verdict ? ts : null,
        },
      })
      .returning()
      .get();
    return {
      patch: {},
      events: [
        {
          type: 'review.recorded',
          payload: {
            round: job.round,
            reviewer: input.reviewer,
            verdict,
            ...(input.carry
              ? { carriedFromRound: input.carry.fromRound, carriedFromHead: input.carry.fromHead }
              : {}),
          },
        },
      ],
      value: review,
    };
  });
}

export function recordPr(
  store: Store,
  id: string,
  input: Auth & { url: string; state: PrState },
): Job {
  if (!/^https?:\/\//.test(input.url)) throw new ValidationError('PR url must be http(s).');
  return mutate(store, id, input, (job) => {
    if (job.stage !== 'pr' && job.stage !== 'completed') {
      throw new ValidationError('A PR can only be recorded in the pr stage.');
    }
    return {
      patch: { prUrl: input.url, prState: input.state },
      events: [{ type: 'pr.recorded', payload: { url: input.url, state: input.state } }],
    };
  });
}

/**
 * Record the outcome of `gh pr ready` after `orch gh ci` completed the job: event `pr.ready`, and
 * `prState` becomes `ready` on success. Never changes stage, status, or the CI verdict. It is the
 * last write of the completing `orch gh ci` (which held the lease for it), so it releases the job.
 */
export function recordPrReady(
  store: Store,
  id: string,
  input: Auth & { head: string; error: string | null },
): Job {
  return mutate(store, id, input, (job) => {
    if (!job.prUrl) throw new ValidationError('No PR recorded for this job.');
    const ok = input.error === null;
    const release = TERMINAL_STATUSES.includes(job.status) ? RELEASED : {};
    return {
      patch: ok ? { prState: 'ready', ...release } : release,
      events: [{ type: 'pr.ready', payload: { head: input.head, ok, error: input.error } }],
    };
  });
}

/** GitHub's answer about the PR (`pr.observed`), or the outcome of a human's merge (`pr.merged`). */
export type PrObservation =
  | {
      event: 'pr.observed';
      state: PrState | undefined;
      head: string | null;
      /** GitHub's `mergeable` (MERGEABLE, CONFLICTING, UNKNOWN), when read. */
      mergeable?: string | null | undefined;
    }
  /** A merge GitHub refused; a merge it confirmed is `recordMerge`. */
  | { event: 'pr.merged'; head: string; error: string };

/**
 * Record what GitHub said about the PR, or a refused merge attempt. Patches only `prState`, and
 * only from an observation; never the CI verdict, stage, or status.
 */
export function recordPrState(store: Store, id: string, auth: Auth, o: PrObservation): Job {
  return mutate(store, id, auth, (job) => {
    if (!job.prUrl) throw new ValidationError('No PR recorded for this job.');
    if (o.event === 'pr.merged') {
      return {
        patch: {},
        events: [{ type: 'pr.merged', payload: { head: o.head, ok: false, error: o.error } }],
      };
    }
    return {
      patch: o.state ? { prState: o.state } : {},
      events: [
        {
          type: 'pr.observed',
          payload: { state: o.state ?? null, head: o.head, mergeable: o.mergeable ?? null },
        },
      ],
    };
  });
}

/** A merge GitHub confirmed for the job's PR, with what comparing its tree found. */
export interface ConfirmedMerge extends MergedTree {
  /** The PR head GitHub merged. */
  head: string | null;
  /** The commit GitHub created on the base. */
  mergeCommit: string;
  /** `head` is the job's `ciHead` and the merged tree is its tree (`mergedTreeVerdict`). */
  verified: boolean;
  /** Why not, when `verified` is false. */
  reason: string | null;
}

/**
 * The merge recorded for `mergeCommit` (the first `pr.merged` evidence for it, which is final),
 * or null. Fields an older event did not record read as null.
 */
export function recordedMerge(db: Db, id: string, mergeCommit: string): ConfirmedMerge | null {
  const p = eventsOfTypes(db, id, ['pr.merged']).findLast(
    (e) => e.payload['ok'] === true && e.payload['mergeCommit'] === mergeCommit,
  )?.payload;
  if (!p) return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    head: str(p['head']),
    mergeCommit,
    verified: p['verified'] === true,
    reason: str(p['reason']),
    baseSha: str(p['baseSha']),
    verifiedTree: str(p['verifiedTree']),
    mergedTree: str(p['mergedTree']),
    treeMatches: typeof p['treeMatches'] === 'boolean' ? p['treeMatches'] : null,
    assurance:
      p['assurance'] === 'prevented' || p['assurance'] === 'detected' ? p['assurance'] : null,
  };
}

export interface MergeRecord {
  /** A `pr.merged` evidence event was (or would be) appended; false when it already existed. */
  recorded: boolean;
  /** The merge as recorded: the earlier evidence for this merge commit when there is one. */
  merge: ConfirmedMerge;
  /** What happened to the job's ticket; null for a job without one. */
  ticket: TicketMergeOutcome | null;
  /** Anything was (or would be) written. */
  changed: boolean;
}

/**
 * What recording `fresh` for `job` writes: the evidence event unless it is there, and the ticket's
 * part. The first evidence for a merge commit is final: a repeat settles the ticket from it, never
 * from a fresh comparison.
 */
function planMerge(
  tx: Db,
  job: Job,
  fresh: ConfirmedMerge,
  ts: string,
  write: boolean,
  overlap: OverlapRecord | null = null,
  source?: MergeSource,
) {
  if (!job.prUrl) throw new ValidationError('No PR recorded for this job.');
  const prior = recordedMerge(tx, job.id, fresh.mergeCommit);
  const m = prior ?? fresh;
  const events = prior
    ? []
    : [
        {
          type: 'pr.merged',
          payload: {
            head: m.head,
            ok: true,
            error: null,
            mergeCommit: m.mergeCommit,
            verifiedHead: job.ciHead,
            verified: m.verified,
            reason: m.reason,
            baseSha: m.baseSha,
            verifiedTree: m.verifiedTree,
            mergedTree: m.mergedTree,
            treeMatches: m.treeMatches,
            assurance: m.assurance,
            base: job.baseBranch,
            prUrl: job.prUrl,
            ticketId: job.ticketId,
            ...(source ? { source } : {}),
          },
        },
        // What merging under other jobs cost this one (core/overlap.ts): once, with the evidence.
        ...(overlap === null ? [] : [{ type: 'job.overlap', payload: { ...overlap } }]),
      ];
  const ticket =
    job.ticketId === null
      ? null
      : settleTicketForMerge(
          tx,
          job.ticketId,
          { job, prUrl: job.prUrl, ...m, source },
          job.ownerSession,
          ts,
          write,
        );
  const record: MergeRecord = {
    recorded: prior === null,
    merge: m,
    ticket,
    changed: prior === null || job.prState !== 'merged' || ticket?.changed === true,
  };
  return { events, record };
}

/** What `recordMerge` would write for this merge, without writing: nothing when `changed` is false. */
export function pendingMerge(db: Db, id: string, m: ConfirmedMerge): MergeRecord {
  return planMerge(db, getJob(db, id), m, now(), false).record;
}

/**
 * Record a merge GitHub confirmed, in one transaction: `prState: merged`, the evidence event
 * (`pr.merged` with the merged head, the merge commit, the verified head, and the base), and the
 * job's ticket (`settleTicketForMerge`), and `overlap` as a `job.overlap` event when given.
 * Repeating it for the same merge commit appends nothing; a ticket that could not be closed
 * earlier is closed once what kept it open is gone. Never changes stage, status, or the CI
 * verdict. `source` marks a merge a refresh found (`MergeSource`).
 */
export function recordMerge(
  store: Store,
  id: string,
  auth: Auth,
  m: ConfirmedMerge,
  overlap: OverlapRecord | null = null,
  source?: MergeSource,
): MergeRecord {
  return mutateReturning(store, id, auth, (job, tx, ts) => {
    const { events, record } = planMerge(tx, job, m, ts, true, overlap, source);
    return { patch: { prState: 'merged' }, events, value: record };
  });
}

/** A `pr.merged` event that is merge evidence: confirmed, with its merge commit. */
const isMergeEvidence = (e: Event): boolean =>
  e.payload['ok'] === true && typeof e.payload['mergeCommit'] === 'string';

/** The newest recorded merge evidence of a job (`recordMerge`), or null. */
export function mergeEvidence(db: Db, id: string): Record<string, unknown> | null {
  return eventsOfTypes(db, id, ['pr.merged']).find(isMergeEvidence)?.payload ?? null;
}

/** The jobs among `ids` for which `mergeEvidence` is not null, in one query. */
export function mergeRecordedFor(db: Db, ids: readonly string[]): Set<string> {
  const all = eventsByJob(db, ids, ['pr.merged']);
  return new Set(ids.filter((id) => all.get(id)?.some(isMergeEvidence)));
}

/** The session recorded by a `session.attached` event, or null when the payload is unusable. */
export function sessionOf(e: Event | undefined): SessionRef | null {
  const p = e?.payload;
  if (!p || typeof p['provider'] !== 'string' || typeof p['ref'] !== 'string') return null;
  return {
    provider: p['provider'] as SessionRef['provider'],
    ref: p['ref'],
    cwd: typeof p['cwd'] === 'string' ? p['cwd'] : null,
  };
}

/** Current execution session per job (the newest attachment), null where none was recorded. */
export function sessionsByJob(db: Db, jobIds: readonly string[]): Map<string, SessionRef | null> {
  const latest = latestEventsByJob(db, jobIds, [SESSION_EVENT]);
  return new Map(jobIds.map((id) => [id, sessionOf(latest.get(id)?.get(SESSION_EVENT))]));
}

export interface AttachSessionInput {
  session: SessionRef;
  /** Required while the job is owned; an unowned (just dispatched) job accepts the launcher's record. */
  token?: string | undefined;
  actor?: string | undefined;
}

/**
 * Record which execution session drives the job now. Metadata, never workflow state: the owner
 * records it with its token; a job nobody owns yet (dispatched, not claimed) accepts it from the
 * session that launched it. Re-attaching the current ref changes nothing; a different one is
 * appended and the earlier attachments stay in the event log as history.
 */
export function attachSession(
  store: Store,
  id: string,
  input: AttachSessionInput,
): { job: Job; changed: boolean } {
  return store.db.transaction(
    (tx) => {
      const ts = now();
      const job = getJob(tx, id);
      if (job.ownerToken !== null) checkAuth(job, { token: input.token });
      const current = sessionsByJob(tx, [id]).get(id) ?? null;
      const s = input.session;
      if (current?.provider === s.provider && current.ref === s.ref) {
        return { job, changed: false };
      }
      const renew = job.ownerToken !== null && job.leaseExpiresAt !== null;
      const updated = apply(
        tx,
        job,
        renew ? { leaseExpiresAt: leaseUntil(ts, job.leaseMinutes) } : {},
        ts,
        [
          {
            type: SESSION_EVENT,
            payload: {
              provider: s.provider,
              ref: s.ref,
              cwd: s.cwd,
              previous: current ? { provider: current.provider, ref: current.ref } : null,
            },
          },
        ],
        input.actor ?? job.ownerSession,
      );
      return { job: updated, changed: true };
    },
    { behavior: 'immediate' },
  );
}

/**
 * Claim one status-mail batch: move `mailCursor` from `expected` to `to` only if it still holds
 * `expected`. True when this process won and may send. Mail state is metadata, like a session
 * attachment: no owner check, no revision, updatedAt, or lease change.
 */
export function claimMailCursor(
  store: Store,
  id: string,
  expected: number | null,
  to: number,
): boolean {
  return store.db.transaction(
    (tx) => {
      const won = tx
        .update(jobs)
        .set({ mailCursor: to })
        .where(
          and(
            eq(jobs.id, id),
            expected === null ? isNull(jobs.mailCursor) : eq(jobs.mailCursor, expected),
          ),
        )
        .returning({ id: jobs.id })
        .get();
      return won !== undefined;
    },
    { behavior: 'immediate' },
  );
}

export type MailOutcome =
  | { sent: true; messageId: string; subject: string; inReplyTo: string | null }
  | { sent: false; error: string };

/**
 * Record a claimed batch's outcome: thread ids and subject on success, plus a `mail.sent` or
 * `mail.failed` event. Metadata like `claimMailCursor`: no owner check, revision, or lease change.
 */
export function recordMailOutcome(store: Store, id: string, outcome: MailOutcome): void {
  store.db.transaction(
    (tx) => {
      const ts = now();
      const job = getJob(tx, id);
      if (outcome.sent) {
        tx.update(jobs)
          .set({
            mailThreadId: job.mailThreadId ?? outcome.messageId,
            mailLastId: outcome.messageId,
            mailSubject: outcome.subject,
          })
          .where(eq(jobs.id, id))
          .run();
        appendEvent(
          tx,
          id,
          'mail.sent',
          { messageId: outcome.messageId, inReplyTo: outcome.inReplyTo },
          null,
          ts,
        );
      } else {
        appendEvent(tx, id, 'mail.failed', { error: outcome.error }, null, ts);
      }
    },
    { behavior: 'immediate' },
  );
}

/**
 * Record that the PR body write at CI completion failed (`receipt.failed`, source `complete`).
 * The completion has already released the lease, so like `recordMailOutcome`: no owner check,
 * revision, or lease change. Only `reconcileCi` calls it, after its own authorized completion.
 */
export function recordCompletionReceiptFailure(store: Store, id: string, reason: string): void {
  store.db.transaction(
    (tx) => {
      getJob(tx, id);
      appendEvent(tx, id, 'receipt.failed', { reason, source: 'complete' }, null, now());
    },
    { behavior: 'immediate' },
  );
}

/** Longest posted notice; a note for the session, not a document. */
export const NOTICE_MAX = 2000;
/** Longest poster name (`--by`). */
export const NOTICE_BY_MAX = 100;

/**
 * Post a notice for the job's session (`notice.posted`), shown by `orch factory next` until the
 * owner acknowledges it. The poster is not the owner, so no token; metadata like
 * `recordMailOutcome`: no revision, updatedAt, or lease change. Text and poster are kept to one
 * line without control characters, so a post cannot forge plan lines or drive the terminal.
 */
export function postNotice(
  store: Store,
  id: string,
  input: { text: string; actor: string },
): { jobId: string; eventId: number; text: string; by: string } {
  const text = stripControl(input.text).trim();
  if (text === '') throw new ValidationError('A notice needs a non-blank text.');
  if (text.length > NOTICE_MAX) {
    throw new ValidationError(`A notice is at most ${String(NOTICE_MAX)} characters.`);
  }
  const by = stripControl(input.actor).trim() || 'human';
  if (by.length > NOTICE_BY_MAX) {
    throw new ValidationError(`A poster name is at most ${String(NOTICE_BY_MAX)} characters.`);
  }
  return store.db.transaction(
    (tx) => {
      const job = getJob(tx, id);
      if (TERMINAL_STATUSES.includes(job.status)) {
        throw new ValidationError(`${id} is ${job.status}; nobody would read the notice.`);
      }
      const eventId = appendEvent(tx, id, 'notice.posted', { text }, by, now());
      return { jobId: id, eventId, text, by };
    },
    { behavior: 'immediate' },
  );
}

/**
 * The owner acknowledges every posted notice up to `through` (`notice.acked`): one owner-checked
 * `mutate` that first checks `through` is one of this job's `notice.posted` events.
 */
export function ackNotice(store: Store, id: string, auth: Auth, through: number): Job {
  return mutate(store, id, auth, (_job, tx) => {
    const posted = eventsOfTypes(tx, id, ['notice.posted']).some((e) => e.id === through);
    if (!posted) throw new ValidationError(`Event ${String(through)} is not a notice of ${id}.`);
    return { patch: {}, events: [{ type: 'notice.acked', payload: { through } }] };
  });
}

function checkAuth(job: Job, auth: Auth): void {
  assertOwner(job, auth.token);
  if (auth.expectRevision !== undefined && auth.expectRevision !== job.revision) {
    throw new OwnershipError(
      `Stale revision: expected ${String(auth.expectRevision)}, job is at ${String(job.revision)}.`,
    );
  }
}

/** Ownership and revision check without a write, for operations that act outside the DB first. */
export function authorize(store: Store, id: string, auth: Auth): Job {
  const job = getJob(store.db, id);
  checkAuth(job, auth);
  return job;
}

/**
 * Extend the owner's lease by `job.leaseMinutes` from now, keeping the token: for a command that
 * holds the job a long time without writing (`orch verify` waiting its turn). Owner-checked.
 */
export function renewLease(store: Store, id: string, auth: Auth): Job {
  return mutate(store, id, auth, (job, _tx, ts) => ({
    patch: { leaseExpiresAt: leaseUntil(ts, job.leaseMinutes) },
    events: [],
  }));
}

/** Append an informational event (worktree integrated, branch pushed) as the owner. */
export function recordEvent(
  store: Store,
  id: string,
  auth: Auth,
  type: string,
  payload: Record<string, unknown>,
): Job {
  if (!/^[a-z]+\.[a-z-]+$/.test(type)) throw new ValidationError(`Bad event type: ${type}`);
  return mutate(store, id, auth, () => ({ patch: {}, events: [{ type, payload }] }));
}

// ---------------------------------------------------------------------------------------------

export interface Decision {
  patch: Partial<Job>;
  events: { type: string; payload: Record<string, unknown> }[];
}

/** Owner-checked, revision-bumped, lease-renewing transaction around a pure decision. */
export function mutate(
  store: Store,
  id: string,
  auth: Auth,
  decide: (job: Job, tx: Db, ts: string) => Decision,
): Job {
  return store.db.transaction(
    (tx) => {
      const ts = now();
      const job = getJob(tx, id);
      checkAuth(job, auth);
      const decided = decide(job, tx, ts);
      const { events } = decided;
      // A finished job has no worker: the write that finishes it gives up the lease. Events
      // still name the finishing session as actor.
      const finishes =
        decided.patch.status !== undefined && TERMINAL_STATUSES.includes(decided.patch.status);
      const patch = finishes && !auth.holdLease ? { ...decided.patch, ...RELEASED } : decided.patch;
      const renew = patch.ownerToken === undefined && job.leaseExpiresAt !== null;
      return apply(
        tx,
        job,
        renew ? { ...patch, leaseExpiresAt: leaseUntil(ts, job.leaseMinutes) } : patch,
        ts,
        events,
        job.ownerSession,
      );
    },
    { behavior: 'immediate' },
  );
}

/** `mutate` for decisions that also produce a row (the artifact, review, run) the caller needs. */
export function mutateReturning<T>(
  store: Store,
  id: string,
  auth: Auth,
  decide: (job: Job, tx: Db, ts: string) => Decision & { value: T },
): T {
  let value!: T; // assigned inside the transaction, which either commits or throws
  mutate(store, id, auth, (job, tx, ts) => {
    const d = decide(job, tx, ts);
    value = d.value;
    return d;
  });
  return value;
}

function apply(
  tx: Db,
  job: Job,
  patch: Partial<Job>,
  ts: string,
  events: Decision['events'],
  actor: string | null,
): Job {
  const updated = tx
    .update(jobs)
    .set({ ...patch, revision: job.revision + 1, updatedAt: ts })
    .where(and(eq(jobs.id, job.id), eq(jobs.revision, job.revision)))
    .returning()
    .get();
  // Inside an immediate transaction this cannot happen; kept as a guard against driver bugs.
  if (!updated) throw new OwnershipError(`Concurrent modification of ${job.id}; retry.`);
  for (const e of events) appendEvent(tx, job.id, e.type, e.payload, actor, ts);
  return updated;
}
