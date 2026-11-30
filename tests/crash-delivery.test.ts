/**
 * Crash consistency of delivery (ticket 0299, docs/development.md "Crash-consistency tests"): each
 * test runs a delivery step, fails it after its side effect, runs it again, and asserts nothing was
 * done twice, no ownership was lost, and the job continues. The crash is a `RAISE(ABORT)` trigger
 * (`abortOn`) or the shim's `failAfter`; `pushBranch` and `ensureDraftPr` take no lease, so the
 * token survives the throw and no re-claim is needed. Uses tests/ci-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { dispatchJob } from '../src/ops/dispatch.ts';
import { resumeFactoryJob } from '../src/ops/factory.ts';
import { ensureDraftPr, pushBranch } from '../src/ops/github.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { listJobs } from '../src/storage/jobs.ts';
import { abortOn, bare, clone, ghCalls, job, shim, store } from './ci-fixture.ts';
import { add, type Ctx, fastBuild, go, head, prBody, prFile, SESSION, startFast } from './drive.ts';
import { gitIn, writeArtifact } from './helpers.ts';

const events = (c: Ctx, type: string) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === type);
const prsFor = (c: Ctx) => shim.read().prs.filter((p) => p['headRefName'] === job(c).branch);
const originHead = (c: Ctx) => gitIn(bare, 'rev-parse', `refs/heads/${job(c).branch ?? ''}`);

/** A fast job built and running in the pr stage, not yet pushed. */
function atPr(): Ctx {
  const c = startFast(store, clone);
  fastBuild(store, c);
  go(store, c, 'start');
  expect(job(c)).toMatchObject({ stage: 'pr', status: 'running' });
  return c;
}

const ensure = (c: Ctx) => {
  writeArtifact(c.dir, 'pr.md', prBody(store, c));
  return ensureDraftPr(store, c.id, { token: c.token, bodyFile: prFile(c) });
};

/** The PR exists on GitHub and nothing is recorded on the job. */
function unrecorded(c: Ctx): void {
  expect(prsFor(c)).toHaveLength(1);
  expect(job(c).prUrl).toBeNull();
  expect(events(c, 'pr.recorded')).toHaveLength(0);
}

/** One PR, recorded once, the owner kept; the pr stage then completes into ci. */
function deliveredOnce(c: Ctx, created: boolean): void {
  expect(ensure(c).created).toBe(created);
  expect(ghCalls('create')).toHaveLength(1);
  expect(prsFor(c)).toHaveLength(1);
  expect(job(c).prUrl).toBe(prsFor(c)[0]?.['url']);
  expect(events(c, 'pr.recorded')).toHaveLength(1);
  expect(job(c).ownerSession).toBe(SESSION);
  add(store, c, 'pr.md', prBody(store, c), true);
  go(store, c, 'complete');
  expect(job(c)).toMatchObject({ stage: 'ci', status: 'pending' });
}

describe('delivery crashed at a boundary and run again', () => {
  it('boundary 1: a PR created before pr.recorded is reused and recorded once', () => {
    const c = atPr();
    pushBranch(store, c.id, { token: c.token });
    const drop = abortOn("INSERT ON events WHEN NEW.type = 'pr.recorded'");
    expect(() => ensure(c)).toThrow();
    unrecorded(c);
    drop();
    deliveredOnce(c, false);
  });

  it('boundary 1: a 502 after GitHub created the PR is reused and recorded once', () => {
    const c = atPr();
    pushBranch(store, c.id, { token: c.token });
    shim.write({ failAfter: 'pr create', failTimes: 1, failMessage: 'HTTP 502: Bad Gateway' });
    expect(() => ensure(c)).toThrow(/502/);
    unrecorded(c);
    deliveredOnce(c, false);
  });

  it('boundary 2: a dispatched job without a worktree is not dispatched twice and resumes once', () => {
    const ticketId = addTicket(store, { title: 'Export CSV', repo: clone }).id;
    const worktrees = gitIn(clone, 'worktree', 'list', '--porcelain');
    const dispatch = () => dispatchJob(store, { ticket: ticketId, session: SESSION, cwd: clone });
    const { job: created } = dispatch();
    const forTicket = () => listJobs(store.db).filter((j) => j.ticketId === ticketId);
    expect(forTicket()).toHaveLength(1);
    expect(created).toMatchObject({ worktreePath: null, ownerToken: null, ownerSession: null });
    const ticket = () => showTicket(store, ticketId).ticket;
    expect(ticket()).toMatchObject({ status: 'in-progress', activeJob: created.id });
    expect(gitIn(clone, 'worktree', 'list', '--porcelain')).toBe(worktrees);

    expect(dispatch).toThrow(`job ${created.id} is already working on it`);
    expect(forTicket()).toHaveLength(1);
    expect(ticket()).toMatchObject({ status: 'in-progress', activeJob: created.id });

    // Unowned, so claimable: the controller's continuation creates the worktree, once.
    const resume = () => resumeFactoryJob(store, created.id, { source: 'cli', session: SESSION });
    const r = resume();
    const wt = r.job.worktreePath ?? '';
    expect(gitIn(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(r.job.branch);
    expect(r.job.ownerSession).toBe(SESSION);
    const after = gitIn(clone, 'worktree', 'list', '--porcelain');
    expect(resume().job.worktreePath).toBe(wt);
    expect(gitIn(clone, 'worktree', 'list', '--porcelain')).toBe(after);
    expect(after.split('\n').filter((l) => l.startsWith('worktree '))).toHaveLength(2);
  });

  it('boundary 3: a push whose record aborted is not pushed again, and delivery continues', () => {
    const c = atPr();
    const drop = abortOn("INSERT ON events WHEN NEW.type = 'branch.pushed'");
    expect(() => pushBranch(store, c.id, { token: c.token })).toThrow();
    expect(originHead(c)).toBe(head(c.wt));
    expect(events(c, 'branch.pushed')).toHaveLength(0);
    drop();

    expect(pushBranch(store, c.id, { token: c.token }).pushed).toBe(false);
    expect(originHead(c)).toBe(head(c.wt));
    expect(job(c).ownerSession).toBe(SESSION);
    // The re-run sees origin at HEAD and records nothing: the push stays unrecorded.
    expect(events(c, 'branch.pushed')).toHaveLength(0);
    deliveredOnce(c, true);
  });
});
