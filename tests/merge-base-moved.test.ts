/**
 * Merge only when the verified head contains the current base (decision
 * 2026-11-24-merge-requires-current-base): GitHub's compare says the base moved after CI passed, so
 * `mergeJob` merges the base into the branch, reopens the completed job into pr, and merges only
 * at the new head once CI passed there. A conflict re-lands, and a disagreement between GitHub and
 * origin or a sibling job on the ticket leaves the job completed. Uses tests/ci-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { WorkflowError } from '../src/core/errors.ts';
import { baseMoveKind } from '../src/core/workflow.ts';
import { dashboardAction } from '../src/ops/actions.ts';
import { resumeFactoryJob } from '../src/ops/factory.ts';
import { mergeJob } from '../src/ops/merge.ts';
import { showTicket } from '../src/ops/tickets.ts';
import { appendEvent, listEvents } from '../src/storage/events.ts';
import {
  baseReopens,
  claimJob,
  createJob,
  getJob,
  reopenJob,
  verifiedMergeCommits,
} from '../src/storage/jobs.ts';
import { listIntegrations } from '../src/storage/verification.ts';
import {
  behind,
  checks,
  clone,
  completed,
  job,
  reconcile,
  run,
  shim,
  store,
} from './ci-fixture.ts';
import { type Ctx, deliverPr, go, head, SESSION, verify } from './drive.ts';
import { commitFile, gitIn } from './helpers.ts';

const reopened = (c: Ctx) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === 'job.reopened');
const merge = (c: Ctx) => mergeJob(store, c.id, { session: 'merger' });
const merges = () => shim.read().calls.filter((x) => x[0] === 'pr' && x[1] === 'merge');

/** Advance main on origin with a commit to `file`. */
function advanceBase(file: string, body = 'upstream\n'): string {
  const sha = commitFile(clone, file, body, `base: ${file}`);
  gitIn(clone, 'push', '-q', 'origin', 'main');
  return sha;
}

