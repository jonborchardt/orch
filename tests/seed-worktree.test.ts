/**
 * Ticket 0410: a job on a seeded ticket (`orch ticket adopt`) starts its branch at the seed, a
 * missing seed fails worktree creation, a re-land keeps the re-land rule, and the plan says what
 * spec and build do with the seed. Local bare origins only.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { planJob } from '../src/ops/factory.ts';
import { relandJob } from '../src/ops/merge.ts';
import { adoptTicket } from '../src/ops/tickets.ts';
import { createWorktree } from '../src/ops/worktree.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, getJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { add, type Ctx, go, head, SESSION, startFast, verify } from './drive.ts';
import {
  cleanupTempDirs,
  commitFile,
  gitIn,
  makeRepoWithOrigin,
  type TempStore,
  tempStore,
} from './helpers.ts';

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makeRepoWithOrigin());
});
afterEach(() => {
  store.cleanup();
});
afterAll(() => {
  cleanupTempDirs();
});

interface Seeded {
  id: number;
  branch: string;
  sha: string;
}

/**
 * A seeded ticket whose seed commit holds `file`, with the seed known to origin only: the clone
 * has neither the local branch nor the remote-tracking ref, as on another machine.
 */
function seeded(file = 'seed.txt'): Seeded {
  writeFileSync(join(clone, file), 'from a person\n');
  const t = adoptTicket(store, { title: 'Finish it', body: '## What\n\nIt.\n', yes: true }, clone);
  if ('dryRun' in t || !t.seedBranch || !t.seedSha) throw new Error('expected a seeded ticket');
  gitIn(clone, 'branch', '-q', '-D', t.seedBranch);
  gitIn(clone, 'update-ref', '-d', `refs/remotes/origin/${t.seedBranch}`);
  return { id: t.id, branch: t.seedBranch, sha: t.seedSha };
}

/** A full job for the ticket, claimed, without a worktree yet. */
function jobFor(ticket: number): { id: string; token: string } {
  const { job } = dispatchJob(store, { ticket, session: SESSION, cwd: clone });
  return { id: job.id, token: claimJob(store, job.id, { session: SESSION }).token };
}

function withWorktree(ticket: number): Ctx {
  const j = jobFor(ticket);
  const r = createWorktree(store, j.id, { token: j.token });
  return { ...j, dir: planJob(store, j.id).artifactDir, wt: r.job.worktreePath ?? '' };
}

const created = (id: string) =>
  listEvents(store.db, id, 100).find((e) => e.type === 'worktree.created')?.payload['from'];
const notes = (id: string) => planJob(store, id).reason;

describe('a job on a seeded ticket', () => {
  it('fetches the seed and starts its branch at the recorded commit', () => {
    const s = seeded();
    const j = jobFor(s.id);
    const r = createWorktree(store, j.id, { token: j.token });
    const from = { ref: `origin/${s.branch}`, sha: s.sha };
    expect(r).toMatchObject({ created: true, from });
    expect(head(r.job.worktreePath ?? '')).toBe(s.sha);
    expect(existsSync(join(r.job.worktreePath ?? '', 'seed.txt'))).toBe(true);
    expect(created(j.id)).toEqual(from);
    expect(r.job.branch).toMatch(/^factory\//);
  });

  it('refuses a seed branch that is gone, and never starts from the base', () => {
    const s = seeded();
    gitIn(bare, 'branch', '-q', '-D', s.branch);
    const j = jobFor(s.id);
    let err: unknown;
    try {
      createWorktree(store, j.id, { token: j.token });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toContain(`the seed branch ${s.branch}`);
    expect(getJob(store.db, j.id)).toMatchObject({ worktreePath: null, branch: null });
    expect(gitIn(clone, 'for-each-ref', 'refs/heads/factory')).toBe('');
    expect(gitIn(clone, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  });

  it('refuses a seed branch that no longer holds the recorded commit', () => {
    const s = seeded();
    gitIn(bare, 'update-ref', `refs/heads/${s.branch}`, `${s.sha}~1`);
    const j = jobFor(s.id);
    expect(() => createWorktree(store, j.id, { token: j.token })).toThrow(ValidationError);
    expect(() => createWorktree(store, j.id, { token: j.token })).toThrow(
      new RegExp(`commit ${s.sha} of the seed branch ${s.branch}`),
    );
    expect(gitIn(clone, 'for-each-ref', 'refs/heads/factory')).toBe('');
  });

  it('a re-land keeps the re-land rule: it starts at the superseded job branch', () => {
    const s = seeded();
    const a = withWorktree(s.id);
    const aHead = commitFile(a.wt, 'more.txt', 'from the job\n');
    const aBranch = getJob(store.db, a.id).branch ?? '';
    // A re-land replaces a finished job: the ticket is free for its successor.
    const done = { stage: 'completed', status: 'completed' } as const;
    store.db.update(jobs).set(done).where(eq(jobs.id, a.id)).run();
    const b = relandJob(store, getJob(store.db, a.id), a.token, SESSION);
    expect(b.ticketId).toBe(s.id);
    const { token } = claimJob(store, b.id, { session: SESSION });
    // Even with the seed gone, the predecessor's branch (which descends from it) is the start.
    gitIn(bare, 'branch', '-q', '-D', s.branch);
    const r = createWorktree(store, b.id, { token });
    expect(r.from).toEqual({ ref: aBranch, sha: aHead });
    expect(notes(b.id)).not.toContain("a person's seed");
  });

  it('is told in spec and in build what to do with the seed; an unseeded job is told nothing', () => {
    const s = seeded();
    const c = withWorktree(s.id);
    go(store, c, 'start');
    const spec = notes(c.id);
    expect(spec).toContain(`This branch starts at a person's seed (${s.branch})`);
    expect(spec).toContain('Write the spec from the ticket body, not from the diff');
    add(store, c, 'spec.md');
    add(store, c, 'spec-review-1.md');
    go(store, c, 'complete');
    const build = notes(c.id);
    for (const part of [
      `This branch starts at a person's seed (${s.branch})`,
      'Treat the seed as a draft',
      'merge main if the branch is behind and resolve the conflicts',
      'complete what the spec asks',
      'add tests',
      'run orch verify',
      'write build.md',
      'The seed is reviewed as new code.',
    ]) {
      expect(build, part).toContain(part);
    }

    const plain = dispatchJob(store, {
      title: 'Plain',
      description: 'r',
      session: SESSION,
      cwd: clone,
    });
    const { token } = claimJob(store, plain.job.id, { session: SESSION });
    createWorktree(store, plain.job.id, { token });
    expect(created(plain.job.id)).toMatchObject({ ref: 'origin/main' });
    expect(notes(plain.job.id)).not.toContain('seed');
  });

  it('a fast job builds on the seed, and its sensitive-path refusal covers the seed', () => {
    const s = seeded('package.json');
    const c = startFast(store, clone, s.id);
    expect(head(c.wt)).toBe(s.sha);
    const build = notes(c.id);
    expect(build).toContain('Treat the seed as a draft');
    expect(build).toContain('complete what the ticket asks');
    expect(build).toContain('write build.md');
    expect(build).not.toMatch(/the spec|reviewed/);

    go(store, c, 'start');
    commitFile(c.wt, 'docs/done.md', 'done\n');
    expect(verify(store, c).status).toBe('passed');
    add(store, c, 'build.md');
    expect(() => go(store, c, 'complete')).toThrow(/package\.json \(deps/);
    expect(getJob(store.db, c.id).stage).toBe('build');
  });
});
