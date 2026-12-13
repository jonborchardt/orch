import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appendEvent, eventsByJob, latestEventsByJob } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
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
