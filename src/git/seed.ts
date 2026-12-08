/**
 * Git steps of `orch ticket adopt` (decision 2026-12-08-adopt-seeds-a-ticket): the only place
 * that commits in a person's checkout. Argument arrays only; nothing here forces, resets, or
 * cleans. Sequenced by `adoptTicket` in src/ops/tickets.ts.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { ToolError } from '../core/errors.ts';
import { spawnTool } from '../core/exec.ts';
import { git, tryGit } from './run.ts';

/** The branch HEAD is on; undefined when HEAD is detached. */
export function currentBranch(cwd: string): string | undefined {
  return tryGit(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD');
}

const OPERATIONS = [
  ['MERGE_HEAD', 'merge'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
] as const;

/** The merge, rebase, or cherry-pick in progress in this checkout, or undefined. */
export function operationInProgress(cwd: string): string | undefined {
  return OPERATIONS.find(([file]) =>
    existsSync(resolve(cwd, git(cwd, 'rev-parse', '--git-path', file))),
  )?.[1];
}

/** `git status --porcelain` lines, untracked files listed one by one, ignored ones left out. */
export function statusLines(cwd: string): string[] {
  // Raw stdout, not `git()`: trimming would eat the leading space of " M path".
  const r = spawnTool('git', ['status', '--porcelain', '--untracked-files=all'], { cwd });
  if (r.status !== 0) throw new ToolError(`git status failed in ${cwd}: ${r.stderr.trim()}`);
  return r.stdout.split(/\r?\n/).filter((l) => l.length > 3);
}

/** How many commits HEAD has that `base` does not. */
export function commitsAhead(cwd: string, base: string): number {
  return Number(git(cwd, 'rev-list', '--count', `${base}..HEAD`));
}

/** Create `branch` at HEAD and switch to it; uncommitted changes come along. */
export function switchToNew(cwd: string, branch: string): void {
  git(cwd, 'switch', '-q', '-c', branch);
}

/** Commit everything that is not ignored (tracked and untracked) and return the new HEAD. */
export function commitAll(cwd: string, message: string): string {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}

export function switchTo(cwd: string, branch: string): void {
  git(cwd, 'switch', '-q', branch);
}

/** `git push <args>` to origin, bounded and never prompting. Null on success, else Git's error. */
function pushOrigin(cwd: string, ...args: string[]): string | null {
  const r = spawnTool('git', ['push', '--quiet', ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.status === 0) return null;
  return (r.stderr || r.stdout).trim() || `git push exited ${String(r.status)}`;
}

/** `git push -u origin <branch>`. Null on success, else Git's error. */
export function pushBranch(cwd: string, branch: string): string | null {
  return pushOrigin(cwd, '-u', 'origin', branch);
}

/** `git push origin --delete <branch>`. Null on success, else Git's error. */
export function deleteRemoteBranch(cwd: string, branch: string): string | null {
  return pushOrigin(cwd, 'origin', '--delete', branch);
}
