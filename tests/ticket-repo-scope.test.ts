/**
 * A scoped ticket read checks only the checkouts of the tickets it returns, so another
 * repository's hung checkout cannot spend its Git budget (ticket 0434, decision
 * 2026-12-09-scoped-ticket-reads-check-their-own-checkouts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { blockReasons, checkoutWait } from '../src/core/tickets.ts';
import { addTicket, listTickets, showTicket } from '../src/ops/tickets.ts';
import { makeRepo, type TempStore, tempStore } from './helpers.ts';

/** Each list lookup; a path in `hang` moves the faked clock past its timeout (`REPO_CHECK_BUDGET_MS`). */
const git = vi.hoisted(() => ({ calls: [] as string[], hang: [] as string[], skew: 0 }));
vi.mock('../src/git/repo.ts', async (original) => {
  const real = await original<typeof import('../src/git/repo.ts')>();
  return {
    ...real,
    commonGitDirWithin: (cwd: string, timeoutMs: number) => {
      git.calls.push(cwd);
      if (!git.hang.includes(cwd)) return real.commonGitDirWithin(cwd, timeoutMs);
      git.skew += timeoutMs + 1;
      return { timedOut: true as const };
    },
  };
});

let store: TempStore;
beforeEach(() => {
  Object.assign(git, { calls: [], hang: [], skew: 0 });
  const realNow = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + git.skew);
  store = tempStore();
});
afterEach(() => {
  vi.restoreAllMocks();
  store.cleanup();
});

describe('a scoped ticket read', () => {
  it('a hung checkout in another repository does not spend the budget (AC1, AC2, AC3)', () => {
    const repoB = makeRepo('git@github.com:acme/hung.git');
    const repoA = makeRepo('git@github.com:acme/fine.git');
    // B is filed first: in id order its lookup would come first and use the whole budget.
    const b = addTicket(store, { title: 'Behind a hung checkout', repo: repoB });
    const a = addTicket(store, { title: 'Ready here', repo: repoA });
    git.hang = [b.repoPath];
    git.calls = [];

    const ready = listTickets(store, { view: 'ready', repo: repoA }).tickets;
    expect(ready.map((t) => t.id)).toEqual([a.id]);
    expect(git.calls).toEqual([a.repoPath]);

    git.calls = [];
    expect(showTicket(store, a.id).ticket.ready).toBe(true);
    expect(git.calls).toEqual([a.repoPath]);

    // Unfiltered, every open ticket's checkout shares one budget: B's hang leaves A unchecked.
    git.calls = [];
    const all = listTickets(store, { view: 'all' }).tickets;
    expect(git.calls).toEqual([b.repoPath]);
    const blocked = all.find((t) => t.id === a.id)?.blockedBy;
    expect(blocked).toMatchObject([{ kind: 'repository', checkout: a.repoPath }]);
    expect(blocked?.[0]?.detail).toMatch(/was not checked/);
  });
});

describe('checkoutWait', () => {
  const reasons = (
    repoProblem: string | null,
    repoCheckout?: string,
    activeJob: string | null = null,
  ) => blockReasons({ type: 'bug' }, { dependencies: [], activeJob, repoProblem, repoCheckout });

  it('names the checkout only when a timeout or an unchecked lookup is all that blocks (AC6, AC7)', () => {
    const wait = 'checkout /c/x to answer Git';
    expect(checkoutWait(reasons('did not answer Git in time', '/c/x'))).toBe(wait);
    expect(checkoutWait(reasons('was not checked', '/c/x'))).toBe(wait);
    expect(reasons('was not checked', '/c/x')).toMatchObject([{ checkout: '/c/x' }]);
    // A missing checkout needs a person.
    expect(checkoutWait(reasons('is not available here'))).toBeNull();
    expect(reasons('is not available here')[0]).not.toHaveProperty('checkout');
    // Any other blocker beside it: not waited for.
    expect(checkoutWait(reasons('did not answer Git in time', '/c/x', 'job-1'))).toBeNull();
    const dep = blockReasons(
      { type: 'bug' },
      {
        dependencies: [{ id: 7, status: 'open', duplicateOf: null }],
        activeJob: null,
        repoProblem: 'was not checked',
        repoCheckout: '/c/x',
      },
    );
    expect(checkoutWait(dep)).toBeNull();
    expect(checkoutWait([])).toBeNull();
  });
});
