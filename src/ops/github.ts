/**
 * GitHub delivery operations for a job: push the branch, create or reuse a draft PR, observe
 * PR and CI state, and mark the PR ready once CI completes the job. Every mutation checks job
 * ownership first and validates that the GitHub repository and base branch match the job before
 * anything is pushed or created.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { unaccepted } from '../core/acceptance.ts';
import {
  baseVerdict,
  CI_GRACE_POLLS,
  CI_MAX_RERUNS,
  CI_RERUN_LIMIT,
  type CiCheck,
  type CiEvaluation,
  type CiOutcome,
  ciStatusOf,
  evaluateChecks,
  mayRetrigger,
  missingRuns,
  requiredChecksGate,
  RERUNNABLE,
  waitSeconds,
} from '../core/ci.ts';
import { ToolError, ValidationError } from '../core/errors.ts';
import { ciOutcomeCause } from '../core/intervention.ts';
import { displayPath, jobArtifactDir } from '../core/paths.ts';
import { prHeaderLine, whatNeedsYou } from '../core/pr-body.ts';
import { scrub } from '../core/scrub.ts';
import { authorityOf, type SkippedRun } from '../core/verification.ts';
import type { ActionSource, Choice, CiStatus, PrState } from '../core/workflow.ts';
import { describeRepo, remoteHead } from '../git/repo.ts';
import { git } from '../git/run.ts';
import {
  actionsJobLog,
  actionsJobRunId,
  baseContains,
  branchTip,
  createDraftPr,
  editPrBody,
  type GhIssue,
  type GhPr,
  type GhRepo,
  listChecksFor,
  listPrsForBranch,
  markPrReady,
  newestMergedHead,
  prWorkflowState,
  requiredChecksFor,
  rerunFailedJobs,
  setPrOpen,
  summarizeChecks,
  viewIssue,
  viewPr,
  viewRepo,
} from '../integrations/github.ts';
import { findArtifact, validateArtifact } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import { listEvents } from '../storage/events.ts';
import {
  type Auth,
  authorize,
  getJob,
  recordCi,
  recordCompletionReceiptFailure,
  recordEvent,
  recordPr,
  recordPrReady,
  recordPrState,
  transitionJob,
} from '../storage/jobs.ts';
import type { Event, Job } from '../storage/schema.ts';
import {
  completeCi,
  deliverableRefusal,
  type DeliveryPass,
  deliveryGate,
  isPreReview,
  readiesBeforeCi,
} from './gates.ts';
// A cycle with merge.ts (which imports this module): both sides use the other only inside
// function bodies, and `prStatus`'s completed-job branch must record as Refresh PR does.
import { mergeAuthorized, refreshAs, type RefreshResult } from './merge.ts';
import { buildReceipt, receiptMarkdown, receiptSummary, skippedRunFor } from './receipt.ts';
import { ghCwd } from './repo.ts';
import { type Tree, worktreeOf } from './tree.ts';
import { cap, effectivePolicy } from './verify.ts';

/** The job's worktree, inspected once (worktreeOf checks that the job branch is checked out). */
function requireWorktree(job: Job): Tree & { branch: string } {
  const tree = job.branch ? worktreeOf(job) : null;
  if (!tree || !job.branch) {
    throw new ValidationError(`Job ${job.id} has no worktree; run orch worktree create first.`);
  }
  return { ...tree, branch: job.branch };
}

/** The GitHub repository for a job, checked against the job's recorded identity. */
export function resolveRepo(job: Pick<Job, 'repo' | 'repoPath'>, cwd = job.repoPath): GhRepo {
  const gh = viewRepo(cwd);
  if (gh.identity !== job.repo) {
    throw new ValidationError(
      `GitHub reports ${gh.identity} for ${displayPath(cwd)}; job belongs to ${job.repo}.`,
    );
  }
  return gh;
}

export function issue(ref: string, cwd: string): GhIssue {
  const repo = describeRepo(cwd);
  const m = /^github\.com\/([^/]+\/[^/]+)$/.exec(repo.identity);
  return viewIssue(ref, repo.root, m?.[1]);
}

/**
 * Remote SHA of `branch` on origin (the shared `remoteHead`), or undefined when it is not there;
 * throws ToolError when origin did not answer.
 */
function originSha(cwd: string, branch: string): string | undefined {
  const sha = remoteHead(cwd, branch);
  if (sha !== null && typeof sha === 'object') throw new ToolError(sha.error);
  return sha ?? undefined;
}

export interface PushResult {
  job: Job;
  branch: string;
  head: string;
  /** False when the remote already had this commit. */
  pushed: boolean;
  /** The head was pushed without a new local run (`baseMergeSkip`): the run that stands instead. */
  skipped?: SkippedRun;
}

/**
 * Only approved, verified code leaves the machine: pushing and PR creation happen in the pr stage,
 * and the delivery gate (approval, clean base merges only, verified HEAD, authorized policy)
 * holds for this exact HEAD. Under `ci` before approval, the pre-review pass pushes verified
 * code to the draft PR without the approval (`deliveryGate`). The approval is whatever
 * `approvalEvidence` names: decision.md APPROVE, or build.md for a fast job, which has no
 * pre-review pass.
 */
function requireApprovedHead(store: Store, job: Job, tree: Tree): DeliveryPass {
  if (job.stage !== 'pr') {
    throw new ValidationError(`Pushing is allowed in the pr stage only (job is in ${job.stage}).`);
  }
  return deliveryGate(store, job, tree, 'delivering');
}

