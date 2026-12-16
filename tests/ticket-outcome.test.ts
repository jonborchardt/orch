/**
 * `showTicket`'s `outcome` (ticket 0471): how a closed ticket ended, from rows already recorded;
 * null while the ticket is open or in progress. Uses tests/ci-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { mergeJob } from '../src/ops/merge.ts';
import { addTicket, showTicket, ticketAction } from '../src/ops/tickets.ts';
import { clone, completed, job, store } from './ci-fixture.ts';

const ISO = /^\d{4}-\d\d-\d\dT/;
const outcome = (id: number) => showTicket(store, id).outcome;
const add = (title: string) => addTicket(store, { title, repo: clone }).id;

describe('ticket outcome', () => {
  it('a recorded merge names the job, PR, merge commit, time, and review rounds; before it, null', () => {
    const { c, ticketId } = completed();
    expect(outcome(ticketId)).toBeNull(); // in progress: the PR is not merged yet

    expect(mergeJob(store, c.id, { session: 'merger' })).toMatchObject({ outcome: 'merged' });

    const shown = showTicket(store, ticketId);
    expect(shown.ticket.status).toBe('done');
    expect(shown.outcome).toEqual({
      kind: 'merged',
      at: expect.stringMatching(ISO) as string,
      jobId: c.id,
      prUrl: job(c).prUrl,
      mergeCommit: 'c'.repeat(40),
      reviewRounds: 0, // a fast job has no review round, as the receipt's summary says
    });
    expect(shown.outcome).toMatchObject({ prUrl: expect.stringMatching(/\/pull\/\d+$/) as string });
    expect(shown.receipt?.jobId).toBe(c.id);
    expect(shown.receipt?.summary).toContain('0 review rounds');
  });

  it('closed by a person, dropped with and without a note, duplicate, and open', () => {
    const open = add('Open');
    expect(outcome(open)).toBeNull();

    const closed = add('Closed by hand');
    ticketAction(store, closed, { action: 'done' });
    expect(outcome(closed)).toEqual({ kind: 'closed', at: expect.stringMatching(ISO) as string });

    const dropped = add('Dropped');
    ticketAction(store, dropped, { action: 'drop', note: 'superseded by the new importer' });
    expect(outcome(dropped)).toEqual({
      kind: 'dropped',
      at: expect.stringMatching(ISO) as string,
      note: 'superseded by the new importer',
    });

    const bare = add('Dropped without a note');
    ticketAction(store, bare, { action: 'drop' });
    expect(outcome(bare)).toMatchObject({ kind: 'dropped', note: null });

    const duplicate = add('Duplicate');
    ticketAction(store, duplicate, { action: 'duplicate', of: open });
    expect(outcome(duplicate)).toEqual({
      kind: 'duplicate',
      at: expect.stringMatching(ISO) as string,
      of: open,
    });

    ticketAction(store, duplicate, { action: 'reopen' });
    expect(outcome(duplicate)).toBeNull();
  });
});
