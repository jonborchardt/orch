/**
 * Refresh PR on a pull request a person merged on GitHub (ticket 0357): the merge is recorded
 * through `recordMerge` and the job's ticket is closed there, from the dashboard and from
 * `orch gh pr status --record`. Jobs are put in their finished state directly, as
 * tests/job-merge.test.ts does; tests/pr-merge.test.ts drives the needs-human path.
 */
import { tmpdir } from 'node:os';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { cannotRefreshPr, refreshDecision } from '../src/core/workflow.ts';
import { dashboardAction } from '../src/ops/actions.ts';
import type { PrStatusResult } from '../src/ops/github.ts';
import { setMergeAuthorization } from '../src/ops/merge.ts';
import { addTicket, showTicket, ticketAction, ticketHistory } from '../src/ops/tickets.ts';
import { board, detail } from '../src/server/api.ts';
import { appendEvent, listEvents } from '../src/storage/events.ts';
import {
  claimJob,
  createJob,
  getJob,
  mergeEvidence,
  mergeRecordedFor,
} from '../src/storage/jobs.ts';
import { type Job, jobs } from '../src/storage/schema.ts';
import { type GhShim, gitIn, json, orch, type TempStore, useJobRepo } from './helpers.ts';

const REPO = 'github.com/acme/alpha';
const OTHER = 'b'.repeat(40);
const MERGE_COMMIT = 'c'.repeat(40);
const SOURCE = 'refresh-pr';
const NOW = new Date().toISOString();

let store: TempStore;
let clone: string;
let shim: GhShim;

useJobRepo(
  { shim: 'acme/alpha', policy: true, perFile: true },
  (s) => ({ store, clone, shim } = s),
);

const sha = () => gitIn(clone, 'rev-parse', 'HEAD');

/**
 * A job on ticket `ticketId` with its PR open on GitHub, completed on a passing verdict unless
 * `over` says otherwise.
 */
function finished(ticketId?: number, over: Partial<Job> = {}): Job {
  const job = createJob(store, {
    title: 'Add CSV export',
    description: 'Request',
    repo: REPO,
    repoPath: clone,
    baseBranch: 'main',
    ticketId,
  });
  return withPr(job, { stage: 'completed', status: 'completed', ...over });
}

/** Give `job` a recorded PR that GitHub reports open at the verified head. */
function withPr(job: Job, over: Partial<Job>): Job {
  const number = shim.read().prs.length + 1;
  const url = `https://github.com/acme/alpha/pull/${String(number)}`;
  const branch = `factory/${job.id}`;
  const ts = new Date().toISOString();
  store.db
    .update(jobs)
    .set({ branch, prUrl: url, prState: 'ready', ciStatus: 'passing', ciHead: sha(), ...over })
    .where(eq(jobs.id, job.id))
    .run();
  if (over.status === 'completed') {
    store.db.update(jobs).set({ completedAt: ts }).where(eq(jobs.id, job.id)).run();
    appendEvent(store.db, job.id, 'job.completed', { prUrl: url, head: sha() }, null, ts);
  }
  shim.write({
    prs: [
      ...shim.read().prs,
      {
        number,
        url,
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'main',
        headRefName: branch,
        headRefOid: sha(),
        mergeable: 'MERGEABLE',
        title: job.title,
        statusCheckRollup: [],
        isCrossRepository: false,
      },
    ],
  });
  return getJob(store.db, job.id);
}

const editPr = (job: Job, patch: Record<string, unknown>) => {
  shim.write({
    prs: shim.read().prs.map((p) => (p['url'] === job.prUrl ? { ...p, ...patch } : p)),
  });
};
const githubMerged = (job: Job, head = sha()) => {
  editPr(job, { state: 'MERGED', headRefOid: head, mergeCommit: { oid: MERGE_COMMIT } });
};
const refresh = (job: Job) => dashboardAction(store, job.id, { action: 'refresh-pr', force: true });
const ghCalls = (sub: string) => shim.read().calls.filter((c) => c[0] === 'pr' && c[1] === sub);
const events = (job: Job, type?: string) =>
  listEvents(store.db, job.id, 1000).filter((e) => type === undefined || e.type === type);
