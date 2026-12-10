/**
 * A paused repository and the controller (ticket 0447, decision
 * 2026-12-09-pause-stops-only-new-work): its open tickets are never dispatched, `orch do` on one
 * is refused, and work already started runs to its outcome. Pausing writes one row and nothing
 * else: no job, runner-state file, or stop request.
 */
import { describe, expect, it } from 'vitest';

import { runnerSlots, stopRequests } from '../src/ops/runner-state.ts';
import { addTicket, pauseRepositoryAt, showTicket, ticketAction } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { createJob, getJob } from '../src/storage/jobs.ts';
import {
  beta,
  clone,
  done,
  finish,
  idle,
  jobsOf,
  launcher,
  one,
  queue,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const pause = (path = clone, paused = true) =>
  // A path never needs the user's config: reading it here would fail the test.
  pauseRepositoryAt(store, path, paused, path, () => {
    throw new Error('mergeRepos was read for a path');
  });
const reasons = (id: number) => showTicket(store, id).ticket.blockedBy.map((b) => b.detail);

describe('a paused repository', () => {
  it('orch do and orch ticket start refuse its open ticket, creating nothing', async () => {
    const id = ticket('Held');
    pause();
    const l = launcher(done);

    const s = await one(l, id);

    expect(s.tickets[0]).toMatchObject({ outcome: 'refused' });
    expect(s.tickets[0]?.reason).toContain('repository paused');
    expect(jobsOf(id)).toHaveLength(0);
    expect(l.calls).toHaveLength(0);
    expect(status(id)).toBe('open');
    expect(() => ticketAction(store, id, { action: 'start' })).toThrow(/repository paused/);
    expect(status(id)).toBe('open');
  });

  it('a queue dispatches none of its tickets and ends as for an empty queue', async () => {
    const id = ticket('Held');
    pause();
    for (const repo of [null, clone]) {
      const l = launcher(done);
      const s = await queue(l, repo);
      expect(s.reason).toBe('no ready ticket is left');
      expect(s.attempted).toBe(0);
      expect(l.calls).toHaveLength(0);
    }
    expect(jobsOf(id)).toHaveLength(0);

    // Another repository's ticket is still taken by the whole queue.
    const other = addTicket(store, { title: 'Free', repo: beta.clone }).id;
    const l = launcher(idle);
    const s = await queue(l);
    expect(s.tickets.map((t) => t.ticketId)).toEqual([other]);
    expect(jobsOf(other)).toHaveLength(1);
    expect(jobsOf(id)).toHaveLength(0);

    pause(clone, false);
    expect(reasons(id)).toEqual([]);
  });

  it("the controller's current ticket runs to its merge when the pause arrives mid-session", async () => {
    const id = ticket('Under way');
    const next = ticket('Next');
    const l = launcher((job) => {
      pause();
      finish(job);
    });

    const s = await queue(l);

    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[id, 'done']]);
    expect(status(id)).toBe('done');
    expect(jobsOf(next)).toHaveLength(0);
    expect(reasons(next)).toEqual([expect.stringMatching(/^repository paused/)]);
  });

  it('an in-progress ticket is not held: a later job for it is still claimed; pausing touches no job or runner file', () => {
    const id = ticket('Started before the pause');
    const repo = showTicket(store, id).ticket.repo;
    const job = (title: string) =>
      createJob(store, {
        title,
        description: title,
        repo,
        repoPath: clone,
        baseBranch: 'main',
        ticketId: id,
      });
    const first = job('First');
    const before = {
      job: getJob(store.db, first.id),
      events: listEvents(store.db, first.id, 1000).length,
      slots: runnerSlots(store.paths),
      stops: stopRequests(store.paths),
    };

    expect(pause()).toEqual({ repo, paused: true });

    expect({
      job: getJob(store.db, first.id),
      events: listEvents(store.db, first.id, 1000).length,
      slots: runnerSlots(store.paths),
      stops: stopRequests(store.paths),
    }).toEqual(before);
    expect(status(id)).toBe('in-progress');
    expect(reasons(id)).toEqual([]);
    // Its first job finished (as a merged-then-reopened or re-landed one does): the next is claimed.
    finish(first);
    expect(job('Re-land').ticketId).toBe(id);
    expect(status(id)).toBe('in-progress');
  });
});
