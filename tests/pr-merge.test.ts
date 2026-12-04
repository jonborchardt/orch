/**
 * The dashboard's human Merge and Refresh PR: merge only the verified head of a PR orch marked
 * ready, after GitHub confirms it; refresh records the PR's state, and on a finished job a merge a
 * person made on GitHub (tests/refresh-merged.test.ts). Nothing changes stage, status, or the CI
 * verdict, and nothing merges unless asked.
 */
import { existsSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { ValidationError } from '../src/core/errors.ts';
import { dashboardAction } from '../src/ops/actions.ts';
import { resumeFactoryJob } from '../src/ops/factory.ts';
import { prStatus } from '../src/ops/github.ts';
import { detail } from '../src/server/api.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, recordCi, transitionJob } from '../src/storage/jobs.ts';
import { addTicket, showTicket, ticketHistory } from '../src/ops/tickets.ts';
import { type Ctx, deliverPr, fastBuild, go, head, start, startFast, toCi } from './drive.ts';
import { checks, clone, ghCalls, job, reconcile, run, shim, store } from './ci-fixture.ts';
import { SHIM_BASE_SHA, TREE_MATCHES } from './helpers.ts';

const URL = 'https://github.com/acme/alpha/pull/1';
const events = (c: Ctx, type: string) =>
  listEvents(store.db, c.id, 1000)
    .filter((e) => e.type === type)
    .map((e) => e.payload);
const editPr = (patch: Record<string, unknown>) => {
  const st = shim.read();
  st.prs[0] = { ...st.prs[0], ...patch };
  shim.write({ prs: st.prs });
};
const merge = (c: Ctx) => dashboardAction(store, c.id, { action: 'merge', force: true });
const refresh = (c: Ctx) => dashboardAction(store, c.id, { action: 'refresh-pr', force: true });
const verdict = (c: Ctx) => {
  const j = job(c);
  return { stage: j.stage, status: j.status, ciHead: j.ciHead, ciStatus: j.ciStatus };
};

/** Driven through `orch gh ci` to completion on a passing verdict, with the PR marked ready. */
function completed(): { c: Ctx; sha: string } {
  const c = start(store, clone);
  toCi(store, c);
  const sha = head(c.wt);
  checks(sha, [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ action: 'complete', ready: 'marked' });
  return { c, sha };
}

describe('dashboard merge', () => {
  it('merges the verified head of a ready PR, recording pr.merged and nothing else', () => {
    const { c, sha } = completed();
    expect(detail(store, c.id).actions).toEqual(['merge', 'refresh-pr', 'archive']);
    expect(detail(store, c.id).prPhase).toBe('ready-to-merge');
    const before = verdict(c);
    // Finishing released the job, so the dashboard claims it without a forced takeover.
    expect(job(c).ownerToken).toBeNull();
    const r = dashboardAction(store, c.id, { action: 'merge' });
    expect(r.message).toContain(`Merged ${URL}`);
    expect(ghCalls('merge')).toEqual([['pr', 'merge', URL, '--merge', '--match-head-commit', sha]]);
    expect(job(c).prState).toBe('merged');
    expect(verdict(c)).toEqual(before);
    expect(before).toEqual({
      stage: 'completed',
      status: 'completed',
      ciHead: sha,
      ciStatus: 'passing',
    });
    // The evidence is what GitHub confirmed after the merge, not the command's exit status.
    expect(events(c, 'pr.merged')).toEqual([
      {
        head: sha,
        ok: true,
        error: null,
        mergeCommit: 'c'.repeat(40),
        verifiedHead: sha,
        verified: true,
        reason: null,
        ...TREE_MATCHES,
        baseSha: SHIM_BASE_SHA,
        base: 'main',
        prUrl: URL,
        ticketId: null,
      },
    ]);
    expect(detail(store, c.id).prPhase).toBe('merged');
    // The verified merge removed the clean worktree and kept the branch.
    expect(job(c).worktreePath).toBeNull();
    expect(existsSync(c.wt)).toBe(false);
    expect(job(c).branch).not.toBeNull();
    expect(detail(store, c.id).actions).toEqual(['archive']);
    // The dashboard's episode released the job again.
    expect(job(c)).toMatchObject({ ownerSession: null, ownerToken: null });
  });

  it('refuses without merging when GitHub or the record does not back the verified head', () => {
    const { c, sha } = completed();
    const refused = (advice?: RegExp) => {
      expect(() => merge(c)).toThrow(ValidationError);
      if (advice) expect(() => merge(c)).toThrow(advice);
      expect(ghCalls('merge')).toHaveLength(0);
      expect(job(c).prState).toBe('ready');
    };
    // The recorded verdict is not passing (refused before GitHub is asked). A finished job has no
    // lease, so a later write claims it first.
    const { token } = claimJob(store, c.id, { session: 'tester' });
    recordCi(store, c.id, { token, ciStatus: 'pending', head: sha });
    expect(detail(store, c.id).actions).not.toContain('merge');
    refused();
    recordCi(store, c.id, { token, ciStatus: 'passing', head: sha });
    // GitHub says draft, then not mergeable, then a different head.
    // Each refusal says what a human can do about that cause.
    editPr({ isDraft: true });
    refused(/draft on GitHub; mark it ready there, then Refresh PR/);
    editPr({ isDraft: false, mergeable: 'CONFLICTING' });
    refused(/CONFLICTING; resolve the conflict on GitHub/);
    editPr({ mergeable: 'UNKNOWN' });
    refused(/UNKNOWN \(still computing\); try Merge again shortly/);
    editPr({ mergeable: 'MERGEABLE', headRefOid: '0'.repeat(40) });
    const { bare } = shim.read();
    shim.write({ bare: undefined });
    refused(/not the verified .*review and merge them on GitHub/);
    shim.write({ bare });
    expect(events(c, 'pr.merged')).toEqual([]);

    // Not completed, then completed by a human close-out.
    const d = start(store, clone);
    toCi(store, d);
    checks('*', []);
    expect(() => merge(d)).toThrow(ValidationError);
    for (let i = 0; i < 10 && job(d).stage === 'ci'; i++) reconcile(d);
    expect(job(d).stage).toBe('needs-human');
    resumeFactoryJob(store, d.id, {
      source: 'cli',
      session: 'human-decided',
      to: 'completed',
      force: true,
    });
    expect(job(d).stage).toBe('completed');
    expect(detail(store, d.id).actions).not.toContain('merge');
    expect(() => merge(d)).toThrow(ValidationError);
    expect(ghCalls('merge')).toHaveLength(0);
  });

  it('a merge GitHub refuses is recorded with its message and leaves the PR ready', () => {
    const { c, sha } = completed();
    shim.write({ fail: 'pr merge' });
    expect(() => merge(c)).toThrow(/gh pr merge failed: shim: simulated failure/);
    expect(ghCalls('merge')).toHaveLength(1);
    expect(job(c).prState).toBe('ready');
    expect(events(c, 'pr.merged')).toEqual([
      { head: sha, ok: false, error: 'shim: simulated failure' },
    ]);
  });
});

describe('refresh PR', () => {
  it('records the PR state on a completed job, and a merge made on GitHub as merge evidence', () => {
    const { c, sha } = completed();
    const completedAt = job(c).completedAt;
    // orch gh pr status --token on a completed job keeps the verdict (fix 5a).
    editPr({ state: 'CLOSED' });
    const { token } = claimJob(store, c.id, { session: 'tester' });
    const s = prStatus(store, c.id, { token });
    expect(s.recorded).toBe(true);
    expect(job(c)).toMatchObject({ prState: 'closed', ciHead: sha, ciStatus: 'passing' });
    // GitHub's mergeable answer is recorded too (it backs Fix merge conflicts).
    expect(events(c, 'pr.observed').at(-1)).toEqual({
      state: 'closed',
      head: sha,
      mergeable: 'MERGEABLE',
    });
    // Merged on GitHub by hand: Refresh PR records the merge, not only the state.
    editPr({ state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } });
    expect(detail(store, c.id).actions).toContain('refresh-pr');
    refresh(c);
    expect(job(c)).toMatchObject({
      prState: 'merged',
      ciHead: sha,
      ciStatus: 'passing',
      completedAt,
    });
    expect(events(c, 'pr.merged')).toMatchObject([
      { ok: true, head: sha, verified: true, source: 'refresh-pr' },
    ]);
    expect(events(c, 'pr.observed')).toHaveLength(1);
    expect(detail(store, c.id).actions).not.toContain('refresh-pr');
    expect(ghCalls('merge')).toHaveLength(0);
  });

  it('on a ci escalation, a refresh that observes the merge makes accept-delivery available', () => {
    const e = start(store, clone);
    toCi(store, e);
    const sha = head(e.wt);
    checks(sha, [run('test', null, 'queued')]);
    expect(reconcile(e)).toMatchObject({ action: 'wait' });
    transitionJob(store, e.id, 'escalate', { token: e.token, reason: 'a human looks at it' });
    expect(job(e)).toMatchObject({ stage: 'needs-human', returnStage: 'ci', ciStatus: 'pending' });
    expect(detail(store, e.id).actions).not.toContain('accept-delivery');
    expect(detail(store, e.id).actions).toContain('refresh-pr');
    editPr({ state: 'CLOSED' });
    dashboardAction(store, e.id, { action: 'refresh-pr' });
    expect(job(e).prState).toBe('closed');
    editPr({ state: 'MERGED' });
    dashboardAction(store, e.id, { action: 'refresh-pr' });
    expect(job(e)).toMatchObject({ prState: 'merged', stage: 'needs-human', ciStatus: 'pending' });
    expect(detail(store, e.id).actions).toContain('accept-delivery');
  });

  it('a merge at another head found in needs-human: Accept delivery, then one Refresh PR', () => {
    const ticketId = addTicket(store, { title: 'Export CSV', repo: clone }).id;
    const e = startFast(store, clone, ticketId);
    fastBuild(store, e);
    go(store, e, 'start');
    deliverPr(store, e);
    go(store, e, 'start');
    const sha = head(e.wt);
    checks(sha, [run('test', null, 'queued')]);
    expect(reconcile(e)).toMatchObject({ action: 'wait' });
    transitionJob(store, e.id, 'escalate', { token: e.token, reason: 'a human looks at it' });
    // Someone pushed on top and merged on GitHub.
    const other = '0'.repeat(40);
    shim.write({ bare: undefined });
    editPr({ state: 'MERGED', headRefOid: other, mergeCommit: { oid: 'c'.repeat(40) } });
    // The message names the next step: the ticket is not closed under an unfinished job.
    expect(dashboardAction(store, e.id, { action: 'refresh-pr' }).message).toMatch(
      /as merged\. The job awaits a decision: Accept delivery completes it, then Refresh PR closes the ticket\./,
    );
    expect(job(e)).toMatchObject({ prState: 'merged', stage: 'needs-human' });
    expect(events(e, 'pr.merged')).toEqual([]);
    expect(showTicket(store, ticketId).ticket.status).toBe('in-progress');
    dashboardAction(store, e.id, { action: 'accept-delivery', reason: 'merged by hand' });
    expect(job(e).stage).toBe('completed');
    expect(detail(store, e.id).actions).toContain('refresh-pr');
    dashboardAction(store, e.id, { action: 'refresh-pr', force: true });
    expect(job(e)).toMatchObject({ stage: 'completed', status: 'completed', prState: 'merged' });
    const marked = { verified: false, source: 'refresh-pr', head: other };
    expect(events(e, 'pr.merged')).toMatchObject([marked]);
    const t = showTicket(store, ticketId);
    expect(t.ticket.status).toBe('done');
    expect(
      ticketHistory(store, ticketId)
        .filter((x) => x.type === 'ticket.completed')
        .map((x) => x.payload),
    ).toMatchObject([marked]);
    expect(ghCalls('merge')).toHaveLength(0);
  });
});