/** `git push --set-upstream origin <branch>`; never force, never the base branch. */
export function pushBranch(store: Store, id: string, auth: Auth): PushResult {
  const job = authorize(store, id, auth);
  const tree = requireWorktree(job);
  const { path, branch, head } = tree;
  if (branch === job.baseBranch) {
    throw new ValidationError(`Job branch equals the base branch ${branch}; refusing to push.`);
  }
  // `skip`: what the gate accepted in place of a run for HEAD, if it did (`baseMergeSkip`).
  const { skip } = requireApprovedHead(store, job, tree);
  const pushed = originSha(path, branch) !== head;
  let updated = job;
  if (pushed) {
    git(path, 'push', '--set-upstream', 'origin', branch);
    updated = recordEvent(store, id, auth, 'branch.pushed', { branch, head });
  }
  // Evidence only, once per head; also on a call that found the head already pushed, so a crash
  // between the push and this event does not lose it. Nothing decides from it.
  if (skip && !skippedRunFor(store, id, head)) {
    // `branch.pushed` bumped the revision; a caller pinning one follows it.
    const follow =
      auth.expectRevision === undefined ? auth : { ...auth, expectRevision: updated.revision };
    updated = recordEvent(store, id, follow, 'verification.skipped', { ...skip });
  }
  return { job: updated, branch, head, pushed, ...(skip ? { skipped: skip } : {}) };
}

export interface PrResult {
  job: Job;
  pr: GhPr;
  created: boolean;
  ciStatus: CiStatus;
  /**
   * An approved pass of a repository with `preReviewChecks` takes the draft out of draft before ci,
   * so the full suite runs: `marked`, or `failed` (see readyError; run orch gh pr create again).
   * Null when nothing was asked of GitHub.
   */
  ready: 'marked' | 'failed' | null;
  readyError: string | null;
}

export interface EnsurePrInput extends Auth {
  title?: string | undefined;
  bodyFile: string;
}

/**
 * Create a draft PR for the job branch, or reuse the open/merged one that already exists.
 * Requires the job to be in the `pr` stage, the branch to be pushed and current, the GitHub
 * repository to match the job, and the base branch to exist on origin. In an approved pass of a
 * repository whose policy declares `preReviewChecks`, a draft is marked ready (decision
 * 2026-12-16-two-tier-github-ci); a failed write is recorded and retried by the next call.
 */
export function ensureDraftPr(store: Store, id: string, input: EnsurePrInput): PrResult {
  const job = authorize(store, id, input);
  if (job.stage !== 'pr') {
    throw new ValidationError(
      `A draft PR can only be created in the pr stage (job is in ${job.stage}).`,
    );
  }
  const tree = requireWorktree(job);
  const { path, branch, head } = tree;
  if (!existsSync(input.bodyFile))
    throw new ValidationError(`Body file not found: ${displayPath(input.bodyFile)}`);
  resolveRepo(job, path);
  if (!originSha(path, job.baseBranch)) {
    throw new ValidationError(`Base branch ${job.baseBranch} does not exist on origin.`);
  }
  const pass = requireApprovedHead(store, job, tree);
  const remote = originSha(path, branch);
  if (!remote) throw new ValidationError(`Branch ${branch} is not pushed; run orch gh push first.`);
  if (remote !== head) {
    throw new ValidationError(
      `origin/${branch} is at ${remote.slice(0, 7)} but HEAD is ${head.slice(0, 7)}; push first.`,
    );
  }
  const existing = listPrsForBranch(branch, path)
    .filter((p) => p.baseRefName === job.baseBranch && p.state !== 'CLOSED')
    .sort((a, b) => b.number - a.number)[0];
  const pr =
    existing ??
    createDraftPr(
      {
        base: job.baseBranch,
        head: branch,
        title: input.title ?? job.title,
        bodyFile: input.bodyFile,
      },
      path,
    );
  const state: PrState = prWorkflowState(pr) ?? 'draft';
  recordPr(store, id, { token: input.token, url: pr.url, state });
  let ready: PrResult['ready'] = null;
  let readyError: string | null = null;
  if (state === 'draft' && readiesBeforeCi(pass, job, tree)) {
    ({ ready, error: readyError } = markReady(store, id, input.token, pr.url, path, head));
  }
  // The rollup from `gh pr view` is informational: only `orch gh ci` records a per-commit
  // verdict (ciHead), so the ci stage cannot complete on this observation alone.
  const ciStatus = summarizeChecks(pr.checks);
  const updated = recordCi(store, id, {
    token: input.token,
    ciStatus,
    head: null,
    detail: { mergeable: pr.mergeable },
  });
  return { job: updated, pr, created: existing === undefined, ciStatus, ready, readyError };
}

export interface PrStatusResult {
  job: Job;
  pr: GhPr;
  ciStatus: CiStatus;
  prState: PrState | undefined;
  /** True when the observation was written to the job (requires the owner token). */
  recorded: boolean;
  /** What a refresh found and recorded, in words (`refreshAs`); absent for a plain read. */
  message?: string;
}

/** Record a PR the caller already read as `pr.observed`; never reads it again. */
export function observePr(store: Store, id: string, pr: GhPr, auth: Auth) {
  const state = prWorkflowState(pr);
  const job = recordPrState(store, id, auth, {
    event: 'pr.observed',
    state,
    head: pr.headSha,
    mergeable: pr.mergeable,
  });
  return { job, state };
}

/**
 * Fetch PR state and checks. With a token, the observation is stored on the job; on a completed
 * job only the PR state is, so the verdict that completed it is never overwritten by a rollup.
 */
