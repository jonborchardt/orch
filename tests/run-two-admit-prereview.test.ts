/**
 * CI-overlap mode admits during the pre-review CI pass (ticket 0353): under
 * `verification.authority: "ci"` a full job waiting for its pre-review verdict lets the
 * controller take a second ticket; when the verdict passes the job goes to `review`, waits for
 * the other job's current session, and gets the child slot before that job is relaunched (the
 * switching rule of ticket 0352, unchanged). Uses tests/two-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import type { ChildExit } from '../src/integrations/claude-session.ts';
import { startSession, type StepTrace } from '../src/ops/run.ts';
import { requestStop } from '../src/ops/runner-state.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { findArtifact } from '../src/storage/artifacts.ts';
import { clone, store } from './ci-fixture.ts';
import { checkInvariants, watchSessions } from './scenario/invariants.ts';
import {
  children,
  eventsOf,
  inPreReviewCi,
  job,
  jobsOf,
  merges,
  overlap,
  passing,
  QUICK,
  session,
  slot,
} from './two-fixture.ts';

describe('controller: CI-overlap mode admits during a pre-review CI pass', () => {
  it('admits B while A waits for its pre-review verdict, and A gets the next session (AC3)', async () => {
    const a = inPreReviewCi();
    const b = addTicket(store, { title: 'Admitted during pre-review CI', repo: clone }).id;
    overlap(2);
    // A pre-review pass: a draft PR, no approval.
    expect(findArtifact(store.db, a.jobId, 'decision.md')).toBeUndefined();

    const first = Promise.withResolvers<ChildExit>();
    let atLaunch: { stageA: string; ownerA: string | null; inFlight: number[] } | null = null;
    const c = children(
      // B's session runs until A's verdict has sent A to review.
      () => {
        atLaunch = {
          stageA: job(a.jobId).stage,
          ownerA: job(a.jobId).ownerSession,
          inFlight: session().inFlight.map((e) => e.ticketId),
        };
        return { done: first.promise };
      },
      // A's session: the test ends here, with `orch stop`.
      () => {
        requestStop(store.paths, 'now', slot());
        return { hang: true };
      },
    );
    const watch = watchSessions(store);
    let stageWhileBRan = '';
    const onStep = (s: StepTrace) => {
      watch.look();
      if (s.ticketId !== a.ticketId || c.live !== 1 || c.calls.length !== 1) return;
      // A's verdict passes while B's child runs.
      if (s.op === 'ci') passing(a.sha);
      if (s.due === null && job(a.jobId).stage === 'review') {
        // A needs a session and B's child is alive: A waits. B's session ends, B unmoved.
        stageWhileBRan = job(a.jobId).stage;
        first.resolve({ code: 0, signal: null, error: null });
      }
    };

    const s = await startSession(
      store,
      { mode: 'queue', repo: clone },
      { launch: watch.launch(c.launch), ...QUICK, onStep },
    );

    const [jobB] = jobsOf(b);
    expect(s.stopped).toBe(true);
    // (a) B's child was launched while A was in ci, unheld, both in flight.
    expect(atLaunch).toEqual({ stageA: 'ci', ownerA: null, inFlight: [a.ticketId, b] });
    // (b) A's verdict moved it to review under B's child: no merge, no second child.
    expect(stageWhileBRan).toBe('review');
    expect(job(a.jobId)).toMatchObject({ stage: 'review', ciStatus: 'passing', ciHead: a.sha });
    expect(merges()).toHaveLength(0);
    expect(c.overlaps).toBe(0);
    watch.look();
    expect([...checkInvariants(store), ...watch.found]).toEqual([]);
    // (c) B's session ended with B still needing one; the next launch is A's.
    expect(c.calls).toEqual([jobB?.id, a.jobId]);
    const [ofA] = eventsOf(a.jobId, 'runner.session');
    expect(ofA?.payload).toMatchObject({ inFlight: 2 });
    expect(ofA?.payload['childWaitMs']).toEqual(expect.any(Number));
    expect(ofA?.payload['childWaitMs']).toBeGreaterThanOrEqual(0);
  });
});
