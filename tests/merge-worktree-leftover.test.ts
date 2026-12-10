/**
 * `git worktree remove` that fails partway (Windows "Filename too long") in the call that cleans
 * up after a verified merge (ticket 0445): when it left the job's own worktree directory without
 * its `.git`, the same call finishes the removal; when the `.git` is still there, Git's error
 * stands and the worktree is kept. `removeWorktree` is replaced to produce both states on every
 * platform. Uses tests/ci-fixture.ts.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { ToolError } from '../src/core/errors.ts';
import { displayPath } from '../src/core/paths.ts';
import { git } from '../src/git/run.ts';
import { mergeJob } from '../src/ops/merge.ts';
import { listEvents } from '../src/storage/events.ts';
import { type Ctx, head, start, toCi } from './drive.ts';
import { checks, clone, ghCalls, job, reconcile, run, store } from './ci-fixture.ts';

/** How the next removal fails: after Git removed everything but some files, or before it began. */
const fail = vi.hoisted(() => ({ next: null as 'leftover' | 'untouched' | null }));
vi.mock('../src/git/worktree.ts', async (original) => {
  const real = await original<typeof import('../src/git/worktree.ts')>();
  return {
    ...real,
    removeWorktree: (repoRoot: string, path: string, force = false) => {
      const how = fail.next;
      fail.next = null;
      if (how === null) {
        real.removeWorktree(repoRoot, path, force);
        return;
      }
      if (how === 'leftover') {
        real.removeWorktree(repoRoot, path, force);
        mkdirSync(join(path, 'node_modules'), { recursive: true });
        writeFileSync(join(path, 'node_modules', 'left.js'), '// left behind\n');
      }
      throw new ToolError(
        `git worktree failed in ${repoRoot}: error: failed to delete '${path}': Filename too long`,
      );
    },
  };
});

const events = (c: Ctx, type: string) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === type);

function merged(how: 'leftover' | 'untouched') {
  const c = start(store, clone);
  toCi(store, c);
  checks(head(c.wt), [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ action: 'complete', ready: 'marked' });
  fail.next = how;
  const r = mergeJob(store, c.id, { session: 'merger', mode: 'dashboard' });
  expect(r).toMatchObject({ outcome: 'merged', verified: true });
  expect(ghCalls('merge')).toHaveLength(1);
  expect(fail.next).toBeNull();
  return { c, r };
}

describe('a worktree removal that fails partway after a verified merge', () => {
  it('finishes the job worktree directory Git left without its .git, in the same call', () => {
    const { c, r } = merged('leftover');
    expect(events(c, 'worktree.kept')).toEqual([]);
    expect(events(c, 'worktree.removed')).toHaveLength(1);
    expect(existsSync(c.wt)).toBe(false);
    expect(job(c).worktreePath).toBeNull();
    expect(r.reason.endsWith(` Removed the worktree ${displayPath(c.wt)}.`)).toBe(true);
  });

  it('keeps a worktree whose .git is still there, with the error Git gave', () => {
    const { c, r } = merged('untouched');
    expect(events(c, 'worktree.removed')).toEqual([]);
    expect(events(c, 'worktree.kept').map((e) => e.payload)).toEqual([
      { path: c.wt, reason: expect.stringMatching(/Filename too long/) as string },
    ]);
    expect(existsSync(join(c.wt, '.git'))).toBe(true);
    const tracked = git(c.wt, 'ls-files').split(/\r?\n/).filter(Boolean);
    expect(tracked.length).toBeGreaterThan(0);
    expect(tracked.every((f) => existsSync(join(c.wt, f)))).toBe(true);
    expect(job(c).worktreePath).toBe(c.wt);
    expect(r.reason).toContain(`Kept the worktree ${displayPath(c.wt)}: `);
  });
});
