/**
 * Merging a completed job's PR: the one operation behind `orch job merge`, the dashboard's Merge,
 * and whatever runs jobs unattended later (decision 2026-11-20-orch-job-merge).
 *
 * GitHub is the authority. Every call reads the PR fresh and decides with `mergeDecision`
 * (core/workflow.ts); a merge is `gh pr merge --merge --match-head-commit <ciHead>` and counts
 * only once a second read says MERGED, whatever gh's exit status was. What GitHub confirmed is
 * recorded in one transaction with the job's ticket (`recordMerge`). Nothing is kept between
 * calls, so a call after a crash, a timeout, or someone else's merge starts from GitHub's answer
 * and finishes the record. Nothing here changes a job's stage, status, or CI verdict, except the
 * reopen into pr after a moved base was merged into the branch (`baseMoved`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { unaccepted } from '../core/acceptance.ts';
import { HUMAN_REVIEW_EVENT, type HumanReviewRecord } from '../core/human-review.ts';
import { MergeConflictError, ToolError, ValidationError, WorkflowError } from '../core/errors.ts';
import { displayPath } from '../core/paths.ts';
import {
  baseMoveKind,
  type BaseMoveKind,
  cannotRefreshPr,
  type Completion,
  completionOf,
  type MergeAssurance,
  type MergeBlock,
  mergeDecision,
  type MergeFacts,
  mergedTreeVerdict,
  type MergeStep,
  type PrState,
  refreshDecision,
  touchesWorkflows,
} from '../core/workflow.ts';
import { authorityOf } from '../core/verification.ts';
import { baseRef } from '../git/repo.ts';
import { tryGit } from '../git/run.ts';
import { deleteRemoteBranch } from '../git/seed.ts';
import {
  baseContains,
  baseGain,
  branchRuleFacts,
  type GhPr,
  type GhPrFile,
  listPrFiles,
  mergePr,
  prRepo,
  readCommit,
  requiredChecksOf,
  viewPr,
} from '../integrations/github.ts';
import type { ReadinessGrade } from '../core/readiness.ts';
import type { Store } from '../storage/client.ts';
import { eventsOfTypes, latestEventsByJob } from '../storage/events.ts';
import {
  acceptanceEntries,
  type Auth,
  baseReopens,
  type ConfirmedMerge,
  getJob,
  mergeRecordedFor,
  pendingMerge,
  predecessorsOf,
  recordedMerge,
  recordMerge,
  recordEvent,
  recordPrState,
  reopenJob,
  siblingOnTicket,
  transitionJob,
  verifiedMergeCommits,
} from '../storage/jobs.ts';
import type { Job } from '../storage/schema.ts';
import { getTicket, type MergeSource, type TicketMergeOutcome } from '../storage/tickets.ts';
import { latestRun, listIntegrations } from '../storage/verification.ts';
import { ticketKey } from '../core/tickets.ts';
import { inferCauses } from './causes.ts';
import { dispatchJob } from './dispatch.ts';
import { configPath, loadConfig } from './factory.ts';
import { gradedReadiness } from './init.ts';
import { ghCwd, observePr, writeReceipt } from './github.ts';
import { receiptFailure } from './merge-view.ts';
import { overlapOf } from './overlap.ts';
import { type LeaseMode, withLease } from './lease.ts';
import { jobRepository, requireIdentityAt } from './repo.ts';
import { policyAt } from './verify.ts';
import { dropWorktree, integrateBase, type IntegrateResult } from './worktree.ts';

/** gh may take up to two minutes per call; the episode makes three. */
const MERGE_LEASE_MINUTES = 10;

export const MERGE_OUTCOMES = [
  'merged',
  'already_merged',
  'waiting',
  'reland',
  'base-moved',
  'blocked',
  'error',
] as const;
export type MergeOutcome = (typeof MERGE_OUTCOMES)[number];

export interface MergeResult {
  /**
   * `merged`: this call merged the PR and GitHub confirmed it. `already_merged`: GitHub had
   * merged it before; the record is complete now. `waiting`: GitHub is still computing
   * mergeability; call again. `reland`: the PR conflicts, and `relandJob` replaces this job.
   * `base-moved`: the base moved after CI passed; it was merged into the branch and the job was
   * reopened, so `/factory <job>` verifies, pushes, and checks the new head before a merge.
   * `blocked`: refused, see `code`; a retry changes nothing until that state does. `error`: a
   * tool or GitHub failure left the outcome unknown; calling again is safe.
   */
  outcome: MergeOutcome;
  /** Why, for `blocked`. */
  code: MergeBlock | null;
  reason: string;
  jobId: string;
  ticketId: number | null;
  prUrl: string | null;
  base: string;
  /** The PR head GitHub reported in this call. */
  prHead: string | null;
  /** The head the job's passing CI verdict was recorded for (`ciHead`). */
  verifiedHead: string | null;
  mergeCommit: string | null;
  /** Merged, the merged head is `verifiedHead`, and the merged tree is its tree. */
  verified: boolean;
  /** The merge commit's first parent; null before a merge or when it could not be read. */
  baseSha: string | null;
  /** The verified head's tree and the merge commit's tree, as GitHub reported them. */
  verifiedTree: string | null;
  mergedTree: string | null;
  /** Whether the two trees are equal; null when either could not be read. */
  treeMatches: boolean | null;
  /** Which protection applied (`mergedTreeVerdict`); null before a merge is recorded. */
  assurance: MergeAssurance | null;
  /** The job's ticket after this call; null without a ticket or before a merge is recorded. */
  ticket: TicketMergeOutcome | null;
  /** The job that re-lands (or already replaced) this one. */
  relandJob: string | null;
}

