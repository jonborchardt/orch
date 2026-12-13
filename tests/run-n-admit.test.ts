/**
 * Admission with a Claude child alive (ticket 0485, docs/parallel-children.md "Admission" and
 * "Base movement"), reached through the user's `maxJobsInFlight` and `maxChildren` and never
 * through the test-only `RunOptions.childLimit`: a repository's queue takes further tickets while
 * children run, never one that depends on a ticket in flight, merges completed jobs in admission
 * order, admits nothing while a job orch's own merge reopened is in flight, and prefers a ticket
 * that names no file a job in flight has changed. Uses tests/run-fixture.ts and
 * tests/n-setting-fixture.ts.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { ticketKey } from '../src/core/tickets.ts';
import { formatStatus } from '../src/cli/run.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { changedFiles } from '../src/ops/overlap.ts';
import { runnerScope } from '../src/ops/repo.ts';
import {
  resumeSession,
  RUNNER_SESSION,
  runnerStatus,
  startSession,
  type StepTrace,
  stopSession,
} from '../src/ops/run.ts';
import { readSessionLog, type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { listTickets } from '../src/ops/tickets.ts';
import { appendEvent } from '../src/storage/events.ts';
import { getJob, releaseJob } from '../src/storage/jobs.ts';
import { gitIn } from './helpers.ts';
import { holding, limits, QUICK, until } from './n-setting-fixture.ts';
import {
  clone,
  DEAD_PID,
  evidence,
  eventsOf,
  finish,
  jobsOf,
  lastSession,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const slot = () => runnerScope(clone).key;
const ready = () => listTickets(store, { view: 'ready' }).tickets.map((t) => t.id);
const takes = () => evidence().flatMap((e) => (e.kind === 'take' ? [e] : []));

describe('controller: admission with a child alive, at the user’s maxChildren', () => {
  it('at L 4 and C 4: three tickets build at once, a dependent ticket is never taken, and the merges are in admission order (AC3, AC4, AC6, AC7)', async () => {
    const tickets = ['First', 'Second', 'Third'].map((t) => ticket(t));
    const dependent = ticket('Depends on the first', { dependsOn: [tickets[0]] });
    limits(store, clone, 4, 4);
    const h = holding();
    const merged: number[] = [];
    const onStep = (s: StepTrace) => {
      if (s.op === 'merge') merged.push(s.ticketId);
    };

    const running = startSession(
      store,
      { mode: 'queue', repo: clone },
      { launch: h.launch, ...QUICK, onStep },
    );
    await until(() => h.calls.length === 3, 'three children');
    // Several polls with three children alive, a free slot, and a fourth ticket allowed.
    await delay(50);

    const jobs = tickets.map((t) => jobsOf(t)[0]?.id ?? '');
    expect(h.calls).toEqual(jobs);
    expect(h.live()).toBe(3);
    expect(lastSession()?.inFlight.map((e) => e.ticketId)).toEqual(tickets);
    // The second and third were admitted beside live children, by the queue's own selection.
    expect(takes().map((t) => [t.ticket, t.admitted])).toEqual([
      [tickets[0], false],
      [tickets[1], true],
      [tickets[2], true],
    ]);
    // It depends on a ticket in flight: not ready, so never a candidate, with a slot free.
    expect(ready()).not.toContain(dependent);
    expect(jobsOf(dependent)).toEqual([]);
    expect(formatStatus(runnerStatus(store)).split('\n')).toContain(
      'in flight   3 of 4, children 3 of 4 (opt-in)',
    );
    expect(runnerStatus(store).controllers[0]).toMatchObject({
      maxJobsInFlight: 4,
      maxChildren: 4,
      maxJobsInFlightIgnored: null,
    });

    // Every job is completed, the last admitted first, and every child exits in one pass.
    for (const id of [...jobs].reverse()) finish(getJob(store.db, id));
    stopSession(store, 'next', 0);
    h.release();
    const s = await running;

    expect(s.tickets.map((r) => [r.ticketId, r.outcome])).toEqual(tickets.map((t) => [t, 'done']));
    // One `mergeJob` call per step, in admission order, each verified.
    expect(merged).toEqual(tickets);
    const merges = jobs.map((id) => eventsOf(id, 'pr.merged'));
    expect(merges.map((m) => m.length)).toEqual([1, 1, 1]);
    expect(merges.map((m) => m[0]?.payload['verified'])).toEqual([true, true, true]);
    const ids = merges.map((m) => m[0]?.id ?? 0);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(h.most()).toBe(3);
    // Still never taken by this session: `orch stop next` admits nothing more.
    expect(jobsOf(dependent)).toEqual([]);
    expect(status(dependent)).toBe('open');

    // The evidence carries both limits.
    expect(
      readSessionLog(store.paths, slot()).map((e) => [e.kind, e.maxJobsInFlight, e.maxChildren]),
    ).toEqual([
      ['start', 4, 4],
      ['end', 4, 4],
    ]);
    jobs.forEach((id, at) => {
      expect(eventsOf(id, 'runner.session').map((e) => e.payload)).toMatchObject([
        { maxJobsInFlight: 4, maxChildren: 4, children: at + 1 },
      ]);
    });
  });

  it('admits nothing while a job orch’s own merge reopened is in flight, and resume records both limits (AC3, AC7)', async () => {
    const first = ticket('Reopened by a merge');
    const second = ticket('Ready beside it');
    const job = dispatchJob(store, { ticket: first, session: RUNNER_SESSION, cwd: clone }).job;
    if (job.ownerToken !== null) releaseJob(store, job.id, { token: job.ownerToken });
    const ts = new Date().toISOString();
    appendEvent(store.db, job.id, 'job.reopened', { kind: 'expected' }, null, ts);
    const record: RunnerSession = {
      id: 'session-reopened',
      pid: DEAD_PID,
      startedAt: ts,
      beatAt: ts,
      mode: 'queue',
      repo: clone,
      scope: runnerScope(clone).name,
      ticket: null,
      inFlight: [{ ticketId: first, jobId: job.id, pick: 'ready' }],
      children: [],
      results: [],
      attempts: { [String(first)]: 1 },
      skipped: [],
      finished: null,
    };
    writeSession(store.paths, record, slot());
    limits(store, clone, 3, 3);
    const h = holding();

    const running = resumeSession(store, {}, { launch: h.launch, ...QUICK });
    await until(() => h.calls.length === 1, 'the child of the reopened job');
    await delay(50);

    // A child slot is free and a ticket is ready, and still nothing is taken.
    expect(ready()).toContain(second);
    expect(h.calls).toEqual([job.id]);
    expect(jobsOf(second)).toEqual([]);
    expect(lastSession()?.inFlight.map((e) => e.ticketId)).toEqual([first]);
    stopSession(store, 'next', 0);
    h.release();
    await running;

    expect(jobsOf(second)).toEqual([]);
    expect(
      readSessionLog(store.paths, slot()).map((e) => [e.kind, e.maxJobsInFlight, e.maxChildren]),
    ).toEqual([
      ['resume', 3, 3],
      ['end', 3, 3],
    ]);
    // The stop on the job carries them too.
    expect(eventsOf(job.id, 'runner.stopped').map((e) => e.payload)).toMatchObject([
      { code: 'no-progress', maxJobsInFlight: 3, maxChildren: 3 },
    ]);
  });

  it('takes a ticket ahead of one whose body names a file the job in flight has changed (AC5)', async () => {
    const file = 'notes/changed-by-first.md';
    const first = ticket('Changes a file', { area: 'cli' });
    limits(store, clone, 2, 2);
    const h = holding();
    let naming = 0;
    let apart = 0;
    // The first child commits the file; only then do the other two tickets exist.
    h.onLaunch = (jobId) => {
      if (h.calls.length > 1) return;
      const wt = getJob(store.db, jobId).worktreePath ?? '';
      mkdirSync(join(wt, 'notes'), { recursive: true });
      writeFileSync(join(wt, file), 'changed\n');
      gitIn(wt, 'add', '-A');
      gitIn(wt, 'commit', '-q', '-m', 'Change a file');
      naming = ticket('Names the file', {
        area: 'core',
        priority: 'P1',
        body: `Rewrite ${file} once the first is in.`,
      });
      apart = ticket('Names nothing', { area: 'git' });
    };

    const running = startSession(
      store,
      { mode: 'queue', repo: clone },
      { launch: h.launch, ...QUICK },
    );
    await until(() => h.calls.length === 2, 'the admitted ticket’s child');
    const changed = changedFiles(getJob(store.db, h.calls[0] ?? ''));
    stopSession(store, 'next', 0);
    h.release();
    const s = await running;

    expect(changed).toEqual([file]);
    expect(h.calls[1]).toBe(jobsOf(apart)[0]?.id);
    expect(jobsOf(naming)).toEqual([]);
    expect(s.outOfOrder).toEqual([
      {
        ticketId: apart,
        ahead: [naming],
        reason: `names ${file}, which ${ticketKey(first)} in flight has changed`,
      },
    ]);
  });

  it('a changed-files read that fails names no file and does not throw (AC5)', () => {
    expect(changedFiles({ worktreePath: null, baseBranch: 'main' })).toEqual([]);
    expect(
      changedFiles({ worktreePath: join(clone, 'no-such-worktree'), baseBranch: 'main' }),
    ).toEqual([]);
    expect(changedFiles({ worktreePath: clone, baseBranch: 'no-such-branch' })).toEqual([]);
  });
});
