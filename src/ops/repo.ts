/**
 * Which local repository a job belongs to.
 *
 * A job records two things about its repository. `repoPath` is the checkout it was started from;
 * that checkout's canonical Git common directory (shared by the checkout and every linked
 * worktree) is the job's stable local identity, and it does not change when `origin` is added,
 * removed, or re-pointed. `repo` is the remote identity (normalized `origin` URL, else the
 * directory name): what the dashboard groups by, what PR delivery checks against GitHub, and how
 * another clone of the same remote is recognised. The remote identity follows the remote; the
 * local identity never moves.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import { NotFoundError, ValidationError } from '../core/errors.ts';
import { displayPath, canonicalPath, findProjectRoot } from '../core/paths.ts';
import type { Stage, Status } from '../core/workflow.ts';
import {
  checkoutIdentity,
  commonGitDir,
  commonGitDirWithin,
  describeRepo,
  normalizeRemote,
  originDefaultBranch,
  primaryCheckout,
  remoteHead,
  type RepoInfo,
} from '../git/repo.ts';
import { tryGit } from '../git/run.ts';
import type { Store } from '../storage/client.ts';
import { type Auth, listJobs, setRepo } from '../storage/jobs.ts';
import type { Job, RepoAlias } from '../storage/schema.ts';
import { allTickets, backfillRepoAliases } from '../storage/tickets.ts';
import { loadConfig } from './factory.ts';

/** Canonical common Git directory of `path`, or undefined when it is not inside a repository. */
export function localRepoKey(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return commonGitDir(path);
  } catch {
    return undefined;
  }
}

/** True when `path` is inside the job's own repository: its checkout or any linked worktree. */
export function sameLocalRepo(job: Pick<Job, 'repoPath'>, path: string): boolean {
  const key = localRepoKey(path);
  return key !== undefined && key === localRepoKey(job.repoPath);
}

export interface JobRepository {
  /** The primary checkout's view: root, identity, current branch. */
  repo: RepoInfo;
  /**
   * `base` when given, else the base a new job gets (`newJobBase`). Read lazily: origin is asked
   * only when a caller reads it without having given a base, never for the identity alone.
   */
  readonly base: string;
}

/**
 * The repository a new job created from `path` belongs to. A linked worktree (a session's own)
 * resolves to its primary checkout, so the job records that checkout, and the worktree stays
 * free to be adopted. A primary checkout resolves to itself.
 */
export function jobRepository(path: string, base?: string, commonDir?: string): JobRepository {
  const here = describeRepo(path);
  const repo = linkedWorktree(here.root, commonDir)
    ? describeRepo(primaryCheckout(here.root))
    : here;
  let resolved = base;
  return {
    repo,
    get base() {
      return (resolved ??= defaultBase(repo).branch);
    },
  };
}

/** The base a job created without an explicit one gets, and where it came from. */
export interface NewJobBase {
  branch: string;
  /** `origin`: origin's default branch. `checkout`: the checked-out branch; origin names none. */
  source: 'origin' | 'checkout';
  /** The primary checkout's current branch (`HEAD` when detached). */
  checkedOut: string;
}

/**
 * The one rule for the base of a job created without an explicit base (decision
 * 2026-12-26-new-job-base-is-origin-default-branch): the branch origin's `HEAD` names, asked
 * from origin, else the local `refs/remotes/origin/HEAD`, else the primary checkout's current
 * branch. Origin is not asked when it was never fetched (`originFetched`).
 */
function defaultBase(repo: RepoInfo): NewJobBase {
  const branch = originFetched(repo.root) ? originDefaultBranch(repo.root) : undefined;
  return {
    branch: branch ?? repo.currentBranch,
    source: branch === undefined ? 'checkout' : 'origin',
    checkedOut: repo.currentBranch,
  };
}

/**
 * `defaultBase` for the repository containing `path`; null for no path, a path that is not in
 * one, or when Git fails.
 */
export function newJobBase(path: string | null): NewJobBase | null {
  try {
    return path !== null && existsSync(path) && findProjectRoot(path) !== undefined
      ? defaultBase(jobRepository(path).repo)
      : null;
  } catch {
    return null;
  }
}

/** `NewJobBase` in one phrase, for the controller's log and `orch status`. */
export function describeBase(b: NewJobBase): string {
  if (b.source === 'checkout') {
    return `${b.branch}, the checked-out branch (no origin default branch to use)`;
  }
  const elsewhere = b.checkedOut === b.branch ? '' : ` (${b.checkedOut} is checked out)`;
  return `${b.branch}, origin's default branch${elsewhere}`;
}