export function prStatus(store: Store, id: string, auth: Partial<Auth> = {}): PrStatusResult {
  const job = getJob(store.db, id);
  if (!job.prUrl) throw new ValidationError(`Job ${id} has no PR recorded.`);
  const pr = viewPr(job.prUrl, ghCwd(job));
  const ciStatus = summarizeChecks(pr.checks);
  const state = prWorkflowState(pr);
  if (auth.token && job.status === 'completed') {
    // The completed verdict (ciHead, ciStatus) stays as recorded; the PR's state is news, and a
    // merge a person made on GitHub is recorded as Refresh PR records it.
    return refreshed(
      store,
      id,
      refreshAs(store, id, { token: auth.token, expectRevision: auth.expectRevision }, pr),
    );
  }
  if (auth.token && state === 'merged' && job.stage === 'ci' && job.status === 'running') {
    // One completion path: the merge is reconciled exactly as orch gh ci would.
    const r = reconcileCi(store, id, { token: auth.token, expectRevision: auth.expectRevision });
    return { job: r.job, pr: r.pr, ciStatus: r.ciStatus, prState: state, recorded: true };
  }
  if (auth.token) {
    const updated = recordCi(store, id, {
      token: auth.token,
      expectRevision: auth.expectRevision,
      ciStatus,
      prState: state,
      head: null, // a rollup, not a per-commit verdict; `orch gh ci` must read the head again
      detail: { mergeable: pr.mergeable },
    });
    return { job: updated, pr, ciStatus, prState: state, recorded: true };
  }
  return { job, pr, ciStatus, prState: state, recorded: false };
}

/** A refresh as `orch gh pr status` reports it. */
export function refreshed(store: Store, id: string, r: RefreshResult): PrStatusResult {
  return {
    // First, so text output leads with what the refresh did.
    message: r.message,
    job: getJob(store.db, id),
    pr: r.pr,
    ciStatus: summarizeChecks(r.pr.checks),
    prState: r.prState,
    recorded: r.outcome !== 'pending',
  };
}

// ---------------------------------------------------------------------------------------------
// CI reconciliation: the ci stage's only source of truth.

export interface CiFailure {
  name: string;
  conclusion: string;
  url: string | null;
  /** Log saved under the artifact directory (relative path), when GitHub provided one. */
  log: string | null;
}

export interface CiReconcileResult {
  job: Job;
  pr: GhPr;
  /** PR head commit GitHub reported; the verdict is bound to it. */
  head: string;
  /** True when that commit is the worktree HEAD and origin/<branch>. */
  current: boolean;
  /**
   * `base-failing`: every culprit check fails on the base tip too; the job waits in ci for a
   * green base, nothing is spent and no person is needed. `dropped`: the head has no checks though
   * the repository has PR-triggered CI, and the one automatic re-trigger did not help or failed.
   * `unconfirmed`: under `ci` authority the base branch has no required checks orch could confirm
   * (`requiredChecksGate`); the job escalates whatever the reported checks say.
   */
  outcome:
    | CiEvaluation['outcome']
    | 'outdated'
    | 'closed'
    | 'merged'
    | 'base-failing'
    | 'dropped'
    | 'unconfirmed';
  ciStatus: CiStatus;
  evaluation: CiEvaluation;
  failures: CiFailure[];
  /** Observations of this head so far, including this one. */
  polls: number;
  /** Re-runs requested for this head so far (bounded by CI_RERUN_LIMIT), including this call's. */
  reruns: number;
  /** The base tip read for the culprit checks, when this call read it. */
  base: BaseRead | null;
  /** For `wait`: seconds the coordinator should sleep before the next `orch gh ci`. */
  waitSeconds: number | null;
  /** What this call did to the workflow. */
  action: 'wait' | 'complete' | 'rework' | 'escalate' | 'exhausted';
  reason: string;
  /**
   * For `complete`: whether orch took the draft PR out of draft (`marked`), found it already
   * ready or merged (`already`), or `gh pr ready` failed (`failed`, see readyError). Null otherwise.
   */
  ready: 'marked' | 'already' | 'failed' | null;
  readyError: string | null;
  /**
   * When the job completed: whether the PR body was rewritten as pr.md plus the merge receipt
   * (`updated`) or the write failed (`failed`, see receiptError). Null otherwise; never retried.
   */
  receipt: 'updated' | 'failed' | null;
  receiptError: string | null;
}

/** A check as `ci.observed` records it. */
const brief = (c: CiCheck) => ({ name: c.name, status: c.status, conclusion: c.conclusion });

/** Outcomes about the PR or the base, not the head's checks: the rollup records the checks. */
const NOT_A_VERDICT = new Set<string>([
  'closed',
  'outdated',
  'merged',
  'base-failing',
  'dropped',
  'unconfirmed',
]);
const isVerdict = (o: string): o is CiOutcome => !NOT_A_VERDICT.has(o);

export interface BaseRead {
  branch: string;
  /** The commit GitHub reported for the base branch; its checks were read for this sha. */
  sha: string;
  verdict: 'failing' | 'pending' | 'clear';
  /** The base's current attempts of the head's culprit checks. */
  checks: ReturnType<typeof brief>[];
}

/** Reconciliations already recorded for `head` (`pr status` observations carry no outcome). */
export function isObservation(
  e: { type: string; payload: Record<string, unknown> },
  head: string | null,
): boolean {
  return (
    e.type === 'ci.observed' && e.payload['head'] === head && e.payload['outcome'] !== undefined
  );
}

/**
 * `gh pr ready`, then its record, strictly in that order: a failed or interrupted write is
 * recorded and never undoes a verdict already committed.
 */
function markReady(
  store: Store,
  id: string,
  token: string | undefined,
  url: string,
  path: string,
  head: string,
): { job: Job; ready: 'marked' | 'failed'; error: string | null } {
  const error = markPrReady(url, path);
  const job = recordPrReady(store, id, { token, head, error });
  return { job, ready: error === null ? 'marked' : 'failed', error };
}

