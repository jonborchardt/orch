/** Read-only Git queries. Direct execution with argument arrays; no shell. */
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

import { ToolError, ValidationError } from '../core/errors.ts';
import { spawnTool, type ToolResult } from '../core/exec.ts';
import { displayPath, canonicalPath, findProjectRoot } from '../core/paths.ts';
import { git, tryGit } from './run.ts';

export interface RepoInfo {
  root: string;
  /** Remote identity shared by all clones: normalized origin URL, else the directory name. */
  identity: string;
  /** The normalized origin URL, undefined when the checkout has no `origin`. */
  remote: string | undefined;
  currentBranch: string;
}

/** e.g. git@github.com:org/repo.git and https://github.com/org/repo -> github.com/org/repo */
export function normalizeRemote(url: string): string {
  return url
    .replace(/^[a-z+]+:\/\//i, '')
    .replace(/^[^@]+@/, '')
    .replace(/:(?=[^/])/, '/')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export function describeRepo(cwd: string): RepoInfo {
  const root = findProjectRoot(cwd);
  if (!root)
    throw new ValidationError(
      `${displayPath(cwd)} is not inside a Git repository (use --repo <path>).`,
    );
  // The configured URL, not `remote get-url`, which applies url.<base>.insteadOf rewrites.
  const url = tryGit(root, 'config', '--get', 'remote.origin.url');
  const remote = url ? normalizeRemote(url) : undefined;
  return {
    root,
    identity: remote ?? basename(root).toLowerCase(),
    remote,
    currentBranch: tryGit(root, 'rev-parse', '--abbrev-ref', 'HEAD') ?? 'HEAD',
  };
}

/** The shared `.git` directory of a checkout or worktree, resolved to an absolute real path. */
export function commonGitDir(cwd: string): string {
  const r = revParseCommonDir(cwd);
  if (r.path === undefined)
    throw new ToolError(
      `git rev-parse failed in ${displayPath(cwd)}: ${(r.stderr || r.stdout).trim()}`,
    );
  return r.path;
}

/**
 * The one place that asks Git for the common directory and canonicalises the answer: `path` is set
 * only when Git succeeded. Without `timeout`, `spawnTool`'s default bound applies.
 */
function revParseCommonDir(cwd: string, timeout?: number): ToolResult & { path?: string } {
  const r = spawnTool('git', ['rev-parse', '--git-common-dir'], { cwd, timeout });
  if (r.status !== 0) return r;
  return { ...r, path: canonicalPath(resolve(cwd, r.stdout.trim())) };
}

/**
 * `commonGitDir` bounded by `timeoutMs`, like `fetchBase`: `{ timedOut: true }` when Git did not
 * answer in time, undefined when `cwd` is not inside a repository.
 */
export function commonGitDirWithin(
  cwd: string,
  timeoutMs: number,
): string | undefined | { timedOut: true } {
  const r = revParseCommonDir(cwd, timeoutMs);
  return r.timedOut ? { timedOut: true } : r.path;
}

export interface CheckoutIdentity {
  /** Canonical Git directory: `.git` for the primary checkout, `.git/worktrees/<n>` for a linked one. */
  key: string;
  /** Top level of the working tree, as Git reports it. */
  root: string;
  /** Canonical common directory shared by the checkout and all its linked worktrees. */
  commonDir: string;
  kind: 'primary' | 'worktree';
}

/**
 * Identify the checkout containing `path` (a file, a directory, or a path that does not exist
 * yet, resolved through its nearest existing ancestor). Every checkout has its own Git directory,
 * so two worktrees of one repository get distinct keys while two spellings of one checkout get
 * the same one; two unrelated repositories never share a key however their directories are named.
 * Undefined when `path` is not inside a Git repository.
 */
export function checkoutIdentity(path: string): CheckoutIdentity | undefined {
  let probe = resolve(path);
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) return undefined;
    probe = parent;
  }
  if (!statSync(probe).isDirectory()) probe = dirname(probe);
  const root = findProjectRoot(probe);
  if (!root) return undefined;
  const gitDir = tryGit(root, 'rev-parse', '--absolute-git-dir');
  if (!gitDir) return undefined;
  const key = canonicalPath(gitDir);
  const commonDir = commonGitDir(root);
  return { key, root, commonDir, kind: key === commonDir ? 'primary' : 'worktree' };
}

/**
 * Root of the primary checkout of the repository containing `cwd` (itself, or the checkout a
 * linked worktree belongs to): the first entry of `git worktree list`, which also holds when the
 * common directory is not `<primary>/.git`. A bare repository has no primary checkout.
 */
export function primaryCheckout(cwd: string): string {
  const first = git(cwd, 'worktree', 'list', '--porcelain').split(/\r?\n\r?\n/)[0] ?? '';
  const lines = first.split(/\r?\n/);
  const path = lines[0]?.startsWith('worktree ') ? lines[0].slice('worktree '.length) : undefined;
  if (path === undefined || lines.includes('bare')) {
    throw new ValidationError(
      `${displayPath(cwd)} belongs to a bare repository, which has no primary checkout; pass --repo <a checkout>.`,
    );
  }
  return resolve(path);
}

