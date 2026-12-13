import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { RunStatus } from '../src/core/verification.ts';
import { artifactsByJob } from '../src/storage/artifacts.ts';
import { appendEvent, eventsByJob, latestEventsByJob } from '../src/storage/events.ts';
import { createJob, reviewsByJob } from '../src/storage/jobs.ts';
import {
  artifacts,
  reviews,
  type VerificationRun,
  verificationRuns,
} from '../src/storage/schema.ts';
import { latestRunsByJob } from '../src/storage/verification.ts';
import { type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let ids: string[];

beforeAll(() => {
  store = tempStore();
  ids = ['one', 'two', 'quiet'].map(
    (t) =>
      createJob(store, {
        title: t,
        description: t,
        repo: 'github.com/acme/alpha',
        repoPath: '/fixture/alpha',
        baseBranch: 'main',
      }).id,
  );
  const [one = '', two = ''] = ids;
  // Interleaved across jobs, with repeats of one type, so "newest" means the highest id.
  const seq: [string, string][] = [
    [one, 'ci.observed'],
    [two, 'ci.observed'],
    [one, 'job.blocked'],
    [one, 'ci.observed'],
    [two, 'pr.merged'],
    [one, 'stage.failed'],
    [two, 'ci.observed'],
    [one, 'ci.observed'],
    [two, 'job.blocked'],
    [one, 'job.blocked'],
  ];
  seq.forEach(([id, type], i) => appendEvent(store.db, id, type, { n: i }, null, 'at'));
  const runs: [string, RunStatus][] = [
    [one, 'passed'],
    [two, 'failed'],
    [one, 'failed'],
    [two, 'passed'],
    [one, 'passed'],
    [two, 'running'],
    [one, 'interrupted'],
  ];
  for (const [i, [jobId, status]] of runs.entries()) {
    store.db
      .insert(verificationRuns)
      .values({
        jobId,
        head: `h${String(i)}`,
        tree: 't',
        dirty: [],
        configFingerprint: 'f',
        policySource: 'baseline',
        status,
        startedAt: 'at',
      })
      .run();
  }
  // Paths and reviewers inserted against their index order, so index order is not id order.
  for (const [i, [jobId, name, round]] of (
    [
      [two, 'z', 1],
      [one, 'y', 2],
      [one, 'b', 1],
      [two, 'a', 2],
      [one, 'a', 1],
    ] as const
  ).entries()) {
    store.db
      .insert(artifacts)
      .values({ jobId, stage: 'build', round, path: `${name}.md`, bytes: i, createdAt: 'at' })
      .run();
    store.db.insert(reviews).values({ jobId, round, reviewer: name, createdAt: 'at' }).run();
  }
});

afterAll(() => {
  store.cleanup();
});

/** The fold `latestEventsByJob` used to be: every row, the last per type wins. */
const oldFold = (jobIds: string[], types: string[]) =>
  new Map(
    [...eventsByJob(store.db, jobIds, types)].map(([id, list]) => [
      id,
      new Map(list.map((e) => [e.type, e])),
    ]),
  );

describe('latestEventsByJob', () => {
  it('equals the old fold over every row: newest by id per job and type', () => {
    for (const types of [
      ['ci.observed', 'job.blocked', 'stage.failed', 'pr.merged'],
      ['ci.observed'],
      ['job.blocked', 'job.cancelled'],
      ['nothing.here'],
    ]) {
      expect(latestEventsByJob(store.db, ids, types)).toEqual(oldFold(ids, types));
    }
    const latest = latestEventsByJob(store.db, ids, ['ci.observed', 'job.blocked']);
    expect(latest.get(ids[0] ?? '')?.get('ci.observed')?.payload).toEqual({ n: 7 });
    expect(latest.get(ids[1] ?? '')?.get('job.blocked')?.payload).toEqual({ n: 8 });
    expect(latest.get(ids[2] ?? '')).toEqual(new Map());
  });

  it('answers an empty map per job for no types, and an empty map for no jobs', () => {
    expect(latestEventsByJob(store.db, ids, [])).toEqual(new Map(ids.map((id) => [id, new Map()])));
    expect(latestEventsByJob(store.db, [], ['ci.observed'])).toEqual(new Map());
  });
});

/** The fold `latestRunsByJob` used to be: every run in id order, the last per job wins. */
const oldRuns = (jobIds: string[], status?: RunStatus) => {
  const out = new Map<string, VerificationRun>();
  const rows = store.db
    .select()
    .from(verificationRuns)
    .where(inArray(verificationRuns.jobId, jobIds))
    .orderBy(verificationRuns.id)
    .all();
  for (const r of rows) if (!status || r.status === status) out.set(r.jobId, r);
  return out;
};

describe('latestRunsByJob', () => {
  it('equals the old fold over every run, with or without a status', () => {
    for (const status of [undefined, 'passed', 'failed', 'running', 'interrupted'] as const) {
      expect(latestRunsByJob(store.db, ids, status)).toEqual(oldRuns(ids, status));
    }
    expect(latestRunsByJob(store.db, ids).get(ids[0] ?? '')?.status).toBe('interrupted');
    expect(latestRunsByJob(store.db, ids, 'passed').get(ids[0] ?? '')?.head).toBe('h4');
    expect(latestRunsByJob(store.db, ids).has(ids[2] ?? '')).toBe(false);
    expect(latestRunsByJob(store.db, [])).toEqual(new Map());
  });
});

describe('artifactsByJob and reviewsByJob', () => {
  it('group the rows of each job in id order, as the old read sorted by id did', () => {
    const old = <T extends { id: number; jobId: string }>(rows: T[]) =>
      new Map(ids.map((id) => [id, rows.filter((r) => r.jobId === id)]));
    const allArtifacts = store.db.select().from(artifacts).orderBy(artifacts.id).all();
    const allReviews = store.db.select().from(reviews).orderBy(reviews.id).all();
    expect(artifactsByJob(store.db, ids)).toEqual(old(allArtifacts));
    expect(reviewsByJob(store.db, ids)).toEqual(old(allReviews));
    expect(
      artifactsByJob(store.db, ids)
        .get(ids[0] ?? '')
        ?.map((a) => a.path),
    ).toEqual(['y.md', 'b.md', 'a.md']);
    expect(artifactsByJob(store.db, [])).toEqual(new Map());
  });
});
