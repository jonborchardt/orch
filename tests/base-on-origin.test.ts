/**
 * Ticket 0603: a base branch that is not on origin is refused at dispatch, at `orch factory
 * start`, and on a person's return of a needs-human job to pr, not only at `orch gh pr create`.
 * Origin is a local bare repository behind `url.<bare>.insteadOf`; nothing reaches the network.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import type { Stage } from '../src/core/workflow.ts';
import { dashboardAction } from '../src/ops/actions.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { createTicket, getTicket } from '../src/storage/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, createJob, getJob, listJobs, transitionJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import {
  commitFile,
  gitIn,
  makeRepo,
  makeRepoWithOrigin,
  NOOP_POLICY,
  orch,
  type TempStore,
  tempStore,
} from './helpers.ts';

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makeRepoWithOrigin('git@github.com:acme/alpha.git'));
  gitIn(clone, 'checkout', '-q', '-b', 'local-only');
});
afterEach(() => {
  store.cleanup();
  for (const d of [clone, bare]) rmSync(d, { recursive: true, force: true });
});

const MESSAGE =
  /Base branch local-only does not exist on origin; push it first with git push -u origin local-only\./;
// The base is given explicitly: without one a job gets origin's default branch (ticket 0726).
const dispatch = (repo = clone, over: { ticket?: number; base?: string | undefined } = {}) =>
  dispatchJob(store, {
    repo,
    title: 't',
    description: 'd',
    session: 's',
    cwd: repo,
    base: 'local-only',
    ...over,
  });

describe('dispatch', () => {
  it('refuses a local-only base, naming the push, and creates nothing (AC1)', () => {
    const t = createTicket(store, {
      title: 'Do it',
      type: 'bug',
      body: 'b',
      repo: 'github.com/acme/alpha',
      repoPath: clone,
    });
    expect(() => dispatch(clone, { ticket: t.id })).toThrow(ValidationError);
    expect(() => dispatch(clone, { ticket: t.id })).toThrow(MESSAGE);
    expect(() => dispatch()).toThrow(/Nothing was created\./);
    expect(listJobs(store.db)).toEqual([]);
    expect(getTicket(store.db, t.id).status).toBe('open');
  });

  it('refuses a base that origin has only as a suffix of another branch', () => {
    gitIn(clone, 'push', '-q', 'origin', 'local-only:feature/local-only');
    expect(() => dispatch()).toThrow(MESSAGE);
    expect(() => dispatch()).toThrow(/Nothing was created\./);
    expect(listJobs(store.db)).toEqual([]);
  });

  it('dispatches once the branch is pushed (AC3)', () => {
    gitIn(clone, 'push', '-q', '-u', 'origin', 'local-only');
    expect(dispatch().job.baseBranch).toBe('local-only');
  });

  it('dispatches as before with no origin, or an origin never fetched (AC4)', () => {
    for (const repo of [makeRepo(), makeRepo('git@github.com:acme/never-fetched.git')]) {
      try {
        commitFile(repo, 'factory.json', NOOP_POLICY);
        expect(dispatch(repo, { base: undefined }).job.baseBranch).toBe('main');
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    }
  });
});

describe('orch factory start', () => {
  it('refuses a local-only base with exit 1 and makes no job or worktree (AC2)', () => {
    const r = orch(store.home, clone, [
      'factory',
      'start',
      '--title',
      't',
      '--session',
      's',
      '--base',
      'local-only',
    ]);
    expect(r.code, r.err).toBe(1);
    expect(r.err).toMatch(MESSAGE);
    expect(r.err).toMatch(/Nothing was created\./);
    expect(listJobs(store.db)).toEqual([]);
    const worktrees = join(store.home, 'worktrees');
    expect(existsSync(worktrees) ? readdirSync(worktrees) : []).toEqual([]);
  });
});

describe('a return to pr', () => {
  /**
   * A job on base local-only escalated from `stage`, offering a resume to it. Not the helper in
   * tests/needs-human-choices.test.ts: this one needs a real clone as repoPath
   * (origin is queried), an escalation that records the returnStage and a resume choice, and the
   * lease released so the dashboard action can take it.
   */
  function escalated(stage: Stage): string {
    const { id } = createJob(store, {
      title: 'Ship',
      description: 'd',
      repo: 'github.com/acme/alpha',
      repoPath: clone,
      baseBranch: 'local-only',
      mode: 'full',
    });
    store.db.update(jobs).set({ stage }).where(eq(jobs.id, id)).run();
    const { token } = claimJob(store, id, { session: 's' });
    transitionJob(store, id, 'start', { token });
    transitionJob(store, id, 'escalate', {
      token,
      reason: 'base missing',
      choices: [{ kind: 'resume', to: stage, label: 'I pushed the base branch' }],
    });
    store.db
      .update(jobs)
      .set({ ownerSession: null, ownerToken: null })
      .where(eq(jobs.id, id))
      .run();
    return id;
  }

  it('refuses while the base is absent and writes nothing; goes once pushed (AC5)', () => {
    const id = escalated('pr');
    const before = getJob(store.db, id);
    const events = listEvents(store.db, id, 100).length;
    for (const input of [
      { action: 'answer', choice: 0 },
      { action: 'approve', to: 'pr' },
    ] as const) {
      expect(() => dashboardAction(store, id, input)).toThrow(ValidationError);
      expect(() => dashboardAction(store, id, input)).toThrow(MESSAGE);
    }
    expect(() => dashboardAction(store, id, { action: 'answer', choice: 0 })).toThrow(
      /The job stays in needs-human\./,
    );
    const after = getJob(store.db, id);
    expect(after.stage).toBe('needs-human');
    expect(after.revision).toBe(before.revision);
    expect(listEvents(store.db, id, 100).length).toBe(events);

    gitIn(clone, 'push', '-q', '-u', 'origin', 'local-only');
    expect(dashboardAction(store, id, { action: 'answer', choice: 0 }).job.stage).toBe('pr');
  });

  it('does not affect a return to another stage (AC6)', () => {
    const id = escalated('build');
    expect(dashboardAction(store, id, { action: 'answer', choice: 0 }).job.stage).toBe('build');
  });
});
