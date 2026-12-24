/**
 * Ticket 0282: after a verification run, orch files one `bug` ticket per recurring unreliable
 * test, notes it on later sightings, raises it to P1 after a needs-human stop, and files again only
 * after a fix (decision 2026-12-03-orch-files-recurring-flaky-tests).
 */
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { formatPlan } from '../src/cli/output.ts';
import { ValidationError } from '../src/core/errors.ts';
import { originLine, ticketKey } from '../src/core/tickets.ts';
import { now } from '../src/core/workflow.ts';
import { planJob } from '../src/ops/factory.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { appendEvent, listEvents } from '../src/storage/events.ts';
import { getJob } from '../src/storage/jobs.ts';
import { jobs, ticketEvents } from '../src/storage/schema.ts';
import {
  allTickets,
  createTicket,
  editTicket,
  getLinkedTicket,
  listTicketEvents,
  ticketLifecycle,
} from '../src/storage/tickets.ts';
import { listRuns } from '../src/storage/verification.ts';
import { type Ctx, head, start, verify } from './drive.ts';
import { commitFile, orch, tempDir } from './helpers.ts';
import { clone, setBaselinePolicy, store } from './verify-fixture.ts';

/** A check that fails with the worktree's `fail.txt` until `pass()`, and again after `fail()`. */
function policy() {
  const flag = join(tempDir(), 'pass');
  const script =
    "const fs = require('node:fs');" +
    " if (fs.existsSync('fail.txt') && !fs.existsSync(process.argv[1])) {" +
    " console.error(fs.readFileSync('fail.txt', 'utf8')); process.exit(1); }";
  setBaselinePolicy([{ id: 'unit', command: 'node', args: ['-e', script, flag] }]);
  return {
    pass: () => {
      writeFileSync(flag, 'ok');
    },
    fail: () => {
      rmSync(flag, { force: true });
    },
  };
}

const APP = 'web/src/App.test.tsx';
const T = `${APP} > flickers`;
const T2 = `${APP} > blinks`;

const flaky = () => allTickets(store.db).filter((t) => t.title.startsWith('Unreliable test'));
const notFiled = (c: Ctx) =>
  listEvents(store.db, c.id, 1000)
    .filter((e) => e.type === 'flaky.not-filed')
    .map((e) => e.payload);

/** Three jobs fail on the tests (unknown so far); the third job's tree then passes. */
function threeJobs(tests: string[], before?: (c: Ctx, repo: string) => void) {
  const p = policy();
  const [a, b, c] = ['Job a', 'Job b', 'Job c'].map((title): Ctx => {
    const j = start(store, clone, title);
    commitFile(j.wt, 'fail.txt', tests.map((t) => ` FAIL  ${t}\n`).join(''));
    expect(verify(store, j).status).toBe('failed');
    return j;
  }) as [Ctx, Ctx, Ctx];
  expect(flaky()).toEqual([]);
  before?.(c, getJob(store.db, c.id).repo);
  p.pass();
  const passed = verify(store, c);
  expect(passed).toMatchObject({ status: 'passed', hint: null });
  p.fail();
  return { p, a, b, c, passed };
}

