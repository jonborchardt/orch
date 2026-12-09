/** `orch metrics`: a rebuild stop handed to the new build is not an intervention (ticket 0415). */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { metrics } from '../src/ops/metrics.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { type TempStore, tempStore } from './helpers.ts';

const T0 = Date.parse('2026-01-05T00:00:00.000Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const R = 'orch-runner';

let store: TempStore;
beforeAll(() => {
  store = tempStore();
});
afterAll(() => {
  store.cleanup();
});

/**
 * A completed controller-run job, alone in `repo`, whose only stop is an `orch-rebuilt` one:
 * after a `job.blocked` when `blocked`, and with the new build's `runner.handoff` when `handed`.
 */
function job(repo: string, o: { handed: boolean; blocked?: boolean }): void {
  const { id } = createJob(store, {
    title: 'J',
    description: 'Seeded',
    repo,
    repoPath: '/repos/x',
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(0), status: 'completed', completedAt: at(60) })
    .where(eq(jobs.id, id))
    .run();
  let min = 1;
  const add = (type: string, payload: Record<string, unknown>, actor = R) =>
    appendEvent(store.db, id, type, payload, actor, at(min++));
  add('runner.session', { seconds: 60 });
  if (o.blocked) add('job.blocked', { reason: 'x', from: 'build' }, 'claude-session');
  const stopped = add('runner.stopped', { code: 'orch-rebuilt', stage: 'build' });
  if (o.handed) add('runner.handoff', { stopped });
  add('pr.merged', { ok: true, verified: true, mergeCommit: 'c0ffee' });
}

const read = (repo: string) => {
  const m = metrics(store, { repo });
  return {
    interventions: m.unattended.interventions,
    causes: m.attribution.byCause.map((c) => c.cause),
  };
};

describe('a handed-off orch-rebuilt stop in the metrics (AC11)', () => {
  it('is in neither reading; without the hand-off event it is in both', () => {
    job('github.com/acme/handed', { handed: true });
    job('github.com/acme/left', { handed: false });

    expect(read('github.com/acme/handed')).toEqual({ interventions: {}, causes: [] });
    expect(read('github.com/acme/left')).toEqual({
      interventions: { 'runner-stopped:orch-rebuilt': 1 },
      causes: ['orch-rebuilt'],
    });
  });

  it('after an unresolved job.blocked it is still left out of the runner-stopped reading', () => {
    job('github.com/acme/blocked', { handed: true, blocked: true });
    job('github.com/acme/blocked-left', { handed: false, blocked: true });

    expect(read('github.com/acme/blocked').interventions).toEqual({ 'needs-human': 1 });
    expect(read('github.com/acme/blocked-left').interventions).toEqual({
      'needs-human': 1,
      'runner-stopped:orch-rebuilt': 1,
    });
  });
});
