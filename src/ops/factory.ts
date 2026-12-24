/**
 * The factory skill's oracle. Given a job, decide deterministically what the coordinating Claude
 * session must do next: which stage, which subagents (with models), which artifacts, and the exact
 * CLI commands to run. The skill follows this plan instead of reasoning about workflow state.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type AcceptanceEntry, awaitingText, unaccepted } from '../core/acceptance.ts';
import { CI_MAX_SESSION_POLLS, waitSeconds } from '../core/ci.ts';
import { ValidationError } from '../core/errors.ts';
import {
  type FailedTest,
  type Flake,
  integrateFirst,
  integrateFirstAdvice,
} from '../core/flake.ts';
import { leaseExpired } from '../core/ownership.ts';
import { displayPath, jobArtifactDir } from '../core/paths.ts';
import type { Carried } from '../core/review-carry.ts';
import { COVERAGE_HEADING, coverageLine, type SensitiveReport } from '../core/sensitive.ts';
import { CHECKLIST_DELIMITER, openChecklist, ticketKey, waitToIntegrate } from '../core/tickets.ts';
import {
  drawnModelsOf,
  fallbacksOf,
  type FactoryConfig,
  parseConfig,
  resolveRoles,
  reviewersForFiles,
  type Role,
} from '../core/roles.ts';
import {
  type ActionSource,
  blockingCount,
  completionOf,
  describeNext,
  challengeSlot,
  ciCarriesThroughIntegration,
  LAST_CHALLENGE_SLOT,
  latestChallenge,
  now,
  prPhase,
  requiredArtifact,
  RESUMABLE_STATUSES,
  reviewArtifact,
  scopeGapSpecRefusal,
  simplifyArtifact,
  simplifyReviewArtifact,
  type Stage,
  TERMINAL_STATUSES,
} from '../core/workflow.ts';
import { dirtyFiles, fetchBase, remoteExists } from '../git/repo.ts';
import { tryGit } from '../git/run.ts';
import type { WorktreeInfo } from '../git/worktree.ts';
import { validateArtifact } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import { eventsOfTypes } from '../storage/events.ts';
import {
  acceptanceEntries,
  claimJob,
  createJob,
  type CreateJobInput,
  getJob,
  jobDetail,
  predecessorsOf,
  releaseJob,
  resumeJob,
} from '../storage/jobs.ts';
import type { Artifact, Event, Integration, Job, Review } from '../storage/schema.ts';
import { getTicket, waitingOn } from '../storage/tickets.ts';
import { latestRun, listIntegrations } from '../storage/verification.ts';
import { carryFor, isPreReview } from './gates.ts';
import { issue as ghIssue, isObservation, rerunsFor } from './github.ts';
import { trackedTickets } from './flaky-tickets.ts';
import { type HumanReviewStatus, humanReviewStatus } from './receipt.ts';
import { jobRepository, requireBaseOnOrigin } from './repo.ts';
import { controllerTakesCi } from './runner-state.ts';
import { type TicketJobRequest, ticketJobRequest } from './tickets.ts';
import {
  currentFlakes,
  effectivePolicy,
  sensitiveReport,
  testCountItems,
  verificationStatus,
  type VerificationStatus,
} from './verify.ts';
import { adoptWorktree, createWorktree, showWorktree } from './worktree.ts';

export function configPath(store: Store): string {
  return join(store.paths.config, 'factory.json');
}

export function loadConfig(store: Store): FactoryConfig {
  return loadConfigFile(configPath(store));
}

/** The user's factory.json at `file`, validated; the defaults when it does not exist. */
export function loadConfigFile(file: string): FactoryConfig {
  if (!existsSync(file)) return parseConfig(undefined);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ValidationError(`${displayPath(file)} is not valid JSON: ${(err as Error).message}`);
  }
  return parseConfig(raw);
}

export type Step =
  | 'resume' // nobody owns it (or the lease lapsed / it was interrupted): run factory resume
  | 'create-worktree'
  | 'run-stage' // do the stage's work, register the artifact, complete
  | 'needs-human'
  | 'waiting' // parked on other tickets (`plan.waitingOn`): no stage command until they are done
  | 'done'
  | 'cancelled';

export interface AgentTask {
  role: string;
  agent: string;
  model: string;
  /** Artifact the agent must write, relative to the artifact directory. */
  artifact: string;
}

export interface ArtifactCheck {
  path: string;
  stage: Stage;
  ok: boolean;
  problem?: string;
}

export interface Plan {
  jobId: string;
  title: string;
  stage: Stage;
  status: Job['status'];
  round: number;
  maxRounds: number;
  step: Step;
  /** Why this step; shown to the coordinator. */
  reason: string;
  owner: { session: string | null; leaseExpiresAt: string | null; expired: boolean };
  repo: { identity: string; path: string; baseBranch: string };
  artifactDir: string;
  worktree: (WorktreeInfo & { fingerprint: string }) | null;
  /**
   * Uncommitted files in the initiating checkout (`repo.path`). The factory never writes there;
   * a list that grows during a stage means a subagent or project-local skill used the wrong
   * directory. Null when the checkout is not reachable.
   */
  checkoutDirty: string[] | null;
  /** Latest verification run against the current HEAD and policy; null without a worktree. */
  verification: VerificationStatus | null;
  /** Sensitive paths in the job's diff, disabled tests, and policy drift; null without a diff. */
  sensitive: SensitiveReport | null;
  /**
   * Newest likely-flaky verification failure; null for finished jobs or after a newer pass. A label
   * only. Each test carries the open or in-progress ticket that tracks it (`trackedTickets`).
   */
  flake: (Omit<Flake, 'tests'> & { tests: (FailedTest & { ticket: number | null })[] }) | null;
  /** Most recent base integration attempt, if any. */
  integration: Integration | null;
  /** Rendered UI touched (decides whether UI reviewers run). */
  ui: boolean;
  agents: AgentTask[];
  /**
   * In the review stage, the reviewers that do not run this round: each one's PASS of `fromRound`,
   * given at `fromHead`, is recorded with `review record --carry` (`carryFor` in ops/gates.ts).
   * Empty when the carry rule does not hold, and outside review.
   */
  carried: Carried[];
  /** Reviewers of the current round, with their recorded verdicts. */
  reviews: { reviewer: string; verdict: Review['verdict'] }[];
  /**
   * In the review stage, the head the newest earlier round's verdicts were recorded at (rounds
   * with no recorded head, such as a CI or integration rework, are skipped): reviewers of round 2
   * and later judge `git diff <previousHead>..HEAD`. Null in round 1, when no earlier round
   * recorded a head, and outside review.
   */
  previousHead: string | null;
  requiredArtifacts: string[];
  /** Registered artifacts, re-verified against disk. */
  artifacts: ArtifactCheck[];
  /** Literal commands, in order; the skill substitutes `<token>` in each. */
  commands: string[];
  pr: { url: string | null; state: string | null; ciStatus: string | null };
  /** CI reconciliation state: which commit the rollup describes and the repair budget. */
  ci: {
    head: string | null;
    /** The recorded rollup is for the worktree HEAD. */
    current: boolean;
    repairs: number;
    maxRepairs: number;
    /** Observations of the current head so far (one per `orch gh ci`). */
    polls: number;
    /** Observations of the current head since this session claimed the job. */
    sessionPolls: number;
    /** Re-runs GitHub accepted for the current head. */
    reruns: number;
    /** Seconds to sleep before the next `orch gh ci` while checks are pending. */
    waitSeconds: number;
    /**
     * True when CI is pending and this session has observed the head CI_MAX_SESSION_POLLS times,
     * or once when a live controller launched this session and polls CI itself
     * (`controllerTakesCi`).
     */
    release: boolean;
    /**
     * True when the newest observation of the worktree HEAD is `base-failing`: the job waits for a
     * green base and the session only releases it; no person is needed.
     */
    baseFailing: boolean;
    /** Reason from the newest observation. */
    lastReason: string | null;
  };
  /** Last escalation reason, when the job is in needs-human. */
  blockedReason?: string | null;
  /** The unfinished tickets the job waits on (`waitingOn`); empty when it does not wait. */
  waitingOn: number[];
  /**
   * The job's acceptance items (the ticket's, then proposed ones): what a person must accept
   * before the merge, each with its state for the worktree HEAD (for the verified head once the
   * job is completed) and where its files go. Empty for a job without items.
   */
  acceptance: Pick<
    AcceptanceEntry,
    'id' | 'kind' | 'instruction' | 'target' | 'source' | 'state' | 'expected'
  >[];
  /**
   * The answer of the repository's `humanReview` command for the job's verified head, stale when
   * the worktree HEAD (else `ci.head`) is another commit; read from recorded events, never run.
   */
  humanReview: HumanReviewStatus;
  /** Outside events for the session, read before acting on the step. */
  notices: Notice[];
  /** Command that acknowledges the posted messages shown; null when none or the job is finished. */
  noticeAck: string | null;
}