describe('merge when the base moved after CI passed', () => {
  it('merges the base in, reopens into pr, and merges only at the new verified head', () => {
    const { c, h1, ticketId } = completed();
    const tip = advanceBase('docs/notes.md');
    behind(h1, 1);

    const r = merge(c);
    expect(r).toMatchObject({ outcome: 'base-moved', code: null });
    expect(merges()).toHaveLength(0);
    expect(job(c)).toMatchObject({ stage: 'pr', status: 'pending', completedAt: null });
    expect(reopened(c)).toHaveLength(1);
    const [newest] = listIntegrations(store.db, c.id);
    expect(newest).toMatchObject({ status: 'merged', fromHead: h1, baseSha: tip });
    const h2 = head(c.wt);
    expect(newest?.resultHead).toBe(h2);
    expect(gitIn(c.wt, 'rev-list', '--parents', '-n', '1', h2).split(' ')).toEqual([h2, h1, tip]);
    // No orch merge is recorded and the shim answers no commit list: the move is external.
    expect(reopened(c)[0]?.payload).toMatchObject({
      fromHead: h1,
      mergeHead: h2,
      baseSha: tip,
      kind: 'external',
    });
    expect(r.reason).toContain(h2.slice(0, 7));

    // The ordinary pr and ci stages, as /factory runs them.
    c.token = resumeFactoryJob(store, c.id, { source: 'cli', session: SESSION }).token;
    go(store, c, 'start');
    verify(store, c);
    deliverPr(store, c);
    go(store, c, 'start');
    checks(h2, [run('test', 'success')]);
    expect(reconcile(c)).toMatchObject({ action: 'complete' });
    expect(job(c)).toMatchObject({ stage: 'completed', ciHead: h2 });

    behind(h2, 0);
    expect(merge(c)).toMatchObject({ outcome: 'merged', verified: true, prHead: h2 });
    expect(merges().at(-1)).toContain(h2);
    expect(showTicket(store, ticketId).ticket.status).toBe('done');
  });

  it('a moved base GitHub also reports CONFLICTING re-lands without a reopen', () => {
    const { c, h1 } = completed();
    behind(h1, 1);
    const st = shim.read();
    shim.write({ prs: st.prs.map((p) => ({ ...p, mergeable: 'CONFLICTING' })) });
    const r = merge(c);
    expect(r.outcome).toBe('reland');
    expect(r.relandJob).not.toBeNull();
    expect(reopened(c)).toHaveLength(0);
    expect(job(c).stage).toBe('completed');
  });

  it('GitHub says behind while origin is up to date: error, the job stays completed', () => {
    const { c, h1 } = completed();
    behind(h1, 1);
    const r = merge(c);
    expect(r.outcome).toBe('error');
    expect(r.reason).toMatch(/GitHub and origin disagree/);
    expect(job(c)).toMatchObject({ stage: 'completed', status: 'completed' });
    expect(reopened(c)).toHaveLength(0);
    expect(merges()).toHaveLength(0);
  });

  it('a sibling unfinished job on the ticket: reopen-refused, nothing integrated', () => {
    const { c, h1, ticketId } = completed();
    advanceBase('docs/notes.md');
    behind(h1, 1);
    const sibling = createJob(store, {
      title: 'Another try',
      description: 'Request',
      repo: job(c).repo,
      repoPath: clone,
      baseBranch: 'main',
      ticketId,
    });
    const before = listIntegrations(store.db, c.id).length;
    const r = merge(c);
    expect(r).toMatchObject({ outcome: 'blocked', code: 'reopen-refused' });
    expect(r.reason).toContain(sibling.id);
    expect(job(c)).toMatchObject({ stage: 'completed', status: 'completed' });
    expect(listIntegrations(store.db, c.id)).toHaveLength(before);
    expect(reopened(c)).toHaveLength(0);
    // The storage function refuses it too, in its own transaction, never as a SQLite error.
    const { token } = claimJob(store, c.id, { session: 'merger' });
    const ctx = { reason: 'main moved', mergeHead: h1, baseSha: h1, kind: 'external' as const };
    expect(() => reopenJob(store, c.id, { token }, ctx)).toThrow(WorkflowError);
    expect(() => reopenJob(store, c.id, { token }, ctx)).toThrow(sibling.id);
  });

  it("the dashboard's Merge returns a message and leaves the job in pr", () => {
    const { c, h1 } = completed();
    advanceBase('docs/notes.md');
    behind(h1, 1);
    const r = dashboardAction(store, c.id, { action: 'merge' });
    expect(r.message).toMatch(/merge commit [0-9a-f]{7}/);
    expect(r.message).toContain(`/factory ${c.id}`);
    expect(getJob(store.db, c.id)).toMatchObject({ stage: 'pr', status: 'pending' });
    expect(merges()).toHaveLength(0);
  });

  it("a base moved by another job's verified merge is reopened as expected", () => {
    const { c, h1 } = completed();
    const tip = advanceBase('docs/notes.md');
    behind(h1, 1);
    // Another job of the same repository merged at `tip`, verified (decision
    // 2026-12-02-expected-base-moves-have-their-own-budget).
    const other = createJob(store, {
      title: 'Other',
      description: 'Request',
      repo: job(c).repo,
      repoPath: clone,
      baseBranch: 'main',
    });
    const evidence = { ok: true, verified: true, mergeCommit: tip };
    appendEvent(store.db, other.id, 'pr.merged', evidence, null, '');
    const parent = gitIn(clone, 'rev-parse', `${tip}~1`);
    const api = shim.read().api;
    shim.write({
      api: {
        ...api,
        [`repos/acme/alpha/compare/${h1}...main`]: {
          ahead_by: 1,
          commits: [{ sha: tip, parents: [{ sha: parent }] }],
        },
      },
    });
    expect(merge(c)).toMatchObject({ outcome: 'base-moved' });
    expect(reopened(c)[0]?.payload).toMatchObject({ kind: 'expected' });
    expect(baseReopens(store.db, c.id)).toEqual({ expected: 1, external: 0 });
  });

  it('a malformed compare answer (a null commit) is external, never a crash', () => {
    const { c, h1 } = completed();
    advanceBase('docs/notes.md');
    behind(h1, 1);
    const compare = `repos/acme/alpha/compare/${h1}...main`;
    shim.write({ api: { ...shim.read().api, [compare]: { ahead_by: 1, commits: [null] } } });
    expect(merge(c)).toMatchObject({ outcome: 'base-moved' });
    expect(reopened(c)[0]?.payload).toMatchObject({ kind: 'external' });
  });

  it('counts a job.reopened without kind (recorded before kinds) as external', () => {
    const { c } = completed();
    appendEvent(store.db, c.id, 'job.reopened', { reason: 'old' }, null, '');
    appendEvent(store.db, c.id, 'job.reopened', { reason: 'odd', kind: 'other' }, null, '');
    appendEvent(store.db, c.id, 'job.reopened', { reason: 'new', kind: 'expected' }, null, '');
    expect(baseReopens(store.db, c.id)).toEqual({ expected: 1, external: 2 });
  });

  it('reads only verified, successful merges of the same repository', () => {
    const { c } = completed();
    const add = (repo: string, payload: Record<string, unknown>) => {
      const j = createJob(store, {
        title: 'Other',
        description: 'Request',
        repo,
        repoPath: clone,
        baseBranch: 'main',
      });
      appendEvent(store.db, j.id, 'pr.merged', payload, null, '');
    };
    add(job(c).repo, { ok: true, verified: true, mergeCommit: 'aaa' });
    add(job(c).repo, { ok: true, verified: false, mergeCommit: 'bbb' });
    add(job(c).repo, { ok: false, verified: true, mergeCommit: 'ccc' });
    add('github.com/acme/beta', { ok: true, verified: true, mergeCommit: 'ddd' });
    const set = verifiedMergeCommits(store.db, job(c).repo);
    expect([...set].filter((s) => ['aaa', 'bbb', 'ccc', 'ddd'].includes(s))).toEqual(['aaa']);
    // So a base whose one first-parent commit is any of the others is external.
    for (const sha of ['bbb', 'ccc', 'ddd']) {
      expect(baseMoveKind({ commits: [{ sha, parents: ['x'] }], aheadBy: 1 }, set), sha).toBe(
        'external',
      );
    }
  });
});
