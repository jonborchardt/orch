/**
 * `orch job wait` (ticket 0238): a named blocker becomes a dependency of the job's ticket and parks
 * the job in its stage, released and not in needs-human; every refusal writes nothing. The plan,
 * the dashboard blocker, and the ticket chip say "waiting on", and removing the dependency lets the
 * job continue by the normal paths.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OrchError } from '../src/core/errors.ts';
import { waitsOn, waitToIntegrate } from '../src/core/tickets.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { planJob } from '../src/ops/factory.ts';
import { addTicket, showTicket, ticketAction } from '../src/ops/tickets.ts';
import { blockerOf, liveness } from '../src/server/status.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, getJob, transitionJob, waitJob } from '../src/storage/jobs.ts';
import { type Job, jobs } from '../src/storage/schema.ts';
import { allTickets, waitingOn } from '../src/storage/tickets.ts';
import { ticketState } from '../web/src/ticketState.ts';
import { json, makeRepoWithOrigin, orch, tempDir, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let repo: string;

beforeAll(() => {
  store = tempStore();
  repo = makeRepoWithOrigin('git@github.com:acme/alpha.git').clone;
});
afterAll(() => {
  store.cleanup();
});

const ticket = (title: string) => addTicket(store, { title, repo }).id;

/** A ticket's job in build, running, held by a session: what a builder escalating from build sees. */
function building(): { job: Job; token: string; ticketId: number } {
  const ticketId = ticket('Blocked by a flake');
  const job = dispatchJob(store, { ticket: ticketId, session: 's', cwd: tempDir() }).job;
  store.db.update(jobs).set({ stage: 'build', status: 'running' }).where(eq(jobs.id, job.id)).run();
  const { token } = claimJob(store, job.id, { session: 'builder' });
  return { job: getJob(store.db, job.id), token, ticketId };
}

/** Everything a refused wait must leave as it was. */
const snapshot = (jobId: string) => ({
  job: getJob(store.db, jobId),
  links: allTickets(store.db).map((t) => [t.id, t.dependsOn]),
  events: listEvents(store.db, jobId, 1000).length,
  revisions: allTickets(store.db).map((t) => t.revision),
});

const exitOf = (f: () => unknown): number => {
  try {
    f();
  } catch (err) {
    if (err instanceof OrchError) return err.exitCode;
    throw err;
  }
  return 0;
};

describe('orch job wait', () => {
  it('records the dependencies and parks the job in build, released, not needs-human (AC1, AC3)', () => {
    const { job, token, ticketId } = building();
    const b1 = ticket('Flaky e2e one');
    const b2 = ticket('Flaky e2e two');
    const r = orch(store.home, tempDir(), [
      'job',
      'wait',
      job.id,
      '--on',
      String(b1),
      '--on',
      `#${String(b2)}`,
      '--reason',
      'fix the flake first',
      '--token',
      token,
      '--json',
    ]);
    expect(r.code, r.err).toBe(0);
    const shown = json<{ ticket: { dependsOn: number[] } }>(
      orch(store.home, tempDir(), ['ticket', 'show', String(ticketId), '--json']),
    );
    expect(shown.ticket.dependsOn).toEqual([b1, b2]);
    const after = getJob(store.db, job.id);
    expect(after).toMatchObject({ stage: 'build', status: 'pending', ownerSession: null });
    const events = listEvents(store.db, job.id, 1000);
    expect(events.filter((e) => e.type === 'job.waiting').map((e) => e.payload)).toEqual([
      { stage: 'build', on: [b1, b2], reason: 'fix the flake first' },
    ]);
    expect(events.some((e) => e.type === 'job.blocked')).toBe(false);
    expect(waitingOn(store.db, after)).toEqual([b1, b2]);
  });

  it('refuses a missing ticket (3), no --on (2), and a wrong token (4), writing nothing (AC2)', () => {
    const { job, token } = building();
    const b = ticket('Blocker');
    const before = snapshot(job.id);
    const wait = (...extra: string[]) =>
      orch(store.home, tempDir(), ['job', 'wait', job.id, '--reason', 'r', ...extra]).code;
    expect(wait('--on', '9999', '--on', String(b), '--token', token)).toBe(3);
    expect(wait('--token', token)).toBe(2);
    expect(wait('--on', String(b), '--token', 'not-the-token')).toBe(4);
    expect(snapshot(job.id)).toEqual(before);
  });

  it('refuses its own ticket, a closed ticket, a cycle, no ticket, and needs-human (1), writing nothing (AC2)', () => {
    const { job, token, ticketId } = building();
    const done = ticket('Done');
    ticketAction(store, done, { action: 'done' });
    const dropped = ticket('Dropped');
    ticketAction(store, dropped, { action: 'drop' });
    const original = ticket('Original');
    const dup = ticket('Dup');
    ticketAction(store, dup, { action: 'duplicate', of: original });
    // The blocker already depends on the job's ticket: waiting on it would close a cycle.
    const cyclic = ticket('Depends on the job');
    ticketAction(store, cyclic, { action: 'dep-add', target: ticketId });
    const before = snapshot(job.id);
    const wait = (on: number) => () => waitJob(store, job.id, { token }, { on: [on], reason: 'r' });
    for (const on of [ticketId, done, dropped, dup]) expect(exitOf(wait(on)), String(on)).toBe(1);
    expect(wait(cyclic)).toThrow(/Dependency cycle: .* -> .* -> /);
    expect(exitOf(wait(cyclic))).toBe(1);
    expect(snapshot(job.id)).toEqual(before);

    // A job with no ticket, and one waiting in needs-human.
    const loose = dispatchJob(store, {
      title: 'No ticket',
      description: 'd',
      session: 's',
      cwd: repo,
    }).job;
    const looseToken = claimJob(store, loose.id, { session: 'builder' }).token;
    const unlinked = snapshot(loose.id);
    expect(
      exitOf(() =>
        waitJob(store, loose.id, { token: looseToken }, { on: [original], reason: 'r' }),
      ),
    ).toBe(1);
    expect(snapshot(loose.id)).toEqual(unlinked);
    transitionJob(store, job.id, 'escalate', { token, reason: 'a person decides' });
    const human = snapshot(job.id);
    expect(exitOf(wait(original))).toBe(1);
    expect(snapshot(job.id)).toEqual(human);
  });

  it('keeps a link that already exists and adds the rest', () => {
    const { job, token, ticketId } = building();
    const a = ticket('Already a dependency');
    const b = ticket('New');
    ticketAction(store, ticketId, { action: 'dep-add', target: a });
    waitJob(store, job.id, { token }, { on: [a, b], reason: 'r' });
    expect(showTicket(store, ticketId).ticket.dependsOn).toEqual([a, b]);
  });
});

