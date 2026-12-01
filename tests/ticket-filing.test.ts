/** Ticket 0284: an agent's filing is capped or held by `agentFiling`; a person's never is. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addTicket, ticketAction, ticketHistory } from '../src/ops/tickets.ts';
import { createJob } from '../src/storage/jobs.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { makeRepo, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let alpha: string;
const repo = 'github.com/acme/alpha';

beforeEach(() => {
  store = tempStore();
  alpha = makeRepo('git@github.com:acme/alpha.git');
});
afterEach(() => {
  store.cleanup();
});

/** A job working on `ticketId` (or on no ticket). */
const jobFor = (ticketId?: number) =>
  createJob(store, {
    title: 'j',
    description: 'd',
    repo,
    repoPath: alpha,
    baseBranch: 'main',
    ...(ticketId === undefined ? {} : { ticketId }),
  }).id;
const person = (priority = 'P3') =>
  createTicket(store, { title: `Person ${priority}`, repo, repoPath: alpha, priority }).id;
const file = (fromJob: string | undefined, title: string, extra: Record<string, unknown> = {}) =>
  addTicket(store, { title, repo: alpha, ...(fromJob ? { fromJob } : {}), ...extra });
const created = (id: number) =>
  ticketHistory(store, id).find((e) => e.type === 'ticket.created')?.payload['filing'];

describe('agent filing (ticket 0284)', () => {
  it('holds a feature until a person changes its type; a bug is ready at once', () => {
    const job = jobFor(person());
    const feature = file(job, 'Nice to have', { type: 'feature' });
    expect(feature).toMatchObject({ type: 'question', ready: false });
    expect(feature.blockedBy.map((b) => b.kind)).toContain('question');
    expect(feature.filing).toMatch(/held as a question: an agent files a feature/);
    expect(feature.filing).toMatch(/as bug or chore/);
    expect(created(feature.id)).toBe(feature.filing);
    const released = ticketAction(store, feature.id, { action: 'edit', type: 'feature' });
    expect(released).toMatchObject({ type: 'feature', ready: true });

    const bug = file(job, 'Crash on start', { type: 'bug', priority: 'P3' });
    expect(bug).toMatchObject({ type: 'bug', priority: 'P3', ready: true, filing: null });
    expect(created(bug.id)).toBeUndefined();
  });

  it("caps priority at the job's ticket and at P2, and records the cap", () => {
    const low = file(jobFor(person('P3')), 'Low', { type: 'bug', priority: 'P0' });
    expect(low).toMatchObject({ type: 'bug', priority: 'P3', ready: true });
    expect(created(low.id)).toMatch(/priority P0 capped at P3/);
    const high = file(jobFor(person('P0')), 'High', { type: 'bug', priority: 'P0' });
    expect(high.priority).toBe('P2');
    expect(created(high.id)).toMatch(/priority P0 capped at P2/);
    expect(file(jobFor(), 'No ticket', { type: 'chore', priority: 'P1' }).priority).toBe('P2');
  });

  it('holds the sixth filing of one job and a filing three agent tickets deep', () => {
    const job = jobFor(person());
    for (let i = 1; i <= 5; i++)
      expect(file(job, `Bug ${String(i)}`, { type: 'bug' }).type).toBe('bug');
    const sixth = file(job, 'Bug 6', { type: 'bug' });
    expect(sixth.type).toBe('question');
    expect(created(sixth.id)).toMatch(/already filed 5 tickets \(at most 5 per job\)/);
    expect(sixth.filing).toMatch(/as bug or chore/);

    const first = file(jobFor(person()), 'Depth 1', { type: 'bug' });
    const second = file(jobFor(first.id), 'Depth 2', { type: 'bug' });
    expect(second.type).toBe('bug');
    const third = file(jobFor(second.id), 'Depth 3', { type: 'bug' });
    expect(third.type).toBe('question');
    expect(created(third.id)).toMatch(/chain of agent-filed tickets is 3 deep \(at most 2\)/);
  });

  it("never alters a person's ticket", () => {
    for (let i = 1; i <= 6; i++) file(undefined, `Mine ${String(i)}`, { type: 'bug' });
    const seventh = file(undefined, 'Mine 7', { type: 'feature', priority: 'P0' });
    expect(seventh).toMatchObject({
      origin: 'person',
      type: 'feature',
      priority: 'P0',
      ready: true,
      filing: null,
    });
    expect(created(seventh.id)).toBeUndefined();
  });
});
