/**
 * Opt-in base-merge-ci, end to end (ticket 0457, decision
 * 2026-12-10-ci-proves-clean-disjoint-base-merge): a ci-authority job, real repositories,
 * `integrateBase`, and the `gh` shim. Off, the delivery gate asks for a run as before; on, a
 * clean, expected, disjoint base merge is pushed without one, and build and approve never are.
 */
import { describe, expect, it } from 'vitest';

import { planJob } from '../../src/ops/factory.ts';
import { pushBranch } from '../../src/ops/github.ts';
import { showVerification } from '../../src/ops/verify.ts';
import { detail } from '../../src/server/api.ts';
import {
  approvedInPr,
  enable,
  expectedMove,
  integrateClean,
  reviewed,
  runCount,
  skips,
  store,
} from '../base-merge-ci-fixture.ts';
import { add, go, head, verify } from '../drive.ts';

const NO_RUN = /No valid verification run for HEAD/;

describe('base-merge-ci: a clean, expected, disjoint base merge in pr', () => {
  it('setting absent: orch gh push is refused until orch verify runs', () => {
    const c = approvedInPr();
    expectedMove();
    integrateClean(c);
    expect(showVerification(store, c.id)).toMatchObject({ valid: false, skip: null });
    expect(() => pushBranch(store, c.id, { token: c.token })).toThrow(NO_RUN);
    // Not opted in: the refusal is the one it always was, with no word on base-merge-ci.
    expect(() => pushBranch(store, c.id, { token: c.token })).toThrow(/Run orch verify \S+\.$/);
    expect(showVerification(store, c.id)?.skipRefused).toBeNull();
    const runs = runCount(c);
    expect(verify(store, c)).toMatchObject({ status: 'passed', reused: false });
    expect(runCount(c)).toBe(runs + 1);
    expect(pushBranch(store, c.id, { token: c.token }).pushed).toBe(true);
    expect(skips(c)).toEqual([]);
  });

  it('setting on: pushed without a new run, one verification.skipped, and orch verify reports it', () => {
    const c = approvedInPr();
    const h1 = head(c.wt);
    enable();
    const tip = expectedMove();
    const h2 = integrateClean(c);
    const runs = runCount(c);
    const run = showVerification(store, c.id)?.run?.id;
    const skip = { run, fromHead: h1, head: h2, baseSha: tip };

    const status = showVerification(store, c.id);
    expect(status).toMatchObject({ valid: false, skip });
    // The plan lists no orch verify, and says why.
    const plan = planJob(store, c.id);
    expect(plan.commands.some((x) => x.startsWith('orch verify'))).toBe(false);
    expect(plan.reason).toContain(`verification run #${String(run)} for ${h1.slice(0, 7)} stands`);

    // Before the push, the job page already names the run that stands (no event exists yet).
    expect(skips(c)).toEqual([]);
    expect(detail(store, c.id).verificationSkip).toBe(
      `Local verification run #${String(run)} at ${h1.slice(0, 7)}, before a clean merge of the ` +
        `base (${tip.slice(0, 7)}) that touched none of the job's files; no local run at the ` +
        `integrated head ${h2.slice(0, 7)}, where GitHub CI has no result yet.`,
    );

    // orch verify starts nothing and names the run that stands.
    // Not a reuse: no run is valid for HEAD (decision record: no run is reused for another
    // tree), so `reused` stays false and the hint says no run was made for it.
    const told = verify(store, c);
    expect(told).toMatchObject({ status: 'passed', runId: run, reused: false, skipped: skip });
    expect(told.hint).toBe(
      `No run was made for HEAD ${h2.slice(0, 7)}: run #${String(run)} is for ${h1.slice(0, 7)}, ` +
        'the commit before a clean base merge, and stands for delivery (base-merge-ci); GitHub CI ' +
        'on HEAD is the proof.',
    );
    expect(runCount(c)).toBe(runs);

    expect(pushBranch(store, c.id, { token: c.token })).toMatchObject({
      pushed: true,
      head: h2,
      skipped: skip,
    });
    // Once per head, whatever is called again.
    expect(pushBranch(store, c.id, { token: c.token }).pushed).toBe(false);
    expect(status?.skip?.integration).toEqual(expect.any(Number));
    expect(skips(c).map((e) => e.payload)).toEqual([
      { ...skip, integration: status?.skip?.integration },
    ]);
    expect(runCount(c)).toBe(runs);
  });

  it('setting on, every condition holding: approve still needs a run for HEAD', () => {
    const c = reviewed();
    go(store, c, 'start');
    enable();
    expectedMove();
    integrateClean(c);
    // The rule would skip; only the delivery gate accepts that.
    expect(showVerification(store, c.id)?.skip).not.toBeNull();
    // So the job page does not say the run stands while approve still needs one.
    expect(detail(store, c.id).verificationSkip).toBeNull();
    add(store, c, 'decision.md');
    expect(() => go(store, c, 'complete')).toThrow(NO_RUN);
    expect(planJob(store, c.id).commands).toContain(`orch verify ${c.id} --token <token>`);
    // And there orch verify runs the checks.
    const runs = runCount(c);
    const r = verify(store, c);
    expect(r).toMatchObject({ status: 'passed', reused: false });
    expect(r.skipped).toBeUndefined();
    expect(runCount(c)).toBe(runs + 1);
    expect(go(store, c, 'complete').stage).toBe('pr');
  });
});
