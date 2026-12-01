/**
 * The empty-queue wait and pending CI (ticket 0265): the queue's only ticket ended `ci-pending`,
 * so the session waits, reads CI once per tick, and merges the job itself once the checks pass.
 * A real job on tests/ci-fixture.ts; the base-failing cases are in run-queue-wait-base.test.ts.
 */
import { describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { ticketKey } from '../src/core/tickets.ts';
import type { ClaudeChild, LaunchInput } from '../src/integrations/claude-session.ts';
import { setMergeAuthorization } from '../src/ops/merge.ts';
import { QUEUE_WAITS, RUNNER_SESSION, startSession } from '../src/ops/run.ts';
import { readSession, type RunnerSession } from '../src/ops/runner-state.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, getJob, releaseJob } from '../src/storage/jobs.ts';
import { ticketJobs } from '../src/storage/tickets.ts';
import { checks, clone, ghCalls, run, store } from './ci-fixture.ts';
import { type Ctx, head, toCi } from './drive.ts';

describe('queue wait: pending CI', () => {
  it('waits for its only ticket, then merges it in the same session (AC2)', async () => {
    expect(QUEUE_WAITS).toEqual({ boundSeconds: 3600, tickSeconds: 60 });
    setMergeAuthorization(store, clone, true);
    const id = addTicket(store, { title: 'Slow checks', repo: clone }).id;
    const launches: string[] = [];
    let sha = '';
    // The session delivers the PR with its checks queued, releases the job, and exits.
    const launch = (input: LaunchInput): ClaudeChild => {
      const jobId = /job-[0-9a-f]{8}/.exec(input.prompt)?.[0] ?? '';
      launches.push(jobId);
      const { token } = claimJob(store, jobId, { session: RUNNER_SESSION });
      const c: Ctx = {
        id: jobId,
        token,
        dir: jobArtifactDir(jobId, store.paths),
        wt: getJob(store.db, jobId).worktreePath ?? '',
      };
      toCi(store, c);
      sha = head(c.wt);
      checks(sha, [run('test', null, 'queued')]);
      releaseJob(store, jobId, { token });
      return {
        pid: 2 ** 31 - 1,
        startedAt: new Date().toISOString(),
        done: Promise.resolve({ code: 0, signal: null, error: null }),
        kill: () => undefined,
      };
    };
    // Sleeps of the queue wait only (the session record carries `wait`); the checks turn green
    // during the second one.
    const waits: { ms: number; wait: NonNullable<RunnerSession['wait']>; owner: string | null }[] =
      [];
    const sleep = (ms: number) => {
      const wait = readSession(store.paths)?.wait ?? null;
      if (wait !== null) {
        waits.push({ ms, wait, owner: ticketJobs(store.db, id)[0]?.ownerSession ?? null });
        if (waits.length === 2) checks(sha, [run('test', 'success')]);
      }
      return Promise.resolve();
    };
    const lines: string[] = [];

    const s = await startSession(
      store,
      { mode: 'queue', repo: null },
      { launch, sleep, pollMs: 3600_000, ciMaxPolls: 2, log: (l) => lines.push(l) },
    );

    const [job] = ticketJobs(store.db, id);
    expect(launches).toEqual([job?.id]);
    // Two ticks, each as long as the read asked for, the job released meanwhile.
    expect(waits).toHaveLength(2);
    for (const w of waits) {
      expect(w.wait.reason).toBe(`CI checks for ticket ${ticketKey(id)}`);
      expect(w.wait.until).toBe(waits[0]?.wait.until);
      expect(w.ms).toBeGreaterThan(0);
      expect(w.ms).toBeLessThanOrEqual(QUEUE_WAITS.tickSeconds * 1000);
      expect(w.owner).toBeNull();
    }
    expect(lines).toContain(`ticket ${ticketKey(id)} taken again: its job left ci`);
    expect(s).toMatchObject({ completed: 1, attempted: 1, reason: 'no ready ticket is left' });
    expect(s.tickets).toMatchObject([{ ticketId: id, outcome: 'done' }]);
    expect(ghCalls('merge')).toHaveLength(1);
    expect(showTicket(store, id).ticket.status).toBe('done');
    expect(job).toMatchObject({ stage: 'completed', prState: 'merged', ownerSession: null });
    // Two reads by pollCi, then one per evaluation: before the wait, and after each tick.
    const observed = listEvents(store.db, job?.id ?? '', 1000).flatMap((e) =>
      e.type === 'ci.observed' && e.payload['outcome'] !== undefined ? [e.payload['outcome']] : [],
    );
    expect(observed).toEqual(['pending', 'pending', 'pending', 'pending', 'passing']);
    expect(readSession(store.paths)).toMatchObject({
      wait: null,
      attempts: { [String(id)]: 2 },
    });
  });
});