/** Whether origin was ever fetched (any `refs/remotes/origin/*`); false also without `origin`. */
function originFetched(cwd: string): boolean {
  return Boolean(
    tryGit(cwd, 'for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes/origin'),
  );
}

/**
 * Refuse a base branch origin definitely does not have, before a job is created or sent back to
 * pr (ticket 0603), with the push that fixes it. Skipped when origin was never fetched (no
 * `refs/remotes/origin/*`, which also covers no `origin` at all) or did not answer: the pr gate
 * (`ensureDraftPr`) stays the backstop. `tail` is appended after the push command (for
 * example `Nothing was created.`).
 */
export function requireBaseOnOrigin(cwd: string, base: string, tail: string): void {
  if (!originFetched(cwd)) return;
  if (remoteHead(cwd, base) !== null) return;
  throw new ValidationError(
    `Base branch ${base} does not exist on origin; push it first with git push -u origin ${base}. ${tail}`,
  );
}

/**
 * The repository a ticket filed from `path`, or a pause named by it, belongs to: the identity and
 * root of its primary checkout (also from a linked worktree; a repository without `origin` is
 * its directory name). Undefined when `path` does not exist or is not inside a Git repository.
 */
export function repositoryAt(path: string): { repo: string; repoPath: string } | undefined {
  if (!existsSync(path) || findProjectRoot(path) === undefined) return undefined;
  const { repo } = jobRepository(path);
  return { repo: repo.identity, repoPath: repo.root };
}

/** Whether `root` is a linked worktree; one Git run instead of three when its common dir is known. */
function linkedWorktree(root: string, commonDir: string | undefined): boolean {
  if (commonDir === undefined) return checkoutIdentity(root)?.kind === 'worktree';
  const gitDir = tryGit(root, 'rev-parse', '--absolute-git-dir');
  return gitDir !== undefined && canonicalPath(gitDir) !== commonDir;
}

export interface Checkout {
  job: Job;
  /** The checkout to run Git in (the job's recorded one unless another clone was named). */
  root: string;
  /** `auth` to continue with: the revision moves on when the identity was refreshed. */
  auth: Auth;
}

/**
 * The checkout a job operates on: its recorded one, or `override` (`--repo`). The job's own
 * repository is recognised by its common directory, so a remote that was added or changed since
 * the job was created is reconciled (job.repo refreshed, `repo.repointed` recorded) instead of
 * refused, once `requireContinuity` has ruled out a replaced directory; the recorded checkout
 * stays the root even when a linked worktree was named. A different local repository is accepted
 * only as another clone of the same remote identity. `explicit` is the operator's `orch job repo`
 * confirmation. The caller has already authorized `auth`.
 */
export function jobCheckout(
  store: Store,
  job: Job,
  auth: Auth,
  override?: string,
  explicit = false,
): Checkout {
  const candidate = override ?? job.repoPath;
  if (!existsSync(candidate)) {
    throw new ValidationError(
      `Repository checkout ${candidate} does not exist. Pass --repo <path> to another clone of ${job.repo}.`,
    );
  }
  const info = describeRepo(candidate);
  if (override === undefined || sameLocalRepo(job, candidate)) {
    const root = override === undefined ? info.root : job.repoPath;
    if (info.identity === job.repo) return { job, root, auth };
    requireContinuity(job, info, explicit);
    const updated = setRepo(store, job.id, auth, { repo: info.identity, repoPath: job.repoPath });
    const next =
      auth.expectRevision === undefined ? auth : { ...auth, expectRevision: updated.revision };
    return { job: updated, root, auth: next };
  }
  if (info.remote !== undefined && info.remote === job.repo) return { job, root: info.root, auth };
  throw new ValidationError(mismatch(job, info));
}

/**
 * Nothing stored distinguishes a remote change from an unrelated repository placed at the recorded
 * path, so a new identity there is adopted only on evidence. The job's worktree on disk is the
 * evidence: it was created from the job's repository and still names its common directory, so the
 * checkout must share it. Without a worktree, only an operator can vouch (`orch job repo`).
 */
