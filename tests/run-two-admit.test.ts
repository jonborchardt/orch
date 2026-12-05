/**
 * CI-overlap mode (ticket 0289): with `maxJobsInFlight` at 2, a repository's `orch start` admits
 * the next ticket while its one job waits for CI, merges that job through `mergeJob` while the
 * second job's child runs, and the second job then delivers on a head that contains the merge.
 * The scenario harness's invariants (I10 to I13: at most two entries, one child at a time, no
 * ticket in flight taken again, no entry lost) are looked at after every step and launch.
 * Uses tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { RUNNER_SESSION, startSession, type StepTrace } from '../src/ops/run.ts';
import { readSessionLog } from '../src/ops/runner-state.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { integrateBase } from '../src/ops/worktree.ts';
import { claimJob, releaseJob } from '../src/storage/jobs.ts';
import { bare, checks, clone, run, shim, store } from './ci-fixture.ts';
import { type Ctx, deliverPr, go, head, toPr, verify } from './drive.ts';
import { gitIn } from './helpers.ts';
import { checkInvariants, watchSessions } from './scenario/invariants.ts';
import {
  children,
  eventsOf,
  evidence,
  inCi,
  job,
  jobsOf,
  leases,
  merges,
  overlap,
  passing,
  QUICK,
  session,
  slot,
} from './two-fixture.ts';

const EXIT = { code: 0, signal: null, error: null };

describe('controller: CI-overlap mode admits a second ticket', () => {
  it('runs B while A waits for CI, merges A under B, and B delivers on the merged base (AC5, AC6)', async () => {
    const a = inCi();
    const b = addTicket(store, { title: 'Admitted beside A', repo: clone }).id;
    overlap(2);
    // A's merge commit: GitHub names it, and origin's main gets it when A merges.
    const m = gitIn(clone, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'Merge A');
    shim.write({ mergeOid: m });

    const merged = Promise.withResolvers<null>();
    let atLaunch: { stageA: string; ownerA: string | null; inFlight: number[] } | null = null;
    let liveAtMerge = -1;
    let delivered = '';
    const c = children((jobId) => {
      atLaunch = {
        stageA: job(a.jobId).stage,
        ownerA: job(a.jobId).ownerSession,
        inFlight: session().inFlight.map((e) => e.ticketId),
      };
      // B's session: it waits until A merged, then works B to ci on the base that holds A.
      const done = (async () => {
        await merged.promise;
        const { token } = claimJob(store, jobId, { session: RUNNER_SESSION });
        const ctx: Ctx = {
          id: jobId,
          token,
          dir: jobArtifactDir(jobId, store.paths),
          wt: job(jobId).worktreePath ?? '',
        };
        toPr(store, ctx);
        integrateBase(store, jobId, { token });
        verify(store, ctx);
        deliverPr(store, ctx);
        go(store, ctx, 'start');
        delivered = head(ctx.wt);
        checks(delivered, [run('test', 'success')]);
        releaseJob(store, jobId, { token });
        return EXIT;
      })();
      return { done };
    });
    const watch = watchSessions(store);
    const onStep = (s: StepTrace) => {
      watch.look();
      // A's verdict passes while B's child runs.
      if (s.ticketId === a.ticketId && s.op === 'ci' && c.live === 1) passing(a.sha);
    };
    const log = (line: string) => {
      if (!line.startsWith('  merge: merged') || liveAtMerge !== -1) return;
      liveAtMerge = c.live;
      gitIn(clone, 'push', '-q', bare, `${m}:refs/heads/main`);
      merged.resolve(null);
    };

    const s = await startSession(
      store,
      { mode: 'queue', repo: clone },
      { launch: watch.launch(c.launch), ...QUICK, onStep, log },
    );

    const [jobB] = jobsOf(b);
    // B's child ran while A was in ci, unheld, with both in flight; A merged under it.
    expect(atLaunch).toEqual({ stageA: 'ci', ownerA: null, inFlight: [a.ticketId, b] });
    expect(liveAtMerge).toBe(1);
    // AC6: one child at a time, only B's.
    expect(c.overlaps).toBe(0);
    watch.look();
    expect([...checkInvariants(store), ...watch.found]).toEqual([]);
    expect(c.calls).toEqual([jobB?.id]);
    // A's visit-long lease went back at admission; its reads after it claimed per read.
    expect(leases(a.jobId)).toContain('job.released');
    // Both merged, A first; B at a head that contains A's merge commit, with CI evidence for it.
    expect(s.tickets.map((r) => [r.ticketId, r.outcome])).toEqual([
      [a.ticketId, 'done'],
      [b, 'done'],
    ]);
    expect(merges()).toHaveLength(2);
    expect(showTicket(store, b).ticket.status).toBe('done');
    expect(job(jobB?.id ?? '')).toMatchObject({ ciHead: delivered, ciStatus: 'passing' });
    expect(() => gitIn(clone, 'merge-base', '--is-ancestor', m, delivered)).not.toThrow();
    const observed = eventsOf(jobB?.id ?? '', 'ci.observed').map((e) => e.payload);
    expect(observed).toContainEqual(expect.objectContaining({ head: delivered }));

    // AC9: the run and the payloads record the setting.
    const runs = readSessionLog(store.paths, slot());
    expect(runs.map((e) => e.maxJobsInFlight)).toEqual([2, 2]);
    for (const e of eventsOf(jobB?.id ?? '', 'runner.session')) {
      expect(e.payload).toMatchObject({ maxJobsInFlight: 2, inFlight: 2 });
    }

    // Ticket 0368: A's one visit says a second ticket was admitted, and B's take says how.
    const visits = evidence('admission');
    expect(visits.filter((v) => v.ticket === a.ticketId)).toEqual([
      expect.objectContaining({ job: a.jobId, admitted: true, session: session().id }),
    ]);
    expect(visits.find((v) => v.ticket === a.ticketId)?.reads).toBeGreaterThan(0);
    expect(evidence('take')).toEqual([
      expect.objectContaining({ ticket: a.ticketId, pick: 'resume', admitted: false }),
      expect.objectContaining({ ticket: b, how: 'next', pick: 'ready', admitted: true }),
    ]);
    // B's visits began once A had left: admission was evaluated for B, and nothing was admitted.
    for (const v of visits.filter((x) => x.ticket === b)) expect(v.admitted).toBe(false);
  });
});