/**
 * Something that happened outside the session: derived from state on every plan (base moved, PR
 * merged, cancelled, fetch failed) or posted by a human or tool until the owner acknowledges it.
 */
export interface Notice {
  kind: 'base-moved' | 'pr-merged' | 'cancelled' | 'fetch-failed' | 'message';
  text: string;
  at: string | null;
  by: string | null;
  eventId: number | null;
}

/** A re-land job's single predecessor, and whether this job's branch started at its branch. */
interface Reland {
  from: Job;
  seeded: boolean;
}

// ponytail: a job with several predecessors is not treated as a re-land here; relandJob makes one.
function relandOf(store: Store, job: Job): Reland | null {
  const preds = predecessorsOf(store.db, job.id);
  const [from] = preds;
  if (preds.length !== 1 || !from) return null;
  const created = eventsOfTypes(store.db, job.id, ['worktree.created'])[0];
  const ref = (created?.payload['from'] as { ref?: unknown } | undefined)?.ref;
  const seeded = from.branch !== null && (ref === from.branch || ref === `origin/${from.branch}`);
  return { from, seeded };
}

/** What a re-land job in spec or build is told about its starting point, or null. */
function relandNote(job: Job, reland: Reland | null, worktree: WorktreeInfo): string | null {
  if (!reland || (job.stage !== 'spec' && job.stage !== 'build')) return null;
  const a = reland.from;
  if (!reland.seeded) {
    return (
      `Re-land of ${a.id}: ${a.branch ? `its branch ${a.branch} was not found` : 'it had no branch'}, ` +
      `so this branch starts from ${job.baseBranch} and the work is re-implemented from the request.`
    );
  }
  if ((worktree.behind ?? 0) === 0) return null;
  return (
    `Re-land of ${a.id}: this branch starts at the head of ${a.id}'s branch ${a.branch ?? '?'}. ` +
    `In build, the builder merges ${job.baseBranch} (git merge ${worktree.baseRef ?? job.baseBranch}), ` +
    `resolves the conflicts keeping ${a.id}'s changes and the original scope, and commits the merge; ` +
    'the result is reviewed as new code. Do not run orch worktree integrate before that.' +
    (job.stage === 'spec'
      ? ` The spec describes a conflict resolution of ${a.id}'s change, not a fresh implementation.`
      : '')
  );
}

/**
 * What a job in spec or build is told when its branch started at a person's seed
 * (`orch ticket adopt`, decision 2026-12-08-adopt-seeds-a-ticket), or null.
 */
function seedNote(store: Store, job: Job): string | null {
  if (job.ticketId === null || (job.stage !== 'spec' && job.stage !== 'build')) return null;
  const seed = getTicket(store.db, job.ticketId).seedBranch;
  if (!seed) return null;
  const created = eventsOfTypes(store.db, job.id, ['worktree.created'])[0];
  const ref = (created?.payload['from'] as { ref?: unknown } | undefined)?.ref;
  if (ref !== `origin/${seed}`) return null;
  const start = `This branch starts at a person's seed (${seed}): code they began by hand and handed over with orch ticket adopt.`;
  if (job.stage === 'spec') {
    return `${start} Write the spec from the ticket body, not from the diff; build completes the seed against it.`;
  }
  const draft =
    `${start} Treat the seed as a draft, not as finished work: merge ${job.baseBranch} if the branch is ` +
    `behind and resolve the conflicts, complete what the ${job.mode === 'fast' ? 'ticket' : 'spec'} asks, ` +
    'add tests, run orch verify, and write build.md.';
  return job.mode === 'fast' ? draft : `${draft} The seed is reviewed as new code.`;
}

function noticesFor(
  store: Store,
  job: Job,
  worktree: WorktreeInfo | null,
  fetchError: string | undefined,
  reland: Reland | null,
): Notice[] {
  const id = job.id;
  const out: Notice[] = [];
  const derived = (kind: Notice['kind'], text: string): Notice => ({
    kind,
    text,
    at: null,
    by: null,
    eventId: null,
  });
  const finished = TERMINAL_STATUSES.includes(job.status);
  const behind = worktree?.behind ?? 0;
  if (worktree?.baseRef && behind > 0 && !finished && job.stage !== 'needs-human') {
    const sha = tryGit(worktree.path, 'rev-parse', worktree.baseRef)?.slice(0, 7) ?? '?';
    const integrate = `orch worktree integrate ${id} --token <token>`;
    out.push(
      derived(
        'base-moved',
        `Base ${job.baseBranch} moved: ${String(behind)} commit(s) ahead of this branch at ${sha}; ` +
          (reland?.seeded && (job.stage === 'spec' || job.stage === 'build')
            ? `this job re-lands ${reland.from.id} and its branch starts at ${reland.from.id}'s head: ` +
              `in build, the builder merges ${worktree.baseRef} into it, resolves the conflicts, and ` +
              'commits the merge. Do not run `orch worktree integrate` before that.'
            : job.stage === 'review'
              ? `integrate after this round completes (${integrate}).`
              : `run \`${integrate}\` before the next \`orch verify\`.`),
      ),
    );
  }
  if (job.prState === 'merged') {
    out.push(derived('pr-merged', `PR merged: ${job.prUrl ?? 'no URL'}.`));
  }
  if (fetchError !== undefined) {
    out.push(
      derived(
        'fetch-failed',
        `Could not fetch origin/${job.baseBranch} (${fetchError}); base-moved uses the last fetched ref.`,
      ),
    );
  }
  const own = eventsOfTypes(store.db, id, ['job.cancelled', 'notice.posted', 'notice.acked']);
  const cancelled = own.find((e) => e.type === 'job.cancelled');
  if (cancelled) {
    const reason =
      typeof cancelled.payload['reason'] === 'string' ? cancelled.payload['reason'] : '';
    out.push({
      kind: 'cancelled',
      text: `Cancelled by ${cancelled.actor ?? 'unknown'}: ${reason || 'no reason given'}`,
      at: cancelled.createdAt,
      by: cancelled.actor,
      eventId: cancelled.id,
    });
  }
  // Event ids are global and increasing; acknowledged means id <= the largest `through`.
  const acked = Math.max(
    0,
    ...own.filter((e) => e.type === 'notice.acked').map((e) => Number(e.payload['through']) || 0),
  );
  for (const e of own.filter((x) => x.type === 'notice.posted' && x.id > acked).reverse()) {
    out.push({
      kind: 'message',
      text: String(e.payload['text']),
      at: e.createdAt,
      by: e.actor,
      eventId: e.id,
    });
  }
  return out;
}