function requireContinuity(job: Job, info: RepoInfo, explicit: boolean): void {
  const found = `Repository at ${displayPath(info.root)} is ${info.identity}; job ${job.id} belongs to ${job.repo}`;
  if (job.worktreePath !== null && existsSync(job.worktreePath)) {
    const key = localRepoKey(job.worktreePath);
    if (key !== undefined && key === localRepoKey(info.root)) return;
    throw new ValidationError(
      `${found}, and its worktree ${displayPath(job.worktreePath)} ${
        key === undefined ? 'no longer resolves to any repository' : 'belongs to another repository'
      }. The recorded checkout ${displayPath(job.repoPath)} was replaced, not re-pointed; restore it.`,
    );
  }
  if (explicit) return;
  throw new ValidationError(
    `${found}, and has no worktree to prove the checkout is the same repository under a new ` +
      `remote. If it is, confirm with: orch job repo ${job.id} --token <t>.`,
  );
}

function mismatch(job: Job, info: RepoInfo): string {
  const recorded = existsSync(job.repoPath) ? 'a different repository' : 'missing';
  const why =
    info.remote === undefined || !job.repo.includes('/')
      ? `${job.repo} is a directory name (no remote when the job was created), so only that checkout or one of its worktrees can prove it is the same repository`
      : `another clone is accepted only when its origin is ${job.repo}`;
  return (
    `Repository at ${displayPath(info.root)} is ${info.identity}; job ${job.id} belongs to ${job.repo}, ` +
    `recorded at ${displayPath(job.repoPath)} (${recorded}). A job follows its own checkout and linked ` +
    `worktrees through remote changes; ${why}. Restore the recorded checkout, or pass --repo ` +
    `<path> inside it.`
  );
}

/**
 * The scope of one factory controller (decision 2026-11-25-one-controller-per-repository): which
 * repository it works on, and so which controller slot it takes. This file is the only place
 * that decides it, and the only place that compares two scopes.
 */
export interface RunnerScope {
  /** Names the slot's directory: a short hash of `name`. */
  key: string;
  /** The remote identity when the repository has one, else its canonical Git common directory. */
  name: string;
  /** The canonical Git common directory; null when only a remote identity is known. */
  commonDir: string | null;
}

const scopeOf = (name: string, commonDir: string | null): RunnerScope => ({
  key: createHash('sha256').update(name).digest('hex').slice(0, 16),
  name,
  commonDir,
});

/**
 * The controller scope of the repository containing `path`. Two clones of one remote, and a
 * checkout and its linked worktrees, share a key. A clone without `origin` next to a separate
 * clone with one are two scopes (different keys, different common directories): the queue filter
 * (`inRepositoryAt`) gives them different tickets, so their controllers never meet. One checkout
 * whose remote changed is still one scope, by its common directory (`scopesOverlap`).
 */
export function runnerScope(path: string): RunnerScope {
  const commonDir = localRepoKey(path);
  if (commonDir === undefined) {
    throw new ValidationError(`${displayPath(path)} is not inside a Git repository.`);
  }
  return scopeOf(describeRepo(path).remote ?? commonDir, commonDir);
}

/**
 * The controller scope of a ticket's repository (`orch do`): its recorded checkout when that
 * still is a repository, else its remote identity, which gives the key a clone with that origin
 * would. A ticket recorded under a directory name has nothing else to be found by.
 */
export function ticketRunnerScope(ticket: {
  key: string;
  repo: string;
  repoPath: string;
}): RunnerScope {
  if (localRepoKey(ticket.repoPath) !== undefined) return runnerScope(ticket.repoPath);
  if (ticket.repo.includes('/')) return scopeOf(ticket.repo, null);
  throw new ValidationError(
    `Ticket ${ticket.key} belongs to ${ticket.repo}, whose checkout ${displayPath(ticket.repoPath)} is ` +
      'missing or no longer a repository, and it has no remote identity to find another clone ' +
      'by. Restore the checkout, then run orch do again.',
  );
}

/**
 * Whether two controller slots could work on the same repository; null is the unscoped slot
 * ("every repository"), which overlaps everything. Equal keys are one slot. Equal common
 * directories are one checkout under two keys: its `origin` was added, removed, or re-pointed.
 */
export function scopesOverlap(
  a: Pick<RunnerScope, 'key' | 'commonDir'> | null,
  b: Pick<RunnerScope, 'key' | 'commonDir'> | null,
): boolean {
  if (a === null || b === null || a.key === b.key) return true;
  return a.commonDir !== null && a.commonDir === b.commonDir;
}

/**
 * The controller scope of a dashboard repository row: its checkout's, else, for a remote
 * identity, the one a clone with that origin would have; null for a directory name with no
 * checkout, which no controller can be found by.
 */
