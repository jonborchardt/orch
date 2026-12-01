/**
 * GitHub that cannot be read concerns one repository (ticket 0264, decision
 * 2026-11-30-narrowed-run-ending-outcomes): a run over every repository suspends that repository's
 * tickets for the session and goes on with the others; a run over the one repository ends. The
 * checkout-timeout twin is in tests/run-checkout-wait.test.ts. Uses tests/run-fixture.ts.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ticketKey } from '../src/core/tickets.ts';
import { setMergeAuthorization } from '../src/ops/merge.ts';
import { formatSummary } from '../src/ops/run-report.ts';
import { startSession } from '../src/ops/run.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { jobs } from '../src/storage/schema.ts';
import {
  type Act,
  beta,
  finish,
  jobsOf,
  lastSession,
  type Launcher,
  launcher,
  MIN,
  quick,
  shim,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const BETA = 'github.com/acme/beta';

/** What a session leaves that delivered the PR and released the job in ci, with GitHub then failing. */
const inCiUnreadable: Act = (job) => {
  store.db
    .update(jobs)
    .set({
      stage: 'ci',
      status: 'running',
      prUrl: 'https://github.com/acme/beta/pull/1',
      prState: 'ready',
      ownerSession: null,
      ownerToken: null,
      leaseExpiresAt: null,
    })
    .where(eq(jobs.id, job.id))
    .run();
  // The shim answers for one repository at a time: beta's now, and unreadable.
  shim.reset('acme/beta');
  shim.write({ fail: 'pr view' });
};
/** GitHub answers again, and the job is finished. */
const readable: Act = (job) => {
  shim.reset();
  finish(job);
};
// A poll longer than the wait between two reads: one sleep per wait, not thousands.
const run = (l: Launcher, repo: string | null = null) =>
  startSession(store, { mode: 'queue', repo }, { launch: l.launch, ...quick, pollMs: MIN });
const inBeta = (title: string, priority: string) =>
  addTicket(store, { title, repo: beta.clone, priority }).id;

describe('github-unreadable in one repository', () => {
  it('a run over every repository suspends it and goes on with the others', async () => {
    setMergeAuthorization(store, beta.clone, true);
    const unread = inBeta('Unreadable', 'P1');
    const same = inBeta('Same repository', 'P2');
    const other = ticket('Elsewhere', { priority: 'P3' });

    const s = await run(launcher(inCiUnreadable, readable));

    expect(s.tickets.map((t) => [t.ticketId, t.outcome, t.code])).toEqual([
      [unread, 'blocked', 'github-unreadable'],
      [other, 'done', 'done'],
    ]);
    const reason = s.tickets[0]?.reason ?? '';
    expect(reason).toContain('GitHub could not be read');
    expect(s.suspended).toEqual([{ repo: BETA, code: 'github-unreadable', reason }]);
    expect(formatSummary(s)).toContain(
      `Suspended repositories (1)\n${BETA} github-unreadable: ${reason}`,
    );
    expect(s.reason).toBe('no ready ticket is left that can be started (1 passed over)');
    expect(jobsOf(same)).toHaveLength(0);
    expect(status(same)).toBe('open');
    expect(status(other)).toBe('done');
    expect(lastSession()?.finished?.reason).toBe(s.reason);
  });

  it('a run over that repository ends at the ticket, and the next one is never started', async () => {
    setMergeAuthorization(store, beta.clone, true);
    const unread = inBeta('Unreadable', 'P1');
    const same = inBeta('Same repository', 'P2');

    const s = await run(launcher(inCiUnreadable, readable), beta.clone);

    expect(s.tickets.map((t) => [t.ticketId, t.outcome, t.code])).toEqual([
      [unread, 'blocked', 'github-unreadable'],
    ]);
    expect(s.reason).toBe(`ticket ${ticketKey(unread)} is blocked: ${s.tickets[0]?.reason ?? ''}`);
    expect(s.suspended).toEqual([]);
    expect(formatSummary(s)).not.toContain('Suspended');
    expect(jobsOf(same)).toHaveLength(0);
  });
});