function tryDirty(root: string): string[] | undefined {
  try {
    return dirtyFiles(root);
  } catch {
    return undefined;
  }
}

/** Stable hash of HEAD plus the dirty-file list, to detect writes by read-only reviewers. */
export function fingerprint(info: WorktreeInfo): string {
  const h = createHash('sha256');
  h.update(info.head ?? '');
  for (const f of [...info.dirty].sort()) h.update(`\n${f}`);
  return h.digest('hex').slice(0, 16);
}

const CHANGED_SINCE_REGISTRATION = 'content changed since registration';

/**
 * The steps that continue a spec escalation, shared by the escalate reason, the needs-human
 * plan, and the controller's `next:` hint so they never disagree.
 */
export function specResumeSteps(id: string, artifactDir: string, ticketId: number | null): string {
  const run = ticketId === null ? `/factory ${id}` : `orch do ${ticketKey(ticketId)}`;
  return (
    `1. edit ${displayPath(join(artifactDir, 'spec.md'))}; 2. choose Resume at spec on the dashboard (orch ui), ` +
    `or run orch factory resume ${id} --to spec --release; 3. run ${run}`
  );
}

/**
 * Whether spec.md on disk differs from its registered content after a human `resume --to spec`
 * newer than the registration of the latest challenge (`reviewed`).
 */
function humanSpecEdit(events: Event[], reviewed: string, checks: ArtifactCheck[]): boolean {
  const challengedAt = events.findLast(
    (e) =>
      (e.type === 'artifact.registered' || e.type === 'artifact.replaced') &&
      e.payload['path'] === reviewed,
  )?.id;
  const resumedAt = events.findLast(
    (e) => e.type === 'job.resumed' && e.payload['to'] === 'spec',
  )?.id;
  if (challengedAt === undefined || resumedAt === undefined || resumedAt < challengedAt) {
    return false;
  }
  return checks.some((c) => c.path === 'spec.md' && c.problem === CHANGED_SINCE_REGISTRATION);
}

function checkArtifacts(store: Store, job: Job, artifacts: Artifact[]): ArtifactCheck[] {
  const dir = jobArtifactDir(job.id, store.paths);
  return artifacts.map((a) => {
    try {
      const checked = validateArtifact(dir, a.path);
      if (a.sha256 && checked.sha256 !== a.sha256) {
        return {
          path: a.path,
          stage: a.stage,
          ok: false,
          problem: CHANGED_SINCE_REGISTRATION,
        };
      }
      return { path: a.path, stage: a.stage, ok: true };
    } catch (err) {
      return { path: a.path, stage: a.stage, ok: false, problem: (err as Error).message };
    }
  });
}

function reviewersForJob(
  roles: Role[],
  config: FactoryConfig,
  worktree: WorktreeInfo | null,
  uiOverride: boolean | undefined,
): { ui: boolean; reviewers: Role[] } {
  const files = worktree ? [...worktree.changedFiles, ...worktree.dirty] : [];
  return reviewersForFiles(roles, files, config.uiPatterns, uiOverride);
}

export interface PlanOptions {
  /** Force UI reviewers on or off instead of detecting from the diff. */
  ui?: boolean | undefined;
  /** Why fetching the base failed (from `planJobFresh`); shown as a `fetch-failed` notice. */
  fetchError?: string | undefined;
}

/**
 * `planJob` after fetching the base, so `base-moved` reflects origin: the session's
 * `orch factory next|status`. Other readers (dashboard, mail, recovery) call `planJob`, which
 * never fetches. No `origin`, no worktree, or a finished job: no fetch.
 */
export function planJobFresh(store: Store, id: string, opts: PlanOptions = {}): Plan {
  const job = getJob(store.db, id);
  const finished = TERMINAL_STATUSES.includes(job.status);
  let fetchError: string | undefined;
  if (
    !finished &&
    job.worktreePath !== null &&
    existsSync(job.worktreePath) &&
    remoteExists(job.repoPath)
  ) {
    fetchError = fetchBase(job.worktreePath, job.baseBranch) ?? undefined;
  }
  return planJob(store, id, { ...opts, fetchError });
}

/** What `orch gh ci` did about the draft after completing the job (the newest `pr.ready` event). */
function readyLine(events: Event[]): string {
  const e = [...events].reverse().find((x) => x.type === 'pr.ready');
  if (!e) return 'The PR was already ready (or merged) when CI completed.';
  return e.payload['ok'] === true
    ? 'orch marked the PR ready for review.'
    : `orch could not mark the PR ready (${String(e.payload['error'])}); a human runs gh pr ready.`;
}

