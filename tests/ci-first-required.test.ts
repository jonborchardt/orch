/**
 * `verification.authority: "ci"` needs GitHub-required checks on the base branch (ticket 0366):
 * with none required, or settings that cannot be read, `reconcileCi` escalates `unconfirmed` on
 * the first observation whatever the reported checks say; with a required list it proceeds.
 */
import { describe, expect, it } from 'vitest';
import { resumeFactoryJob } from '../src/ops/factory.ts';
import {
  add,
  approve,
  type Ctx,
  deliverPr,
  go,
  head,
  passRound,
  SESSION,
  start,
  toReview,
  useCiAuthority,
  verdict,
} from './drive.ts';
import {
  checks,
  clone,
  eventTypes,
  job,
  observed,
  reconcile,
  run,
  shim,
  store,
} from './ci-fixture.ts';

/** A ci-authority job in its pre-review ci pass, running, with the shim's settings patched. */
function toPreReviewCi(settings: Parameters<typeof shim.write>[0]): Ctx {
  useCiAuthority(clone);
  shim.write(settings);
  const c = start(store, clone);
  toReview(store, c);
  go(store, c, 'start');
  deliverPr(store, c);
  go(store, c, 'start');
  return c;
}

const resume = (c: Ctx, to: 'review' | 'approve' | 'completed'): Ctx => ({
  ...c,
  token: resumeFactoryJob(store, c.id, { source: 'cli', session: SESSION, to, force: true }).token,
});

describe('authority ci: required checks on the base branch', () => {
  it('escalates when GitHub requires no checks, though the reported check passed', () => {
    const c = toPreReviewCi({ protection: null });
    const sha = head(c.wt);
    checks(sha, [run('test', 'success')]);
    const r = reconcile(c);
    expect(r).toMatchObject({ outcome: 'unconfirmed', action: 'escalate', ciStatus: 'pending' });
    expect(job(c)).toMatchObject({
      stage: 'needs-human',
      returnStage: 'ci',
      ciStatus: 'pending',
      ciHead: sha,
    });
    for (const text of [r.reason, String(observed(c).at(-1)?.payload['reason'])]) {
      expect(text).toContain('GitHub requires no checks on main');
      expect(text).toContain('requires the full-suite check(s) on main');
      expect(text).toContain('resumes --to ci');
      expect(text).toContain('verification.authority to local');
    }
    expect(observed(c).at(-1)?.payload).toMatchObject({
      outcome: 'unconfirmed',
      configured: false,
    });
    expect(eventTypes(c)).not.toContain('ci.rerun');
    expect(eventTypes(c)).not.toContain('job.rework');
    expect(job(c).ciRepairs).toBe(0);

    // Not a verdict: no close-out without CI, and review and approval stay refused for the head.
    expect(() => resume(c, 'completed')).toThrow(/required checks are pending/);
    const rv = resume(c, 'review');
    go(store, rv, 'start');
    for (const who of ['security', 'correctness', 'code-quality']) verdict(store, rv, who);
    add(store, rv, `round-${String(job(rv).round)}/consolidated.md`);
    expect(() => go(store, rv, 'complete')).toThrow(/GitHub CI the test gate.*CI is pending/);
    go(store, rv, 'escalate', 'still unconfirmed');
    const ap = resume(rv, 'approve');
    go(store, ap, 'start');
    add(store, ap, 'decision.md');
    expect(() => go(store, ap, 'complete')).toThrow(/GitHub CI the test gate.*CI is pending/);
  });

  it('escalates when the settings cannot be read, and says so', () => {
    // No classic protection (404) and a rulesets read that fails: `requiredChecksFor` is null.
    const c = toPreReviewCi({ protection: null });
    checks(head(c.wt), [run('test', 'success')]);
    shim.write({ fail: 'api repos/acme/alpha/rules' });
    const r = reconcile(c);
    shim.write({ fail: undefined });
    expect(r).toMatchObject({ outcome: 'unconfirmed', action: 'escalate', ciStatus: 'pending' });
    expect(r.reason).toContain('required-check settings for main could not be read');
    expect(r.reason).not.toContain('requires no checks');
    expect(r.reason).toContain('verification.authority to local');
    expect(job(c).stage).toBe('needs-human');
  });

  it('escalates on the first observation, before any check reports', () => {
    const c = toPreReviewCi({ protection: null });
    expect(reconcile(c)).toMatchObject({ outcome: 'unconfirmed', action: 'escalate', polls: 1 });
    expect(job(c)).toMatchObject({ stage: 'needs-human', ciStatus: 'pending' });
  });

  it('proceeds through both passes when a ruleset requires the check', () => {
    const c = toPreReviewCi({
      protection: null,
      rules: [
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: [{ context: 'test' }] },
        },
      ],
    });
    checks(head(c.wt), [run('test', 'success')]);
    expect(reconcile(c)).toMatchObject({ outcome: 'passing', action: 'complete' });
    expect(observed(c).at(-1)?.payload).toMatchObject({ configured: true, required: ['test'] });
    expect(job(c).stage).toBe('review');
    passRound(store, c);
    approve(store, c);
    go(store, c, 'start');
    deliverPr(store, c);
    go(store, c, 'start');
    expect(reconcile(c)).toMatchObject({ outcome: 'passing', action: 'complete' });
    expect(job(c).stage).toBe('completed');
  });
});
