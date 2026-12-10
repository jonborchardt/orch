/**
 * Job worktree operations: Git actions plus the matching database record, with ownership
 * checked before anything touches disk. Nothing here deletes uncommitted work: the one directory
 * deleted without Git is a job's own worktree directory that Git already left without its `.git`.
 */
import { existsSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { MergeConflictError, ValidationError } from '../core/errors.ts';
import { canonicalPath, jobWorktreeDir } from '../core/paths.ts';
import { ticketKey } from '../core/tickets.ts';
import { approvalEvidence, TERMINAL_STATUSES } from '../core/workflow.ts';
import { baseRef, fetchBase, refExists, remoteExists } from '../git/repo.ts';
import { git, tryGit } from '../git/run.ts';
import {
  addWorktree,
  containsRef,
  inspectWorktree,
  mergeConflicts,
  mergeEdits,
  mergeInto,
  pruneWorktrees,
  removeWorktree,
  type MergeResult,
  type WorktreeInfo,
} from '../git/worktree.ts';
import { listArtifacts } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import { latestEventsByJob } from '../storage/events.ts';
import {
  type Auth,
  authorize,
  clearWorktree,
  getJob,
  listJobs,
  mergeRecordedFor,
  predecessorsOf,
  setWorktree,
  transitionJob,
} from '../storage/jobs.ts';
import type { Integration, Job } from '../storage/schema.ts';
import { getTicket, ticketJobs } from '../storage/tickets.ts';
import { finishIntegration, listIntegrations, startIntegration } from '../storage/verification.ts';
import { jobCheckout } from './repo.ts';
import { requireClean, worktreeOf } from './tree.ts';
import { latestValidRun } from './verify.ts';

export interface WorktreeResult {
  job: Job;
  worktree: WorktreeInfo;
  /** True when this call created the worktree (false when it already existed). */
  created?: boolean;
  /** Where the worktree's branch started, when this call created the worktree. */
  from?: { ref: string; sha: string };
}

/** Branch name for a job: factory/<id>-<title slug>. */
export function jobBranch(job: Pick<Job, 'id' | 'title'>): string {
  const slug = job.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug ? `factory/${job.id}-${slug}` : `factory/${job.id}`;
}

/**
 * Re-point a job at its checkout's current remote identity. Every mutation does this on its own
 * through `jobCheckout` when the job's worktree proves the checkout is still its repository; this
 * command is the operator's explicit confirmation when there is no worktree to prove it. It never
 * adopts another repository, and never overrides a worktree that contradicts the checkout.
 */
export function repointRepo(store: Store, id: string, auth: Auth, path?: string): Job {
  return jobCheckout(store, authorize(store, id, auth), auth, path, true).job;
}

/** Read-only view of the job's worktree (or of where it would be created). */
export function showWorktree(store: Store, id: string): WorktreeResult {
  const job = getJob(store.db, id);
  const path = job.worktreePath ?? jobWorktreeDir(job.id, job.repo, store.paths);
  const root = existsSync(job.repoPath) ? job.repoPath : undefined;
  const worktree = root
    ? inspectWorktree(root, path, job.baseBranch)
    : {
        ...inspectWorktree(path, path, job.baseBranch),
        isWorktree: false,
        problem: `repository checkout ${job.repoPath} does not exist`,
      };
  return { job, worktree };
}

/** Create the job's isolated worktree and branch, or return the existing one. */
export function createWorktree(
  store: Store,
  id: string,
  auth: Auth,
  opts: { repo?: string | undefined } = {},
): WorktreeResult {
  const checked = jobCheckout(store, authorize(store, id, auth), auth, opts.repo);
  let { job } = checked;
  const { root } = checked;
  auth = checked.auth;
  const path = job.worktreePath ?? jobWorktreeDir(job.id, job.repo, store.paths);
  const branch = job.branch ?? jobBranch(job);
  const existing = inspectWorktree(root, path, job.baseBranch);
  if (existing.exists) {
    if (!existing.isWorktree) {
      throw new ValidationError(
        `${path} exists but is not a worktree of ${job.repo}. Move it aside or adopt a different path.`,
      );
    }
    if (existing.branch !== branch) {
      throw new ValidationError(
        `${path} is on branch ${existing.branch ?? '(detached)'}, expected ${branch}.`,
      );
    }
    if (job.worktreePath !== path || job.branch !== branch || root !== job.repoPath) {
      job = setWorktree(store, id, { ...auth, path, branch, how: 'adopted', repoPath: root });
    }
    return { job, worktree: existing, created: false };
  }
  // A branch kept from an earlier attempt is checked out as it is; a new one needs its start.
  const start = refExists(root, `refs/heads/${branch}`) ? undefined : startPoint(store, job, root);
  const from = { ...addWorktree(root, path, branch, job.baseBranch, start?.at), ...start?.named };
  try {
    job = setWorktree(store, id, {
      ...auth,
      path,
      branch,
      how: 'created',
      from,
      repoPath: root === job.repoPath ? undefined : root,
    });
  } catch (err) {
    // A brand-new worktree has no work in it; undo so a retry starts clean.
    try {
      removeWorktree(root, path, true);
    } catch {
      /* leave it for inspection */
    }
    throw err;
  }
  return { job, worktree: inspectWorktree(root, path, job.baseBranch), created: true, from };
}

/**
 * Where a job's new branch starts when not at the base; one rule for both cases.
 * A re-land job starts at its single predecessor's branch head (local, else origin), so the
 * reviewed commits are its ancestors and merging the base meets the real conflict. Otherwise a
 * job on a seeded ticket (`orch ticket adopt`) starts at the recorded seed commit, fetched from
 * origin: a seed that cannot be found is a ValidationError, never a start from the base
 * (decision 2026-12-08-adopt-seeds-a-ticket). Once any job of the ticket has a recorded merge,
 * the seed's work is in the base and a later job starts from the base, decided from that record,
 * never from whether the seed branch exists (decision 2026-12-08-merged-seed-starts-from-base).
 * Undefined (the base) for any other job.
 */
function startPoint(
  store: Store,
  job: Job,
  root: string,
): { at: string; named?: { ref: string } } | undefined {
  const preds = predecessorsOf(store.db, job.id);
  const branch = preds.length === 1 ? preds[0]?.branch : null;
  if (branch) {
    if (refExists(root, `refs/heads/${branch}`)) return { at: branch };
    if (refExists(root, `refs/remotes/origin/${branch}`)) return { at: `origin/${branch}` };
  }
  const ticket = job.ticketId === null ? null : getTicket(store.db, job.ticketId);
  if (!ticket?.seedBranch || !ticket.seedSha) return undefined;
  const ids = ticketJobs(store.db, ticket.id).map((j) => j.id);
  if (mergeRecordedFor(store.db, ids).size > 0) return undefined;
  const seed = ticket.seedBranch;
  const ref = `origin/${seed}`;
  const fetchError = fetchBase(root, seed);
  if (fetchError !== null || !refExists(root, `refs/remotes/${ref}`)) {
    throw new ValidationError(
      `Ticket ${ticketKey(ticket.id)} starts from the seed branch ${seed}, which was not found on ` +
        `origin${fetchError === null ? '' : ` (${fetchError})`}. The job never starts from ` +
        `${job.baseBranch} instead; restore the branch (git push origin <commit>:refs/heads/${seed}).`,
    );
  }
  if (!containsRef(root, ticket.seedSha, ref)) {
    throw new ValidationError(
      `Ticket ${ticketKey(ticket.id)} starts from commit ${ticket.seedSha} of the seed branch ${seed}, ` +
        `but ${ref} does not contain that commit. The job never starts from ${job.baseBranch} instead.`,
    );
  }
  return { at: ticket.seedSha, named: { ref } };
}

/** Record an existing worktree directory (same repository, on a branch) as the job's. */
export function adoptWorktree(
  store: Store,
  id: string,
  auth: Auth,
  dir: string,
  opts: { repo?: string | undefined } = {},
): WorktreeResult {
  const checked = jobCheckout(store, authorize(store, id, auth), auth, opts.repo);
  const { job, root } = checked;
  auth = checked.auth;
  const path = resolve(dir);
  const info = inspectWorktree(root, path, job.baseBranch);
  if (!info.exists) throw new ValidationError(`${path} does not exist.`);
  if (!info.isWorktree) {
    throw new ValidationError(
      `${path} is not a worktree of ${job.repo}. Pass a worktree of that repository, or resume ` +
        "without --adopt so orch creates the job's worktree.",
    );
  }
  // Compare canonically: an alias spelling (8.3 short name, case, junction) must not slip past.
  const primary = canonicalPath(root);
  const target = canonicalPath(path);
  if (target === primary || target.startsWith(primary + sep)) {
    throw new ValidationError(
      'The primary checkout (or a directory inside it) cannot be a job worktree.',
    );
  }
  if (!info.branch) throw new ValidationError(`${path} is detached; check out a branch first.`);
  if (info.branch === job.baseBranch) {
    throw new ValidationError(
      `${path} is on the base branch ${job.baseBranch}; jobs never work on it.`,
    );
  }
  // The storage index compares spellings; an alias of another job's worktree must not slip past.
  const holder = listJobs(store.db).find(
    (j) => j.id !== id && j.worktreePath !== null && canonicalPath(j.worktreePath) === target,
  );
  if (holder) {
    throw new ValidationError(
      `Worktree ${path} is already assigned to job ${holder.id}. Resume that job there, or run job ` +
        `${id} from another worktree.`,
    );
  }
  const updated = setWorktree(store, id, {
    ...auth,
    path,
    branch: info.branch,
    how: 'adopted',
    repoPath: root === job.repoPath ? undefined : root,
  });
  return { job: updated, worktree: info };
}

/**
 * Remove the job's worktree directory. Refused while it has uncommitted changes; the branch and
 * its commits are always kept. A worktree already gone from disk is simply forgotten.
 * A `git worktree remove` that failed partway (Windows "Filename too long") leaves the directory
 * without its `.git` and unregistered: when that directory is orch's own `jobWorktreeDir`, this
 * call or a later one deletes the rest; anywhere else, or with a `.git` still there, nothing is
 * deleted (decision 2026-12-09-finish-a-half-removed-job-worktree).
 */
export function dropWorktree(
  store: Store,
  id: string,
  auth: Auth,
  opts: { repo?: string | undefined } = {},
): WorktreeResult {
  const checked = jobCheckout(store, authorize(store, id, auth), auth, opts.repo);
  const { job, root } = checked;
  auth = checked.auth;
  const path = job.worktreePath;
  if (!path) throw new ValidationError(`Job ${id} has no worktree.`);
  const info = inspectWorktree(root, path, job.baseBranch);
  if (!info.exists) {
    pruneWorktrees(root);
    return { job: clearWorktree(store, id, auth, 'missing'), worktree: info };
  }
  const leftover = (): boolean =>
    canonicalPath(path) === canonicalPath(jobWorktreeDir(job.id, job.repo, store.paths)) &&
    existsSync(path) &&
    !existsSync(join(path, '.git'));
  const finish = (): WorktreeResult => {
    rmSync(path, { recursive: true, force: true });
    pruneWorktrees(root);
    return { job: clearWorktree(store, id, auth, 'removed'), worktree: { ...info, exists: false } };
  };
  if (!info.isWorktree) {
    if (leftover()) return finish();
    throw new ValidationError(`${path} is not a worktree of ${job.repo}; not removing.`);
  }
  requireClean(info, 'commit or stash them first; orch never deletes uncommitted work.');
  try {
    removeWorktree(root, path);
  } catch (err) {
    if (!leftover()) throw err;
    return finish();
  }
  return { job: clearWorktree(store, id, auth, 'removed'), worktree: { ...info, exists: false } };
}

export interface IntegrateResult extends WorktreeResult {
  merge: MergeResult;
  fetched: boolean;
  integration: Integration;
  /** What must happen next: nothing, verification, or (approve, pr, and ci stages) the builder. */
  next: 'verify' | 'rework' | 'none';
}

/**
 * Stages where a conflicting or materially edited base merge sends the job back to build. In ci
 * any merge does, since only the pr stage pushes; none of these spends a CI repair.
 */
export function reworksOnIntegration(stage: string): boolean {
  return stage === 'approve' || stage === 'pr' || stage === 'ci';
}

/**
 * What Fix merge conflicts does for this job, or null when it does not apply: integrate the base
 * (approve, pr, ci, not finished), or re-land a completed job whose PR is still open and that no
 * job superseded yet. Terminal jobs never transition, so they get a replacement job instead.
 */
export function fixConflictsRoute(
  job: Pick<Job, 'status' | 'stage' | 'prState' | 'supersededBy'>,
): 'integrate' | 're-land' | null {
  if (!TERMINAL_STATUSES.includes(job.status)) {
    return reworksOnIntegration(job.stage) ? 'integrate' : null;
  }
  const open = job.prState === 'draft' || job.prState === 'ready';
  return job.status === 'completed' && open && job.supersededBy === null ? 're-land' : null;
}

export interface BaseConflicts {
  /** Files `git merge-tree` reports against the local base ref (no fetch); [] when none. */
  files: string[];
  /** The newest recorded GitHub observation of the PR said `mergeable: CONFLICTING`. */
  github: boolean;
}

/** The newest `pr.observed` / `ci.observed` said CONFLICTING; a payload without the field is unknown. */
function githubConflicting(store: Store, id: string): boolean {
  const seen = latestEventsByJob(store.db, [id], ['pr.observed', 'ci.observed']).get(id);
  const newest = [...(seen?.values() ?? [])].sort((a, b) => b.id - a.id)[0];
  return newest?.payload['mergeable'] === 'CONFLICTING';
}

/**
 * Whether the job has merge conflicts with its base, for Fix merge conflicts: null when the action
 * does not apply (see `fixConflictsRoute`) or neither the read-only probe (worktree behind its
 * local base ref) nor GitHub's recorded answer reports any. A probe error counts as no files.
 * `tree` is the already-inspected worktree, if any.
 */
export function baseConflicts(
  store: Store,
  job: Job,
  tree?: WorktreeInfo | null,
): BaseConflicts | null {
  if (fixConflictsRoute(job) === null) return null;
  let files: string[] = [];
  try {
    const t = tree === undefined ? worktreeOf(job) : tree;
    if (t?.head && t.baseRef && t.behind) files = mergeConflicts(t.path, t.baseRef);
  } catch {
    files = [];
  }
  const github = githubConflicting(store, job.id);
  return files.length > 0 || github ? { files, github } : null;
}

/** The empty lists of an integration that merged nothing. */
const NONE = { conflicts: [] as string[], changedFiles: [] as string[], material: [] as string[] };

function mergeOutcome(wt: string, fromHead: string, resultHead: string) {
  const changed = tryGit(wt, 'diff', '--name-only', fromHead, resultHead) ?? '';
  return {
    ...NONE,
    resultHead,
    changedFiles: changed ? changed.split(/\r?\n/) : [],
    material: mergeEdits(wt, resultHead),
  };
}

/**
 * An integration row left `started` means a previous attempt died. Work out from Git what
 * actually happened: a half-done merge is aborted (nothing committed is lost), a merge that
 * completed but was never recorded is recorded now, anything else is marked interrupted.
 */
function reconcile(store: Store, id: string, auth: Auth, wt: string, open: Integration): void {
  const inMerge = tryGit(wt, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD') !== undefined;
  if (inMerge) {
    tryGit(wt, 'merge', '--abort');
    finishIntegration(store, id, auth, open.id, {
      status: 'interrupted',
      resultHead: null,
      ...NONE,
    });
    return;
  }
  const head = git(wt, 'rev-parse', 'HEAD');
  const parents = tryGit(wt, 'rev-list', '--parents', '-n', '1', head)?.split(/\s+/) ?? [];
  if (head !== open.fromHead && parents.includes(open.fromHead) && parents.includes(open.baseSha)) {
    finishIntegration(store, id, auth, open.id, {
      status: 'merged',
      ...mergeOutcome(wt, open.fromHead, head),
    });
    return;
  }
  finishIntegration(store, id, auth, open.id, {
    status: 'interrupted',
    resultHead: head === open.fromHead ? null : head,
    ...NONE,
  });
}

/**
 * Bring base-branch changes into the job branch with a merge commit, recording the inputs before
 * Git runs and the outcome after. Fetches origin first when there is one. Refused on a dirty
 * worktree. Conflicts abort the merge; in the approve, pr, and ci stages the job then goes back to
 * build without spending a CI repair (the builder resolves, and the result is verified, reviewed,
 * and approved again), elsewhere the conflict is raised as an error. A completed merge still needs
 * fresh verification; in ci it reworks too, since only the pr stage pushes.
 */
export function integrateBase(store: Store, id: string, auth: Auth): IntegrateResult {
  const checked = jobCheckout(store, authorize(store, id, auth), auth);
  const { job, root } = checked;
  auth = checked.auth;
  if (!job.worktreePath) throw new ValidationError(`Job ${id} has no worktree.`);
  const wt = job.worktreePath;
  const open = listIntegrations(store.db, id).find((i) => i.status === 'started');
  if (open) reconcile(store, id, auth, wt, open);
  const tree = worktreeOf(job);
  if (!tree) throw new ValidationError(`${wt} is not a valid worktree.`);
  requireClean(tree, 'commit them before integrating.');
  const fetched = remoteExists(root);
  if (fetched) git(wt, 'fetch', 'origin', job.baseBranch);
  const ref = baseRef(root, job.baseBranch);
  if (!ref) throw new ValidationError(`Base branch ${job.baseBranch} not found.`);
  const fromHead = tree.head;
  const baseSha = git(wt, 'rev-parse', `${ref}^{commit}`);
  const mergeBase = tryGit(wt, 'merge-base', ref, 'HEAD') ?? null;
  // The approved head (build.md's for a fast job); evidence only, requireApproved recomputes it.
  const approval = approvalEvidence(job.mode, listArtifacts(store.db, id));
  const valid = latestValidRun(store, job, tree);
  let integration = startIntegration(store, id, {
    ...auth,
    fromHead,
    baseRef: ref,
    baseSha,
    mergeBase,
    decisionHead: approval?.head ?? null,
    verificationRunId: valid?.run.id ?? null,
  });
  if (mergeBase === baseSha) {
    integration = finishIntegration(store, id, auth, integration.id, {
      status: 'up-to-date',
      resultHead: fromHead,
      ...NONE,
    });
    return {
      job: getJob(store.db, id),
      worktree: tree,
      merge: { merged: false, upToDate: true, head: fromHead },
      fetched,
      integration,
      next: valid ? 'none' : 'verify',
    };
  }
  let merge: MergeResult;
  try {
    merge = mergeInto(wt, ref);
  } catch (err) {
    const files = err instanceof MergeConflictError ? err.files : [];
    integration = finishIntegration(store, id, auth, integration.id, {
      status: 'conflict',
      resultHead: null,
      ...NONE,
      conflicts: files,
    });
    if (!reworksOnIntegration(job.stage)) throw err;
    const reworked = transitionJob(store, id, 'rework', {
      token: auth.token,
      reason: `base integration of ${ref} conflicts in ${files.join(', ') || 'unknown files'}`,
      integration: true,
    });
    return {
      job: reworked,
      worktree: tree,
      merge: { merged: false, upToDate: false, head: fromHead },
      fetched,
      integration,
      next: 'rework',
    };
  }
  const outcome = mergeOutcome(wt, fromHead, merge.head);
  integration = finishIntegration(store, id, auth, integration.id, {
    status: 'merged',
    ...outcome,
  });
  let next: IntegrateResult['next'] = 'verify';
  let updated = getJob(store.db, id);
  // In ci even a clean merge reworks: the new head must pass verification, approval, and pr
  // again before it can be pushed to the same PR.
  const reason =
    outcome.material.length > 0
      ? `merge ${merge.head.slice(0, 7)} edited ${outcome.material.join(', ')} beyond either parent`
      : job.stage === 'ci'
        ? `merge ${merge.head.slice(0, 7)} of ${ref} is a new head; it needs verification, approval, and the pr stage before it is pushed`
        : null;
  if (reason !== null && reworksOnIntegration(job.stage)) {
    updated = transitionJob(store, id, 'rework', { token: auth.token, reason, integration: true });
    next = 'rework';
  }
  return {
    job: updated,
    worktree: inspectWorktree(root, wt, job.baseBranch),
    merge,
    fetched,
    integration,
    next,
  };
}
