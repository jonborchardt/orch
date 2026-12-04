/**
 * A PR head with no checks in a repository that runs CI on pull requests: GitHub dropped the
 * event. `orch gh ci` closes and reopens the PR once per head, waits a fresh grace window, and
 * escalates `dropped` with a re-trigger choice on a second miss (ticket 0355).
 */
import { describe, expect, it } from 'vitest';
import { CI_GRACE_POLLS } from '../src/core/ci.ts';
import { ValidationError } from '../src/core/errors.ts';
import { allowedActions, dashboardAction } from '../src/ops/actions.ts';
import { resumeFactoryJob } from '../src/ops/factory.ts';
import { detail } from '../src/server/api.ts';
import { listEvents } from '../src/storage/events.ts';
import { type Ctx, deliverPr, fastBuild, go, head, SESSION, start, startFast } from './drive.ts';
import { gitIn, SHIM_BASE_SHA } from './helpers.ts';
import {
  store,
  clone,
  shim,
  run,
  checks,
  reconcile,
  job,
  observed,
  ghCalls,
} from './ci-fixture.ts';

/** A fast job in ci, running, whose PR head GitHub reports no checks for. */
function inCi(): Ctx & { sha: string } {
  const c = startFast(store, clone);
  fastBuild(store, c);
  go(store, c, 'start');
  deliverPr(store, c);
  go(store, c, 'start');
  return { ...c, sha: head(c.wt) };
}

const events = (c: Ctx, type: string) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === type);
const retriggered = (c: Ctx) => events(c, 'ci.retriggered').map((e) => e.payload);
const prUrl = (c: Ctx) => job(c).prUrl ?? '';
const writes = (): [number, number] => [ghCalls('close').length, ghCalls('reopen').length];
/** The first `CI_GRACE_POLLS - 1` observations of a grace window: all pending. */
function grace(c: Ctx): void {
  for (let i = 1; i < CI_GRACE_POLLS; i++) {
    expect(reconcile(c)).toMatchObject({ outcome: 'pending', action: 'wait' });
  }
}
/** The session that picks the job up after a dashboard action. */
function pickUp(c: Ctx): Ctx {
  const r = resumeFactoryJob(store, c.id, { source: 'cli', session: SESSION, force: true });
  const again = { ...c, token: r.token };
  go(store, again, 'start');
  return again;
}
/** Same commit everywhere: PR head, worktree HEAD, origin/<branch>, and every CI event. */
function pinned(c: Ctx & { sha: string }): void {
  const branch = job(c).branch ?? '';
  expect(head(c.wt)).toBe(c.sha);
  expect(gitIn(clone, 'ls-remote', '--heads', 'origin', branch).split(/\s+/)[0]).toBe(c.sha);
  expect(events(c, 'branch.pushed')).toHaveLength(1);
  // The rollup `gh pr create` recorded carries no outcome and no head; every reconciliation does.
  const reconciled = observed(c).filter((e) => e.payload['outcome'] !== undefined);
  for (const e of [...reconciled, ...events(c, 'ci.retriggered')]) {
    expect(e.payload['head']).toBe(c.sha);
  }
}

