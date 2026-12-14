/** The ticket page's factory map, read from storage: the authority that fixes its shape. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addTicket, ticketFlow } from '../src/ops/tickets.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { commitFile, makeRepo, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let repo: string;

beforeAll(() => {
  store = tempStore();
  repo = makeRepo('git@github.com:acme/alpha.git');
});
afterAll(() => {
  store.cleanup();
});

/** A ticket whose job recorded `stages` started and completed in turn, then `next` started. */
function ticketWith(stages: string[], next: string | null): number {
  const ticket = addTicket(store, { title: `t ${String(Math.random())}`, repo }).id;
  const job = createJob(store, {
    title: 'j',
    description: 'd',
    repo: 'github.com/acme/alpha',
    repoPath: repo,
    baseBranch: 'main',
    ticketId: ticket,
  });
  const at = new Date().toISOString();
  for (const stage of stages) {
    appendEvent(store.db, job.id, 'stage.started', { stage }, null, at);
    appendEvent(store.db, job.id, 'stage.completed', { stage, round: 1 }, null, at);
  }
  if (next) appendEvent(store.db, job.id, 'stage.started', { stage: next }, null, at);
  return ticket;
}

describe('ticketFlow authority', () => {
  it('draws a job whose events go simplify → pr as ci, and simplify → review as local', () => {
    const ci = ticketFlow(store, ticketWith(['spec', 'build', 'simplify'], 'pr'));
    expect(ci.authority).toBe('ci');
    expect(ci.graph.authority).toBe('ci');
    expect(ci.graph.edges.find((e) => e.id === 'apply>pr')?.count).toBe(1);
    expect(ci.graph.edges.some((e) => e.id === 'apply>select')).toBe(false);

    const local = ticketFlow(store, ticketWith(['spec', 'build', 'simplify'], 'review'));
    expect(local.authority).toBe('local');
    expect(local.graph.edges.find((e) => e.id === 'apply>select')?.count).toBe(1);
    expect(local.graph.edges.some((e) => e.id === 'ci>select')).toBe(false);
  });

  it('keeps the recorded authority at an event before the evidence', () => {
    const id = ticketWith(['spec', 'build', 'simplify'], 'pr');
    const first = ticketFlow(store, id).steps[0]?.id ?? 0;
    expect(ticketFlow(store, id, { at: String(first) }).graph.authority).toBe('ci');
  });

  it('falls back to the policy at the base, else local', () => {
    expect(ticketFlow(store, ticketWith(['spec'], 'build')).authority).toBe('local');
    commitFile(
      repo,
      'factory.json',
      JSON.stringify({ verification: { authority: 'ci', commands: [] } }),
    );
    expect(ticketFlow(store, ticketWith(['spec'], 'build')).authority).toBe('ci');
  });
});
