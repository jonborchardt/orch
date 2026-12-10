/**
 * A queue session whose ticket in scope is blocked only by a checkout that did not answer the
 * list's Git check waits for it instead of ending "no ready ticket is left" (ticket 0434, decision
 * 2026-12-09-scoped-ticket-reads-check-their-own-checkouts). Only the list's lookup is replaced;
 * dispatch keeps its real one. Uses tests/run-fixture.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { displayPath } from '../src/core/paths.ts';

import { ticketKey } from '../src/core/tickets.ts';
import { QUEUE_WAITS, type RunOptions, startSession } from '../src/ops/run.ts';
import {
  DISPATCH_REPO_CHECK_BUDGET_MS,
  REPO_TIMEOUT_TTL_MS,
  showTicket,
} from '../src/ops/tickets.ts';
import {
  clone,
  done,
  evidence,
  type Launcher,
  launcher,
  MIN,
  quick,
  sleeper,
  status,
  store,
  ticket,
  waitLines,
} from './run-fixture.ts';

/** The list's lookups: `timeouts` of them time out, or every one finds no repository (`missing`). */
const git = vi.hoisted(() => ({ timeouts: 0, missing: false, skew: 0 }));
vi.mock('../src/git/repo.ts', async (original) => {
  const real = await original<typeof import('../src/git/repo.ts')>();
  return {
    ...real,
    commonGitDirWithin: (cwd: string, timeoutMs: number) => {
      if (timeoutMs === DISPATCH_REPO_CHECK_BUDGET_MS)
        return real.commonGitDirWithin(cwd, timeoutMs);
      if (git.missing) return undefined;
      if (git.timeouts <= 0) return real.commonGitDirWithin(cwd, timeoutMs);
      git.timeouts -= 1;
      return { timedOut: true as const };
    },
  };
});
// The list remembers a timeout for 60 s of `Date.now`: each fake sleep moves that clock on, and
// each test starts past the previous test's memo (the clock never goes back).
beforeEach(() => {
  Object.assign(git, { timeouts: 0, missing: false, skew: git.skew + REPO_TIMEOUT_TTL_MS });
  const realNow = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + git.skew);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const opts = (l: Launcher, o: RunOptions = {}): RunOptions => ({
  launch: l.launch,
  ...quick,
  pollMs: 120 * MIN,
  queueWaits: QUEUE_WAITS,
  ...o,
});
const clocked = () => {
  const s = sleeper();
  const sleep = (ms: number) => {
    git.skew += ms;
    return s.sleep(ms);
  };
  return { seen: s.seen, sleep };
};
const filed = (title: string) => {
  const id = ticket(title);
  const wait = `checkout ${displayPath(showTicket(store, id).ticket.repoPath)} to answer Git for ticket ${ticketKey(id)}`;
  return { id, wait };
};

describe('a ticket in scope behind a checkout that did not answer Git', () => {
  it('is waited for, and taken once the checkout answers (AC4)', async () => {
    const { id, wait } = filed('Behind a slow disk');
    git.timeouts = 1;
    const { seen, sleep } = clocked();
    const l = launcher(done);

    const s = await startSession(store, { mode: 'queue', repo: clone }, opts(l, { sleep }));

    expect(seen.sleeps).toEqual([MIN]);
    expect(seen.waits.map((w) => w.reason)).toEqual([wait]);
    expect(waitLines()).toEqual(['queue start', 'queue end taken']);
    expect(evidence().find((e) => e.kind === 'wait')).toMatchObject({ reason: wait });
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[id, 'done']]);
    expect(s.reason).toBe('no ready ticket is left');
    expect(status(id)).toBe('done');
  });

  it('for no longer than the bound, and the end reason names the checkout (AC5)', async () => {
    const { id, wait } = filed('Behind a hung disk');
    git.timeouts = Infinity;
    const { seen, sleep } = clocked();
    const l = launcher(done);

    const s = await startSession(
      store,
      { mode: 'queue', repo: clone },
      opts(l, { sleep, queueWaits: { boundSeconds: 120 } }),
    );

    expect(seen.sleeps).toEqual([MIN, MIN]);
    expect(l.calls).toEqual([]);
    expect(s.reason).toBe(`no ready ticket is left; waited 2 min for ${wait}`);
    expect(evidence().filter((e) => e.kind === 'wait')).toMatchObject([
      { wait: 'queue', phase: 'start', reason: wait },
      { wait: 'queue', phase: 'end', outcome: 'bound', reason: wait },
    ]);
    expect(status(id)).toBe('open');
  });

  it('a missing checkout is not waited for: the session ends at once (AC6)', async () => {
    const id = ticket('Checkout gone');
    git.missing = true;
    const { seen, sleep } = clocked();

    const s = await startSession(
      store,
      { mode: 'queue', repo: clone },
      opts(launcher(done), { sleep }),
    );

    expect(seen.sleeps).toEqual([]);
    expect(waitLines()).toEqual([]);
    expect(s.reason).toBe('no ready ticket is left');
    expect(status(id)).toBe('open');
  });
});