/** Build the plan for a job. Read-only. */
export function planJob(store: Store, id: string, opts: PlanOptions = {}): Plan {
  const detail = jobDetail(store, id, 1000);
  const job = detail.job;
  const config = loadConfig(store);
  // The job's recorded draw; a job from before pools draws from the current config, as before.
  // Then its recorded fallbacks (decision 2026-11-26-per-model-limit-falls-back).
  const modelEvents = eventsOfTypes(store.db, id, ['models.drawn', 'models.fallback']);
  const roles = resolveRoles(config, id, drawnModelsOf(modelEvents), fallbacksOf(modelEvents));
  const ts = now();
  const { worktree: wt } = showWorktree(store, id);
  const worktree = wt.exists && wt.isWorktree ? { ...wt, fingerprint: fingerprint(wt) } : null;
  const { ui, reviewers } = reviewersForJob(roles, config, worktree, opts.ui);
  const current = detail.reviews.filter((r) => r.round === job.round);
  const expired = job.ownerSession !== null && leaseExpired(job, ts);
  let verification: VerificationStatus | null = null;
  let sensitive: SensitiveReport | null = null;
  let planProblem = '';
  // Under `ci` before an approval holds for HEAD: the pr/ci pass runs before review.
  let preReview = false;
  if (worktree?.head && worktree.baseRef) {
    const tree = { ...worktree, head: worktree.head };
    try {
      const eff = effectivePolicy(job, tree);
      verification = verificationStatus(store, job, tree, eff);
      sensitive = sensitiveReport(tree, eff);
      const run = verification.valid ? verification.run : null;
      if (job.mode === 'full' && run) {
        const counts = testCountItems(
          store,
          job,
          { run, checks: run.checks },
          eff.mergeBase,
          tree.path,
        );
        sensitive = { ...sensitive, coverage: [...sensitive.coverage, ...counts] };
      }
      preReview = isPreReview(store, job, tree);
    } catch (err) {
      planProblem = (err as Error).message;
    }
  }
  const ciFirst = verification?.policy.authority === 'ci';
  const integrations = listIntegrations(store.db, id);
  const integration = integrations[0] ?? null;
  const required = requiredArtifact(job.stage, job.round);
  const observations = detail.events.filter((e) => e.type === 'ci.observed');
  const lastObserved = observations.at(-1);
  const ciCurrent = job.ciHead !== null && job.ciHead === (worktree?.head ?? null);
  const ofHead = (e: Event) => isObservation(e, job.ciHead);
  const polls = observations.filter(ofHead).length;
  const claimedAt = detail.events.filter((e) => e.type === 'job.claimed').at(-1)?.id ?? 0;
  const sessionPolls = observations.filter((e) => e.id > claimedAt && ofHead(e)).length;
  const baseFailing =
    ciCurrent && observations.filter(ofHead).at(-1)?.payload['outcome'] === 'base-failing';
  const controllerCi = job.stage === 'ci' && controllerTakesCi(store.paths, job);
  const has = (p: string) => detail.artifacts.some((a) => a.path === p);
  // Every mutating command carries the token explicitly: shells spawned by Claude Code do not
  // keep environment variables between calls, so the skill substitutes <token> each time.
  const tok = ' --token <token>';
  const reland = relandOf(store, job);
  const notices = noticesFor(store, job, worktree, opts.fetchError, reland);
  const newestMessage = notices.filter((n) => n.kind === 'message').at(-1)?.eventId;
  const noticeAck =
    newestMessage != null && !TERMINAL_STATUSES.includes(job.status)
      ? `orch job notice ack ${id} --through ${String(newestMessage)}${tok}`
      : null;

  const plan: Plan = {
    jobId: id,
    title: job.title,
    stage: job.stage,
    status: job.status,
    round: job.round,
    maxRounds: job.maxRounds,
    step: 'run-stage',
    reason: '',
    owner: { session: job.ownerSession, leaseExpiresAt: job.leaseExpiresAt, expired },
    repo: { identity: job.repo, path: job.repoPath, baseBranch: job.baseBranch },
    artifactDir: detail.artifactDir,
    worktree,
    checkoutDirty: existsSync(job.repoPath) ? (tryDirty(job.repoPath) ?? null) : null,
    verification,
    sensitive,
    flake: trackedFlake(store, job.repo, currentFlakes(store).get(id) ?? null),
    integration,
    ui,
    agents: [],
    carried: [],
    reviews: current.map((r) => ({ reviewer: r.reviewer, verdict: r.verdict })),
    previousHead: null,
    requiredArtifacts: describeNext(job).requiredArtifacts,
    artifacts: checkArtifacts(store, job, detail.artifacts),
    commands: [],
    pr: { url: job.prUrl, state: job.prState, ciStatus: job.ciStatus },
    ci: {
      head: job.ciHead,
      current: ciCurrent,
      repairs: job.ciRepairs,
      maxRepairs: job.maxCiRepairs,
      polls,
      sessionPolls,
      reruns: rerunsFor(detail.events, job.ciHead).requested,
      waitSeconds: waitSeconds(polls),
      release:
        job.ciStatus === 'pending' && sessionPolls >= (controllerCi ? 1 : CI_MAX_SESSION_POLLS),
      baseFailing,
      lastReason: (lastObserved?.payload['reason'] as string | undefined) ?? null,
    },
    notices,
    noticeAck,
    waitingOn: waitingOn(store.db, job),
    humanReview: humanReviewStatus(store, job, worktree?.head ?? job.ciHead),
    acceptance: acceptanceEntries(
      store.db,
      job,
      job.stage === 'completed' ? undefined : (worktree?.head ?? null),
    ).map(({ id: item, kind, instruction, target, source, state, expected }) => ({
      id: item,
      kind,
      instruction,
      target,
      source,
      state,
      expected,
    })),
  };

  if (job.status === 'cancelled') {
    plan.step = 'cancelled';
    plan.reason = 'The job was cancelled. Nothing to do.';
    return plan;
  }
  if (job.stage === 'completed') {
    plan.step = 'done';
    const done = [...detail.events].reverse().find((e) => e.type === 'job.completed');
    const phase = prPhase(job, completionOf(job.stage, done?.payload));
    const merge =
      `PR phase ${phase}: merging is mergeJob alone (Merge on the dashboard, or orch job merge ` +
      'and the controller where opted in to mergeRepos).';
    plan.reason =
      done?.payload['mergedByHuman'] === true
        ? `PR merged by a human before CI finished (${job.prUrl ?? 'no URL'}): required checks were ` +
          `${job.ciStatus ?? 'unobserved'} for ${job.ciHead?.slice(0, 7) ?? 'no commit'}, ` +
          'the verified, approved HEAD. Nothing to do.'
        : done?.payload['acceptedByHuman'] === true
          ? `Delivery accepted by a human (${job.prUrl ?? 'no URL'}): required checks were ` +
            `${job.ciStatus ?? 'unobserved'} for ${job.ciHead?.slice(0, 7) ?? 'no commit'}; this is a ` +
            `manual close-out, not a CI verdict; the PR was not marked ready. ${merge}`
          : `PR delivered (${job.prUrl ?? 'no URL'}) with required checks ${job.ciStatus ?? 'unobserved'} ` +
            `for ${job.ciHead?.slice(0, 7) ?? 'no commit'}. ${readyLine(detail.events)} ${merge}`;
    const left = job.prState === 'merged' ? [] : unaccepted(plan.acceptance);
    if (left.length > 0) {
      plan.reason +=
        ` ${awaitingText(left)}: the merge is refused until a person accepts each ` +
        `(the dashboard's panel, or orch job accept ${id} <item>).`;
    }
    plan.commands = [`orch gh pr status ${id}`];
    return plan;
  }
  if (job.stage === 'needs-human') {
    plan.step = 'needs-human';
    const blocked = [...detail.events].reverse().find((e) => e.type === 'job.blocked');
    plan.blockedReason = (blocked?.payload['reason'] as string | null | undefined) ?? null;
    plan.reason =
      'A human must decide. Report the blocking reason and stop. To continue' +
      (job.returnStage === 'spec'
        ? `: ${specResumeSteps(id, detail.artifactDir, job.ticketId)}.`
        : ` after the decision: orch factory resume ${id} --to ${job.returnStage ?? '<stage>'}, then run ` +
          (job.ticketId === null ? `/factory ${id}` : `orch do ${ticketKey(job.ticketId)}`));
    plan.commands = [`orch job show ${id}`];
    return plan;
  }
  if (plan.waitingOn.length > 0) {
    const keys = plan.waitingOn.map(ticketKey).join(', ');
    const held = job.ownerSession !== null && !expired;
    plan.step = 'waiting';
    plan.reason =
      `The job waits on ticket(s) ${keys}: its ticket depends on them and they are not done. No person ` +
      `is needed. ${held ? 'Release the job and stop' : 'Stop'}; it continues from ${job.stage} once ` +
      `they are done (orch start, orch do${job.ticketId === null ? '' : ` ${ticketKey(job.ticketId)}`}), ` +
      'after bringing their merge into the branch.';
    plan.commands = held ? [`orch job release ${id}${tok}`] : [];
    return plan;
  }
  if (job.ownerSession === null || expired || RESUMABLE_STATUSES.includes(job.status)) {
    plan.step = 'resume';
    plan.reason =
      job.ownerSession === null
        ? 'No session owns this job.'
        : expired
          ? `The lease held by ${job.ownerSession} lapsed; that session is presumed gone.`
          : `The job is ${job.status}.`;
    plan.commands = [`orch factory resume ${id} --session <your-session-name>`];
    return plan;
  }
  if (!worktree) {
    plan.step = 'create-worktree';
    plan.reason = 'The job has no usable worktree yet.';
    plan.commands = [`orch worktree create ${id}${tok}`, `orch factory next ${id}`];
    return plan;
  }

  const start = job.status === 'pending' ? [`orch job transition ${id} start${tok}`] : [];
  const verify = `orch verify ${id}${tok}`;
  const verifyIfStale = verification?.valid ? [] : [verify];
  const notes: string[] = [];
  const relanding = relandNote(job, reland, worktree);
  if (relanding) notes.push(relanding);
  const seeded = seedNote(store, job);
  if (seeded) notes.push(seeded);
  if (planProblem) notes.push(`Policy problem: ${planProblem}.`);
  if (verification && !verification.configured) {
    notes.push(
      `No verification policy (factory.json) on the base branch: the job cannot pass its gates ` +
        'until one exists (orch init, then commit on the base branch) or a human accepts a proposed ' +
        'policy (dashboard: accept-policy).',
    );
  }
  if (verification?.policy.authorization === 'required') {
    notes.push(
      'The worktree changes the verification policy; a human must accept it (dashboard: accept-policy) ' +
        'or it must be reverted before approval.',
    );
  }
  if (sensitive?.needsReview) {
    notes.push(
      `Sensitive changes need explicit review: ${sensitive.changes.map((c) => c.path).join(', ') || 'see sensitive.scan'}.`,
    );
  }
  if (job.mode === 'full' && sensitive && sensitive.coverage.length > 0) {
    notes.push(
      `Test coverage changes: round-N/consolidated.md and decision.md each need a ` +
        `"## ${COVERAGE_HEADING}" section with one line per item and a reason (orch refuses ` +
        `review and approve otherwise); the lines to copy: ` +
        `${sensitive.coverage.map((i) => coverageLine(i)).join(' | ')}.`,
    );
  }
  const add = (p: string, replace = false) =>
    `orch job artifact add ${id} ${p}${replace ? ' --replace' : ''}${tok}`;
  const complete = `orch job transition ${id} complete${tok}`;
  // What a person must accept before the merge: said where it is built, done where it is delivered.
  const items = plan.acceptance;
  const itemList = items
    .map((i) => `${i.id} ${i.kind}${i.target === null ? '' : ` ${i.target}`} ("${i.instruction}")`)
    .join('; ');
  if (items.length > 0 && job.stage === 'build') {
    notes.push(
      `A person accepts ${String(items.length)} acceptance item(s) before the merge: ${itemList}. Build so ` +
        `each can be produced; the pr stage writes and registers their files. An unanticipated ` +
        `visible change or open question is proposed with orch job acceptance propose ${id} --kind <kind> --instruction "<one line>"${tok}.`,
    );
  }
  const taskFor = (kind: Role['kind'], artifact: string) => {
    const r = roles.find((x) => x.kind === kind);
    return r ? [{ role: r.name, agent: r.agent, model: r.model, artifact }] : [];
  };

  const consolidated = `round-${String(job.round)}/consolidated.md`;
  switch (job.stage) {
    case 'spec': {
      // Write, challenge, revise and challenge again up to the last slot; a CHANGES there goes to a human.
      const spec = detail.artifacts.find((a) => a.path === 'spec.md');
      const latest = latestChallenge(detail.artifacts);
      const reviewed = latest?.path ?? '';
      const n = challengeSlot(reviewed);
      const current = latest !== undefined && latest.specSha256 === spec?.sha256;
      const next = `orch factory next ${id}`;
      if (!spec) {
        plan.agents = taskFor('spec', 'spec.md');
        plan.reason = 'Write the specification from the request and the repository.';
        plan.commands = [...start, add('spec.md'), next];
      } else if (scopeGapSpecRefusal(detail.artifacts)) {
        // The approver found the spec less than the request (DECISION: REWORK-SPEC).
        plan.agents = taskFor('spec', 'spec.md');
        plan.reason =
          'Scope gap at approval: decision.md says REWORK-SPEC, the spec covers less than the request. ' +
          'Revise spec.md from the request and decision.md so it covers every requested case, then it is challenged again.';
        plan.commands = [...start, add('spec.md', true), next];
      } else if (current && latest.marker === 'pass') {
        plan.reason = `${reviewed} passes the current spec.md; complete the stage.`;
        plan.commands = [...start, complete];
      } else if (current && n < LAST_CHALLENGE_SLOT) {
        plan.agents = taskFor('spec', 'spec.md');
        plan.reason = `Revise spec.md to answer the material objections in ${reviewed}, then it is challenged again.`;
        plan.commands = [...start, add('spec.md', true), next];
      } else if (current && humanSpecEdit(detail.events, reviewed, plan.artifacts)) {
        // A human resumed to spec after the last CHANGES and edited spec.md: register it so
        // the next plan re-challenges it. An agent's own edit has no newer human resume.
        plan.agents = taskFor('spec', 'spec.md');
        plan.reason =
          `A human resumed the job to spec after ${reviewed} and edited spec.md; register the edit ` +
          'as it is (do not rewrite it), then it is challenged again.';
        plan.commands = [...start, add('spec.md', true), next];
      } else if (current) {
        plan.reason =
          `The spec challenger asked for changes three times; escalate with the objections in ${reviewed}. ` +
          `To continue, a human: ${specResumeSteps(id, detail.artifactDir, job.ticketId)}. ` +
          'The next plan registers the edit and re-challenges it.';
        plan.commands = [
          `orch job transition ${id} escalate --cause spec-challenge-budget --reason "spec challenger requested changes three times; see ${reviewed}"${tok}`,
        ];
      } else {
        // No challenge yet, or the latest one reviewed an earlier spec.md: a CHANGES moves to the
        // next slot, anything else (or the last slot) is re-challenged in place.
        const slot =
          latest?.marker === 'changes' && n < LAST_CHALLENGE_SLOT ? n + 1 : Math.max(n, 1);
        const artifact = `spec-review-${String(slot)}.md`;
        plan.agents = taskFor('spec-challenge', artifact);
        plan.reason = `Independent challenge of spec.md against the request and the repository's conventions: write ${artifact} with VERDICT: PASS or CHANGES.`;
        plan.commands = [...start, add(artifact, has(artifact)), next];
      }
      break;
    }
    case 'build': {
      const fast = job.mode === 'fast';
      plan.agents = taskFor(fast ? 'fast-build' : 'build', 'build.md');
      // A fast job's round stays 0; any earlier build.md is replaced on rework.
      const rework = fast ? has('build.md') : job.round > 0;
      // A rework (CI failure, base-integration conflict or merge edits) is addressed by the next
      // build visit only; once that build completed, later visits are ordinary review rounds.
      const newest = [...detail.events].reverse();
      const reworked = newest.find((e) => e.type === 'job.reworked');
      const builtSince = newest.find(
        (e) => e.type === 'stage.completed' && e.payload['stage'] === 'build',
      );
      const pending = reworked && (!builtSince || reworked.id > builtSince.id) ? reworked : null;
      const why = typeof pending?.payload['reason'] === 'string' ? pending.payload['reason'] : null;
      // A scope gap leads: that round's consolidated review passed, so there is nothing to address there.
      const scopeGap = typeof pending?.payload['scopeGap'] === 'string';
      const reworkNote = !pending
        ? ''
        : pending.payload['from'] === 'ci' && pending.payload['integration'] !== true
          ? ` CI repair ${String(job.ciRepairs)} of ${String(job.maxCiRepairs)}: ${why ?? 'required checks failed'}. ` +
            'The builder reads the saved logs, fixes the defect without weakening checks or the policy, commits, and runs orch verify.'
          : ` Base integration needs the builder: ${why ?? 'the merge did not apply cleanly'}. ` +
            `Merge ${job.baseBranch}, resolve, commit the merge; the result is reviewed as new code.`;
      plan.reason = fast
        ? 'Fast job: no spec, review, or approval follows. The fast builder implements the ticket, commits, ' +
          'runs targeted checks and orch verify, ticks the delivered ticket boxes, and writes build.md citing ' +
          'the run id; build.md at that HEAD is what delivery binds to. A change to factory.json, CI, test ' +
          'configuration, dependency manifests, or a disabled or removed test is refused. When it is, or the ' +
          `builder answers ESCALATE, run orch job transition ${id} escalate --reason "<why>"${tok} instead ` +
          'of completing; never widen the scope. Completing leads to pr.' +
          reworkNote
        : scopeGap
          ? `Scope gap at approval: ${why ?? 'the build covers less than requested'}. ` +
            'Implement everything spec.md puts in scope that decision.md names as missing, then rebuild build.md; this is the one automatic scope rework.'
          : (rework
              ? `Rework round ${String(job.round + 1)}: address round-${String(job.round)}/consolidated.md, then rebuild build.md.`
              : 'Implement spec.md in the worktree, commit, run orch verify, and write build.md citing the run id.') +
            reworkNote;
      const ahead = worktree.ahead ?? 0;
      if (ahead > 0) {
        const base = worktree.baseRef ?? job.baseBranch;
        plan.reason +=
          ` The branch already holds ${String(ahead)} commit(s) on top of ${base}: ` +
          `tell the builder to read them with git log ${base}..HEAD, build on them, and not redo them.`;
      }
      plan.commands = [...start, verify, add('build.md', rework), complete];
      break;
    }
    case 'simplify': {
      const findings = simplifyReviewArtifact(job.round);
      const record = simplifyArtifact(job.round);
      plan.agents = [...taskFor('simplify', findings), ...taskFor('build', record)];
      plan.reason =
        `Simplify round ${String(job.round)}: the simplifier reviews the job's diff for over-engineering and writes ` +
        `${findings} without touching code; the builder applies the findings that make sense (never widening ` +
        `scope), commits if anything changed, runs orch verify (which returns the build's run when nothing ` +
        `changed), and writes ${record} listing what was applied and each declined finding with its reason.` +
        (ciFirst
          ? ' Completing leads to pr: GitHub CI is the test gate here, so the verified commit goes to the draft PR and CI before review.'
          : ' Completing leads to review.');
      plan.commands = [
        ...start,
        add(findings, has(findings)),
        verify,
        add(record, has(record)),
        complete,
      ];
      break;
    }
    case 'review': {
      // carryFor needs a head; a worktree without one carries nothing.
      const carry = worktree.head
        ? carryFor(store, job, { ...worktree, head: worktree.head }).carried
        : [];
      plan.carried = carry.filter((c) => reviewers.some((r) => r.name === c.reviewer));
      const runs = reviewers.filter((r) => !plan.carried.some((c) => c.reviewer === r.name));
      plan.agents = runs.map((r) => ({
        role: r.name,
        agent: r.agent,
        model: r.model,
        artifact: reviewArtifact(job.round, r.name),
      }));
      // Rows come in id order, so the last earlier row with a head belongs to the newest round.
      plan.previousHead =
        detail.reviews.filter((r) => r.round < job.round && r.head !== null).at(-1)?.head ?? null;
      const unrecorded = (name: string): boolean =>
        !current.some((c) => c.reviewer === name && c.verdict !== null);
      // Pending names only reviewers to run: a carried one is named under "Do not run", never both.
      const pending = runs.map((r) => r.name).filter(unrecorded);
      const toCarry = plan.carried.map((c) => c.reviewer).filter(unrecorded);
      const first = plan.carried[0];
      plan.reason =
        `Review round ${String(job.round)} of ${String(job.maxRounds)}: run ` +
        (runs.length === 1 ? '1 reviewer' : `${String(runs.length)} reviewers`) +
        `${ui ? ' (UI reviewers included)' : ''}${runs.length === 1 ? '' : ' concurrently'}, record verdicts, consolidate.` +
        (first
          ? ` Do not run ${plan.carried.map((c) => c.reviewer).join(', ')}: the fix stays within the files ` +
            `the one CHANGES review named, so each PASS of round ${String(first.fromRound)} ` +
            `(at ${first.fromHead.slice(0, 7)}) is carried forward with review record --carry.`
          : '') +
        (pending.length
          ? ` Pending: ${pending.join(', ')}.`
          : toCarry.length
            ? ` Still to carry: ${toCarry.join(', ')}.`
            : ' All verdicts recorded.');
      plan.commands = [
        ...start,
        ...runs.map((r) => `orch job review record ${id} --reviewer ${r.name}${tok}`),
        ...plan.carried.map(
          (c) => `orch job review record ${id} --reviewer ${c.reviewer} --carry${tok}`,
        ),
        `orch factory check-readonly ${id} --fingerprint ${worktree.fingerprint}`,
        ...runs.map(
          (r) =>
            `orch job review record ${id} --reviewer ${r.name} --verdict <pass|changes> --summary "<one line>"${tok}`,
        ),
        add(consolidated),
        complete,
      ];
      break;
    }
    case 'approve': {
      plan.agents = taskFor('approve', 'decision.md');
      const behind = worktree.behind ?? 0;
      const boxes = job.ticketId === null ? [] : openChecklist(getTicket(store.db, job.ticketId));
      const key = job.ticketId === null ? '' : ticketKey(job.ticketId);
      const carried =
        !!worktree.head && ciCarriesThroughIntegration(job, worktree.head, integrations);
      // From the stored rows only: a round that asked for changes with nothing blocking.
      const asked = current.filter((r) => r.verdict === 'changes').map((r) => r.reviewer);
      const limitNote =
        asked.length > 0 && blockingCount(detail.artifacts, job.round) === 0
          ? ` Review round ${String(job.round)} counts no blocking finding in ${consolidated}, and ${asked.join(', ')} asked for changes: ` +
            `decision.md lists each remaining finding from ${consolidated} under Outstanding findings.`
          : '';
      plan.reason =
        'Independent final approval: spec, build.md, git diff, review artifacts, outstanding findings.' +
        limitNote +
        // Under `ci` approval needs CI passing for HEAD, so base integration waits for the next pr pass.
        (ciFirst
          ? carried
            ? ' GitHub CI passed for the head before one clean base merge; HEAD is that merge commit and approval binds to it. The pr/ci pass after approval checks the merge commit itself.'
            : ' GitHub CI passed for this exact HEAD; approval binds to it. Base integration, if needed, happens in the pr pass after approval.'
          : '') +
        (behind > 0 && !ciFirst
          ? ` Base advanced by ${String(behind)} commit(s): if the approver escalates for that, run orch worktree integrate ${id} instead; a conflict sends the job back to build as rework.`
          : '') +
        (boxes.length > 0
          ? ` Ticket ${key} has unchecked checklist item(s): ${boxes.map((b) => `"${b}"`).join(', ')}. ` +
            `decision.md's ## Ticket checklist accounts for each (- [x] <item>${CHECKLIST_DELIMITER}<evidence> or ` +
            `- [ ] <item>${CHECKLIST_DELIMITER}<reason>, item text verbatim); tick the delivered boxes before completing. ` +
            `For a box handed to a follow-up, write ${CHECKLIST_DELIMITER}deferred to <key>, remove it from the body, and note the key; for a box the PR shows does not apply, write ${CHECKLIST_DELIMITER}does not apply: <why>, remove it from the body, and note <item>: does not apply: <why>.`
          : '');
      plan.commands = [
        ...start,
        ...verifyIfStale,
        add('decision.md', has('decision.md')),
        ...(boxes.length > 0
          ? [
              `orch ticket edit ${key} --body-file -   # tick the boxes decision.md marks delivered`,
              `orch ticket note ${key} "<item>: <reason>"   # each box decision.md marks not delivered`,
            ]
          : []),
        `${complete}   # only if DECISION: APPROVE`,
        `orch job transition ${id} rework --reason "<the scope gap>"${tok}   # DECISION: REWORK-BUILD (code less than spec) or REWORK-SPEC (spec less than request)`,
        `orch job transition ${id} escalate --reason "<why>"${tok}   # DECISION: ESCALATE`,
      ];
      break;
    }
    case 'pr': {
      // The pre-review pass integrates nothing: review and approval judge the commit CI passed.
      const behind = preReview ? 0 : (worktree.behind ?? 0);
      // Only here: the delivery gate accepts the skip, build, simplify, and approve never do.
      const skip = behind > 0 ? null : (verification?.skip ?? null);
      plan.reason =
        (preReview
          ? 'Pre-review pass (GitHub CI is the test gate): push the verified commit, create or reuse the draft PR, write pr.md. ' +
            'Completing hands the job to the ci stage; a passing verdict for this commit leads to review, and the PR stays a draft.'
          : 'Deliver: integrate base if it advanced, verify the resulting commit, push, create or reuse the draft PR, write pr.md. ' +
            'Completing hands the job to the ci stage; delivery is not done until required checks pass.') +
        (job.mode === 'fast'
          ? ' Fast job: pr.md is concise (Summary, Changed files, Validation, Known limitations; the fast template in reference.md).'
          : '') +
        (behind > 0 ? ` Base is ${String(behind)} commit(s) ahead.` : '') +
        (skip
          ? ` HEAD is a clean base merge that touched none of the job's files (base-merge-ci is on for this repository): ` +
            `verification run #${String(skip.run)} for ${skip.fromHead.slice(0, 7)} stands and GitHub CI on this head is the proof, so orch verify is not run again.`
          : '') +
        (has('pr.md')
          ? ' pr.md is already registered: bring it up to date (its Review section) before ' +
            'artifact add --replace; it is final once the stage completes.'
          : '') +
        (job.prUrl ? ` The existing PR ${job.prUrl} is updated, never duplicated.` : '') +
        (items.length > 0
          ? ` Acceptance items, each produced for this exact HEAD before completing (a person accepts them ` +
            `before the merge): ${items.map((i) => `${i.id} ${i.kind} is ${i.state}, files ${i.expected.join(' and ')}`).join('; ')}. ` +
            `After the last commit, write each item's files under the artifact directory and register every ` +
            `one again (--replace when it was registered at an earlier commit), unchanged files included. ` +
            `When an item cannot be produced, escalate with --cause acceptance-item, the item, and the reason instead of completing.`
          : '');
      const produce = items.map(
        (i) =>
          `orch job artifact add ${id} acceptance/${i.id}/<file>${tok}   # ${i.kind}: ${i.instruction} (each file; --replace when registered before)`,
      );
      plan.commands = [
        ...start,
        ...(behind > 0
          ? [
              `orch worktree integrate ${id}${tok}   # conflicts send the job back to build`,
              `orch factory next ${id}   # re-plan: HEAD changed`,
            ]
          : []),
        ...(behind > 0 ? [verify] : skip ? [] : verifyIfStale),
        `orch gh push ${id}${tok}`,
        `orch gh pr create ${id} --body-file "${displayPath(join(detail.artifactDir, 'pr.md'))}"${tok}`,
        add('pr.md', has('pr.md')),
        ...produce,
        complete,
        `orch factory next ${id}`,
      ];
      break;
    }
    case 'ci': {
      const ci = `orch gh ci ${id}${tok}`;
      const budget = `Repairs used: ${String(job.ciRepairs)} of ${String(job.maxCiRepairs)}.`;
      // A stored verdict, even a passing one for HEAD, never completes the stage: orch gh ci
      // re-reads GitHub and completes in the same call when the checks still pass for this head.
      if (plan.ci.baseFailing) {
        plan.reason =
          `The required checks that failed for ${job.ciHead?.slice(0, 7) ?? '?'} fail on ${job.baseBranch} too: ` +
          `the job waits for the base, and no person is needed. Release the job and stop; it continues ` +
          `from ci once ${job.baseBranch} is green (orch start, orch do, or orch factory resume). ${budget}` +
          (plan.ci.lastReason ? ` Last observation: ${plan.ci.lastReason}` : '');
        plan.commands = [`orch job release ${id}${tok}`];
      } else if (plan.ci.release) {
        const why = controllerCi
          ? `CI is pending, and the factory controller that launched this session polls CI itself. ` +
            `Release the job and stop; the controller waits for CI and carries the job on.`
          : `CI is still pending after ${String(sessionPolls)} observations in this session. Release the job, ` +
            `tell the user CI is running, and stop; orch factory resume re-reads GitHub later.`;
        plan.reason =
          `${why} ${budget}` +
          (plan.ci.lastReason ? ` Last observation: ${plan.ci.lastReason}` : '');
        plan.commands = [`orch job release ${id}${tok}`];
      } else {
        plan.reason =
          `Reconcile CI for the PR head through orch gh ci; it records GitHub's verdict for the exact commit and ` +
          `acts on it (passing: ${preReview ? 'moves the job to review, the PR stays a draft (pre-review pass)' : 'completes the job'}; ` +
          `failing: re-run once, then wait while the base fails the same checks, else rework to build with saved logs; ` +
          `cannot run: re-run twice, then escalate; no checks: escalate, after one close and reopen of the PR when the repository runs CI on pull requests). Pending checks are only an observation: sleep plan.ci.waitSeconds ` +
          `(${String(plan.ci.waitSeconds)} s now) and run it again; the CLI never polls by itself. ${budget}` +
          (job.ciHead && !ciCurrent
            ? ` The last observation was for ${job.ciHead.slice(0, 7)}, not HEAD ${worktree.head?.slice(0, 7) ?? '?'}.`
            : '') +
          (ciCurrent && job.ciStatus === 'passing'
            ? ` A passing verdict is recorded for ${job.ciHead?.slice(0, 7) ?? '?'}; it is confirmed against GitHub, not reused.`
            : '') +
          (plan.ci.lastReason ? ` Last observation: ${plan.ci.lastReason}` : '');
        plan.commands = [...start, ci, `orch factory next ${id}`];
      }
      break;
    }
    default:
      break;
  }
  // A failure only in files the job did not change, with a moved base: integrate and verify again
  // before any rework (decision 2026-11-19-integrate-base-before-reworking-unchanged-failures).
  // Under `ci`, approve and the pre-review pr pass never integrate (approval binds to CI's commit).
  const behind = worktree.behind ?? 0;
  const integrates = ciFirst
    ? job.stage === 'build' || job.stage === 'simplify' || (job.stage === 'pr' && !preReview)
    : ['build', 'simplify', 'approve', 'pr'].includes(job.stage);
  // A wait on other tickets that is over: bring their merge in before the stage's verify or push
  // (decision 2026-11-28-named-blocker-waits-on-a-ticket). Elsewhere it carries to the next stage.
  const waited = detail.events.findLast((e) => e.type === 'job.waiting');
  const landed =
    integrates && behind > 0 && waited !== undefined
      ? waitToIntegrate(
          {
            createdAt: waited.createdAt,
            on: (waited.payload['on'] as number[] | undefined) ?? [],
          },
          // Tickets are never deleted, and `orch job wait` checked each one exists.
          (t) => getTicket(store.db, t).status,
          integrations.map((i) => i.startedAt),
        )
      : null;
  if (landed !== null) {
    plan.reason =
      `The tickets this job waited on (${landed.map(ticketKey).join(', ')}) are done and ${job.baseBranch} ` +
      `moved ${String(behind)} commit(s): integrate base first (orch worktree integrate ${id}) so their merge ` +
      `is in the branch, then verify again. ${plan.reason}`;
    if (job.stage !== 'pr') {
      plan.commands.splice(
        start.length,
        0,
        `orch worktree integrate ${id}${tok}   # brings in the tickets the job waited on; verify again after it`,
      );
    }
  } else if (
    integrates &&
    integrateFirst(plan.flake, latestRun(store.db, id)?.run, worktree.head, behind)
  ) {
    plan.reason = `${integrateFirstAdvice(id, behind)} ${plan.reason}`;
    // pr already integrates first when base moved.
    if (job.stage !== 'pr') {
      plan.commands.splice(
        start.length,
        0,
        `orch worktree integrate ${id}${tok}   # base moved; verify again after it`,
      );
    }
  }
  if (required && !plan.requiredArtifacts.includes(required)) plan.requiredArtifacts.push(required);
  if (notes.length > 0) plan.reason = `${plan.reason} ${notes.join(' ')}`;
  return plan;
}

