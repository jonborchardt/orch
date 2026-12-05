/**
 * Ticket 0365: answering a needs-human `duplicate:<ticket>` choice cancels the job and closes its
 * ticket as a duplicate of the named one, so no controller runs it again; every other cancel still
 * returns the ticket to `open` (decision 2026-12-05-duplicate-choice-closes-the-ticket).
 */
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError, WorkflowError } from '../src/core/errors.ts';
import { type Choice, parseChoices } from '../src/core/workflow.ts';
import { cancelJob, currentChoices, dashboardAction } from '../src/ops/actions.ts';
import { listTickets } from '../src/ops/tickets.ts';
import { eventsOfTypes } from '../src/storage/events.ts';
import { claimJob, createJob, getJob, transitionJob } from '../src/storage/jobs.ts';
import {
  createTicket,
  getTicket,
  listTicketEvents,
  ticketLifecycle,
} from '../src/storage/tickets.ts';
import { makeRepo, orch, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
// A real checkout: the `ready` view blocks a ticket whose repository is not there.
let REPO: { repo: string; repoPath: string };
beforeEach(() => {
  store = tempStore();
  REPO = { repo: 'github.com/acme/alpha', repoPath: makeRepo() };
});
afterEach(() => {
  store.cleanup();
});

const ticket = (title: string) =>
  createTicket(store, { title, type: 'bug', body: 'b', ...REPO }).id;
const jobOn = (ticketId: number) =>
  createJob(store, { title: 'T', description: 'd', baseBranch: 'main', ticketId, ...REPO }).id;

/** A job on `ticketId`, escalated from spec with `choices` (given as `--choice` values). */
function escalated(ticketId: number, choices: string[]) {
  const id = jobOn(ticketId);
  const { token } = claimJob(store, id, { session: 's' });
  transitionJob(store, id, 'start', { token });
  transitionJob(store, id, 'escalate', {
    token,
    reason: 'already fixed elsewhere?',
    choices: parseChoices(choices),
  });
  return id;
}
/** Answer the offered choice of `kind` through the dashboard. */
function answer(id: string, kind: Choice['kind']) {
  const choice = currentChoices(store, getJob(store.db, id))?.findIndex((c) => c.kind === kind);
  return dashboardAction(store, id, { action: 'answer', choice, force: true });
}
const history = (id: number) => listTicketEvents(store.db, id);
const ready = () => listTickets(store, { view: 'ready' }).tickets.map((t) => t.id);

describe('a needs-human duplicate choice (ticket 0365)', () => {
  it('answering a duplicate choice marks the ticket duplicate and never dispatches it again', () => {
    const a = ticket('The original');
    const b = ticket('The duplicate');
    const id = escalated(b, [`duplicate:${String(a)}=Close: fixed by the original`, 'cancel=Stop']);

    answer(id, 'duplicate');

    expect(getJob(store.db, id).status).toBe('cancelled');
    expect(getTicket(store.db, b)).toMatchObject({ status: 'duplicate', duplicateOf: a });
    const events = history(b);
    const marked = events.filter((e) => e.type === 'ticket.duplicate-marked');
    expect(marked).toHaveLength(1);
    expect(marked[0]?.payload).toMatchObject({
      from: 'in-progress',
      to: 'duplicate',
      of: a,
      job: id,
    });
    expect(String(marked[0]?.payload['note'])).toContain(id);
    expect(events.some((e) => e.type === 'ticket.reopened')).toBe(false);
    expect(ready()).not.toContain(b);
    expect(ready()).toContain(a);
    expect(() => jobOn(b)).toThrow(WorkflowError);
  });

  it('a plain cancel still reopens the ticket', () => {
    const a = ticket('The original');
    // A `cancel` choice answered in the dashboard, beside an unpicked duplicate choice.
    const b = ticket('Answered cancel');
    answer(escalated(b, [`duplicate:${String(a)}=Close as duplicate`, 'cancel=Stop']), 'cancel');
    // `orch factory cancel` and the dashboard's Cancel button.
    const c = ticket('Cancelled outright');
    cancelJob(store, jobOn(c), { session: 's', source: 'cli', reason: 'not now' });

    for (const t of [b, c]) {
      expect(getTicket(store.db, t)).toMatchObject({ status: 'open', duplicateOf: null });
      const types = history(t).map((e) => e.type);
      expect(types).toContain('ticket.reopened');
      expect(types).not.toContain('ticket.duplicate-marked');
      expect(ready()).toContain(t);
    }
  });

  it('refuses a duplicate of the own, a missing, or a duplicate ticket and writes nothing', () => {
    const a = ticket('The original');
    const dup = ticket('Already a duplicate');
    ticketLifecycle(store, dup, 'duplicate', { of: a });
    const b = ticket('Stuck');
    for (const of of [b, 9999, dup]) {
      const id = escalated(b, [`duplicate:${String(of)}=Close as duplicate`]);
      const before = history(b).length;
      expect(() => answer(id, 'duplicate')).toThrow(ValidationError);
      expect(getJob(store.db, id)).toMatchObject({ stage: 'needs-human', status: 'blocked' });
      expect(getTicket(store.db, b)).toMatchObject({ status: 'in-progress', duplicateOf: null });
      expect(history(b)).toHaveLength(before);
      expect(eventsOfTypes(store.db, id, ['job.cancelled'])).toHaveLength(0);
      // Free the ticket for the next case, the ordinary way.
      cancelJob(store, id, { session: 's', source: 'cli', reason: 'next case', force: true });
    }
  });

  it('refuses a duplicate cancel on a job with no ticket', () => {
    const id = createJob(store, { title: 'T', description: 'd', baseBranch: 'main', ...REPO }).id;
    const { token } = claimJob(store, id, { session: 's' });
    expect(() => transitionJob(store, id, 'cancel', { token, duplicateOf: 1 })).toThrow(
      ValidationError,
    );
    expect(getJob(store.db, id).status).not.toBe('cancelled');
  });

  it('the CLI records a duplicate choice with its ticket and lists the kind in its help', () => {
    const a = ticket('The original');
    const id = jobOn(ticket('Stuck'));
    const { token } = claimJob(store, id, { session: 's' });
    transitionJob(store, id, 'start', { token });
    const cli = (...args: string[]) => orch(store.home, tmpdir(), args);
    const r = cli(
      'job',
      'transition',
      id,
      'escalate',
      '--reason',
      'r',
      '--choice',
      `duplicate:${String(a)}=Close as duplicate`,
      '--token',
      token,
    );
    expect(r.code, r.err).toBe(0);
    expect(eventsOfTypes(store.db, id, ['job.blocked'])[0]?.payload['choices']).toContainEqual({
      kind: 'duplicate',
      of: a,
      label: 'Close as duplicate',
    });
    expect(cli('job', '--help').out).toContain('duplicate');
    expect(
      cli('job', 'transition', id, 'escalate', '--choice', 'duplicate=x', '--token', token).code,
    ).toBe(2);
  });
});