/**
 * The final pass of a two-tier repository counts only what followed the latest `pr` completion:
 * the head's pre-review polls, re-runs, re-triggers and parking belong to the fast tier.
 */
function sinceDelivery(events: readonly Event[]): readonly Event[] {
  const last = events
    .filter((e) => e.type === 'stage.completed' && e.payload['stage'] === 'pr')
    .at(-1);
  return last ? events.filter((e) => e.id > last.id) : events;
}

/**
 * In a final two-tier pass a skipped run of a required check is absent, never a pass: the draft's
 * skipped full-suite jobs stay on the head until GitHub reports the run the ready PR started.
 */
function withoutSkipped(checks: CiCheck[], required: readonly string[]): CiCheck[] {
  const names = new Set(required);
  return checks.filter((c) => !(names.has(c.name) && c.conclusion.toLowerCase() === 'skipped'));
}

export interface Reruns {
  /** Re-runs GitHub accepted for this head. */
  requested: number;
  /** Check-run ids those re-runs replaced; seeing them again means GitHub has not caught up. */
  replaced: Set<number>;
  /** Observations recorded since the latest accepted re-run. */
  observedSince: number;
}

/** Accepted re-runs of `head` among `events` (oldest first), and what followed the latest. */
export function rerunsFor(events: readonly Event[], head: string | null): Reruns {
  const accepted = events.filter(
    (e) => e.type === 'ci.rerun' && e.payload['head'] === head && e.payload['ok'] === true,
  );
  const last = accepted.at(-1);
  return {
    requested: accepted.length,
    replaced: new Set(accepted.flatMap((e) => e.payload['checkRunIds'] as number[])),
    observedSince: last ? events.filter((e) => e.id > last.id && isObservation(e, head)).length : 0,
  };
}

/** What a needs-human job offers after a dropped CI event; the first re-triggers and resumes at ci. */
const DROPPED_CHOICES: Choice[] = [
  { kind: 'retrigger-ci', label: 'Re-trigger CI' },
  { kind: 'cancel', label: 'Cancel' },
];

/** `ci.retriggered` events of `head` among `events` (oldest first), and what followed the last ok one. */
function retriggersFor(
  events: readonly Event[],
  head: string,
): { recorded: number; observedSince: number | null } {
  const all = events.filter((e) => e.type === 'ci.retriggered' && e.payload['head'] === head);
  const last = all.filter((e) => e.payload['ok'] === true).at(-1);
  return {
    recorded: all.length,
    observedSince: last
      ? events.filter((e) => e.id > last.id && isObservation(e, head)).length
      : null,
  };
}

/**
 * Checks of the commits that show whether the repository runs CI on pull requests: the base tip
 * GitHub reports, and, only when that has none, the head of the newest PR merged into the base.
 * A lookup GitHub did not answer is an empty list.
 */
function referenceChecks(
  nameWithOwner: string,
  base: string,
  cwd: string,
): { baseTip: CiCheck[]; mergedPr: CiCheck[] } {
  const read = (sha: () => string | null): CiCheck[] => {
    try {
      const at = sha();
      return at === null ? [] : listChecksFor(nameWithOwner, at, cwd);
    } catch (err) {
      if (err instanceof ToolError) return [];
      throw err;
    }
  };
  const baseTip = read(() => branchTip(nameWithOwner, base, cwd));
  return {
    baseTip,
    mergedPr: baseTip.length > 0 ? [] : read(() => newestMergedHead(base, cwd)),
  };
}

/**
 * Close and reopen the PR so GitHub sends `pull_request: reopened` for the unchanged `head`, then
 * read it again: `error` is null when it is open at `head`, else why the re-trigger does not
 * count; `closed` when the reopen failed and left the PR closed. Never pushes, never deletes the
 * branch.
 */
function closeAndReopen(
  url: string,
  head: string,
  cwd: string,
): { error: string | null; closed: boolean } {
  const closed = setPrOpen(url, false, cwd);
  if (closed !== null) return { error: `gh pr close failed: ${closed}`, closed: false };
  const reopened = setPrOpen(url, true, cwd);
  if (reopened !== null) {
    return { error: `gh pr reopen failed (the PR is closed now): ${reopened}`, closed: true };
  }
  let error: string | null;
  try {
    const now = viewPr(url, cwd).headSha;
    error =
      now === head
        ? null
        : `the PR head is ${now?.slice(0, 7) ?? 'unknown'} after reopening, not ${head.slice(0, 7)}`;
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    error = `the PR could not be read after reopening: ${err.message}`;
  }
  return { error, closed: false };
}

const recordRetrigger = (
  store: Store,
  id: string,
  auth: Auth,
  head: string,
  error: string | null,
  source: ActionSource | 'auto',
): Job =>
  recordEvent(store, id, auth, 'ci.retriggered', { head, ok: error === null, error, source });

/**
 * Re-trigger the workflows of the job's PR for its observed head (`ciHead`): close and reopen it,
 * and record `ci.retriggered` with the head, whether it counted, the error, and who asked;
 * returns that error, null when the re-trigger counted, and `closed` when the failed reopen left
 * the PR closed (then recorded as the job's `prState`). Refuses, before any write, a PR GitHub
 * does not report open at that head. `reconcileCi` runs the same steps once per head on its own;
 * the dashboard's `retrigger-ci` comes here (decision 2026-12-04-retrigger-dropped-ci-event).
 */