export interface MergeInput {
  /** Owner of the short episode; recorded as the actor of what it writes. */
  session: string;
  /** Take the job from a session whose lease is still live. */
  force?: boolean | undefined;
  /**
   * `dashboard` is a human's click, which is its own authorization. `session` (the default) is
   * any other caller and needs the repository opted in (`mergeAuthorized`).
   */
  mode?: LeaseMode | undefined;
  /** Create a re-land job when the PR conflicts (default). False reports `conflict` instead. */
  reland?: boolean | undefined;
}

/**
 * Test seam for crash-consistency tests (docs/development.md): a named point just after a side
 * effect and before the next write. `base-integrated`: the base's merge commit exists, the job is
 * not reopened yet. `reland-created`: the re-land job is committed. `github-merged`: GitHub
 * confirmed the merge, nothing is recorded yet. Nothing in `src/` passes one.
 */
export type MergeFault = 'base-integrated' | 'reland-created' | 'github-merged';
/** An owner's auth with its token present. */
type Held = Auth & { token: string };
type Fault = ((at: MergeFault) => void) | undefined;

// ---------------------------------------------------------------------------------------------
// Authorization: a local, per-repository opt-in in the user's own factory.json.

export interface MergeAuthorization {
  repo: string;
  enabled: boolean;
  /** The file that holds the setting. */
  file: string;
}

/** The opt-in with the repository's readiness grade beside it, as advice; nothing that merges reads it. */
export interface MergeOptIn extends MergeAuthorization {
  grade: ReadinessGrade | null;
}

/** Whether `orch job merge` may merge in the repository with this identity. Off unless opted in. */
export function mergeAuthorized(store: Store, repo: string): boolean {
  return loadConfig(store).mergeRepos.includes(repo);
}

function identityAt(path: string): string {
  const { repo } = jobRepository(path);
  if (repo.remote === undefined) {
    throw new ValidationError(
      `${displayPath(repo.root)} has no origin remote, so it has no pull requests to merge.`,
    );
  }
  return repo.identity;
}

export function mergeAuthorization(store: Store, path: string): MergeAuthorization {
  const repo = identityAt(path);
  return { repo, enabled: mergeAuthorized(store, repo), file: configPath(store) };
}

/** Opt the repository at `path` in or out, in the user's factory.json; other keys are kept. */
export function setMergeAuthorization(
  store: Store,
  path: string,
  enabled: boolean,
): MergeAuthorization {
  return writeMergeRepos(store, identityAt(path), enabled);
}

function writeMergeRepos(
  store: Store,
  repo: string,
  enabled: boolean,
  key: 'mergeRepos' | 'baseMergeCiRepos' = 'mergeRepos',
): MergeAuthorization {
  const repos = new Set(loadConfig(store)[key]); // also validates the file
  if (enabled) repos.add(repo);
  else repos.delete(repo);
  const file = configPath(store);
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as object) : {};
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...raw, [key]: [...repos].sort() }, null, 2)}\n`);
  return { repo, enabled, file };
}

/**
 * `orch factory config base-merge-ci <action>`: the per-repository opt-in `baseMergeSkip` reads
 * (decision 2026-12-10-ci-proves-clean-disjoint-base-merge), in the user's factory.json. Enabling
 * is refused unless the policy at the checkout's base branch tip makes CI the authority and GitHub
 * requires checks on that branch; the gate rechecks both, so this is a courtesy, not the rule.
 */
export function baseMergeCiOptIn(
  store: Store,
  path: string,
  action: 'enable' | 'disable' | 'status',
): MergeAuthorization {
  const { repo, base } = jobRepository(path);
  const identity = identityAt(path);
  if (action === 'status') {
    return {
      repo: identity,
      enabled: loadConfig(store).baseMergeCiRepos.includes(identity),
      file: configPath(store),
    };
  }
  if (action === 'enable') {
    const refuse = (why: string): never => {
      throw new ValidationError(`base-merge-ci is not enabled for ${identity}: ${why}.`);
    };
    const ref = baseRef(repo.root, base);
    const sha = ref ? tryGit(repo.root, 'rev-parse', `${ref}^{commit}`) : undefined;
    if (!sha) return refuse(`the base branch ${base} was not found`);
    if (authorityOf(policyAt(repo.root, sha)) !== 'ci') {
      return refuse(
        `the verification policy at ${ref ?? base} has authority "local", not "ci" (factory.json)`,
      );
    }
    const required = requiredChecksOf(identity, base, repo.root);
    if (required === null) {
      return refuse(
        `GitHub's required checks on ${base} could not be read (it needs gh installed and signed in, and a github.com repository; check gh auth status, then enable again)`,
      );
    }
    if (required.length === 0) return refuse(`GitHub requires no checks on ${base}`);
  }
  return writeMergeRepos(store, identity, action === 'enable', 'baseMergeCiRepos');
}

