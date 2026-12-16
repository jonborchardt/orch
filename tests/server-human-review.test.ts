/**
 * The review check's recorded answer on the reading surfaces (ticket 0472): the job read model
 * (`detail`), the served log, the merge receipt, and the published PR body. Jobs, runs, and
 * answers are written directly, as in tests/merge-human-review.test.ts; nothing runs the command.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { HUMAN_REVIEW_EVENT } from '../src/core/human-review.ts';
import { jobArtifactDir } from '../src/core/paths.ts';
import { policyFingerprint } from '../src/core/verification.ts';
import { writeReceipt } from '../src/ops/github.ts';
import { buildReceipt, humanReviewStatus, receiptMarkdown } from '../src/ops/receipt.ts';
import { policyAt } from '../src/ops/verify.ts';
import { artifactContent, detail } from '../src/server/api.ts';
import { upsertArtifact } from '../src/storage/artifacts.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob, getJob } from '../src/storage/jobs.ts';
import { type Job, jobs, verificationRuns } from '../src/storage/schema.ts';
import {
  commitFile,
  type GhShim,
  gitIn,
  POLICY,
  tempDir,
  type TempStore,
  useJobRepo,
} from './helpers.ts';

const NOT_RUN = 'the review check has not run for this head';
const URL = 'https://github.com/acme/alpha/pull/1';

let store: TempStore;
let clone: string;
let shim: GhShim;
/** The base before the policy declared `humanReview`, and after: the verified head. */
let PLAIN = '';
let SHA = '';

useJobRepo(
  { shim: 'acme/alpha', policy: true, perFile: true },
  (s) => ({ store, clone, shim } = s),
);
beforeAll(() => {
  PLAIN = gitIn(clone, 'rev-parse', 'HEAD');
  const policy = { ...POLICY, humanReview: { command: 'node', args: ['review.js'] } };
  commitFile(clone, 'factory.json', JSON.stringify(policy, null, 2) + '\n', 'review check');
  gitIn(clone, 'push', '-q', 'origin', 'main');
  SHA = gitIn(clone, 'rev-parse', 'HEAD');
});

/** A completed job, PR ready and CI passing at SHA, verified under the policy at `policyHead`. */
function completed(policyHead: string): { job: Job; run: number } {
  const job = createJob(store, {
    title: 'Add CSV export',
    description: 'Request',
    repo: 'github.com/acme/alpha',
    repoPath: clone,
    baseBranch: 'main',
  });
  const ts = new Date().toISOString();
  store.db
    .update(jobs)
    .set({
      stage: 'completed',
      status: 'completed',
      branch: `factory/${job.id}`,
      prUrl: URL,
      prState: 'ready',
      ciStatus: 'passing',
      ciHead: SHA,
      completedAt: ts,
    })
    .where(eq(jobs.id, job.id))
    .run();
  appendEvent(store.db, job.id, 'job.completed', { prUrl: URL, head: SHA }, null, ts);
  const run = store.db
    .insert(verificationRuns)
    .values({
      jobId: job.id,
      head: SHA,
      tree: 'tree',
      dirty: [],
      configFingerprint: policyFingerprint(policyAt(clone, policyHead)),
      policySource: 'baseline',
      policyHead,
      status: 'passed',
      startedAt: ts,
      completedAt: ts,
    })
    .returning({ id: verificationRuns.id })
    .get().id;
  return { job: getJob(store.db, job.id), run };
}

/** What `orch verify` records: the command's answer for `head`, with its log when `run` is given. */
function answer(job: Job, head: string, required: boolean, reason: string, run?: number): string {
  const log = run === undefined ? null : `verification/${String(run)}/human-review.log`;
  appendEvent(
    store.db,
    job.id,
    HUMAN_REVIEW_EVENT,
    {
      run: run ?? 1,
      required,
      exitCode: required ? 1 : 0,
      failure: null,
      reason,
      head,
      tree: 'tree',
      fingerprint: policyFingerprint(policyAt(clone, SHA)),
      log,
    },
    null,
    new Date().toISOString(),
  );
  return log ?? '';
}