export function retriggerCi(
  store: Store,
  id: string,
  auth: Auth,
  source: ActionSource,
): { error: string | null; closed: boolean } {
  const job = authorize(store, id, auth);
  const head = job.ciHead;
  if (!job.prUrl || !head) throw new ValidationError(`Job ${id} has no observed PR head.`);
  const cwd = ghCwd(job);
  const pr = viewPr(job.prUrl, cwd);
  if (pr.state !== 'OPEN' || pr.headSha !== head) {
    throw new ValidationError(
      `GitHub reports ${job.prUrl} ${pr.state} at ${pr.headSha?.slice(0, 7) ?? 'unknown'}, not ` +
        `OPEN at ${head.slice(0, 7)}; nothing was re-triggered.`,
    );
  }
  const { error, closed } = closeAndReopen(job.prUrl, head, cwd);
  recordRetrigger(store, id, auth, head, error, source);
  // As `reconcileCi` does: `cannotRetriggerCi` then refuses a second try on the closed PR.
  if (closed) recordPrState(store, id, auth, { event: 'pr.observed', state: 'closed', head });
  return { error, closed };
}

/** Ask GitHub to re-run the failed jobs of every workflow run behind `checks`. */
function requestRerun(
  nameWithOwner: string,
  checks: CiCheck[],
  cwd: string,
): { runs: number[]; error: string | null } {
  const runs: number[] = [];
  for (const c of checks) {
    if (c.jobId === null) continue;
    const run = actionsJobRunId(nameWithOwner, c.jobId, cwd);
    if (run === null) {
      return { runs, error: `GitHub did not report the workflow run of check ${c.name}` };
    }
    if (!runs.includes(run)) runs.push(run);
  }
  for (const run of runs) {
    const error = rerunFailedJobs(nameWithOwner, run, cwd);
    if (error !== null) return { runs, error: `gh run rerun ${String(run)} failed: ${error}` };
  }
  return { runs, error: null };
}

/** Save each failed required check's log under <artifactDir>/ci/<sha7>/; never throws. */
function collectDiagnostics(
  store: Store,
  job: Job,
  nameWithOwner: string,
  head: string,
  checks: CiCheck[],
  cwd: string,
): CiFailure[] {
  const dir = join('ci', head.slice(0, 7));
  const abs = join(jobArtifactDir(job.id, store.paths), dir);
  return checks.map((c) => {
    let log: string | null = null;
    if (c.jobId !== null) {
      const text = actionsJobLog(nameWithOwner, c.jobId, cwd);
      if (text !== null) {
        const file = `${c.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'check'}.log`;
        mkdirSync(abs, { recursive: true });
        writeFileSync(join(abs, file), cap(scrub(text)).text);
        log = `${displayPath(dir)}/${file}`;
      }
    }
    return { name: c.name, conclusion: c.conclusion, url: c.url, log };
  });
}

/**
 * Read GitHub's verdict for the PR head and act on it. Runs only while the ci stage is running
 * and needs the owner token. The result is recorded with the head SHA it describes; a verdict
 * for any other commit (an outdated PR head, a branch pushed outside the job) never completes
 * the job. A required check that failed, timed out, was cancelled, or never started is first
 * re-run once per head (`gh run rerun --failed`, recorded as `ci.rerun`), once every other
 * required check has finished; the re-run touches no source and spends no repair. Only a second
 * verdict for the same commit acts, after the base tip is read for the culprit checks: when the
 * base fails them too the job waits in ci (`base-failing`), spending nothing; once the base is
 * green it reworks to integrate it, or re-runs a second time (`CI_RERUN_LIMIT`). Otherwise failing
 * required checks collect diagnostics and send the job back to build through `rework`, which is
 * bounded by `maxCiRepairs` and escalates when exhausted; checks that did not run get a second
 * re-run, then escalate, as do a PR with no checks at all; neither counts as a repair. A head
 * with no checks in a repository that has PR-triggered CI (`missingRuns`) is first re-triggered
 * once (close and reopen, `ci.retriggered`) with a fresh grace window, then escalates `dropped`. Pending
 * checks record only the observation with the seconds to wait: the caller sleeps and calls again, or resumes later.
 */