/**
 * The dashboard's auto-merge switch for the repository `identity`, given its row's checkout
 * candidate (`repoCheckout`): the path must still resolve to `identity`, or nothing is written.
 * Without a candidate, only disabling is possible: the identity leaves `mergeRepos`.
 */
export function setMergeForRepository(
  store: Store,
  identity: string,
  candidate: string | null,
  enabled: boolean,
): MergeAuthorization {
  if (candidate === null) {
    if (enabled) {
      throw new ValidationError(
        `${identity} has no checkout here, so it cannot be opted in; run orch factory config merge enable --repo <path> in a clone of it.`,
      );
    }
    return writeMergeRepos(store, identity, false);
  }
  requireIdentityAt(candidate, identity);
  return writeMergeRepos(store, identity, enabled);
}

/** `orch factory config merge <action>`: the opt-in, with the readiness grade beside it. */
export function mergeOptIn(
  store: Store,
  path: string,
  action: 'enable' | 'disable' | 'status',
): MergeOptIn {
  const auth =
    action === 'status'
      ? mergeAuthorization(store, path)
      : setMergeAuthorization(store, path, action === 'enable');
  return { ...auth, grade: gradedReadiness(path).grade };
}

// ---------------------------------------------------------------------------------------------

/** How the job completed, from its newest `job.completed` event. */
export function completionFor(store: Store, job: Job): Completion {
  const completed = latestEventsByJob(store.db, [job.id], ['job.completed'])
    .get(job.id)
    ?.get('job.completed');
  return completionOf(job.stage, completed?.payload);
}

/**
 * Create the job that re-lands `before` on its base and mark `before` superseded by it, in one
 * transaction (`createJob`), as the holder of `token`. The new job keeps the ticket; nothing else
 * happens: no claim, worktree, or session. Refused when `before` was already superseded.
 */
export function relandJob(store: Store, before: Job, token: string, session: string): Job {
  const sentence =
    `Re-land the work of ${before.id} (PR ${before.prUrl ?? '?'}, branch ${before.branch ?? '?'}) ` +
    `on the current ${before.baseBranch}: this job's branch starts from ${before.branch ?? '?'}'s ` +
    `head; merge ${before.baseBranch} into it and resolve the conflicts, keeping the original scope.`;
  return dispatchJob(store, {
    repo: before.repoPath,
    base: before.baseBranch,
    // The re-land works on the same ticket; `before` is finished, so the ticket is free.
    ticket: before.ticketId ?? undefined,
    supersedes: { id: before.id, token },
    title: `${before.title} (re-land)`,
    description: before.description ? `${before.description}\n\n${sentence}` : sentence,
    session,
    cwd: before.repoPath,
  }).job;
}

interface Seen {
  pr: GhPr | null;
  step: MergeStep;
}

function look(store: Store, job: Job, input: MergeInput): Seen {
  if (!job.prUrl) {
    return { pr: null, step: { step: 'blocked', code: 'no-pr', reason: 'the job has no PR' } };
  }
  const cwd = ghCwd(job);
  // Load-bearing order: the file list is read before the PR that `mergeDecision` judges, so it is
  // no newer than the head that must equal `ciHead` (else `head-changed`), and `mergePr`'s
  // --match-head-commit refuses a head that moves after that.
  const files = prFiles(job.prUrl, cwd);
  const pr = viewPr(job.prUrl, cwd);
  // GitHub's compare, never the local clone (decision 2026-11-24-merge-requires-current-base).
  const baseContained =
    job.ciHead === null ? null : baseContains(job.prUrl, job.baseBranch, job.ciHead, cwd);
  // Only a moved base costs the extra read (decision 2026-12-02-expected-base-moves-have-their-own-budget).
  const baseMove: BaseMoveKind =
    baseContained === false && job.ciHead !== null
      ? baseMoveKind(
          baseGain(job.prUrl, job.ciHead, job.baseBranch, cwd),
          verifiedMergeCommits(store.db, job.repo),
        )
      : 'external';
  const step = mergeDecision(job, pr, {
    completion: completionFor(store, job),
    authorized: input.mode === 'dashboard' || mergeAuthorized(store, job.repo),
    isReland: predecessorsOf(store.db, job.id).length > 0,
    changesWorkflows: changesWorkflows(files, pr),
    byHuman: input.mode === 'dashboard',
    humanReview: humanReviewFor(store, job, cwd),
    baseContained,
    baseReopens: baseReopens(store.db, job.id),
    baseMove,
    // For the verified head only: an acceptance of other evidence, or of none, does not count.
    unaccepted: unaccepted(acceptanceEntries(store.db, job, job.ciHead)),
  });
  return { pr, step };
}

