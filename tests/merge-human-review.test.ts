/**
 * `mergeJob` and the repository's `humanReview` command (ticket 0469): the merge reads the answer
 * `orch verify` recorded for the verified head and never runs the command. Declared with no
 * answer for that head fails closed; only the dashboard's Merge lifts `human-review-required`.
 * Jobs, runs, and answers are written directly; tests/run-human-review.test.ts runs a real command.
 */
import { tmpdir } from 'node:os';

import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { HUMAN_REVIEW_EVENT } from '../src/core/human-review.ts';
import { policyFingerprint } from '../src/core/verification.ts';
import { mergeJob, type MergeResult, setMergeAuthorization } from '../src/ops/merge.ts';
import { policyAt } from '../src/ops/verify.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob, getJob } from '../src/storage/jobs.ts';
import { type Job, jobs, verificationRuns } from '../src/storage/schema.ts';
import {
  commitFile,
  type GhShim,
  gitIn,
  json,
  orch,
  POLICY,
  type TempStore,
  useJobRepo,
} from './helpers.ts';

const NOT_RUN = 'the review check has not run for this head';
/** A commit no clone has: `git show` fails there, which `policyAt` reads as an empty policy. */
const GONE = 'd'.repeat(40);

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
beforeEach(() => {
  setMergeAuthorization(store, clone, true);
});

/** A completed job with an open PR at SHA, whose latest verification run read the policy at `policyHead`. */
function completed(policyHead: string, fingerprint = fingerprintAt(policyHead)): Job {
  const job = createJob(store, {
    title: 'Add CSV export',
    description: 'Request',
    repo: 'github.com/acme/alpha',
    repoPath: clone,
    baseBranch: 'main',
  });
  const url = 'https://github.com/acme/alpha/pull/1';
  const branch = `factory/${job.id}`;
  const ts = new Date().toISOString();
  store.db
    .update(jobs)
    .set({
      stage: 'completed',
      status: 'completed',
      branch,
      prUrl: url,
      prState: 'ready',
      ciStatus: 'passing',
      ciHead: SHA,
      completedAt: ts,
    })
    .where(eq(jobs.id, job.id))
    .run();
  appendEvent(store.db, job.id, 'job.completed', { prUrl: url, head: SHA }, null, ts);
  store.db
    .insert(verificationRuns)
    .values({
      jobId: job.id,
      head: SHA,
      tree: 'tree',
      dirty: [],
      configFingerprint: fingerprint,
      policySource: 'baseline',
      policyHead,
      status: 'passed',
      startedAt: ts,
      completedAt: ts,
    })
    .run();
  shim.write({
    prs: [
      {
        number: 1,
        url,
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'main',
        headRefName: branch,
        headRefOid: SHA,
        mergeable: 'MERGEABLE',
        title: job.title,
        statusCheckRollup: [],
        isCrossRepository: false,
      },
    ],
  });
  return getJob(store.db, job.id);
}

const fingerprintAt = (sha: string) => policyFingerprint(policyAt(clone, sha));

/** What `orch verify` records: the command's answer for `head` under the policy `fingerprint`. */
const answer = (job: Job, head: string, required: boolean, fingerprint = fingerprintAt(SHA)) => {
  const reason = required ? 'Guarded paths: infra/x' : 'ok';
  appendEvent(
    store.db,
    job.id,
    HUMAN_REVIEW_EVENT,
    {
      run: 1,
      required,
      exitCode: required ? 1 : 0,
      failure: null,
      reason,
      head,
      tree: 'tree',
      fingerprint,
      log: null,
    },
    null,
    new Date().toISOString(),
  );
};

const merge = (job: Job): MergeResult => mergeJob(store, job.id, { session: 'merger' });
const merges = () => shim.read().calls.filter((c) => c[0] === 'pr' && c[1] === 'merge');
const blocked = (job: Job, reason: string) => {
  const r = merge(job);
  expect(r).toMatchObject({ outcome: 'blocked', code: 'human-review-required' });
  expect(r.reason).toBe(`github.com/acme/alpha asks for a person's review: ${reason}`);
  expect(merges()).toEqual([]);
};

describe('the merge obeys the recorded humanReview answer', () => {
  it('a policy without the command changes nothing', () => {
    expect(merge(completed(PLAIN))).toMatchObject({ outcome: 'merged', verified: true });
  });

  it('declared with no answer for the verified head: blocked from the CLI, merged by the dashboard', () => {
    const job = completed(SHA);
    blocked(job, NOT_RUN);
    const cli = orch(store.home, tmpdir(), ['--json', 'job', 'merge', job.id], shim.env);
    expect(cli.code).toBe(1);
    expect(json<MergeResult>(cli)).toMatchObject({
      outcome: 'blocked',
      code: 'human-review-required',
    });
    expect(merges()).toEqual([]);
    expect(mergeJob(store, job.id, { session: 'dashboard', mode: 'dashboard' })).toMatchObject({
      outcome: 'merged',
    });
  });

  it('a recorded answer that no person is required merges', () => {
    const job = completed(SHA);
    answer(job, SHA, false);
    expect(merge(job)).toMatchObject({ outcome: 'merged', verified: true });
  });

  it('a recorded answer that a person is required blocks with the command reason', () => {
    const job = completed(SHA);
    answer(job, SHA, true);
    blocked(job, 'Guarded paths: infra/x');
  });

  it('the newest answer for the head wins, and one for another head or policy never counts', () => {
    const job = completed(SHA);
    answer(job, PLAIN, false);
    answer(job, SHA, false, 'another-policy');
    blocked(job, NOT_RUN);
    answer(job, SHA, false);
    answer(job, SHA, true);
    blocked(job, 'Guarded paths: infra/x');
  });

  it('declared only by an answer under the run fingerprint (the policy cannot be read): blocked', () => {
    const job = completed(GONE, 'fingerprint-of-the-run');
    answer(job, PLAIN, false, 'fingerprint-of-the-run');
    blocked(job, NOT_RUN);
  });

  it('an accepted policy that declares the command is the one in force', () => {
    const job = completed(PLAIN);
    store.db
      .update(jobs)
      .set({ policy: policyAt(clone, SHA) })
      .where(eq(jobs.id, job.id))
      .run();
    blocked(getJob(store.db, job.id), NOT_RUN);
  });
});