const payloads = (job: Job, type: string) => events(job, type).map((e) => e.payload);
const ticket = (body = '') => addTicket(store, { title: 'Export CSV', repo: clone, body }).id;
const ticketEvents = (id: number, type: string) =>
  ticketHistory(store, id)
    .filter((e) => e.type === type)
    .map((e) => e.payload);
const status = (id: number) => showTicket(store, id).ticket.status;
const kept = (j: Job) => ({
  stage: j.stage,
  status: j.status,
  ciHead: j.ciHead,
  ciStatus: j.ciStatus,
  completedAt: j.completedAt,
});

describe('the pure rules', () => {
  const job = {
    status: 'completed',
    repo: REPO,
    baseBranch: 'main',
    branch: 'factory/x',
    ciStatus: 'passing',
    ciHead: 'abc',
  } as const;
  const pr = {
    url: 'u',
    state: 'MERGED',
    isDraft: false,
    repo: REPO,
    isCrossRepository: false,
    baseRefName: 'main',
    headRefName: 'factory/x',
    headSha: 'abc',
    mergeable: null,
  };

  it('refreshDecision records only a merged PR of the job itself, on a finished job', () => {
    expect(refreshDecision(job, pr, 'ci')).toEqual({
      step: 'record',
      verified: true,
      reason: null,
    });
    expect(refreshDecision(job, { ...pr, headSha: 'def' }, 'ci')).toMatchObject({
      step: 'record',
      verified: false,
      reason: 'the PR was merged at def, not the verified abc',
    });
    // A human close-out and a cancelled job have no verdict of their own to compare with.
    expect(refreshDecision(job, pr, 'human')).toMatchObject({ step: 'record', verified: false });
    expect(refreshDecision({ ...job, status: 'cancelled' }, pr, null)).toMatchObject({
      step: 'record',
      verified: false,
    });
    const observe = { step: 'observe' };
    for (const state of ['OPEN', 'CLOSED']) {
      expect(refreshDecision(job, { ...pr, state }, 'ci')).toEqual(observe);
    }
    for (const s of ['blocked', 'running', 'pending'] as const) {
      expect(refreshDecision({ ...job, status: s }, pr, null)).toEqual(observe);
    }
    expect(refreshDecision(job, { ...pr, repo: 'github.com/acme/beta' }, 'ci')).toEqual(observe);
    expect(refreshDecision(job, { ...pr, baseRefName: 'dev' }, 'ci')).toEqual(observe);
    expect(refreshDecision(job, { ...pr, headRefName: 'other' }, 'ci')).toEqual(observe);
    expect(refreshDecision(job, { ...pr, isCrossRepository: true }, 'ci')).toEqual(observe);
  });

  it('cannotRefreshPr refuses a merged PR only once its merge is recorded', () => {
    const done = { stage: 'completed', status: 'completed', prUrl: 'u' } as const;
    expect(cannotRefreshPr(done, false)).toBeNull();
    expect(cannotRefreshPr(done, true)).toBe('the PR is already merged');
    expect(cannotRefreshPr({ ...done, prUrl: null }, false)).toBe('no PR is recorded');
    const waiting = { stage: 'needs-human', status: 'blocked', prUrl: 'u' } as const;
    expect(cannotRefreshPr(waiting, false)).toBeNull();
    expect(cannotRefreshPr({ stage: 'ci', status: 'running', prUrl: 'u' }, false)).toMatch(
      /only a finished job/,
    );
  });
});