/**
 * The answer of the repository's `humanReview` command for the verified head, from what
 * `orch verify` recorded; the command never runs here. The policy is the one the job's latest
 * verification run was judged by. Null only when it declares no command; declared with no answer
 * for `ciHead` is `required` (decision 2026-12-11-repository-review-check-gates-the-merge).
 */
function humanReviewFor(store: Store, job: Job, cwd: string): MergeFacts['humanReview'] {
  const run = latestRun(store.db, job.id)?.run;
  const policy = job.policy ?? (run?.policyHead ? policyAt(cwd, run.policyHead) : null);
  const answers = eventsOfTypes(store.db, job.id, [HUMAN_REVIEW_EVENT])
    .map((e) => e.payload as unknown as HumanReviewRecord)
    .filter((p) => p.fingerprint === run?.configFingerprint);
  // An answer under this policy proves the command was declared, even when `git show` now fails
  // (which `policyAt` reads as an empty policy).
  if (!policy?.humanReview && answers.length === 0) return null;
  const answer = answers.find((p) => p.head === job.ciHead);
  return answer
    ? { required: answer.required, reason: answer.reason }
    : { required: true, reason: 'the review check has not run for this head' };
}

/** GitHub's file list for the PR, or null when GitHub could not give one. */
function prFiles(url: string, cwd: string): GhPrFile[] | null {
  try {
    return listPrFiles(url, cwd);
  } catch (err) {
    if (err instanceof ToolError) return null;
    throw err;
  }
}

/**
 * Whether the PR touches `.github/workflows/` (added, edited, deleted, or renamed; renames count
 * both sides), from GitHub's file list for it, never from the local clone, which anything that can
 * write `.git` can make lie (decision 2026-11-22-workflow-changes-need-a-human-merge). True (fail
 * closed) when GitHub gave no list, or the list is not provably complete: its length must equal
 * the PR's `changedFiles` (GitHub caps the list at 3000 files).
 */
function changesWorkflows(files: GhPrFile[] | null, pr: GhPr): boolean {
  if (files === null || pr.changedFiles === null || files.length !== pr.changedFiles) return true;
  return touchesWorkflows(
    files.flatMap((f) =>
      f.previousFilename === null ? [f.filename] : [f.filename, f.previousFilename],
    ),
  );
}

function result(
  job: Job,
  pr: GhPr | null,
  o: Partial<MergeResult> & Pick<MergeResult, 'outcome' | 'reason'>,
): MergeResult {
  return {
    code: null,
    jobId: job.id,
    ticketId: job.ticketId,
    prUrl: job.prUrl,
    base: job.baseBranch,
    prHead: pr?.headSha ?? null,
    verifiedHead: job.ciHead,
    mergeCommit: pr?.mergeCommit ?? null,
    verified: false,
    baseSha: null,
    verifiedTree: null,
    mergedTree: null,
    treeMatches: null,
    assurance: null,
    ticket: null,
    relandJob: null,
    ...o,
  };
}

const short = (sha: string | null) => sha?.slice(0, 7) ?? '?';

/** One sentence (with a leading space) on what the merge meant for the ticket; empty without one. */
export function ticketText(t: TicketMergeOutcome | null): string {
  if (t === null) return '';
  const key = ticketKey(t.id);
  if (t.completed) return ` Ticket ${key} is done.`;
  return ` Ticket ${key} stays ${t.status}: ${t.reason ?? 'not closed'}.`;
}

/** A recorded merge as the call's result, with the recorded facts and `extra` after its text. */
function merged(
  job: Job,
  pr: GhPr,
  m: ConfirmedMerge,
  outcome: 'merged' | 'already_merged',
  ticket: TicketMergeOutcome | null,
  extra: string,
): MergeResult {
  return result(job, pr, {
    outcome,
    verified: m.verified,
    ticket,
    mergeCommit: m.mergeCommit,
    baseSha: m.baseSha,
    verifiedTree: m.verifiedTree,
    mergedTree: m.mergedTree,
    treeMatches: m.treeMatches,
    assurance: m.assurance,
    reason: mergedText(job, pr, m, ticket) + extra,
  });
}