export function repoScope(identity: string, checkout: string | null): RunnerScope | null {
  if (checkout !== null) return runnerScope(checkout);
  return identity.includes('/') ? scopeOf(identity, null) : null;
}

export interface RepoCheckout {
  /** The newest recorded path of the repository that still exists and is a Git repository. */
  candidate: string | null;
  /** `candidate`'s primary checkout, when it still resolves to the identity; else null. */
  checkout: string | null;
  /** Why there is no checkout; null when there is one. */
  reason: string | null;
  /** The primary checkout as `repoCheckout` described it; null when there is no checkout. */
  repo: RepoInfo | null;
  /**
   * The row's controller scope, from what was already resolved: `runnerScope(checkout)` when
   * there is a checkout, else `repoScope(identity, null)`.
   */
  scope: RunnerScope | null;
}

/**
 * The checkout of a dashboard repository row (ticket 0258): the newest ticket's or job's
 * recorded path that still exists and is a Git repository, when it resolves to `identity`. The
 * Start command and the auto-merge switch both use it; the merge switch checks the identity
 * again when it writes. `createdAt` has millisecond resolution: on a tie the later ticket (the
 * higher numeric id) is newer; other ties keep the input order (`listJobs` is newest first).
 */
export function repoCheckout(
  rows: readonly { repo: string; repoPath: string; createdAt: string; id?: number | string }[],
  identity: string,
): RepoCheckout {
  const paths = rows
    .filter((r) => r.repo === identity)
    .sort((a, b) =>
      a.createdAt < b.createdAt
        ? 1
        : a.createdAt > b.createdAt
          ? -1
          : typeof a.id === 'number' && typeof b.id === 'number'
            ? b.id - a.id
            : 0,
    )
    .map((r) => r.repoPath);
  let candidate: string | null = null;
  let commonDir = '';
  for (const p of new Set(paths)) {
    const key = localRepoKey(p);
    if (key !== undefined) {
      candidate = p;
      commonDir = key;
      break;
    }
  }
  const none = { checkout: null, repo: null, scope: repoScope(identity, null) };
  if (candidate === null) {
    return {
      candidate,
      ...none,
      reason:
        paths.length === 0
          ? 'no ticket or job records a checkout of it'
          : 'no recorded checkout of it exists here any more',
    };
  }
  const { repo } = jobRepository(candidate, undefined, commonDir);
  if (repo.identity !== identity) {
    return {
      candidate,
      ...none,
      reason: `its newest recorded checkout ${candidate} is now ${repo.identity}`,
    };
  }
  // A linked worktree shares its primary checkout's common directory, so this is runnerScope(root).
  const scope = scopeOf(repo.remote ?? commonDir, commonDir);
  return { candidate, checkout: repo.root, reason: null, repo, scope };
}

/**
 * Which controller slots count for the repositories `identities` (`orch metrics --repo`): the
 * unscoped slot, and each identity's slot as its Repos row resolves it (`repoCheckout`).
 * `unresolved` names each identity no slot can be found for.
 */
export function repoSlots(
  rows: Parameters<typeof repoCheckout>[0],
  identities: readonly string[],
): { inScope: (slotKey: string | undefined) => boolean; unresolved: string[] } {
  const keys = new Set<string>();
  const unresolved: string[] = [];
  for (const identity of identities) {
    let scope: RunnerScope | null;
    try {
      scope = repoCheckout(rows, identity).scope;
    } catch {
      // A checkout that does not answer Git: resolved by identity alone, as its Repos row is.
      scope = repoScope(identity, null);
    }
    if (scope === null) unresolved.push(identity);
    else keys.add(scope.key);
  }
  return { inScope: (key) => key === undefined || keys.has(key), unresolved };
}

/** Refuse unless the checkout at `path` still resolves to `identity`; nothing is changed either way. */
export function requireIdentityAt(path: string, identity: string): void {
  const now = jobRepository(path).repo.identity;
  if (now !== identity) {
    throw new ValidationError(
      `The checkout ${displayPath(path)} is now ${now}, not ${identity}; nothing was changed.`,
    );
  }
}

/**
 * Why the user's `jobCheckouts` entry `path` cannot be the checkout the ticket jobs of `identity`
 * are created from, or null when it can: the one rule for that setting (decision
 * 2026-12-26-job-checkout-setting). `found` is what the caller's own bounded lookup
 * (`commonGitDirWithin`) said about `path`; undefined is "not a repository". The path must be a
 * clone of the repository, by remote identity: a linked worktree shares its primary checkout's
 * `origin`, and `jobRepository` resolves it to that checkout when the job is created. A refused
 * setting is never replaced by the ticket's recorded checkout.
 */