export function reconcileCi(store: Store, id: string, auth: Auth): CiReconcileResult {
  const job = authorize(store, id, auth);
  if (job.stage !== 'ci' || job.status !== 'running') {
    throw new ValidationError(
      `CI is reconciled while the ci stage is running (job is in ${job.stage}/${job.status}).`,
    );
  }
  if (!job.prUrl) throw new ValidationError(`Job ${id} has no PR recorded.`);
  const tree = requireWorktree(job);
  const repo = resolveRepo(job, tree.path);
  const pr = viewPr(job.prUrl, tree.path);
  const head = pr.headSha;
  if (!head) throw new ValidationError(`GitHub did not report a head commit for ${job.prUrl}.`);
  const prState = prWorkflowState(pr);
  const remote = originSha(tree.path, tree.branch);
  // The PR must be the job's own: from the job branch into the job's base.
  const foreign =
    pr.headRefName !== tree.branch || pr.baseRefName !== job.baseBranch
      ? `${pr.url} is ${pr.headRefName} -> ${pr.baseRefName}, not the job's ${tree.branch} -> ${job.baseBranch}`
      : null;
  const current = foreign === null && head === tree.head && remote === tree.head;
  // Read only for an open, own, current head: the branches before it never ask.
  const policy = pr.state === 'OPEN' && current ? effectivePolicy(job, tree).policy : null;
  // Two-tier CI (decision 2026-12-16-two-tier-github-ci): with `preReviewChecks`, the pre-review
  // pass waits for that list; every other pass is final and waits for the base's required checks.
  const preReview =
    policy?.preReviewChecks && isPreReview(store, job, tree) ? policy.preReviewChecks : null;
  const final = policy?.preReviewChecks !== undefined && preReview === null;
  const configured = requiredChecksFor(repo.nameWithOwner, job.baseBranch, tree.path);
  const checks = listChecksFor(repo.nameWithOwner, head, tree.path);
  const all = listEvents(store.db, id, 1000);
  const events = final ? sinceDelivery(all) : all;
  const polls = events.filter((e) => isObservation(e, head)).length + 1;
  // A successful re-trigger opens a fresh grace window; `polls` stays the head's total.
  const retriggers = retriggersFor(events, head);
  const evaluation = evaluateChecks(
    final ? withoutSkipped(checks, configured ?? []) : checks,
    preReview ?? configured,
    retriggers.observedSince === null ? polls : retriggers.observedSince + 1,
  );

  let outcome: CiReconcileResult['outcome'] = evaluation.outcome;
  let action: CiReconcileResult['action'] = 'wait';
  let reason = evaluation.reason;
  let failures: CiFailure[] = [];
  const tok = { token: auth.token };
  const reruns = rerunsFor(events, head);
  type Rerun = { runs: number[]; checks: CiCheck[]; error: string | null } | null;
  let rerun = null as Rerun; // set by `rerunNow`, which the compiler cannot follow
  let base: BaseRead | null = null;
  let integrate = false;
  /**
   * Set when this call closed and reopened the PR: the error (null when it counted), and whether
   * it left the PR closed.
   */
  let retrigger: { error: string | null; closed: boolean } | null = null;
  const after =
    reruns.requested > 0
      ? ` (after ${String(reruns.requested)} re-run${reruns.requested > 1 ? 's' : ''})`
      : '';
  // A human merged the job's own PR at the worktree HEAD (origin/<branch> may be deleted by now).
  const mergedHere = pr.state === 'MERGED' && foreign === null && head === tree.head;
  let mergedByHuman = false;
  const gate = policy ? requiredChecksGate(authorityOf(policy), configured) : 'confirmed';

  if (mergedHere) {
    // Decided before any re-run, rework, or escalation, whatever the checks say. The delivery
    // gate is evaluated for this PR head first, so the job never stays running after a merge.
    const refused = deliverableRefusal(store, { ...job, ciHead: head }, tree);
    const passing = evaluation.outcome === 'passing';
    outcome = passing && refused === null ? 'passing' : 'merged';
    if (refused !== null) {
      action = 'escalate';
      reason = `PR merged by a human at ${head.slice(0, 7)}, but ${refused}`;
    } else {
      action = 'complete';
      mergedByHuman = !passing;
      if (mergedByHuman) {
        reason = `PR merged by a human at ${head.slice(0, 7)} before CI finished; CI was ${ciStatusOf(evaluation.outcome)}`;
      }
    }
  } else if (pr.state === 'CLOSED') {
    outcome = 'closed';
    action = 'escalate';
    reason = `${pr.url} was closed without merging; a human reopens it (then resume --to ci) or cancels the job`;
  } else if (foreign !== null) {
    outcome = 'outdated';
    action = 'escalate';
    reason = `${foreign}. A human resumes --to pr so orch gh pr create records the job's own PR, or cancels the job.`;
  } else if (!current) {
    outcome = 'outdated';
    action = 'escalate';
    reason =
      `PR head is ${head.slice(0, 7)}, origin/${tree.branch} is ${remote?.slice(0, 7) ?? 'absent'}, ` +
      `worktree HEAD is ${tree.head.slice(0, 7)}: the branch changed outside the job. ` +
      'A human reconciles it (resume --to pr re-pushes an approved HEAD; resume --to ci re-reads checks).';
  } else if (gate !== 'confirmed') {
    // Before any wait, re-run, rework, or completion: the reported checks are not a verdict.
    outcome = 'unconfirmed';
    action = 'escalate';
    reason =
      (gate === 'unreadable'
        ? `GitHub's required-check settings for ${job.baseBranch} could not be read`
        : `GitHub requires no checks on ${job.baseBranch}`) +
      ', and verification.authority is ci: CI is the only full test run, so orch does not take ' +
      `the checks that happened to report as the verdict. A human requires the full-suite check(s) on ${job.baseBranch} ` +
      '(branch protection or a ruleset) and resumes --to ci, or sets verification.authority to local.';
  } else {
    // Required checks that did not pass, and whether re-running their workflow runs could help.
    const culprits = [...evaluation.failed, ...evaluation.infrastructure];
    const names = culprits.map((c) => c.name).join(', ');
    const stale =
      culprits.length > 0 && culprits.every((c) => c.id !== null && reruns.replaced.has(c.id));
    const rerunnable =
      culprits.length > 0 &&
      evaluation.missing.length === 0 &&
      culprits.every((c) => c.jobId !== null && RERUNNABLE.has(c.conclusion.toLowerCase()));
    const replaced = stale && reruns.observedSince < CI_GRACE_POLLS;
    if (replaced) {
      // The re-run was accepted but GitHub still reports the runs it replaces: not a new verdict.
      outcome = 'pending';
      reason = `re-run requested for ${names}; GitHub has not reported the new attempt yet`;
    }
    /**
     * Re-run the culprits (attempt `reruns.requested + 1`, at most `max` per head): the reason to
     * wait with, or null when they cannot be re-run now.
     */
    const rerunNow = (max: number, then: string): string | null => {
      if (!rerunnable || rerun !== null || reruns.requested >= max) return null;
      if (evaluation.pending.length > 0) {
        // A run can only be re-run once it has finished; other required checks are still going.
        return `${names} did not pass; waiting for ${evaluation.pending.join(', ')} to finish before re-running`;
      }
      rerun = { ...requestRerun(repo.nameWithOwner, culprits, tree.path), checks: culprits };
      if (rerun.error !== null) return null;
      return (
        `${names} did not pass (${culprits.map((c) => c.conclusion).join(', ')}); re-run ` +
        `${String(reruns.requested + 1)} of ${String(max)} requested for workflow run(s) ` +
        `${rerun.runs.join(', ')}. ${then}`
      );
    };
    const first = replaced
      ? null
      : rerunNow(CI_MAX_RERUNS, 'A second failure of this commit is treated as a defect.');
    if (first !== null) {
      outcome = 'pending';
      reason = first;
    } else if (outcome === 'failing' || (outcome === 'infrastructure' && culprits.length > 0)) {
      // Before a rework or an escalation: does the base branch fail these checks too?
      const sha = branchTip(repo.nameWithOwner, job.baseBranch, tree.path);
      const read = baseVerdict(
        culprits.map((c) => c.name),
        listChecksFor(repo.nameWithOwner, sha, tree.path),
      );
      base = {
        branch: job.baseBranch,
        sha,
        verdict: read.verdict,
        checks: read.checks.map(brief),
      };
      const at = `${job.baseBranch} at ${sha.slice(0, 7)}`;
      const parked = events.some(
        (e) => isObservation(e, head) && e.payload['outcome'] === 'base-failing',
      );
      const waitBase =
        `The job waits in ci for a green ${job.baseBranch} and continues from ci when that lands; ` +
        'no person is needed.';
      let second: string | null = null;
      if (read.verdict === 'failing') {
        outcome = 'base-failing';
        reason =
          `${names} also failed on ${at} ` +
          `(${base.checks.map((c) => `${c.name}: ${c.conclusion || c.status}`).join(', ')}): ` +
          `not this branch's defect. ${waitBase}`;
      } else if (read.verdict === 'pending') {
        outcome = 'pending';
        reason = `${names} did not pass; waiting for ${at} to report them before acting`;
      } else if (parked) {
        const contains = baseContains(pr.url, sha, head, tree.path);
        if (contains === null) {
          outcome = 'base-failing';
          reason = `${at} no longer fails ${names}, but GitHub did not say whether ${head.slice(0, 7)} contains it. ${waitBase}`;
        } else if (!contains) {
          integrate = true;
          reason =
            `${at} no longer fails ${names}, which failed on both: integrate ${sha} into the branch ` +
            '(rework to build, no CI repair spent).';
        } else {
          second = rerunNow(CI_RERUN_LIMIT, `${at} passes them and the branch contains it.`);
        }
      } else if (outcome === 'infrastructure') {
        second = rerunNow(
          CI_RERUN_LIMIT,
          'A third verdict without a result escalates for a CI fix.',
        );
      }
      if (second !== null) {
        outcome = 'pending';
        reason = second;
      }
    }
    // No check at all for the head: no CI here, or an event GitHub dropped (re-triggered once)?
    if (outcome === 'none' && checks.length === 0) {
      const ref = referenceChecks(repo.nameWithOwner, job.baseBranch, tree.path);
      if (missingRuns(checks, ref.baseTip, ref.mergedPr) === 'dropped') {
        const seen =
          `GitHub created no run for this commit (${head.slice(0, 7)}) though ` +
          (ref.baseTip.length > 0
            ? `${job.baseBranch} has checks`
            : `the newest PR merged into ${job.baseBranch} has checks`);
        if (mayRetrigger(retriggers.recorded)) {
          retrigger = closeAndReopen(pr.url, head, tree.path);
        }
        if (retrigger?.error === null) {
          outcome = 'pending';
          reason = `${seen}; the PR was closed and reopened to re-trigger it (once per head), waiting for the run`;
        } else {
          outcome = 'dropped';
          reason =
            `${seen}; ` +
            (retrigger
              ? `the automatic re-trigger failed: ${retrigger.error}.`
              : 'a close and reopen of the PR did not create one.') +
            // A PR the failed reopen left closed cannot be re-triggered from the dashboard.
            (retrigger?.closed
              ? ' The PR is closed: reopen it on GitHub, then resume --to ci.'
              : ' Re-trigger and retry from the dashboard (Re-trigger CI), or close and reopen ' +
                'the PR by hand, then resume --to ci.');
        }
      }
    }
    if (outcome === 'dropped') {
      action = 'escalate';
    } else if (integrate) {
      action = 'rework';
    } else if (outcome === 'failing') {
      failures = collectDiagnostics(
        store,
        job,
        repo.nameWithOwner,
        head,
        evaluation.failed,
        tree.path,
      );
      const logs = failures.flatMap((f) => (f.log ? [f.log] : []));
      action = job.ciRepairs >= job.maxCiRepairs ? 'exhausted' : 'rework';
      reason =
        `CI failed for ${head.slice(0, 7)}: ${evaluation.failed.map((c) => c.name).join(', ')}${after}` +
        (logs.length ? `; logs under the artifact directory: ${logs.join(', ')}` : '');
    } else if (outcome === 'infrastructure' || outcome === 'none') {
      action = 'escalate';
      reason =
        outcome === 'none'
          ? `${evaluation.reason}; no required checks are configured for ${job.baseBranch}. ` +
            'A human adds CI and resumes --to ci, or accepts delivery without CI with resume --to completed.'
          : `${evaluation.reason}${after}. Not a code defect: a human fixes CI, then resumes --to ci.`;
    } else if (outcome === 'passing') {
      action = 'complete';
    }
    if (rerun?.error) reason += ` Re-run could not be requested: ${rerun.error}.`;
  }
  // The persisted rollup describes the checks; a closed, outdated, or merged PR still records what
  // they said; except `unconfirmed`, where what they said is not a verdict: always pending.
  const ciStatus =
    outcome === 'unconfirmed'
      ? 'pending'
      : ciStatusOf(isVerdict(outcome) ? outcome : evaluation.outcome);

  recordCi(store, id, {
    ...tok,
    ciStatus,
    // What the failed reopen left behind, so `cannotRetriggerCi` refuses the dashboard action.
    prState: retrigger?.closed ? 'closed' : prState,
    head,
    detail: {
      mergeable: pr.mergeable,
      current,
      outcome,
      polls,
      required: evaluation.required,
      configured: evaluation.configured,
      checks: checks.map(brief),
      failures,
      ...(base ? { base } : {}),
      reason,
    },
  });
  // After the observation, so the fresh grace window starts with the next one.
  if (retrigger) recordRetrigger(store, id, tok, head, retrigger.error, 'auto');
  if (rerun) {
    recordEvent(store, id, tok, 'ci.rerun', {
      head,
      attempt: reruns.requested + 1,
      runs: rerun.runs,
      checks: rerun.checks.map((c) => c.name),
      checkRunIds: rerun.checks.map((c) => c.id),
      ok: rerun.error === null,
      error: rerun.error,
    });
  }
  let updated: Job;
  let ready: CiReconcileResult['ready'] = null;
  let readyError: string | null = null;
  let receipt: CiReconcileResult['receipt'] = null;
  let receiptError: string | null = null;
  if (action === 'rework' || action === 'exhausted') {
    // Integrating a base that stopped failing a shared check spends no repair (`integration`).
    updated = transitionJob(store, id, 'rework', { ...tok, reason, integration: integrate });
  } else if (action === 'escalate') {
    updated = transitionJob(store, id, 'escalate', {
      ...tok,
      reason,
      cause: ciOutcomeCause(outcome),
      ...(outcome === 'dropped' && !retrigger?.closed ? { choices: DROPPED_CHOICES } : {}),
    });
  } else if (action === 'complete') {
    // The read and the completion are one operation: no stored verdict is ever reused.
    // A draft still needs its ready write, so the lease is held for it; that write releases it.
    updated = completeCi(store, id, { ...tok, holdLease: prState === 'draft', mergedByHuman });
    // Under `ci` before approval the verdict only moved the job to review: the PR stays a draft
    // and the session keeps its lease. The ready write follows only a completed job.
    if (updated.stage !== 'completed') {
      ready = null;
    } else if (prState === 'draft') {
      // Strictly after the verdict commits: a failed or interrupted ready never undoes it, and is
      // not retried (a human runs gh pr ready; the board still shows the PR as draft).
      ({
        job: updated,
        ready,
        error: readyError,
      } = markReady(store, id, auth.token, pr.url, tree.path, head));
    } else {
      ready = 'already';
    }
    if (updated.stage === 'completed') {
      receiptError = writeReceipt(store, updated, tree.path);
      receipt = receiptError === null ? 'updated' : 'failed';
      // The lease is released by now; without the event the unpublished body reads as published.
      if (receiptError !== null) recordCompletionReceiptFailure(store, id, receiptError);
    }
  } else {
    updated = getJob(store.db, id);
  }
  return {
    job: updated,
    pr,
    head,
    current,
    outcome,
    ciStatus,
    evaluation,
    failures,
    polls,
    reruns: reruns.requested + (rerun?.error === null ? 1 : 0),
    base,
    waitSeconds: action === 'wait' ? waitSeconds(polls) : null,
    action,
    reason,
    ready,
    readyError,
    receipt,
    receiptError,
  };
}