describe('Refresh PR on a PR merged on GitHub', () => {
  it('records the merge and closes the ticket, so its dependents are ready (AC1-AC3, AC7)', () => {
    const t = ticket('- [x] export button\n');
    const next = ticket();
    ticketAction(store, next, { action: 'dep-add', target: t });
    const job = finished(t);
    const before = kept(job);
    githubMerged(job);
    const r = refresh(job);
    expect(r.message).toContain('Found merged on GitHub');
    expect(r.message).toContain('Ticket 0001 is done.');
    const after = getJob(store.db, job.id);
    expect(after).toMatchObject({ prState: 'merged', ownerSession: null, ownerToken: null });
    expect(kept(after)).toEqual(before);
    expect(payloads(job, 'pr.merged')).toMatchObject([
      { ok: true, mergeCommit: MERGE_COMMIT, verified: true, head: sha(), source: SOURCE },
    ]);
    expect(payloads(job, 'pr.merged')).toHaveLength(1);
    expect(ghCalls('merge')).toEqual([]);
    expect(ghCalls('ready')).toEqual([]);
    expect(status(t)).toBe('done');
    expect(showTicket(store, next).ticket).toMatchObject({ ready: true, blockedBy: [] });
    expect(ticketEvents(t, 'ticket.completed')).toEqual([
      {
        from: 'in-progress',
        to: 'done',
        source: SOURCE,
        job: job.id,
        prUrl: job.prUrl,
        prNumber: 1,
        head: sha(),
        verifiedHead: sha(),
        mergeCommit: MERGE_COMMIT,
        verified: true,
        note: `Refresh PR found ${job.prUrl ?? ''} merged on GitHub by a person (job ${job.id})`,
      },
    ]);

    // The record is complete: a second refresh is refused and writes nothing.
    const jobEvents = events(job).length;
    const history = ticketHistory(store, t).length;
    expect(() => refresh(job)).toThrow(/Cannot refresh the PR: the PR is already merged/);
    expect(events(job)).toHaveLength(jobEvents);
    expect(ticketHistory(store, t)).toHaveLength(history);
    expect(board(store).find((row) => row.id === job.id)?.pr.refreshable).toBe(false);
    expect(detail(store, job.id).actions).not.toContain('refresh-pr');
  });

  it('a dashboard Merge carries no Refresh PR marker (AC3)', () => {
    const t = ticket();
    const job = finished(t);
    dashboardAction(store, job.id, { action: 'merge' });
    expect(ghCalls('merge')).toHaveLength(1);
    expect(payloads(job, 'pr.merged')[0]).not.toHaveProperty('source');
    const [done] = ticketEvents(t, 'ticket.completed');
    expect(done).not.toHaveProperty('source');
    expect(done?.['note']).toBe(`merged ${job.prUrl ?? ''} (job ${job.id})`);
  });

  it('leaves a ticket with an unticked box open and says how to close it (AC4)', () => {
    const body = '- [x] export button\n- [ ] rerun the import on staging\n';
    const t = ticket(body);
    const job = finished(t);
    githubMerged(job);
    const r = refresh(job);
    expect(getJob(store.db, job.id).prState).toBe('merged');
    expect(payloads(job, 'pr.merged')).toHaveLength(1);
    expect(status(t)).toBe('in-progress');
    expect(showTicket(store, t).ticket.body).toBe(body);
    expect(ticketEvents(t, 'ticket.completed')).toEqual([]);
    expect(ticketEvents(t, 'ticket.job-merged')).toMatchObject([
      { job: job.id, source: SOURCE, remaining: ['rerun the import on staging'] },
    ]);
    expect(r.message).toContain('rerun the import on staging');
    expect(r.message).toContain('orch ticket done 0001');
  });

  it('closes the ticket on a merge at another head, recorded as not verified (AC5)', () => {
    const t = ticket();
    const job = finished(t, { worktreePath: clone });
    githubMerged(job, OTHER);
    const r = refresh(job);
    expect(r.message).toMatch(/Not verified: the PR was merged at bbbbbbb, not the verified/);
    expect(getJob(store.db, job.id)).toMatchObject({
      stage: 'completed',
      status: 'completed',
      prState: 'merged',
      worktreePath: clone,
    });
    expect(payloads(job, 'pr.merged')).toMatchObject([
      { verified: false, head: OTHER, verifiedHead: sha(), source: SOURCE },
    ]);
    expect(status(t)).toBe('done');
    expect(ticketEvents(t, 'ticket.completed')).toMatchObject([
      { verified: false, head: OTHER, verifiedHead: sha(), source: SOURCE },
    ]);
    expect(ticketEvents(t, 'ticket.completed')[0]?.['note']).toContain('not verified');
  });

  it('only observes a PR closed without merging (AC6)', () => {
    const t = ticket();
    const job = finished(t);
    const history = ticketHistory(store, t).length;
    editPr(job, { state: 'CLOSED' });
    expect(refresh(job).message).toContain('as closed');
    expect(getJob(store.db, job.id).prState).toBe('closed');
    expect(payloads(job, 'pr.observed')).toHaveLength(1);
    expect(payloads(job, 'pr.merged')).toEqual([]);
    expect(status(t)).toBe('in-progress');
    expect(ticketHistory(store, t)).toHaveLength(history);
  });

  it('records the merge and leaves a ticket someone already closed alone (AC7)', () => {
    const t = ticket();
    const job = finished(t);
    ticketAction(store, t, { action: 'done' });
    const history = ticketHistory(store, t).length;
    githubMerged(job);
    refresh(job);
    expect(payloads(job, 'pr.merged')).toMatchObject([{ ok: true, verified: true }]);
    expect(ticketHistory(store, t)).toHaveLength(history);
  });

  it('closes the ticket of a cancelled job, and not that of a superseded one (AC8)', () => {
    const t = ticket();
    const live = createJob(store, {
      title: 'Add CSV export',
      description: 'Request',
      repo: REPO,
      repoPath: clone,
      baseBranch: 'main',
      ticketId: t,
    });
    dashboardAction(store, live.id, { action: 'cancel', reason: 'merged by hand', force: true });
    expect(status(t)).toBe('open');
    const cancelled = withPr(getJob(store.db, live.id), {});
    expect(cancelled.status).toBe('cancelled');
    githubMerged(cancelled);
    refresh(cancelled);
    expect(status(t)).toBe('done');
    expect(payloads(cancelled, 'pr.merged')).toMatchObject([{ verified: false, source: SOURCE }]);
    expect(ticketEvents(t, 'ticket.completed')).toMatchObject([{ verified: false, from: 'open' }]);

    const t2 = ticket();
    const reland = finished();
    const old = finished(t2, { supersededBy: reland.id });
    githubMerged(old);
    const r = refresh(old);
    expect(payloads(old, 'pr.merged')).toMatchObject([{ ok: true, mergeCommit: MERGE_COMMIT }]);
    expect(status(t2)).toBe('in-progress');
    expect(r.message).toContain(`was superseded by ${reland.id}`);
  });

  it('heals a finished job left with prState merged and no merge evidence (AC10)', () => {
    const t = ticket();
    const job = finished(t, { prState: 'merged' });
    githubMerged(job);
    expect(board(store).find((row) => row.id === job.id)?.pr.refreshable).toBe(true);
    expect(detail(store, job.id).actions).toContain('refresh-pr');
    refresh(job);
    expect(payloads(job, 'pr.merged')).toMatchObject([{ ok: true, verified: true }]);
    expect(status(t)).toBe('done');
  });

  it('never merges an open PR, opted in or not (AC12)', () => {
    setMergeAuthorization(store, clone, true);
    const job = finished(ticket());
    expect(refresh(job).message).toContain('as ready');
    const r = orch(store.home, tmpdir(), ['gh', 'pr', 'status', job.id, '--record'], shim.env);
    expect(r.code, r.err).toBe(0);
    expect(ghCalls('merge')).toEqual([]);
    expect(getJob(store.db, job.id).prState).toBe('ready');
    expect(payloads(job, 'pr.merged')).toEqual([]);
  });

  it('writes nothing while GitHub names no merge commit (AC14)', () => {
    const t = ticket();
    const job = finished(t);
    editPr(job, { state: 'MERGED' });
    expect(refresh(job).message).toContain('refresh again');
    expect(getJob(store.db, job.id).prState).toBe('ready');
    // Only the short lease's own claim and release are in the log: no observation, no evidence.
    expect(events(job).filter((e) => e.type.startsWith('pr.'))).toEqual([]);
    expect(status(t)).toBe('in-progress');
  });
});