/** `git status --porcelain` lines, untracked files listed one by one, ignored ones left out. */
export function statusLines(cwd: string): string[] {
  // Raw stdout, not `git()`: that trims, so a first line like " M path" would lose its leading
  // space and then the first character of the path.
  const r = spawnTool('git', ['status', '--porcelain', '--untracked-files=all'], { cwd });
  if (r.status !== 0)
    throw new ToolError(`git status failed in ${displayPath(cwd)}: ${r.stderr.trim()}`);
  return r.stdout.split(/\r?\n/).filter((l) => l.length > 3);
}

/** Paths with uncommitted changes (staged, unstaged, untracked). Empty when clean. */
export function dirtyFiles(cwd: string): string[] {
  return statusLines(cwd).map((l) => l.slice(3));
}

export function remoteExists(repoRoot: string, name = 'origin'): boolean {
  return tryGit(repoRoot, 'remote', 'get-url', name) !== undefined;
}

/**
 * `git fetch origin <branch>` in `cwd`, bounded so a hung remote or a credential prompt cannot
 * stall the caller. Null on success, else the first stderr line (or the timeout). `branch` is a
 * job's base, or a seeded ticket's seed branch (`startPoint` in src/ops/worktree.ts).
 */
export function fetchBase(cwd: string, branch: string, timeoutMs = 15_000): string | null {
  const r = spawnTool('git', ['fetch', '--quiet', 'origin', branch], {
    cwd,
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.status === 0) return null;
  if (r.timedOut) return `timed out after ${String(timeoutMs / 1000)} s`;
  const first = r.stderr.trim().split(/\r?\n/)[0] ?? '';
  return first === '' ? `git fetch exited ${String(r.status)}` : first;
}

/**
 * `branch`'s SHA on origin (`git ls-remote --heads`), bounded like `fetchBase`: null when origin
 * answered without it, `{ error }` when origin did not answer (failure or timeout). Callers must
 * test `null` and `{ error }` separately: `{ error }` is truthy. The pattern is the full
 * `refs/heads/<branch>`, so base `x` does not match `feature/x`.
 */
export function remoteHead(
  cwd: string,
  branch: string,
  timeoutMs = 15_000,
): string | null | { error: string } {
  const r = spawnTool('git', ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], {
    cwd,
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.timedOut) return { error: `git ls-remote timed out after ${String(timeoutMs / 1000)} s` };
  if (r.status !== 0) {
    return {
      error: `git ls-remote failed in ${displayPath(cwd)}: ${(r.stderr || r.stdout).trim()}`,
    };
  }
  const out = r.stdout.trim();
  return out === '' ? null : (out.split(/\s+/)[0] ?? null);
}

/**
 * The branch origin's `HEAD` names: asked from origin (`git ls-remote --symref origin HEAD`,
 * bounded and prompt-free like `remoteHead`), else, when origin did not answer or names no
 * branch, the local `refs/remotes/origin/HEAD`. Undefined when neither names one.
 */
export function originDefaultBranch(cwd: string, timeoutMs = 15_000): string | undefined {
  const r = spawnTool('git', ['ls-remote', '--symref', 'origin', 'HEAD'], {
    cwd,
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  const asked =
    r.status === 0 ? /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(r.stdout)?.[1] : undefined;
  if (asked !== undefined) return asked;
  const local = tryGit(cwd, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD');
  return local?.startsWith('origin/') ? local.slice('origin/'.length) : undefined;
}

export function refExists(repoRoot: string, ref: string): boolean {
  return tryGit(repoRoot, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`) !== undefined;
}

/** `origin/<branch>` when it exists, else the local branch, else undefined. */
export function baseRef(repoRoot: string, branch: string): string | undefined {
  if (refExists(repoRoot, `refs/remotes/origin/${branch}`)) return `origin/${branch}`;
  if (refExists(repoRoot, `refs/heads/${branch}`)) return branch;
  return undefined;
}

/** The blob id of file `path` (repository-relative, `/`) at `ref`; undefined when it is not a file there. */
export function blobAt(cwd: string, ref: string, path: string): string | undefined {
  const [meta] = (tryGit(cwd, 'ls-tree', ref, '--', path) ?? '').split('\t');
  const [, type, sha] = (meta ?? '').split(' ');
  return type === 'blob' ? sha : undefined;
}

/** The blob id Git gives a file's bytes exactly as they are on disk (no filters). */
export function hashFile(cwd: string, file: string): string {
  return git(cwd, 'hash-object', '--no-filters', '--', file);
}

/** The unified diff of one path between two commits ('' when it did not change); undefined when Git cannot say. */
export function fileDiff(cwd: string, from: string, to: string, path: string): string | undefined {
  return tryGit(cwd, 'diff', '--no-color', from, to, '--', path);
}