function mergedText(job: Job, pr: GhPr, m: ConfirmedMerge, t: TicketMergeOutcome | null): string {
  const unverified = m.verified ? '' : ` Not verified: ${m.reason ?? 'the head differs'}.`;
  return (
    `${job.prUrl ?? ''} is merged into ${job.baseBranch} at ${short(pr.headSha)} ` +
    `(merge commit ${short(m.mergeCommit)}).${unverified}${ticketText(t)}`
  );
}

/**
 * The merge GitHub confirmed at `mergeCommit`, judged: the recorded evidence when there is some
 * (it is final), else the merge commit and the verified head read from GitHub and compared
 * (`mergedTreeVerdict`), with the base branch's rule as the assurance level.
 */
function confirmed(
  store: Store,
  job: Job,
  pr: GhPr,
  mergeCommit: string,
  head: { verified: boolean; reason: string | null },
): ConfirmedMerge {
  const recorded = recordedMerge(store.db, job.id, mergeCommit);
  if (recorded !== null) return recorded;
  const url = job.prUrl ?? '';
  const cwd = ghCwd(job);
  const verifiedCommit = job.ciHead === null ? null : readCommit(url, job.ciHead, cwd);
  const mergedCommit = readCommit(url, mergeCommit, cwd);
  const repo = prRepo(url);
  const upToDate = repo ? branchRuleFacts(repo, job.baseBranch, cwd).upToDate : null;
  const verdict = mergedTreeVerdict(mergeCommit, head, verifiedCommit, mergedCommit, upToDate);
  return { head: pr.headSha, mergeCommit, ...verdict };
}

/** GitHub says MERGED but has not named the merge commit yet: nothing is recorded without it. */
function noCommit(job: Job, pr: GhPr): MergeResult {
  return result(job, pr, {
    outcome: 'error',
    reason: `GitHub reports ${job.prUrl ?? ''} MERGED but no merge commit yet; run the command again to record it`,
  });
}

/** The outcomes that write nothing; null when the step needs the job's lease. */
function idle(store: Store, job: Job, seen: Seen, input: MergeInput): MergeResult | null {
  const { pr, step } = seen;
  if (step.step === 'blocked') {
    return result(job, pr, {
      outcome: 'blocked',
      code: step.code,
      reason: step.reason,
      relandJob: job.supersededBy,
    });
  }
  if (step.step === 'wait') return result(job, pr, { outcome: 'waiting', reason: step.reason });
  if (step.step === 'reland' && input.reland === false) {
    return result(job, pr, { outcome: 'blocked', code: 'conflict', reason: step.reason });
  }
  if (step.step === 'record' && pr !== null) {
    if (pr.mergeCommit === null) return noCommit(job, pr);
    // A first record needs the lease, and `act` reads the commits once inside it.
    const recorded = recordedMerge(store.db, job.id, pr.mergeCommit);
    if (recorded === null) return null;
    const pending = pendingMerge(store.db, job.id, recorded);
    if (pending.changed) return null;
    const note = receiptNote(store, job.id);
    return merged(job, pr, pending.merge, 'already_merged', pending.ticket, note);
  }
  return null;
}

/**
 * After a verified merge is recorded, remove the job's worktree the way `orch worktree remove`
 * does (refused when dirty; the branch is kept). The merge never fails because of it: any error
 * is recorded as `worktree.kept`. One sentence (with a leading space); empty without a worktree.
 */
function cleanUp(store: Store, job: Job, token: string): string {
  const path = job.worktreePath;
  if (!path) return '';
  try {
    dropWorktree(store, job.id, { token });
    return ` Removed the worktree ${displayPath(path)}.`;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    recordEvent(store, job.id, { token }, 'worktree.kept', { path, reason: why });
    return ` Kept the worktree ${displayPath(path)}: ${why.replace(/\.$/, '')}.`;
  }
}

/**
 * When this merge completed a seeded ticket (`orch ticket adopt`), delete its seed branch on
 * origin, once and best effort: a failure is recorded as `seed.kept` and never fails the merge.
 * One sentence (with a leading space); empty when the ticket has no seed or was not closed now,
 * so a dropped, duplicate, or still open ticket keeps its branch.
 */
function dropSeed(
  store: Store,
  job: Job,
  token: string,
  ticket: TicketMergeOutcome | null,
): string {
  if (!ticket?.completed || !ticket.changed) return '';
  const branch = getTicket(store.db, ticket.id).seedBranch;
  if (!branch) return '';
  const why = deleteRemoteBranch(ghCwd(job), branch);
  if (why === null) return ` Deleted the seed branch ${branch}.`;
  recordEvent(store, job.id, { token }, 'seed.kept', { branch, reason: why });
  return ` Kept the seed branch ${branch}: ${why.replace(/\.$/, '')}.`;
}