describe('orch gh pr status --record (AC13)', () => {
  const cli = (args: string[]) => orch(store.home, tmpdir(), args, shim.env);

  it('records the merge without a token and leaves the job unowned', () => {
    const t = ticket();
    const job = finished(t);
    githubMerged(job);
    expect(cli(['gh', 'pr', 'status', job.id, '--record', '--token', 'x']).code).toBe(2);
    expect(payloads(job, 'pr.merged')).toEqual([]);
    const r = cli(['--json', 'gh', 'pr', 'status', job.id, '--record']);
    expect(r.code, r.err).toBe(0);
    const out = json<PrStatusResult>(r);
    expect(out).toMatchObject({ prState: 'merged', recorded: true });
    expect(out.message).toContain('Ticket 0001 is done.');
    expect(getJob(store.db, job.id)).toMatchObject({
      prState: 'merged',
      ownerSession: null,
      ownerToken: null,
    });
    expect(payloads(job, 'pr.merged')).toMatchObject([
      { ok: true, verified: true, mergeCommit: MERGE_COMMIT, source: SOURCE },
    ]);
    expect(events(job, 'pr.merged')[0]?.actor).toMatch(/^orch-refresh-\d+$/);
    expect(status(t)).toBe('done');
    expect(ghCalls('merge')).toEqual([]);
    expect(cli(['gh', '--help']).out).toContain('--record');
  });

  it('is refused on a running job, and --token on a completed job records the same', () => {
    const running = finished(undefined, { stage: 'ci', status: 'running' });
    const refused = cli(['gh', 'pr', 'status', running.id, '--record']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('only a finished job or one waiting in needs-human');

    const t = ticket();
    const job = finished(t);
    githubMerged(job);
    const { token } = claimJob(store, job.id, { session: 'tester' });
    const r = cli(['--json', 'gh', 'pr', 'status', job.id, '--token', token]);
    expect(r.code, r.err).toBe(0);
    expect(json<PrStatusResult>(r)).toMatchObject({ prState: 'merged', recorded: true });
    expect(payloads(job, 'pr.merged')).toMatchObject([
      { ok: true, verified: true, source: SOURCE },
    ]);
    expect(status(t)).toBe('done');
  });
});

describe('refusals', () => {
  it('a refused pr.merged after a confirmed one leaves the merge recorded', () => {
    const [job, bare] = [finished(), finished()];
    appendEvent(store.db, job.id, 'pr.merged', { ok: true, mergeCommit: MERGE_COMMIT }, null, NOW);
    appendEvent(store.db, job.id, 'pr.merged', { ok: false, reason: 'refused' }, null, NOW);
    // Confirmed, but no merge commit: not evidence for either reader.
    appendEvent(store.db, bare.id, 'pr.merged', { ok: true }, null, NOW);
    expect(mergeRecordedFor(store.db, [job.id, bare.id])).toEqual(new Set([job.id]));
    expect(mergeEvidence(store.db, job.id)).toMatchObject({ mergeCommit: MERGE_COMMIT });
    expect(mergeEvidence(store.db, bare.id)).toBeNull();
  });

  it('a job without a PR is refused as before', () => {
    const job = finished(undefined, { prUrl: null });
    expect(() => refresh(job)).toThrow(ValidationError);
  });
});
