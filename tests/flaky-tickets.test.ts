/** Ticket 0282: the pure rule for orch's tickets on recurring unreliable tests. */
import { describe, expect, it } from 'vitest';

import {
  FLAKY_TICKET_DAILY_CAP,
  FLAKY_TICKET_DAYS,
  FLAKY_TICKET_JOBS,
  flakyDecision,
  type FlakyFacts,
  type FlakyMatch,
  flakyPriority,
  flakyTicketTitle,
} from '../src/core/flaky-tickets.ts';
import { findDuplicates } from '../src/core/ticket-duplicates.ts';

const facts = (f: Partial<FlakyFacts> = {}): FlakyFacts => ({
  class: 'intermittent',
  jobs: 3,
  needsHuman: false,
  matches: [],
  filedToday: 0,
  ...f,
});
const match = (m: Partial<FlakyMatch> & Pick<FlakyMatch, 'id' | 'status'>): FlakyMatch => ({
  priority: 'P2',
  closedAt: null,
  postFix: false,
  ...m,
});

describe('flaky tickets rule', () => {
  it('has its constants', () => {
    expect([FLAKY_TICKET_JOBS, FLAKY_TICKET_DAYS, FLAKY_TICKET_DAILY_CAP]).toEqual([3, 7, 5]);
  });

  it('priority: P1 on a needs-human stop, else P2 from two jobs, else P3', () => {
    expect(flakyPriority(true, 1)).toBe('P1');
    expect(flakyPriority(false, 2)).toBe('P2');
    expect(flakyPriority(false, 1)).toBe('P3');
  });

  it('files from the third job, and only for an intermittent test', () => {
    expect(flakyDecision(facts({ jobs: 2 }))).toEqual({ kind: 'none' });
    expect(flakyDecision(facts())).toEqual({ kind: 'file', priority: 'P2', related: null });
    expect(flakyDecision(facts({ needsHuman: true }))).toEqual({
      kind: 'file',
      priority: 'P1',
      related: null,
    });
    for (const c of ['unknown', 'baseline', 'regression-candidate'] as const) {
      expect(flakyDecision(facts({ class: c, jobs: 9 }))).toEqual({ kind: 'none' });
    }
  });

  it('notes the lowest open match, raising it to P1 only when the rule gives P1', () => {
    const open = [match({ id: 9, status: 'in-progress' }), match({ id: 4, status: 'open' })];
    expect(flakyDecision(facts({ matches: open }))).toEqual({
      kind: 'note',
      ticket: 4,
      raise: false,
    });
    expect(flakyDecision(facts({ matches: open, needsHuman: true }))).toEqual({
      kind: 'note',
      ticket: 4,
      raise: true,
    });
    // Never lowered, never raised past P1.
    for (const priority of ['P0', 'P1'] as const) {
      const m = [match({ id: 4, status: 'open', priority })];
      expect(flakyDecision(facts({ matches: m, needsHuman: true }))).toMatchObject({
        raise: false,
      });
    }
    // An open match wins over dropped, duplicate and done ones, and over the cap.
    const mixed = [
      match({ id: 2, status: 'duplicate' }),
      match({ id: 3, status: 'dropped' }),
      match({ id: 5, status: 'done', closedAt: '2026-12-01', postFix: true }),
      match({ id: 7, status: 'open' }),
    ];
    expect(flakyDecision(facts({ matches: mixed, filedToday: 5 }))).toEqual({
      kind: 'note',
      ticket: 7,
      raise: false,
    });
  });

  it('a done match decides by its post-fix sighting; the most recently closed one decides', () => {
    const done = (id: number, closedAt: string, postFix: boolean) =>
      match({ id, status: 'done', closedAt, postFix });
    expect(flakyDecision(facts({ matches: [done(5, '2026-12-01', true)] }))).toEqual({
      kind: 'file',
      priority: 'P2',
      related: 5,
    });
    expect(flakyDecision(facts({ matches: [done(5, '2026-12-01', false)] }))).toEqual({
      kind: 'not-filed',
      reason: 'not-post-fix',
      ticket: 5,
    });
    const two = [done(5, '2026-12-02', true), done(6, '2026-12-01', false)];
    expect(flakyDecision(facts({ matches: two }))).toMatchObject({ kind: 'file', related: 5 });
    const later = [done(5, '2026-12-01', true), done(6, '2026-12-02', false)];
    expect(flakyDecision(facts({ matches: later }))).toMatchObject({
      kind: 'not-filed',
      ticket: 6,
    });
    // A done match outranks dropped and duplicate ones.
    const withDropped = [match({ id: 3, status: 'dropped' }), done(5, '2026-12-01', true)];
    expect(flakyDecision(facts({ matches: withDropped }))).toMatchObject({
      kind: 'file',
      related: 5,
    });
  });

  it('files nothing for only dropped or duplicate matches', () => {
    for (const status of ['dropped', 'duplicate'] as const) {
      expect(flakyDecision(facts({ matches: [match({ id: 3, status })] }))).toEqual({
        kind: 'not-filed',
        reason: 'dropped-or-duplicate',
        ticket: null,
      });
    }
  });

  it('files nothing at the daily cap of 5', () => {
    expect(flakyDecision(facts({ filedToday: 4 }))).toMatchObject({ kind: 'file' });
    expect(flakyDecision(facts({ filedToday: 5 }))).toEqual({
      kind: 'not-filed',
      reason: 'daily-cap',
      ticket: null,
    });
  });

  it('the title is the key the duplicate matcher compares', () => {
    const title = flakyTicketTitle('web/src/App.test.tsx', 'Loading > shows');
    expect(title).toBe('Unreliable test: web/src/App.test.tsx > Loading > shows');
    expect(flakyTicketTitle('tests/a.test.ts', '')).toBe('Unreliable test: tests/a.test.ts');
    const agent = {
      title: 'Flaky loading',
      body: '`src/App.test.tsx > Loading > shows` times out',
    };
    expect(findDuplicates(agent, [{ id: 1, title, body: '' }])).toEqual([
      { id: 1, key: 'test web/src/app.test.tsx > loading > shows' },
    ]);
  });
});