describe('the job read model carries the review answer (AC1, AC2)', () => {
  it('not declared: nothing to show, and the merge does not wait', () => {
    const { job } = completed(PLAIN);
    expect(detail(store, job.id).humanReview).toEqual({
      declared: false,
      required: false,
      reason: null,
      head: null,
      stale: false,
      log: null,
      mergeWaits: false,
    });
  });

  it('declared with an answer for the verified head: that answer, its head, and its log', () => {
    const { job, run } = completed(SHA);
    const log = answer(job, SHA, true, 'Guarded paths: infra/x', run);
    const view = detail(store, job.id);
    expect(view.prPhase).toBe('ready-to-merge');
    expect(view.humanReview).toEqual({
      declared: true,
      required: true,
      reason: 'Guarded paths: infra/x',
      head: SHA,
      stale: false,
      log,
      mergeWaits: true,
    });
    expect(view.plan?.humanReview).toMatchObject({ declared: true, required: true, head: SHA });
  });

  it('declared and not required: the merge does not wait', () => {
    const { job } = completed(SHA);
    answer(job, SHA, false, 'ok');
    expect(detail(store, job.id).humanReview).toMatchObject({
      declared: true,
      required: false,
      reason: 'ok',
      head: SHA,
      mergeWaits: false,
    });
  });

  it('declared with no answer for the verified head: required, fail closed', () => {
    const { job } = completed(SHA);
    answer(job, PLAIN, false, 'ok');
    expect(detail(store, job.id).humanReview).toMatchObject({
      declared: true,
      required: true,
      reason: NOT_RUN,
      head: null,
      stale: false,
      log: null,
      mergeWaits: true,
    });
  });

  it('required but the PR is not ready to merge: the merge does not wait yet', () => {
    const { job } = completed(SHA);
    answer(job, SHA, true, 'Guarded paths: infra/x');
    store.db.update(jobs).set({ ciStatus: 'pending' }).where(eq(jobs.id, job.id)).run();
    const view = detail(store, job.id);
    expect(view.prPhase).not.toBe('ready-to-merge');
    expect(view.humanReview).toMatchObject({ required: true, mergeWaits: false });
  });

  it('stale when the current head is another commit than the answer is for', () => {
    const { job } = completed(SHA);
    answer(job, SHA, true, 'Guarded paths: infra/x');
    expect(humanReviewStatus(store, job, SHA).stale).toBe(false);
    expect(humanReviewStatus(store, job, null).stale).toBe(false);
    expect(humanReviewStatus(store, job, PLAIN)).toMatchObject({ head: SHA, stale: true });
    // Through the read model: the job's worktree stands at another commit.
    const wt = join(tempDir('review-wt-'), 'wt');
    try {
      gitIn(clone, 'worktree', 'add', '-q', '-b', `factory/${job.id}`, wt, PLAIN);
      store.db.update(jobs).set({ worktreePath: wt }).where(eq(jobs.id, job.id)).run();
      const view = detail(store, job.id);
      expect(view.plan?.worktree?.head).toBe(PLAIN);
      expect(view.humanReview).toMatchObject({ required: true, head: SHA, stale: true });
    } finally {
      gitIn(clone, 'worktree', 'remove', '--force', wt);
      rmSync(dirname(wt), { recursive: true, force: true });
    }
  });
});

describe("the review command's log is linked and served (AC3)", () => {
  it('serves the recorded log and refuses one no event recorded', () => {
    const { job, run } = completed(SHA);
    const log = answer(job, SHA, true, 'Guarded paths: infra/x', run);
    const file = join(jobArtifactDir(job.id, store.paths), log);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'Guarded paths: infra/x\n');
    expect(detail(store, job.id).links.logs[log]).toBe(`/api/jobs/${job.id}/artifacts/${log}`);
    expect(artifactContent(store, job.id, log)).toBe('Guarded paths: infra/x\n');

    const other = completed(SHA);
    const unrecorded = `verification/${String(other.run)}/human-review.log`;
    const otherFile = join(jobArtifactDir(other.job.id, store.paths), unrecorded);
    mkdirSync(dirname(otherFile), { recursive: true });
    writeFileSync(otherFile, 'never recorded\n');
    expect(() => artifactContent(store, other.job.id, unrecorded)).toThrow(/not registered/);
    // Another job's recorded log is not this job's.
    expect(() => artifactContent(store, other.job.id, log)).toThrow(/not registered/);
  });
});

describe('the merge receipt and the PR body say the answer (AC8, box 5)', () => {
  const line = (job: Job): string[] =>
    receiptMarkdown(buildReceipt(store, job))
      .split('\n')
      .filter((l) => l.startsWith('- Human review:'));

  it('one receipt line for the verified head: required, not required, not declared', () => {
    const required = completed(SHA).job;
    answer(required, SHA, true, 'Guarded *paths*:\n<b>infra/x</b>');
    expect(line(required)).toEqual([
      '- Human review: required — Guarded \\*paths\\*: \\<b\\>infra/x\\</b\\>',
    ]);
    expect(buildReceipt(store, required).humanReview).toEqual({
      required: true,
      reason: 'Guarded *paths*:\n<b>infra/x</b>',
    });

    const fine = completed(SHA).job;
    answer(fine, SHA, false, 'ok');
    expect(line(fine)).toEqual(['- Human review: not required']);

    const missing = completed(SHA).job;
    expect(line(missing)).toEqual([`- Human review: required — ${NOT_RUN}`]);

    const plain = completed(PLAIN).job;
    expect(buildReceipt(store, plain).humanReview).toBeNull();
    expect(line(plain)).toEqual(['- Human review: not declared']);
  });

  it('the published What needs you names the review before anything else', () => {
    const { job } = completed(SHA);
    answer(job, SHA, true, 'Guarded paths: infra/x');
    const dir = jobArtifactDir(job.id, store.paths);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pr.md'), '# The PR\n');
    upsertArtifact(store.db, {
      jobId: job.id,
      stage: 'pr',
      round: null,
      path: 'pr.md',
      bytes: 9,
      sha256: null,
      marker: null,
      head: SHA,
      specSha256: null,
      createdAt: new Date().toISOString(),
    });
    shim.write({ prs: [{ number: 1, url: URL, state: 'OPEN', body: '' }] });
    expect(writeReceipt(store, job, clone)).toBeNull();
    const body = readFileSync(join(dir, 'ci', 'pr-body.md'), 'utf8');
    expect(body).toContain(
      '## What needs you\n\nReview required by this repository: Guarded paths: infra/x. ' +
        'Merge on the dashboard.\n\n# The PR',
    );
    expect(body).toContain('- Human review: required — Guarded paths: infra/x\n');
  });
});
