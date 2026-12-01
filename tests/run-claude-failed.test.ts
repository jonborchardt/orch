/**
 * A Claude child that cannot start concerns its ticket the first time: the ticket is passed over.
 * Twice in a row on different tickets, claude cannot start at all, and the run ends (ticket 0264,
 * decision 2026-11-30-narrowed-run-ending-outcomes). In both session kinds. Uses
 * tests/run-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import type { ChildExit } from '../src/integrations/claude-session.ts';
import { ticketKey } from '../src/core/tickets.ts';
import { clone, done, exiting, idle, jobsOf, launcher, queue, ticket } from './run-fixture.ts';

const failed = (error: string): ChildExit => ({ code: null, signal: null, error });
const ENOENT = failed('spawn claude ENOENT');
const EACCES = failed('spawn claude EACCES');

describe.each([
  ['every repository', () => null],
  ['one repository', () => clone],
])('claude-failed in a run over %s', (_, repo) => {
  it('on two tickets in a row ends the run with the second reason, before the next ticket', async () => {
    const first = ticket('No claude', { priority: 'P1' });
    const second = ticket('Still none', { priority: 'P2' });
    const third = ticket('Never started', { priority: 'P3' });

    const s = await queue(exiting(launcher(idle, idle, done), ENOENT, EACCES), repo());

    expect(s.tickets.map((t) => [t.ticketId, t.outcome, t.code])).toEqual([
      [first, 'blocked', 'claude-failed'],
      [second, 'blocked', 'claude-failed'],
    ]);
    expect(s.reason).toBe(`ticket ${ticketKey(second)} is blocked: claude: spawn claude EACCES`);
    // The ticket the run ended on is not counted as passed over.
    expect(s.spent).toEqual([]);
    expect(jobsOf(third)).toHaveLength(0);
  });

  it('once passes the ticket over, and a done in between starts the count again', async () => {
    const first = ticket('No claude', { priority: 'P1' });
    const second = ticket('Runs', { priority: 'P2' });
    const third = ticket('No claude again', { priority: 'P3' });

    const s = await queue(exiting(launcher(idle, done, idle), ENOENT, null, ENOENT), repo());

    expect(s.tickets.map((t) => [t.ticketId, t.outcome, t.code])).toEqual([
      [first, 'blocked', 'claude-failed'],
      [second, 'done', 'done'],
      [third, 'blocked', 'claude-failed'],
    ]);
    expect(s.reason).toBe('no ready ticket is left that can be started (2 passed over)');
    // Never taken again in the session: one job each, one launch each.
    expect([first, third].map((t) => jobsOf(t).length)).toEqual([1, 1]);
  });
});