/**
 * Record a merge GitHub confirmed (`recordMerge`) and do what follows a first record: the receipt,
 * the seed branch's removal when it completed a seeded ticket, and for a verified merge the
 * inferred causes and the worktree's removal.
 */
function recordConfirmed(
  store: Store,
  job: Job,
  pr: GhPr,
  m: ConfirmedMerge,
  outcome: 'merged' | 'already_merged',
  auth: Held,
  source?: MergeSource,
): MergeResult {
  const { merge, ticket, recorded } = recordMerge(
    store,
    job.id,
    auth,
    m,
    overlapOf(store, job, m),
    source,
  );
  if (recorded) tryReceipt(store, job, auth.token, source ?? 'merge');
  if (recorded && merge.verified) inferCauses(store, job, merge, auth.token); // best effort
  const seed = dropSeed(store, job, auth.token, ticket);
  const after = merge.verified ? cleanUp(store, job, auth.token) : '';
  return merged(job, pr, merge, outcome, ticket, receiptNote(store, job.id) + seed + after);
}

/**
 * Write the PR body's merge receipt; a refusal is recorded as `receipt.failed` and returned, never
 * thrown, so a merge never fails because of it (ticket 0377).
 */
function tryReceipt(store: Store, job: Job, token: string, source: string): string | null {
  const why = writeReceipt(store, getJob(store.db, job.id), ghCwd(job));
  if (why !== null)
    recordEvent(store, job.id, { token }, 'receipt.failed', { reason: why, source });
  return why;
}

/**
 * One sentence (with a leading space) while the receipt's failure is outstanding, else empty. The
 * same on every call, so a repeated merge reports the same reason.
 */
function receiptNote(store: Store, id: string): string {
  const failed = receiptFailure(store, id);
  if (failed === null) return '';
  return ` The merge receipt was not written: ${failed.reason.replace(/\.$/, '')}. Once that is fixed, run orch job receipt ${id}.`;
}

/**
 * `orch job receipt`: write the PR body's merge receipt again once the cause of a refusal is
 * fixed. Refused until the merge is recorded; records `receipt.written` or `receipt.failed`, and
 * a refusal is a validation error once the lease is released.
 */
export function retryReceipt(
  store: Store,
  id: string,
  input: Pick<MergeInput, 'session' | 'force'>,
): { jobId: string; prUrl: string | null } {
  const before = getJob(store.db, id);
  if (!mergeRecordedFor(store.db, [id]).has(id)) {
    throw new ValidationError(
      `Job ${id} has no recorded merge; the receipt is written once the merge is recorded.`,
    );
  }
  const why = withLease(
    store,
    before,
    input.session,
    input.force,
    (token) => {
      const failed = tryReceipt(store, before, token, 'retry');
      if (failed === null) recordEvent(store, id, { token }, 'receipt.written', {});
      return failed;
    },
    'session',
  );
  if (why !== null) throw new ValidationError(`The merge receipt was not written: ${why}`);
  return { jobId: id, prUrl: before.prUrl };
}

/** Replace the conflicting job with a re-land job, as the holder of `token`. */
function reland(
  store: Store,
  job: Job,
  pr: GhPr,
  why: string,
  input: MergeInput,
  token: string,
  fault: Fault,
): MergeResult {
  observePr(store, job.id, pr, { token });
  try {
    const created = relandJob(store, job, token, input.session);
    fault?.('reland-created');
    return result(job, pr, {
      outcome: 'reland',
      relandJob: created.id,
      reason:
        `${why}. Created ${created.id} to re-land the work; ${job.id} is superseded and ` +
        `its PR must not merge. Run /factory ${created.id}, then merge that job.`,
    });
  } catch (err) {
    if (!(err instanceof ValidationError) && !(err instanceof WorkflowError)) throw err;
    return result(job, pr, {
      outcome: 'blocked',
      code: 'reland-refused',
      reason: `${why}, and no re-land job could be created: ${err.message}`,
    });
  }
}

/**
 * The base moved after CI passed: merge it into the job's branch with `integrateBase` while the job
 * is still completed, and only once a merge commit exists reopen the job into pr, so that commit is
 * verified, pushed, and checked before a later merge (decision 2026-11-24-merge-requires-current-base).
 * A conflict re-lands; anything else leaves the job completed. A call that died between the merge
 * commit and the reopen is continued by the next one, at that same commit.
 */
