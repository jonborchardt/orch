/**
 * `orch job usage`: measured time per stage visit, per reviewer run, verification, and CI, with
 * the configured models; token counts are reported as not measured, never estimated.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { jobUsage } from '../src/ops/usage.ts';
import { detail } from '../src/server/api.ts';
import {
  claimJob,
  createJob,
  recordReview,
  registerArtifact,
  transitionJob,
} from '../src/storage/jobs.ts';
import { finishRun, startRun } from '../src/storage/verification.ts';
import { json, orch, type TempStore, tempStore, writeArtifact } from './helpers.ts';

let store: TempStore;
beforeEach(() => {
  store = tempStore();
});
afterEach(() => {
  store.cleanup();
});

/** A job driven into a running round-1 review, the way the CLI records it. */
function toReview() {
  const job = createJob(store, {
    title: 'Export CSV',
    description: 'Test request',
    repo: 'github.com/acme/alpha',
    repoPath: '/repos/alpha',
    baseBranch: 'main',
  });
  const { token } = claimJob(store, job.id, { session: 's1' });
  const dir = jobArtifactDir(job.id, store.paths);
  const go = (a: Parameters<typeof transitionJob>[2]) => transitionJob(store, job.id, a, { token });
  const art = (rel: string) => {
    writeArtifact(dir, rel);
    registerArtifact(store, job.id, rel, { token });
  };
  go('start');
  art('spec.md');
  art('spec-review-1.md');
  go('complete');
  go('start');
  art('build.md');
  go('complete');
  go('start');
  art('round-1/simplify-review.md');
  art('round-1/simplify.md');
  go('complete');
  go('start');
  return { job, token, dir, go };
}

describe('jobUsage', () => {
  it('derives stage visits, reviewer runs, and CI counters from the records; tokens are unmeasured', () => {
    const { job, token, dir, go } = toReview();
    for (const r of ['security', 'correctness', 'code-quality']) {
      recordReview(store, job.id, { token, reviewer: r }); // launched, no verdict yet
    }
    for (const r of ['security', 'correctness']) {
      writeArtifact(dir, `round-1/review-${r}.md`);
      recordReview(store, job.id, { token, reviewer: r, verdict: 'pass' });
    }

    const u = jobUsage(store, job.id);
    expect(u.jobId).toBe(job.id);
    expect(u.wallMs).toBeGreaterThanOrEqual(0);
    expect(u.stages.map((v) => [v.stage, v.round, v.endedBy])).toEqual([
      ['spec', 0, 'stage.completed'],
      ['build', 0, 'stage.completed'],
      ['simplify', 1, 'stage.completed'],
      ['review', 1, null],
    ]);
    expect(u.stages[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(u.stages[3]?.durationMs).toBeNull();
    expect(Object.keys(u.stageMs).sort()).toEqual(['build', 'simplify', 'spec']);
    expect(u.reviews.map((r) => [r.reviewer, r.verdict, r.durationMs === null])).toEqual([
      ['security', 'pass', false],
      ['correctness', 'pass', false],
      ['code-quality', null, true],
    ]);
    expect(u.reviews[0]?.configuredModel).toBe('opus');
    expect(u.reviews[1]?.configuredModel).toBe('sonnet');
    expect(u.models['builder']).toBe('opus');
    expect(u.verification).toEqual({ runs: 0, checks: 0, totalMs: 0, waitMs: 0 });
    expect(u.ci).toEqual({ repairs: 0, reruns: 0, observations: 0 });
    expect(u.tokens.measured).toBe(false);
    expect(u.tokens.reason).toContain('not expose');
    expect(u.tokens.reason).toContain('dashboard Usage section');

    // A stage that fails, is escalated, or reworked closes its visit with that event.
    go('fail');
    expect(jobUsage(store, job.id).stages.at(-1)).toMatchObject({
      stage: 'review',
      endedBy: 'stage.failed',
    });
    // The CLI prints the same report.
    const cli = json<{ stages: unknown[]; tokens: { measured: boolean; reason: string } }>(
      orch(store.home, store.home, ['--json', 'job', 'usage', job.id]),
    );
    expect(cli.stages).toHaveLength(4);
    expect(cli.tokens.measured).toBe(false);
    expect(cli.tokens.reason).toContain('dashboard Usage section');
    expect(orch(store.home, store.home, ['job', 'usage']).code).toBe(2);
    expect(orch(store.home, store.home, ['job', 'usage', 'job-00000000']).code).toBe(3);
  });

  it('still loads a review recorded by the retired web-platform role', () => {
    const { job, token, dir } = toReview();
    writeArtifact(dir, 'round-1/review-web-platform.md');
    recordReview(store, job.id, { token, reviewer: 'web-platform', verdict: 'pass' });

    const r = jobUsage(store, job.id).reviews;
    expect(r.map((x) => [x.reviewer, x.verdict, x.configuredModel])).toEqual([
      ['web-platform', 'pass', null],
    ]);
    const round = detail(store, job.id).rounds.find((x) => x.round === 1);
    expect(round?.reviews.map((x) => [x.reviewer, x.verdict, x.path])).toEqual([
      ['web-platform', 'pass', 'round-1/review-web-platform.md'],
    ]);
  });

  it('reports verification lock wait apart from execution; older events count no wait', () => {
    const { job, token } = toReview();
    const run = (wait?: { requestedAt: string; waitedMs: number; waiters: number }) => {
      const r = startRun(store, job.id, {
        token,
        head: 'abcdef0123456789',
        tree: 't',
        dirty: [],
        configFingerprint: 'fp',
        policySource: 'baseline',
        policyHead: null,
        checks: [],
        wait,
      });
      finishRun(store, job.id, { token }, r.run.id, 'passed');
    };
    run(); // written the way an older orch wrote it: no wait fields, no load
    expect(jobUsage(store, job.id).verification).toEqual({
      runs: 1,
      checks: 0,
      totalMs: 0,
      waitMs: 0,
    });
    run({ requestedAt: new Date().toISOString(), waitedMs: 1200, waiters: 1 });
    run({ requestedAt: new Date().toISOString(), waitedMs: 300, waiters: 0 });
    expect(jobUsage(store, job.id).verification).toMatchObject({ runs: 3, waitMs: 1500 });
    const cli = json<{ verification: { waitMs: number; totalMs: number } }>(
      orch(store.home, store.home, ['--json', 'job', 'usage', job.id]),
    );
    expect(cli.verification).toMatchObject({ waitMs: 1500, totalMs: 0 });
    const text = orch(store.home, store.home, ['job', 'usage', job.id]);
    expect(text.code).toBe(0);
    expect(text.out).toMatch(/waitMs +1500/);
    expect(text.out).toMatch(/totalMs +0/);
    expect(orch(store.home, store.home, ['job', 'events', job.id]).code).toBe(0);
  });
});