export interface StartInput {
  title?: string | undefined;
  description?: string | undefined;
  issue?: string | undefined;
  repo?: string | undefined;
  base?: string | undefined;
  maxRounds?: number | undefined;
  session: string;
  cwd: string;
  ui?: boolean | undefined;
  /** Ticket the job works on; its title and body are the defaults for title and description. */
  ticket?: string | number | undefined;
}

export interface StartResult {
  plan: Plan;
  token: string;
  job: Job;
}

export interface JobRequest {
  title?: string | undefined;
  description?: string | undefined;
  /** As given, for `gh issue view`. */
  issue?: string | undefined;
  /** As recorded on the job. */
  issueRef?: string | undefined;
  forTicket: TicketJobRequest | undefined;
  repo: { identity: string; root: string };
  base: string;
  maxRounds?: number | undefined;
  session: string;
  mode?: CreateJobInput['mode'];
  supersedes?: CreateJobInput['supersedes'];
}

/**
 * Create a job from what the caller asked for: title and description explicit, then from
 * `--issue`, then from the ticket. Shared by `startJob` and `dispatchJob`.
 */
export function createRequestedJob(store: Store, req: JobRequest): Job {
  let { title, description } = req;
  if ((!title || description === undefined) && req.issue) {
    const found = ghIssue(req.issue, req.repo.root);
    if (!title) ({ title } = found); // also replaces an empty --title, as before
    description ??= `${found.url}\n\n${found.body}`;
  }
  if (title === undefined || title === '') title = req.forTicket?.title;
  description ??= req.forTicket?.description;
  if (!title) {
    throw new ValidationError(
      'Provide --title (or --issue or --ticket so the title can be fetched).',
    );
  }
  const config = loadConfig(store);
  return createJob(store, {
    title,
    description,
    ticketId: req.forTicket?.ticket.id,
    mode: req.mode,
    issueRef: req.issueRef,
    repo: req.repo.identity,
    repoPath: req.repo.root,
    baseBranch: req.base,
    maxRounds: req.maxRounds ?? config.maxRounds,
    maxCiRepairs: config.maxCiRepairs,
    models: config.models,
    actor: req.session,
    supersedes: req.supersedes,
  });
}