describe('ci stage: a CI event GitHub dropped', () => {
  it('re-triggers once when the base tip has checks, and completes when the run appears', () => {
    const c = inCi();
    checks(SHIM_BASE_SHA, [run('test', 'success')]);
    grace(c);
    expect(writes()).toEqual([0, 0]);
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'pending', action: 'wait', head: c.sha });
    expect(r.reason).toContain('GitHub created no run for this commit');
    expect(ghCalls('close').map((x) => x[2])).toEqual([prUrl(c)]);
    expect(ghCalls('reopen').map((x) => x[2])).toEqual([prUrl(c)]);
    expect(retriggered(c)).toEqual([{ head: c.sha, ok: true, error: null, source: 'auto' }]);
    expect(job(c)).toMatchObject({ stage: 'ci', status: 'running', ciStatus: 'pending' });

    checks(c.sha, [run('test', 'success')]);
    expect(reconcile(c)).toMatchObject({ outcome: 'passing', action: 'complete', head: c.sha });
    expect(job(c).stage).toBe('completed');
    expect(writes()).toEqual([1, 1]);
    pinned(c);
  });

  it('escalates dropped on a second miss, and the dashboard choice re-triggers and resumes at ci', () => {
    let c = inCi();
    checks(SHIM_BASE_SHA, [run('test', 'success')]);
    grace(c);
    expect(reconcile(c)).toMatchObject({ outcome: 'pending', action: 'wait' });
    // A fresh grace window after the re-trigger, then the second miss.
    grace(c);
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'dropped', action: 'escalate', ciStatus: 'none' });
    expect(r.polls).toBe(2 * CI_GRACE_POLLS);
    expect(r.reason).toContain('GitHub created no run for this commit');
    expect(r.reason).not.toContain('resume --to completed');
    expect(job(c)).toMatchObject({ stage: 'needs-human', returnStage: 'ci', ciStatus: 'none' });
    expect(events(c, 'job.blocked').at(-1)?.payload['choices']).toEqual([
      { kind: 'retrigger-ci', label: 'Re-trigger CI' },
      { kind: 'cancel', label: 'Cancel' },
    ]);
    expect(writes()).toEqual([1, 1]);
    expect(retriggered(c)).toHaveLength(1);
    pinned(c);

    // The detail view offers the choice, and the action list follows the pure rule.
    const view = detail(store, c.id);
    expect(view.actions).toContain('retrigger-ci');
    expect(view.choices?.[0]).toMatchObject({
      kind: 'retrigger-ci',
      action: 'retrigger-ci',
      available: true,
    });
    expect(view.blocker?.summary).toBe('GitHub created no run for the PR head');

    // A reopen GitHub refuses leaves the job waiting and the PR closed; the error is the
    // response, and it names the one step that works: reopen on GitHub, then Resume at CI.
    shim.write({ fail: 'pr reopen' });
    expect(() => dashboardAction(store, c.id, { action: 'retrigger-ci' })).toThrow(
      /CI was not re-triggered: gh pr reopen failed.*The PR is left closed: reopen it on GitHub, then Resume at CI\./,
    );
    expect(job(c)).toMatchObject({ stage: 'needs-human', returnStage: 'ci', prState: 'closed' });
    expect(retriggered(c).at(-1)).toMatchObject({ ok: false, source: 'dashboard' });
    // The PR stayed closed: nothing offers the re-trigger, and the action makes no GitHub write.
    shim.write({ fail: undefined });
    const closedView = detail(store, c.id);
    expect(closedView.actions).not.toContain('retrigger-ci');
    expect(closedView.choices?.find((x) => x.kind === 'retrigger-ci')?.available).not.toBe(true);
    const before = writes();
    expect(() => dashboardAction(store, c.id, { action: 'retrigger-ci' })).toThrow(ValidationError);
    expect(writes()).toEqual(before);
    // The person reopens it on GitHub and resumes at CI; the next read escalates dropped again,
    // this time with the PR open.
    const st = shim.read();
    shim.write({ prs: st.prs.map((p) => ({ ...p, state: 'OPEN' })) });
    dashboardAction(store, c.id, { action: 'approve', to: 'ci' });
    c = { ...pickUp(c), sha: c.sha };
    expect(reconcile(c)).toMatchObject({ outcome: 'dropped', action: 'escalate' });
    expect(writes()).toEqual(before);
    expect(detail(store, c.id).actions).toContain('retrigger-ci');

    // Answering the choice: one more close and reopen, then ci pending.
    const answered = dashboardAction(store, c.id, { action: 'answer', choice: 0 });
    expect(answered.message).toContain('returned to ci');
    expect(writes()).toEqual([before[0] + 1, before[1] + 1]);
    expect(retriggered(c).at(-1)).toEqual({
      head: c.sha,
      ok: true,
      error: null,
      source: 'dashboard',
    });
    expect(job(c)).toMatchObject({ stage: 'ci', status: 'pending' });

    // Another miss after a fresh grace window escalates again; orch never re-triggers twice.
    c = { ...pickUp(c), sha: c.sha };
    const after = writes();
    grace(c);
    expect(reconcile(c)).toMatchObject({ outcome: 'dropped', action: 'escalate' });
    expect(writes()).toEqual(after);

    // The direct action does the same as the choice.
    dashboardAction(store, c.id, { action: 'retrigger-ci' });
    expect(writes()).toEqual([after[0] + 1, after[1] + 1]);
    expect(job(c)).toMatchObject({ stage: 'ci', status: 'pending' });
    pinned(c);
  });

  it('takes the newest merged PR as evidence when the base tip has no checks', () => {
    const c = inCi();
    const merged = 'feed'.repeat(10);
    const st = shim.read();
    shim.write({
      prs: [
        ...st.prs,
        {
          number: 90,
          url: 'https://github.com/acme/alpha/pull/90',
          state: 'MERGED',
          baseRefName: 'main',
          headRefName: 'gone',
          headRefOid: merged,
        },
      ],
    });
    checks(merged, [run('test', 'success')]);
    grace(c);
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'pending', action: 'wait' });
    expect(r.reason).toContain('the newest PR merged into main has checks');
    expect(writes()).toEqual([1, 1]);
    expect(retriggered(c)).toMatchObject([{ head: c.sha, ok: true }]);
  });

  it('a re-trigger that fails escalates in the same call and is never tried again', () => {
    const c = inCi();
    checks(SHIM_BASE_SHA, [run('test', 'success')]);
    grace(c);
    shim.write({ fail: 'pr close' });
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'dropped', action: 'escalate', ciStatus: 'none' });
    expect(r.reason).toContain('GitHub created no run for this commit');
    expect(r.reason).toContain('gh pr close failed: shim: simulated failure');
    expect(retriggered(c)).toMatchObject([{ head: c.sha, ok: false, source: 'auto' }]);
    expect(ghCalls('reopen')).toHaveLength(0);
    expect(job(c).stage).toBe('needs-human');

    expect(r.reason).toContain('Re-trigger and retry from the dashboard (Re-trigger CI)');
    expect(events(c, 'job.blocked').at(-1)?.payload['choices']).toMatchObject([
      { kind: 'retrigger-ci' },
      { kind: 'cancel' },
    ]);

    // A PR that comes back at another head does not count either.
    const d = inCi();
    grace(d);
    // GitHub answers the re-read after the reopen with another head.
    const moved = 'dead'.repeat(10);
    shim.write({ fail: undefined, reopenPatch: { headRefName: 'elsewhere', headRefOid: moved } });
    const m = reconcile(d);
    expect(m).toMatchObject({ outcome: 'dropped', action: 'escalate', head: d.sha });
    expect(m.reason).toContain(`the PR head is ${moved.slice(0, 7)} after reopening`);
    expect(retriggered(d)).toMatchObject([{ head: d.sha, ok: false }]);
    expect(m.reason).toContain('Re-trigger and retry from the dashboard (Re-trigger CI)');
  });

  it('a reopen that fails leaves the PR closed: no dashboard hint, no retrigger-ci choice', () => {
    const c = inCi();
    checks(SHIM_BASE_SHA, [run('test', 'success')]);
    grace(c);
    shim.write({ fail: 'pr reopen' });
    const r = reconcile(c);
    shim.write({ fail: undefined });
    expect(r).toMatchObject({ outcome: 'dropped', action: 'escalate', ciStatus: 'none' });
    expect(r.reason).toContain('GitHub created no run for this commit');
    expect(r.reason).toContain('gh pr reopen failed (the PR is closed now)');
    expect(r.reason).toContain('The PR is closed: reopen it on GitHub, then resume --to ci.');
    expect(r.reason).not.toContain('dashboard');
    expect(writes()).toEqual([1, 1]);
    expect(retriggered(c)).toMatchObject([{ head: c.sha, ok: false, source: 'auto' }]);
    expect(job(c)).toMatchObject({ stage: 'needs-human', returnStage: 'ci', prState: 'closed' });

    // Nothing offers the re-trigger `retriggerCi` would refuse: not the recorded choices, not
    // the detail view's, not the action list; the action itself makes no GitHub write.
    const kinds = (list: unknown): unknown[] =>
      ((list ?? []) as { kind: unknown }[]).map((x) => x.kind);
    expect(kinds(events(c, 'job.blocked').at(-1)?.payload['choices'])).not.toContain(
      'retrigger-ci',
    );
    const view = detail(store, c.id);
    expect(kinds(view.choices)).not.toContain('retrigger-ci');
    expect(view.actions).not.toContain('retrigger-ci');
    expect(() => dashboardAction(store, c.id, { action: 'retrigger-ci' })).toThrow(ValidationError);
    expect(writes()).toEqual([1, 1]);
  });

  it('refuses the action for a job not escalated from ci, without a GitHub write', () => {
    const c = start(store, clone);
    go(store, c, 'escalate', 'a question');
    const before = job(c);
    expect(allowedActions(before, false)).not.toContain('retrigger-ci');
    expect(() => dashboardAction(store, c.id, { action: 'retrigger-ci' })).toThrow(ValidationError);
    expect(job(c)).toMatchObject({ stage: 'needs-human', revision: before.revision });
    expect(shim.read().calls.filter((x) => x[0] === 'pr')).toHaveLength(0);
  });
});
