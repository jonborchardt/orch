/**
 * The CI-overlap queue pass admits during a pre-review CI pass (ticket 0353), in the scenario
 * harness: `overlapPass` takes a second ticket while the one job in flight is a ci-authority full
 * job waiting for its pre-review verdict, and I10 to I13 hold after every operation and every
 * controller step. A file of its own: the job is driven through the real gates in a repository
 * whose baseline policy is `verification.authority: "ci"` (tests/two-fixture.ts on
 * tests/ci-fixture.ts), which the other scenario files' repository is not.
 */
import { describe, expect, it } from 'vitest';

import { ticketKey } from '../../src/core/tickets.ts';
import { findArtifact } from '../../src/storage/artifacts.ts';
import { clone, store } from '../ci-fixture.ts';
import { children, inPreReviewCi, job, jobsOf, session } from '../two-fixture.ts';
import { checkInvariants } from './invariants.ts';
import { scenario } from './ops.ts';

describe('two tickets in flight: admission during a pre-review CI pass', () => {
  it('overlapPass admits a second ticket beside a job in its pre-review ci, and I10 to I13 hold', async () => {
    const s = scenario(store, clone);
    const a = inPreReviewCi();
    const b = s.addTicket('Admitted during pre-review CI');
    // A pre-review pass: no approval exists for the job.
    expect(findArtifact(store.db, a.jobId, 'decision.md')).toBeUndefined();

    let atLaunch: { stageA: string; inFlight: number[] } | null = null;
    // B's child runs until `orch stop`, which arrives once it is seen running.
    const c = children(() => {
      atLaunch = {
        stageA: job(a.jobId).stage,
        inFlight: session().inFlight.map((e) => e.ticketId),
      };
      s.stop('now');
      return { hang: true };
    });

    // Checked by `scenario()`: the session watch after every step, the invariants after the pass.
    const summary = await s.overlapPass(c.launch);

    expect(summary.stopped).toBe(true);
    expect(atLaunch).toEqual({ stageA: 'ci', inFlight: [a.ticketId, b] });
    expect(c.calls).toEqual([jobsOf(b)[0]?.id]);
    expect(c.overlaps).toBe(0);
    expect(session().inFlight.map((e) => e.ticketId)).toEqual([a.ticketId, b]);
    expect([...checkInvariants(store), ...s.watch.found]).toEqual([]);

    // Nobody runs it now: `orch stop` discards the session and names both tickets.
    const said = s.stop('now').message;
    expect(said).toContain(ticketKey(a.ticketId));
    expect(said).toContain(ticketKey(b));
    expect([...checkInvariants(store), ...s.watch.found]).toEqual([]);
  });
});