describe('a waiting job', () => {
  it('is reported as waiting by the plan, the dashboard, and the ticket chip (AC8, AC9)', () => {
    const { job, token, ticketId } = building();
    const b1 = ticket('One');
    const b2 = ticket('Two');
    waitJob(store, job.id, { token }, { on: [b1, b2], reason: 'r' });
    const plan = planJob(store, job.id);
    expect(plan.step).toBe('waiting');
    expect(plan.waitingOn).toEqual([b1, b2]);
    const keys = [b1, b2].map((b) => String(b).padStart(4, '0')).join(', ');
    expect(plan.reason).toContain(keys);
    expect(plan.commands).toEqual([]);

    const row = getJob(store.db, job.id);
    const blocker = blockerOf(row, liveness(row), {
      events: new Map(),
      artifacts: [],
      latestRun: null,
      waitingOn: waitingOn(store.db, row),
    });
    expect(blocker).toMatchObject({
      kind: 'waiting',
      summary: `Waiting on ${keys}; no person needed`,
    });

    const view = showTicket(store, ticketId).ticket;
    expect(view.waitingOn).toEqual([b1, b2]);
    expect(ticketState(view, undefined).label).toBe(`waiting on ${keys}`);
  });

  it('continues by the normal paths once the dependency is removed (AC10)', () => {
    const { job, token, ticketId } = building();
    const b = ticket('Blocker');
    waitJob(store, job.id, { token }, { on: [b], reason: 'r' });
    expect(planJob(store, job.id).step).toBe('waiting');
    ticketAction(store, ticketId, { action: 'dep-remove', target: b });
    const row = getJob(store.db, job.id);
    expect(waitingOn(store.db, row)).toEqual([]);
    expect(planJob(store, job.id).step).toBe('resume');
    expect(showTicket(store, ticketId).ticket.waitingOn).toEqual([]);
  });
});

describe('the waiting rules', () => {
  it('waits only while linked, unfinished, and not in needs-human', () => {
    const deps = [
      { id: 2, status: 'done' as const },
      { id: 3, status: 'in-progress' as const },
      { id: 4, status: 'dropped' as const },
    ];
    expect(waitsOn({ ticketId: 1, status: 'pending', stage: 'ci' }, deps)).toEqual([3, 4]);
    expect(waitsOn({ ticketId: null, status: 'pending', stage: 'ci' }, deps)).toEqual([]);
    expect(waitsOn({ ticketId: 1, status: 'blocked', stage: 'needs-human' }, deps)).toEqual([]);
    expect(waitsOn({ ticketId: 1, status: 'completed', stage: 'completed' }, deps)).toEqual([]);
  });

  it('asks for an integration once every waited ticket is done and none started since', () => {
    const waited = { createdAt: '2026-11-28T10:00:00.000Z', on: [2, 3] };
    const done = () => 'done' as const;
    expect(waitToIntegrate(waited, done, [])).toEqual([2, 3]);
    expect(waitToIntegrate(waited, done, ['2026-11-28T09:00:00.000Z'])).toEqual([2, 3]);
    expect(waitToIntegrate(waited, done, ['2026-11-28T11:00:00.000Z'])).toBeNull();
    expect(waitToIntegrate(waited, (id) => (id === 2 ? 'done' : 'open'), [])).toBeNull();
    expect(waitToIntegrate(undefined, done, [])).toBeNull();
  });
});