/** Create, claim, and give a worktree to a new job in one step; returns the first plan. */
export function startJob(store: Store, input: StartInput): StartResult {
  // The session works where it stands, so the ticket must belong to that repository.
  const forTicket =
    input.ticket === undefined
      ? undefined
      : ticketJobRequest(store, input.ticket, input.repo ?? input.cwd);
  const { repo, base } = jobRepository(input.repo ?? input.cwd, input.base);
  requireBaseOnOrigin(repo.root, base, 'Nothing was created.');
  const job = createRequestedJob(store, {
    ...input,
    issueRef: input.issue,
    forTicket,
    repo,
    base,
  });
  const { token } = claimJob(store, job.id, { session: input.session });
  const created = createWorktree(store, job.id, { token });
  return { plan: planJob(store, job.id, { ui: input.ui }), token, job: created.job };
}

export interface ResumeInput {
  session: string;
  /** Who resumes, kept on `job.resumed`: `cli`, `controller`, or `recovery`. */
  source: ActionSource;
  to?: Stage | undefined;
  force?: boolean | undefined;
  ui?: boolean | undefined;
  /**
   * An existing worktree of the job's repository to adopt when the job has none yet: the one a
   * dispatched session was launched in (VS Code creates it before the session starts). Ignored
   * once the job has a worktree, so a session may always pass its own.
   */
  adopt?: string | undefined;
  /** Release the job once resumed, so the controller (`orch do`) can claim it at once. */
  release?: boolean | undefined;
}