/**
 * Rewrite the PR body of a completed job: a header line of recorded evidence (`prHeaderLine`),
 * `## What needs you` (`whatNeedsYou`), the registered pr.md verbatim, then the merge receipt,
 * collapsed in a `<details>` block under its one-line summary (`receiptSummary`).
 * A pr.md that is unregistered or differs from its registered row is never published.
 * Runs after the completion committed: an error is returned, never thrown, and changes no state.
 */
export function writeReceipt(store: Store, job: Job, cwd: string): string | null {
  try {
    const dir = jobArtifactDir(job.id, store.paths);
    // Only the registered pr.md is published: a file edited after registration stays off GitHub.
    const row = findArtifact(store.db, job.id, 'pr.md');
    if (!row || (row.sha256 !== null && row.sha256 !== validateArtifact(dir, 'pr.md').sha256)) {
      return (
        `pr.md ${row ? 'changed on disk since it was registered' : 'is not registered'}; the PR body was not updated. ` +
        `Check the file, then run orch job artifact resync ${job.id} pr.md.`
      );
    }
    const pr = readFileSync(join(dir, 'pr.md'), 'utf8').trimEnd();
    const receipt = buildReceipt(store, job);
    // GitHub renders no Markdown inside <summary>, so the line's code spans become <code>; the
    // blank lines around the receipt make GitHub render it as Markdown.
    const summary = receiptSummary(receipt).replace(/`([^`]*)`/g, '<code>$1</code>');
    const header = prHeaderLine({
      ticketId: job.ticketId,
      jobId: job.id,
      verifiedHead: receipt.verifiedHead,
      diff: receipt.diff,
    });
    const needs = whatNeedsYou({
      merged: job.prState === 'merged',
      unaccepted: unaccepted(receipt.acceptance?.items ?? []).length,
      mergeAuthorized: mergeAuthorized(store, job.repo),
      humanReview: receipt.humanReview,
    });
    const body = `${header}\n\n## What needs you\n\n${needs}\n\n${pr}\n\n<details>\n<summary>${summary}</summary>\n\n${receiptMarkdown(receipt)}\n</details>\n`;
    mkdirSync(join(dir, 'ci'), { recursive: true });
    const file = join(dir, 'ci', 'pr-body.md');
    writeFileSync(file, body);
    return editPrBody(job.prUrl ?? '', file, cwd);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
