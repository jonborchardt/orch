/**
 * Ticket 0449: a controller reason naming a path is composed in display form (forward slashes on
 * Windows), and recorded that way on the job's `runner.stopped` event, while the job's
 * path-valued fields stay native. Meaningful on Windows; on other platforms it holds trivially.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { jobWorktreeDir } from '../src/core/paths.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { getJob } from '../src/storage/jobs.ts';
import { clone, eventsOf, idle, launcher, one, store, ticket } from './run-fixture.ts';

describe('controller reasons naming a path', () => {
  it('print and record the path with forward slashes; the job keeps its native paths', async () => {
    const id = ticket('Replace the worktree with a plain directory');
    const job = dispatchJob(store, { ticket: id, session: 'earlier', cwd: clone }).job;
    const wt = jobWorktreeDir(job.id, job.repo, store.paths);

    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, 'note.txt'), 'not a worktree');

    const s = await one(launcher(idle), id);

    const stop = eventsOf(job.id, 'runner.stopped').at(-1);
    const { reason, next } = (stop?.payload ?? {}) as { reason?: string; next?: string | null };
    expect(reason).toContain('exists but is not a worktree');
    expect(reason).not.toContain('\\');
    expect(next ?? '').not.toContain('\\');
    expect(s.tickets[0]?.reason).not.toContain('\\');
    const row = getJob(store.db, job.id);
    expect(row.repoPath).toBe(job.repoPath);
    expect(row.worktreePath).toBe(job.worktreePath);
    if (process.platform === 'win32') expect(row.repoPath).toContain('\\');
  });
});