describe('orch files one ticket per recurring unreliable test', () => {
  it('files at the third job, notes later sightings, raises to P1, and shows in the plan', () => {
    let linked = 0;
    const { a, b, c, passed } = threeJobs([T], (j, repo) => {
      // A passed run with no earlier failure on its tree files nothing.
      const d = start(store, clone, 'Job d');
      expect(verify(store, d).status).toBe('passed');
      expect(flaky()).toEqual([]);
      // Job c works a P3 ticket: the agent-filing cap would hold an agent's filing to P3.
      linked = createTicket(store, { title: 'Job c ticket', repo, repoPath: clone }).id;
      store.db.update(jobs).set({ ticketId: linked }).where(eq(jobs.id, j.id)).run();
    });
    const [filed] = flaky();
    expect(flaky()).toHaveLength(1);
    expect(filed).toMatchObject({
      title: `Unreliable test: ${T}`,
      // A chore, so the bug-fix regression gate does not apply (ticket 0594).
      type: 'chore',
      area: 'tests',
      priority: 'P2',
      status: 'open',
      origin: 'orch',
      originJob: c.id,
      originTicket: linked,
      originCommit: head(c.wt),
    });
    const id = filed?.id ?? 0;
    const created = listTicketEvents(store.db, id).find((e) => e.type === 'ticket.created');
    expect(created?.payload).toMatchObject({ origin: 'orch', run: passed.runId });
    // The body names the triggering run and lists every failing run in the window.
    const body = filed?.body ?? '';
    expect(body).toContain(`Triggering run: ${String(passed.runId)} of job ${c.id}`);
    for (const j of [a, b, c]) {
      const runId = listRuns(store.db, j.id).find((r) => r.status === 'failed')?.id ?? 0;
      const log = join(j.dir, 'verification', String(runId), 'unit.log');
      expect(body).toMatch(new RegExp(`- run ${String(runId)}, \\S+, ${j.id}, `));
      expect(body).toContain(log);
    }
    const shown = orch(store.home, tmpdir(), ['ticket', 'show', ticketKey(id)]);
    expect(shown.out).toContain(originLine(getLinkedTicket(store.db, id)));

    // A fourth sighting notes the ticket and files nothing.
    const fourth = verify(store, a);
    expect(fourth.status).toBe('failed');
    expect(fourth.hint).toMatch(/^Required check unit failed \(exit 1\)/);
    expect(flaky().map((t) => t.id)).toEqual([id]);
    const notes = () => listTicketEvents(store.db, id).filter((e) => e.type === 'ticket.note');
    expect(notes()).toHaveLength(1);
    expect(String(notes()[0]?.payload['text'])).toContain(
      `run ${String(fourth.runId)} of job ${a.id}`,
    );

    // An agent's filing for the tracked test is refused in favour of it (0285).
    expect(() =>
      addTicket(store, {
        title: 'App flickers on CI',
        body: `\`${T}\` fails now and then`,
        fromJob: a.id,
        repo: clone,
      }),
    ).toThrow(ticketKey(id));
    expect(() =>
      addTicket(store, { title: 'x', body: `\`${T}\``, fromJob: a.id, repo: clone }),
    ).toThrow(ValidationError);

    // The plan names the tracking ticket (the lower id of two matches), never the shared key.
    addTicket(store, { title: 'Also about it', body: `\`${T}\` again`, repo: clone });
    const plan = planJob(store, a.id);
    expect(plan.flake?.tests).toEqual([{ file: APP, name: 'flickers', ticket: id }]);
    expect(formatPlan(plan)).toContain(`tracked as ticket ${ticketKey(id)}`);
    expect(JSON.stringify(plan) + formatPlan(plan)).not.toContain(`test ${APP.toLowerCase()}`);

    // After one failing job is escalated, the next sighting raises it to P1, once.
    appendEvent(store.db, b.id, 'job.blocked', { reason: 'stuck' }, null, now());
    verify(store, a);
    const priority = () =>
      listTicketEvents(store.db, id)
        .filter((e) => e.type === 'ticket.priority-changed')
        .map((e) => e.payload);
    expect(priority()).toEqual([{ from: 'P2', to: 'P1' }]);
    editTicket(store, id, { priority: 'P0' });
    verify(store, a);
    expect(getLinkedTicket(store.db, id).priority).toBe('P0');
    expect(priority()).toEqual([
      { from: 'P2', to: 'P1' },
      { from: 'P1', to: 'P0' },
    ]);
    expect(notes()).toHaveLength(3);
  });

  it('after the ticket is done, files again only for a post-fix sighting', () => {
    const { a, c } = threeJobs([T]);
    const old = flaky()[0]?.id ?? 0;
    ticketLifecycle(store, old, 'done');
    const merged = (mergeCommit: string) =>
      appendEvent(
        store.db,
        c.id,
        'pr.merged',
        { ok: true, verified: true, mergeCommit, ticketId: old },
        null,
        now(),
      );

    // The merge commit is not in the run's head: nothing filed, the reason recorded.
    merged('1234567890123456789012345678901234567890');
    const r1 = verify(store, a);
    expect(flaky().map((t) => t.id)).toEqual([old]);
    expect(notFiled(a)).toEqual([
      { test: T, check: 'unit', reason: 'not-post-fix', run: r1.runId, ticket: old },
    ]);

    // The run finished before the close: nothing filed.
    merged(head(clone));
    const closed = and(eq(ticketEvents.ticketId, old), eq(ticketEvents.type, 'ticket.completed'));
    const closeAt = (at: string) =>
      store.db.update(ticketEvents).set({ createdAt: at }).where(closed).run();
    closeAt('2999-01-01T00:00:00.000Z');
    verify(store, a);
    expect(flaky()).toHaveLength(1);
    expect(notFiled(a)).toHaveLength(2);

    // After the close, on a head containing the fix: a new ticket, related to the old one.
    closeAt('2000-01-01T00:00:00.000Z');
    verify(store, a);
    const [, fresh] = flaky();
    expect(fresh).toMatchObject({ status: 'open', related: [old] });
    expect(fresh?.body).toContain(
      `Ticket ${ticketKey(old)} covered this test and is done; this sighting came after its fix.`,
    );
    expect(fresh?.body).not.toContain('without a recorded fix');
    expect(getLinkedTicket(store.db, old).status).toBe('done');
    const newer = fresh?.id ?? 0;

    // Only dropped or duplicate matches: nothing filed, the reason recorded.
    ticketLifecycle(store, old, 'reopen');
    ticketLifecycle(store, old, 'drop');
    ticketLifecycle(store, newer, 'duplicate', { of: old });
    const r4 = verify(store, a);
    expect(flaky()).toHaveLength(2);
    expect(notFiled(a).at(-1)).toMatchObject({ reason: 'dropped-or-duplicate', run: r4.runId });

    // An open match beside a dropped one gets the note; nothing is filed or recorded as not filed.
    ticketLifecycle(store, newer, 'reopen');
    verify(store, a);
    expect(flaky()).toHaveLength(2);
    expect(notFiled(a)).toHaveLength(3);
    expect(listTicketEvents(store.db, newer).filter((e) => e.type === 'ticket.note')).toHaveLength(
      1,
    );
  });

  it('says a done ticket closed by hand was closed without a recorded fix (ticket 0418)', () => {
    const { a } = threeJobs([T]);
    const old = flaky()[0]?.id ?? 0;
    // Closed by hand: no `pr.merged` event names the ticket.
    ticketLifecycle(store, old, 'done');
    store.db
      .update(ticketEvents)
      .set({ createdAt: '2000-01-01T00:00:00.000Z' })
      .where(and(eq(ticketEvents.ticketId, old), eq(ticketEvents.type, 'ticket.completed')))
      .run();

    // A later sighting still files a new ticket, related to the closed one.
    verify(store, a);
    expect(flaky()).toHaveLength(2);
    const fresh = flaky().find((t) => t.id !== old);
    expect(fresh).toMatchObject({ status: 'open', related: [old] });
    const body = fresh?.body ?? '';
    expect(body).toContain(
      `Ticket ${ticketKey(old)} covered this test and was closed without a recorded fix.`,
    );
    expect(body).not.toContain('after its fix');
    expect(body).not.toContain('covered this test and is done');
  });

  it('files at most five a day per repository, and a filing error never fails the run', () => {
    const { a, c, passed } = threeJobs([T, T2], (j, repo) => {
      for (const n of [1, 2, 3, 4]) {
        createTicket(store, {
          title: `Earlier filing ${String(n)}`,
          repo,
          repoPath: clone,
          origin: { origin: 'orch', originJob: j.id },
        });
      }
      // A split's follow-up is also orch's, but does not count.
      createTicket(store, {
        title: 'Split follow-up',
        repo,
        repoPath: clone,
        origin: { origin: 'orch' },
      });
    });
    expect(flaky().map((t) => t.title)).toEqual([`Unreliable test: ${T}`]);
    expect(notFiled(c)).toEqual([
      { test: T2, check: 'unit', reason: 'daily-cap', run: passed.runId, ticket: null },
    ]);

    // A filing error is recorded on the job; the run's result is what it would have been.
    store.db.run(sql`DROP TABLE ticket_links`);
    const r = verify(store, a);
    expect(r.status).toBe('failed');
    expect(r.hint).toMatch(/^Required check unit failed \(exit 1\)/);
    const errors = listEvents(store.db, a.id, 1000).filter((e) => e.type === 'flaky.filing-failed');
    expect(errors.map((e) => e.payload['run'])).toEqual([r.runId]);
  });
});
