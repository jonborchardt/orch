/**
 * Pins the `/api/jobs` body (`board`) byte for byte, so a change to how its reads are made
 * (ticket 0491) cannot change what it answers. The golden was taken before those reads changed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { board } from '../src/server/api.ts';
import { appendEvent } from '../src/storage/events.ts';
import { seedDashboard, type SeededJobs } from './fixtures/dashboard.ts';
import { type TempStore, tempStore } from './helpers.ts';

const AT = new Date('2026-12-13T12:00:00.000Z');
// Recorded only, never opened: fixed strings keep the body the same on every machine.
const REPOS = { alpha: '/fixture/alpha', beta: '/fixture/beta', gamma: '/fixture/gamma' };

let store: TempStore;
let ids: SeededJobs;

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AT);
  store = tempStore();
  ids = seedDashboard(store, REPOS);
  const add = (id: string, type: string, payload: Record<string, unknown>) =>
    appendEvent(store.db, id, type, payload, 'test', AT.toISOString());
  // Repeats of the board's per-type reads, interleaved, so only the newest of each may count.
  for (const ciStatus of ['pending', 'failing', 'pending', 'passing', 'failing']) {
    add(ids.ciPending, 'ci.observed', { ciStatus, prState: 'open', head: `head-${ciStatus}` });
    add(ids.ciExhausted, 'ci.observed', { ciStatus, prState: 'open', head: 'h2' });
    add(ids.blocked, 'job.blocked', { reason: `blocked while ${ciStatus}` });
  }
  add(ids.completed, 'acceptance.declared', {
    ticket: null,
    items: [
      { id: 'a1', kind: 'screenshot', target: null, instruction: 'Light and dark' },
      { id: 'a2', kind: 'question', target: null, instruction: 'Is this right?' },
    ],
  });
  add(ids.completed, 'acceptance.proposed', {
    item: { id: 'a3', kind: 'document', target: 'README.md', instruction: 'Read it' },
  });
  add(ids.completed, 'acceptance.decided', { item: 'a2', decision: 'accept', digest: 'd' });
  add(ids.completed, 'acceptance.decided', { item: 'a2', decision: 'reject', digest: 'd' });
  // Merge evidence: one job has a refused attempt then a confirmed merge, one only refusals.
  add(ids.completed, 'pr.merged', { ok: false });
  add(ids.completed, 'pr.merged', { ok: true, mergeCommit: 'abc123' });
  add(ids.completed, 'pr.merged', { ok: false });
  add(ids.cancelled, 'pr.merged', { ok: false });
});

afterAll(() => {
  store.cleanup();
  vi.useRealTimers();
});

describe('board body', () => {
  it('is byte-identical to the golden taken before ticket 0491 changed its reads', async () => {
    let body = JSON.stringify(board(store));
    // Job ids are random; name them by their place in the seed.
    for (const [name, id] of Object.entries<string>({ ...ids }))
      body = body.split(id).join(`job-${name}`);
    await expect(body).toMatchFileSnapshot('fixtures/board-golden.txt');
  });
});