export interface ResumeResult extends StartResult {
  /** Whether `release` gave the job up again; then the token is null. */
  released: boolean;
  /** Whether a different session previously owned the job. */
  tookOver: boolean;
  previousOwner: string | null;
  /** What happened to `adopt`: null when it was not given. */
  adopted: 'adopted' | 'kept-existing' | null;
}

/** A resume that may have released the job: the token is null when it did. */
export type ReleasedResume = Omit<ResumeResult, 'token'> & { token: string | null };

/**
 * Adopt a job from persisted state: claim (or take over a lapsed lease), return interrupted work
 * to pending, make sure the worktree exists, verify artifacts, and plan the next step.
 */
export function resumeFactoryJob(
  store: Store,
  id: string,
  input: ResumeInput & { release?: false | undefined },
): ResumeResult;
export function resumeFactoryJob(store: Store, id: string, input: ResumeInput): ReleasedResume;
export function resumeFactoryJob(store: Store, id: string, input: ResumeInput): ReleasedResume {
  const before = getJob(store.db, id);
  const previousOwner = before.ownerSession;
  const { token } = resumeJob(store, id, {
    session: input.session,
    to: input.to,
    force: input.force,
    source: input.source,
  });
  let job = getJob(store.db, id);
  let adopted: ReleasedResume['adopted'] = null;
  if (job.stage !== 'needs-human' && job.stage !== 'completed' && job.status !== 'cancelled') {
    if (input.adopt !== undefined && job.worktreePath === null) {
      job = adoptWorktree(store, id, { token }, input.adopt).job;
      adopted = 'adopted';
    } else {
      if (input.adopt !== undefined) adopted = 'kept-existing';
      job = createWorktree(store, id, { token }).job;
    }
  }
  const released = input.release === true;
  if (released) job = releaseJob(store, id, { token });
  return {
    plan: planJob(store, id, { ui: input.ui }),
    token: released ? null : token,
    released,
    job,
    tookOver: previousOwner !== null && previousOwner !== input.session,
    previousOwner,
    adopted,
  };
}

