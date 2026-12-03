/**
 * A repository outside `mergeRepos` (ticket 0347, decision
 * 2026-12-02-merge-permission-does-not-gate-dispatch): the controller runs its ticket to a ready
 * PR and stops at `not-authorized`; the dashboard's Merge, or a merge made on GitHub and recorded
 * by `orch do`, closes the ticket. Uses tests/run-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { dispatchJob } from '../src/ops/dispatch.ts';
import { mergeJob, setMergeAuthorization } from '../src/ops/merge.ts';
import { listTickets } from '../src/ops/tickets.ts';
import { getJob } from '../src/storage/jobs.ts';
import type { Job } from '../src/storage/schema.ts';
import { commitFile, gitIn } from './helpers.ts';
import {
  clone,
  done,
  editPr,
  finish,
  idle,
  jobsOf,
  launcher,
  merges,
  one,
  queue,
  SHA,
  shim,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const dashboardMerge = (jobId: string) =>
  mergeJob(store, jobId, { session: 'dashboard', mode: 'dashboard' });

describe('a repository that leaves the merge to a person', () => {
  it('holds back a dependent ticket until the dashboard Merge closes the ticket (AC4, AC5)', async () => {
    setMergeAuthorization(store, clone, false);
    const first = ticket('First', { priority: 'P1' });
    const dependent = ticket('Dependent', { priority: 'P1', dependsOn: [first] });
    const l = launcher(done);

    const s = await queue(l);

    const jobId = jobsOf(first)[0]?.id ?? '';
    expect(s.tickets.map((t) => [t.ticketId, t.outcome, t.code])).toEqual([
      [first, 'needs-human', 'not-authorized'],
    ]);
    expect(l.calls).toHaveLength(1);
    expect(jobsOf(dependent)).toHaveLength(0);
    // A session caller is still refused; the dashboard's Merge merges and closes the ticket.
    expect(mergeJob(store, jobId, { session: 'someone' })).toMatchObject({
      outcome: 'blocked',
      code: 'not-authorized',
    });
    expect(dashboardMerge(jobId)).toMatchObject({ outcome: 'merged', verified: true });
    expect(merges()).toHaveLength(1);
    expect(status(first)).toBe('done');
    expect(listTickets(store, { view: 'ready' }).tickets.map((t) => t.id)).toContain(dependent);
  });

  it('records a merge made on GitHub with orch do (AC7)', async () => {
    setMergeAuthorization(store, clone, false);
    const id = ticket('Merged on GitHub');
    const job = finish(dispatchJob(store, { ticket: id, session: 'earlier', cwd: clone }).job);
    editPr(job, { state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } });

    const s = await one(launcher(idle), id);

    expect(s.tickets[0]?.outcome).toBe('done');
    expect(merges()).toHaveLength(0);
    expect(status(id)).toBe('done');
  });

  it('a dashboard Merge on a moved base reopens the job; orch do runs it to a ready PR again (AC6)', async () => {
    setMergeAuthorization(store, clone, false);
    const id = ticket('Base moves');
    let h2 = '';
    const first = (job: Job) => {
      finish(job);
      commitFile(clone, 'docs/notes.md', 'upstream\n', 'base moves');
      gitIn(clone, 'push', '-q', 'origin', 'main');
      shim.write({ api: { [`repos/acme/alpha/compare/main...${SHA}`]: { behind_by: 1 } } });
    };
    const second = (job: Job) => {
      expect(job.stage).toBe('pr');
      h2 = gitIn(job.worktreePath ?? '', 'rev-parse', 'HEAD');
      finish(job, {}, h2);
    };
    const l = launcher(first, second);

    const s1 = await one(l, id);
    const jobId = jobsOf(id)[0]?.id ?? '';
    expect(s1.tickets[0]).toMatchObject({ outcome: 'needs-human', code: 'not-authorized' });

    expect(dashboardMerge(jobId)).toMatchObject({ outcome: 'base-moved' });
    expect(getJob(store.db, jobId)).toMatchObject({ stage: 'pr', ownerSession: null });

    const s2 = await one(l, id);
    expect(s2.tickets[0]).toMatchObject({ outcome: 'needs-human', code: 'not-authorized', jobId });
    expect(getJob(store.db, jobId)).toMatchObject({ stage: 'completed', ciHead: h2 });
    expect(merges()).toHaveLength(0);
    expect(status(id)).toBe('in-progress');
  });
});