function baseMoved(
  store: Store,
  job: Job,
  pr: GhPr,
  why: string,
  kind: BaseMoveKind,
  input: MergeInput,
  token: string,
  fault: Fault,
): MergeResult {
  const refused = (detail: string) =>
    result(job, pr, {
      outcome: 'blocked',
      code: 'reopen-refused',
      reason: `${why}, and the job cannot be reopened: ${detail}`,
    });
  const other = siblingOnTicket(store.db, job);
  if (other !== null) return refused(`${other} is already working on its ticket`);
  let integrated: IntegrateResult;
  try {
    integrated = integrateBase(store, job.id, { token });
  } catch (err) {
    if (err instanceof MergeConflictError) {
      const conflict = `${why}, and merging it into ${job.branch ?? 'the branch'} conflicts in ${err.files.join(', ') || 'unknown files'}`;
      if (input.reland === false) {
        return result(job, pr, { outcome: 'blocked', code: 'conflict', reason: conflict });
      }
      return reland(store, job, pr, conflict, input, token, fault);
    }
    if (err instanceof ValidationError || err instanceof ToolError) return refused(err.message);
    throw err;
  }
  const latest = integrated.integration;
  // Up to date because an earlier call already merged the base on top of the verified head and
  // died before the reopen (ticket 0306): continue from that recorded merge, never a second one.
  const integration =
    latest.status === 'up-to-date'
      ? (listIntegrations(store.db, job.id).find(
          (i) =>
            i.status === 'merged' && i.resultHead === latest.fromHead && i.fromHead === job.ciHead,
        ) ?? latest)
      : latest;
  if (integration.status !== 'merged' || integration.resultHead === null) {
    return result(job, pr, {
      outcome: 'error',
      reason:
        `${why}, but ${integration.baseRef} fetched from origin is already in the branch ` +
        `(integration ${integration.status}); GitHub and origin disagree, so run the command again`,
    });
  }
  const mergeHead = integration.resultHead;
  fault?.('base-integrated');
  try {
    reopenJob(
      store,
      job.id,
      { token },
      { reason: why, mergeHead, baseSha: integration.baseSha, kind },
    );
  } catch (err) {
    if (!(err instanceof WorkflowError)) throw err;
    return refused(err.message);
  }
  const material = integration.material ?? [];
  if (material.length > 0) {
    transitionJob(store, job.id, 'rework', {
      token,
      reason: `merge ${short(mergeHead)} edited ${material.join(', ')} beyond either parent`,
      integration: true,
    });
  }
  const next =
    job.ticketId === null
      ? `/factory ${job.id}`
      : `orch do ${ticketKey(job.ticketId)} or /factory ${job.id}`;
  return result(job, pr, {
    outcome: 'base-moved',
    reason:
      `${why}: merged ${integration.baseRef} into ${job.branch ?? 'the branch'} ` +
      `(merge commit ${short(mergeHead)}) and reopened ${job.id} in ` +
      `${material.length > 0 ? 'build, since the merge edited files' : 'pr'}; ${next} ` +
      'verifies, pushes, and checks it, then merges at the new head.',
  });
}

/** The steps that write, as the holder of `token`. */
function act(
  store: Store,
  job: Job,
  seen: Seen,
  input: MergeInput,
  token: string,
  fault: Fault,
): MergeResult {
  const { pr, step } = seen;
  const auth = { token };
  const url = job.prUrl ?? '';
  if (pr === null) throw new Error('unreachable: a step that writes has a PR');
  const record = (now: GhPr, m: ConfirmedMerge, outcome: 'merged' | 'already_merged') =>
    recordConfirmed(store, job, now, m, outcome, auth);

  if (step.step === 'record') {
    if (pr.mergeCommit === null) return noCommit(job, pr);
    return record(pr, confirmed(store, job, pr, pr.mergeCommit, step), 'already_merged');
  }

  if (step.step === 'reland') return reland(store, job, pr, step.reason, input, token, fault);
  if (step.step === 'base-moved')
    return baseMoved(store, job, pr, step.reason, step.kind, input, token, fault);

  if (step.step !== 'merge') throw new Error(`unreachable: ${step.step} writes nothing`);
  const cwd = ghCwd(job);
  const failed = mergePr(url, step.head, cwd);
  // gh's exit status is a hint: a timeout or a dropped connection can follow a merge GitHub made.
  let after: GhPr;
  try {
    after = viewPr(url, cwd);
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    return result(job, pr, {
      outcome: 'error',
      reason:
        `gh pr merge was run (${failed ?? 'it reported success'}), but GitHub could not be read ` +
        `afterwards: ${err.message}. Run the command again; it records what GitHub confirms.`,
    });
  }
  if (after.state === 'MERGED') {
    if (after.mergeCommit === null) return noCommit(job, after);
    fault?.('github-merged');
    const verified = after.headSha === step.head;
    const reason = verified
      ? null
      : `the PR was merged at ${short(after.headSha)}, not the verified ${short(step.head)}`;
    return record(
      after,
      confirmed(store, job, after, after.mergeCommit, { verified, reason }),
      'merged',
    );
  }
  if (failed !== null) {
    recordPrState(store, job.id, auth, { event: 'pr.merged', head: step.head, error: failed });
    return result(job, after, {
      outcome: 'blocked',
      code: 'github-refused',
      reason: `gh pr merge failed: ${failed}`,
    });
  }
  return result(job, after, {
    outcome: 'error',
    reason: `gh pr merge reported success, but GitHub still reports ${url} ${after.state}; run the command again`,
  });
}