/** Exit 1 when the worktree changed since `expected` was taken (a reviewer wrote code). */
export function checkReadonly(
  store: Store,
  id: string,
  expected: string,
): { ok: true; fingerprint: string } {
  const { worktree } = showWorktree(store, id);
  // An inspection failure is not a reviewer write: fail closed, but say which step failed.
  if (!worktree.exists || !worktree.isWorktree || worktree.head === null) {
    const why = worktree.exists
      ? (worktree.problem ?? 'no detail')
      : 'the directory does not exist';
    throw new ValidationError(
      `Worktree is missing or unreadable at ${displayPath(worktree.path)}: ${why}`,
    );
  }
  const actual = fingerprint(worktree);
  if (actual !== expected) {
    throw new ValidationError(
      `Worktree changed during a read-only step (HEAD ${worktree.head.slice(0, 7)}, ` +
        `dirty: ${worktree.dirty.join(', ') || 'none'}). Reviewers must not modify code; ` +
        'inspect the changes, revert or commit them deliberately, then rerun the round.',
    );
  }
  return { ok: true, fingerprint: actual };
}

/** The flag with each test's tracking ticket. */
function trackedFlake(store: Store, repo: string, flake: Flake | null): Plan['flake'] {
  if (!flake) return null;
  const ids = trackedTickets(store, repo, flake.tests);
  return { ...flake, tests: flake.tests.map((t, i) => ({ ...t, ticket: ids[i] ?? null })) };
}
