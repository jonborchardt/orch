/**
 * The empty-queue wait and a CI failure the base shares (ticket 0265): a base that is red with
 * nothing running ends the queue without waiting; one whose checks are running is waited for, and
 * the ticket is taken again once the base is green. Real jobs on tests/ci-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { ticketKey } from '../src/core/tickets.ts';
import type { ClaudeChild, LaunchInput } from '../src/integrations/claude-session.ts';
import { setMergeAuthorization } from '../src/ops/merge.ts';
import { type RunOptions, RUNNER_SESSION, startSession } from '../src/ops/run.ts';
import { readSession } from '../src/ops/runner-state.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, getJob, releaseJob } from '../src/storage/jobs.ts';
import { ticketJobs } from '../src/storage/tickets.ts';
import { checks, clone, ghCalls, reconcile, run, store, workflowRun } from './ci-fixture.ts';
import { type Ctx, head, toCi } from './drive.ts';
import { SHIM_BASE_SHA } from './helpers.ts';

let sha = '';
/** The session delivers the PR; its check fails twice, as it does on the base, and it exits. */
const launch = (input: LaunchInput): ClaudeChild => {
  const jobId = /job-[0-9a-f]{8}/.exec(input.prompt)?.[0] ?? '';
  const { token } = claimJob(store, jobId, { session: RUNNER_SESSION });
  const c: Ctx = {
    id: jobId,
    token,
    dir: jobArtifactDir(jobId, store.paths),
    wt: getJob(store.db, jobId).worktreePath ?? '',
  };
  toCi(store, c);
  sha = head(c.wt);
  const first = run('test', 'failure');
  workflowRun(first, 7);
  checks(sha, [first]);
  expect(reconcile(c).reruns).toBe(1);
  checks(sha, [run('test', 'failure')]);
  checks(SHIM_BASE_SHA, [run('test', 'failure')]);
  releaseJob(store, jobId, { token });
  return {
    pid: 2 ** 31 - 1,
    startedAt: new Date().toISOString(),
    done: Promise.resolve({ code: 0, signal: null, error: null }),
    kill: () => undefined,
  };
};
/** A queue session over one new ticket, counting the sleeps made while `wait` was on record. */
async function session(o: RunOptions = {}, during: () => void = () => undefined) {
  setMergeAuthorization(store, clone, true);
  const id = addTicket(store, { title: 'Shares a red base', repo: clone }).id;
  const reasons: string[] = [];
  const sleep = () => {
    const wait = readSession(store.paths)?.wait ?? null;
    if (wait !== null) {
      reasons.push(wait.reason);
      during();
    }
    return Promise.resolve();
  };
  const s = await startSession(
    store,
    { mode: 'queue', repo: null },
    { launch, sleep, pollMs: 3600_000, ...o },
  );
  const job = ticketJobs(store.db, id)[0];
  const observed = listEvents(store.db, job?.id ?? '', 1000).flatMap((e) =>
    e.type === 'ci.observed' && e.payload['outcome'] !== undefined ? [e.payload['outcome']] : [],
  );
  return { id, s, reasons, job, observed };
}

describe('queue wait: the base fails the same check', () => {
  it('ends without waiting while the base is red and nothing runs (AC4)', async () => {
    const { id, s, reasons, job, observed } = await session();

    expect(reasons).toEqual([]);
    expect(readSession(store.paths)?.wait ?? null).toBeNull();
    expect(s.reason).toBe('no ready ticket is left that can be started (1 passed over)');
    expect(s.tickets).toMatchObject([{ ticketId: id, code: 'base-failing' }]);
    // The session's read, pollCi's, and the one evaluation before the queue ended.
    expect(observed).toEqual(['pending', 'base-failing', 'base-failing']);
    expect(job).toMatchObject({ stage: 'ci', ownerSession: null });
    expect(ghCalls('merge')).toHaveLength(0);
  });

  it('waits while the base checks run, and takes the ticket again once the base is green (AC4)', async () => {
    const { id, s, reasons, job, observed } = await session(
      {
        // The base's checks start again once the ticket was passed over.
        log: (line) => {
          if (line.endsWith('passed over: base-failing')) {
            checks(SHIM_BASE_SHA, [run('test', null, 'in_progress')]);
          }
        },
      },
      // During the first tick the base turns green, and so does the branch on its next read.
      () => {
        checks(SHIM_BASE_SHA, [run('test', 'success')]);
        checks(sha, [run('test', 'success')]);
      },
    );

    expect(reasons).toEqual([`the base branch checks for ticket ${ticketKey(id)}`]);
    expect(observed).toEqual(['pending', 'base-failing', 'pending', 'passing']);
    expect(s).toMatchObject({ completed: 1, reason: 'no ready ticket is left' });
    expect(s.tickets).toMatchObject([{ ticketId: id, outcome: 'done' }]);
    expect(ghCalls('merge')).toHaveLength(1);
    expect(showTicket(store, id).ticket.status).toBe('done');
    expect(job).toMatchObject({ stage: 'completed', ciRepairs: 0 });
  });
});