/**
 * Merge the job's PR if every gate holds, or finish recording a merge GitHub already made. The
 * PR is read and judged without the lease first, so a refusal, a wait, or a completed record
 * writes nothing at all; a step that writes claims the job for a short episode and reads GitHub
 * again inside it. A tool failure is the `error` outcome, never a guess; another session's live
 * lease is an ownership error.
 */
export function mergeJob(
  store: Store,
  id: string,
  input: MergeInput,
  fault?: (at: MergeFault) => void,
): MergeResult {
  const before = getJob(store.db, id);
  try {
    return (
      idle(store, before, look(store, before, input), input) ??
      withLease(
        store,
        before,
        input.session,
        input.force,
        (token) => {
          const job = getJob(store.db, id);
          const seen = look(store, job, input);
          return idle(store, job, seen, input) ?? act(store, job, seen, input, token, fault);
        },
        input.mode ?? 'session',
        MERGE_LEASE_MINUTES,
      )
    );
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    return result(before, null, { outcome: 'error', reason: err.message });
  }
}

// ---------------------------------------------------------------------------------------------
// Refresh: re-read the PR and record what GitHub says. It never merges and never marks a PR ready,
// so it needs no merge opt-in (decision 2026-12-04-refresh-pr-records-a-merge).

export interface RefreshResult {
  /**
   * `observed`: only `prState` was recorded (`pr.observed`). `recorded`: GitHub reports the PR
   * merged; the merge was recorded the way `mergeJob` records one, and the ticket was settled.
   * `pending`: GitHub says MERGED but names no merge commit yet; nothing was written.
   */
  outcome: 'observed' | 'recorded' | 'pending';
  message: string;
  pr: GhPr;
  prState: PrState | undefined;
}

/**
 * Re-read the job's PR and record GitHub's answer as the holder of `auth`: `refreshDecision`
 * decides between an observation and the record of a merge a person made on GitHub. `seen` is
 * the PR when the caller has just read it.
 */
export function refreshAs(store: Store, id: string, auth: Held, seen?: GhPr): RefreshResult {
  const job = getJob(store.db, id);
  const url = job.prUrl;
  if (!url) throw new ValidationError(`Job ${id} has no PR recorded.`);
  const pr = seen ?? viewPr(url, ghCwd(job));
  const step = refreshDecision(job, pr, completionFor(store, job));
  if (step.step === 'observe') {
    const { state } = observePr(store, id, pr, auth);
    // An unfinished job's ticket is never closed under it (decision 6): name the two clicks.
    const next =
      state === 'merged' && job.stage === 'needs-human'
        ? ' The job awaits a decision: Accept delivery completes it, then Refresh PR closes the ticket.'
        : '';
    const message = `GitHub reports ${url} as ${state ?? pr.state}.${next}`;
    return { outcome: 'observed', message, pr, prState: state };
  }
  if (pr.mergeCommit === null) {
    return {
      outcome: 'pending',
      message: `GitHub reports ${url} MERGED but no merge commit yet; nothing was recorded, refresh again.`,
      pr,
      prState: 'merged',
    };
  }
  const m = confirmed(store, job, pr, pr.mergeCommit, step);
  const merge = recordConfirmed(store, job, pr, m, 'already_merged', auth, 'refresh-pr');
  const ticket = merge.ticket;
  const close =
    ticket !== null && ticket.remaining.length > 0
      ? ` Close it with orch ticket done ${ticketKey(ticket.id)}.`
      : '';
  return {
    outcome: 'recorded',
    message: `Found merged on GitHub: ${merge.reason}${close}`,
    pr,
    prState: 'merged',
  };
}

/**
 * Refresh PR, behind the dashboard's control and `orch gh pr status --record`: `refreshAs` under a
 * short lease of its own, where `cannotRefreshPr` allows it.
 */
export function refreshPr(
  store: Store,
  id: string,
  input: Pick<MergeInput, 'session' | 'force' | 'mode'>,
): RefreshResult {
  const before = getJob(store.db, id);
  const refused = cannotRefreshPr(before, mergeRecordedFor(store.db, [id]).has(id));
  if (refused) throw new ValidationError(`Cannot refresh the PR: ${refused}.`);
  return withLease(
    store,
    before,
    input.session,
    input.force,
    (token) => refreshAs(store, id, { token }),
    input.mode ?? 'session',
    MERGE_LEASE_MINUTES,
  );
}
