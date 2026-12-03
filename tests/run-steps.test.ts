/**
 * The controller drives a job in steps (ticket 0350), with a real job: between two CI reads
 * control is back in the loop, which owns the wait; a merge call is a step of its own; and the
 * read budget belongs to one `ci` visit. Uses tests/ci-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import type { ClaudeChild, LaunchInput } from '../src/integrations/claude-session.ts';
import { setMergeAuthorization } from '../src/ops/merge.ts';
import { RUNNER_SESSION, startSession, type StepTrace } from '../src/ops/run.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, getJob, releaseJob } from '../src/storage/jobs.ts';
import { ticketJobs } from '../src/storage/tickets.ts';
import { checks, clone, ghCalls, repair, run, shim, store } from './ci-fixture.ts';
import { type Ctx, head, toCi } from './drive.ts';

const exited = (): ClaudeChild => ({
  pid: 2 ** 31 - 1,
  startedAt: new Date().toISOString(),
  done: Promise.resolve({ code: 0, signal: null, error: null }),
  kill: () => undefined,
});

/** The session's context on its job, claimed as the controller's child does. */
function claimed(input: LaunchInput): Ctx {
  const id = /job-[0-9a-f]{8}/.exec(input.prompt)?.[0] ?? '';
  const { token } = claimJob(store, id, { session: RUNNER_SESSION });
  const wt = getJob(store.db, id).worktreePath ?? '';
  return { id, token, dir: jobArtifactDir(id, store.paths), wt };
}

const checkReads = (sha: string) =>
  shim.read().calls.filter((x) => x[0] === 'api' && x[1]?.includes(`${sha}/check-runs?`));

describe('controller: a job in the ci stage is driven in steps', () => {
  it('returns to the loop between two CI reads, and merges in a step of its own (AC7)', async () => {
    setMergeAuthorization(store, clone, true);
    const id = addTicket(store, { title: 'Export CSV', repo: clone }).id;
    /** Reads that find CI pending before the one that finds it passed. */
    const PENDING = 3;
    let sha = '';
    const launch = (input: LaunchInput): ClaudeChild => {
      const c = claimed(input);
      toCi(store, c);
      sha = head(c.wt);
      checks(sha, [run('test', null, 'queued')]);
      releaseJob(store, c.id, { token: c.token });
      return exited();
    };
    // Each step with what the loop slept before it and how often GitHub had been read by its end.
    const steps: (StepTrace & { sleptMs: number; reads: number })[] = [];
    let sleptMs = 0;
    const sleep = (ms: number) => {
      sleptMs += ms;
      return Promise.resolve();
    };
    const onStep = (s: StepTrace) => {
      steps.push({ ...s, sleptMs, reads: sha === '' ? 0 : checkReads(sha).length });
      sleptMs = 0;
      if (steps.filter((x) => x.op === 'ci').length === PENDING) {
        checks(sha, [run('test', 'success')]);
      }
    };
    const lines: string[] = [];

    const s = await startSession(
      store,
      { mode: 'ticket', ticket: id },
      { launch, sleep, onStep, log: (l) => lines.push(l) },
    );

    expect(s.tickets[0]).toMatchObject({ outcome: 'done', relands: 0 });
    // Placed (the job needs a session), one step per read, then one per mergeJob call.
    expect(steps.map((x) => x.op)).toEqual([
      null,
      ...Array<string>(PENDING + 1).fill('ci'),
      'merge',
    ]);
    const ci = steps.filter((x) => x.op === 'ci');
    expect(ci.map((x) => x.reads)).toEqual([1, 2, 3, 4]);
    expect(checkReads(sha)).toHaveLength(PENDING + 1);
    expect(lines.filter((l) => l.startsWith('  ci: wait'))).toHaveLength(PENDING);
    expect(lines.filter((l) => l.startsWith('  merge: '))).toHaveLength(1);
    expect(ghCalls('merge')).toHaveLength(1);
    // A pending read leaves the entry due after its wait, and the loop sleeps exactly that long
    // before it enters the next step; the read that acts and the merge wait for nothing.
    const later = ci.slice(1);
    const waits = ci.slice(0, PENDING).map((x) => x.due ?? 0);
    expect(waits.every((w) => w > 0)).toBe(true);
    expect(later.map((x) => x.sleptMs)).toEqual(waits.map((w) => w * 1000));
    expect(ci.at(-1)?.due).toBe(0);
    expect(steps.at(-1)).toMatchObject({ op: 'merge', due: null, sleptMs: 0 });
    // One visit, one lease: claimed for the first read, gone after the last.
    const [job] = ticketJobs(store.db, id);
    expect(job).toMatchObject({ stage: 'completed', prState: 'merged', ownerSession: null });
    expect(showTicket(store, id).ticket.status).toBe('done');
  });

  it('gives a job that returns to ci after a repair its full read budget again (AC8)', async () => {
    setMergeAuthorization(store, clone, true);
    const id = addTicket(store, { title: 'Export TSV', repo: clone }).id;
    // Each visit below needs both of its reads: one that waits, one that acts.
    const BUDGET = 2;
    let broken = '';
    let fixed = '';
    let launches = 0;
    const launch = (input: LaunchInput): ClaudeChild => {
      const c = claimed(input);
      launches += 1;
      if (launches === 1) {
        toCi(store, c);
        broken = head(c.wt);
        checks(broken, [run('test', null, 'queued')]);
      } else {
        fixed = repair(c, 'src/fix.ts');
        checks(fixed, [run('test', null, 'queued')]);
      }
      releaseJob(store, c.id, { token: c.token });
      return exited();
    };
    // After a visit's first read: the first head fails (not an Actions job, so no re-run: the
    // job is reworked to build), the repaired head passes.
    const ci: StepTrace[] = [];
    const onStep = (s: StepTrace) => {
      if (s.op !== 'ci') return;
      ci.push(s);
      if (ci.length === 1) checks(broken, [run('test', 'failure', 'completed', 'other-ci')]);
      if (ci.length === BUDGET + 1) checks(fixed, [run('test', 'success')]);
    };

    const s = await startSession(
      store,
      { mode: 'ticket', ticket: id },
      { launch, sleep: () => Promise.resolve(), onStep, ciMaxPolls: BUDGET },
    );

    expect(s.tickets[0]).toMatchObject({ outcome: 'done' });
    expect(s.tickets[0]?.code).not.toBe('ci-pending');
    expect(launches).toBe(2);
    // Two visits of two reads each: the second visit's reads were not spent by the first.
    expect(ci).toHaveLength(2 * BUDGET);
    const [job] = ticketJobs(store.db, id);
    expect(job).toMatchObject({ stage: 'completed', ciHead: fixed, ciRepairs: 1 });
    const events = listEvents(store.db, job?.id ?? '', 1000);
    expect(events.filter((e) => e.type === 'job.reworked')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'runner.stopped')).toHaveLength(0);
  });
});