export function jobCheckoutRefusal(
  identity: string,
  path: string,
  found: string | undefined,
): string | null {
  if (!existsSync(path)) return 'does not exist';
  if (found === undefined) return 'is not a Git repository';
  // The configured URL, as `describeRepo` reads it; one Git run.
  const url = tryGit(path, 'config', '--get', 'remote.origin.url');
  const remote = url ? normalizeRemote(url) : undefined;
  if (remote === identity) return null;
  return `is ${remote === undefined ? 'a repository without an origin' : `a clone of ${remote}`}, not of ${identity}`;
}

/**
 * The checkout a ticket's jobs are created from: the user's `jobCheckouts` entry for `repo`, else
 * the ticket's `recorded` checkout. `setting` is the identity the entry is judged against
 * (`jobCheckoutRefusal`); undefined when the recorded checkout is used.
 */
export function checkoutForJobs(
  jobCheckouts: Readonly<Record<string, string>>,
  repo: string | undefined,
  recorded: string,
): { path: string; setting: string | undefined } {
  const path = repo === undefined ? undefined : jobCheckouts[repo];
  return path === undefined ? { path: recorded, setting: undefined } : { path, setting: repo };
}

/** A refusal as one clause for a ticket's block reason or a dispatch error. */
export const jobCheckoutRefused = (identity: string, path: string, reason: string): string =>
  `the "jobCheckouts" setting for ${identity} names ${displayPath(path)}, which ${reason} (correct it in the user's factory.json)`;

/** One `jobCheckouts` entry as `orch status` and the Repos tab show it. */
export interface JobCheckoutStatus {
  /** The repository identity the entry is for. */
  repo: string;
  /** The checkout its ticket jobs are created from, as written in the user's file. */
  path: string;
  /** Why the entry is refused (`jobCheckoutRefusal`, or Git did not answer); null when it is used. */
  refused: string | null;
}

/** Every `jobCheckouts` entry with its refusal, by identity; each lookup is bounded by `timeoutMs`. */
export function jobCheckoutStatuses(
  setting: Readonly<Record<string, string>>,
  timeoutMs: number,
  lookup: typeof commonGitDirWithin = commonGitDirWithin,
): JobCheckoutStatus[] {
  return Object.entries(setting)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([repo, path]) => {
      const found = existsSync(path) ? lookup(path, timeoutMs) : undefined;
      const refused =
        typeof found === 'object'
          ? 'did not answer Git in time'
          : jobCheckoutRefusal(repo, path, found);
      return { repo, path, refused };
    });
}

export interface JobFilter {
  /** A local path (its repository, any worktree) or a remote identity such as github.com/o/r. */
  repo?: string | undefined;
  status?: Status | undefined;
  stage?: Stage | undefined;
}

/**
 * Jobs matching the filter. A path finds the jobs of that local repository (by common directory,
 * so a stale stored identity still matches) plus, when it has a remote, jobs of other clones of
 * the same remote. A bare identity matches the stored identity exactly.
 */
export function findJobs(store: Store, filter: JobFilter): Job[] {
  const path = filter.repo !== undefined && existsSync(filter.repo) ? filter.repo : undefined;
  const jobs = listJobs(store.db, {
    repo: path === undefined ? filter.repo : undefined,
    status: filter.status,
    stage: filter.stage,
  });
  if (path === undefined) return jobs;
  return jobs.filter(inRepositoryAt(path));
}

/**
 * Predicate for rows (jobs, tickets) of the repository at `path`: recorded in that local
 * repository (by common directory, so a stale stored identity still matches) or, when it has a
 * remote, in another clone of the same remote.
 */
export function inRepositoryAt(path: string): (row: { repo: string; repoPath: string }) => boolean {
  const info = describeRepo(path);
  const key = localRepoKey(path);
  // ponytail: one git call per distinct recorded checkout; index a stored key if lists get long.
  const keys = new Map<string, string | undefined>();
  const keyOf = (p: string) => {
    if (!keys.has(p)) keys.set(p, localRepoKey(p));
    return keys.get(p);
  };
  return (row) =>
    (info.remote !== undefined && row.repo === info.remote) ||
    (key !== undefined && keyOf(row.repoPath) === key);
}

/**
 * Where `gh` reads a job's PR from, and where its policy is read from Git: its worktree, else
 * the initiating checkout. One rule, so the merge gate and every reader agree.
 */
export function ghCwd(job: Pick<Job, 'worktreePath' | 'repoPath'>): string {
  return job.worktreePath && existsSync(job.worktreePath) ? job.worktreePath : job.repoPath;
}

/** A bare word is a name even when a directory of that name happens to sit in the cwd. */
export const isPathLike = (value: string): boolean =>
  isAbsolute(value) || value.startsWith('.') || /[\\/]/.test(value);

/** One known repository as `orch repo list` shows it. */
export interface RepoAliasRow {
  alias: string;
  /** The identity (`tickets.repo`, `jobs.repo`). */
  repo: string;
  /** Its checkout (`aliasCheckout`); null when none exists here. */
  checkout: string | null;
}

// ops/factory.ts imports this module too; the cycle is safe because both only call at run time.
/** Every alias, after the backfill gave each known repository one (decision 2026-12-27-repository-aliases). */
function knownAliases(store: Store): RepoAlias[] {
  const config = loadConfig(store);
  return backfillRepoAliases(store, [...config.mergeRepos, ...config.baseMergeCiRepos]);
}

type RecordedRows = Parameters<typeof repoCheckout>[0];

function recordedRows(store: Store): RecordedRows {
  return [...allTickets(store.db), ...listJobs(store.db)];
}

/** The repository at `path`; undefined when the folder does not answer Git (not a checkout). */
function checkoutAt(path: string): ReturnType<typeof repositoryAt> {
  try {
    return repositoryAt(path);
  } catch {
    return undefined;
  }
}

/**
 * The checkout of an aliased repository: the newest recorded one (`repoCheckout`), else the one
 * stored with the alias while it is still the same repository (same identity); null when neither.
 */
function aliasCheckout(rows: RecordedRows, a: RepoAlias): string | null {
  let found: string | null = null;
  try {
    found = repoCheckout(rows, a.repo).checkout;
  } catch {
    // A checkout that does not answer Git: fall back to the stored one.
  }
  if (found !== null || a.repoPath === null) return found;
  // Only while it still is this repository: a re-cloned folder or a changed remote is not it.
  const here = checkoutAt(a.repoPath);
  return here?.repo === a.repo ? here.repoPath : null;
}

/** `orch repo list`: every known repository with its alias and checkout. */
export function listRepoAliases(store: Store): RepoAliasRow[] {
  const rows = recordedRows(store);
  return knownAliases(store).map((a) => ({
    alias: a.alias,
    repo: a.repo,
    checkout: aliasCheckout(rows, a),
  }));
}

/**
 * The one rule for a `--repo` value (decision 2026-12-27-repository-aliases). A path (absolute,
 * with a separator, or a leading dot) is returned unchanged. A bare name that is an alias (case
 * ignored) is that repository: as `identity`, its identity; else the cwd's checkout when the cwd
 * is in it, else `aliasCheckout`, else its identity (as `path`, a ValidationError: every command
 * but the read-only filters needs a checkout). Any other bare name is returned unchanged
 * when it is an existing path relative to `cwd` or exactly a known identity; else NotFoundError
 * listing the aliases.
 */
export function resolveRepoArg(
  store: Store,
  value: string,
  cwd: string,
  as: 'checkout' | 'identity' | 'path' = 'checkout',
): string {
  if (isPathLike(value)) return value;
  const aliases = knownAliases(store);
  const hit = aliases.find((a) => a.alias === value.toLowerCase());
  if (hit !== undefined) {
    if (as === 'identity') return hit.repo;
    const here = checkoutAt(cwd);
    if (here?.repo === hit.repo) return here.repoPath;
    const checkout = aliasCheckout(recordedRows(store), hit);
    if (checkout !== null) return checkout;
    if (as === 'path') {
      throw new ValidationError(
        `The alias ${hit.alias} is ${hit.repo}, which has no checkout on this machine; ` +
          'pass a path inside a clone of it, or run from one.',
      );
    }
    return hit.repo;
  }
  if (existsSync(resolve(cwd, value)) || aliases.some((a) => a.repo === value)) return value;
  const known = aliases.map((a) => `${a.alias} (${a.repo})`).join(', ');
  throw new NotFoundError(
    `No repository has the alias ${value}; nothing was changed. Known aliases: ${known || 'none yet'}. ` +
      'See orch repo list, or pass a path inside a checkout.',
  );
}
