/** Ticket rules (pure), storage (real temporary SQLite), and the ops views. */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  NotFoundError,
  OwnershipError,
  ValidationError,
  WorkflowError,
} from '../src/core/errors.ts';
import {
  agentFiling,
  blockReasons,
  checkoutWait,
  DEFAULT_AREAS,
  dependencyPath,
  filingDepth,
  mergedAt,
  mergedBefore,
  type MoveTo,
  namesJob,
  orderTickets,
  type Origin,
  parseTicketId,
  pausedRepoOf,
  planMove,
  type Schedulable,
  ticketKey,
  ticketTransition,
  validateCause,
} from '../src/core/tickets.ts';
import {
  addTicket,
  addTicketArea,
  addTicketAsset,
  causeList,
  listTickets,
  showTicket,
  ticketAction,
  ticketAreas,
  ticketHistory,
} from '../src/ops/tickets.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs, tickets } from '../src/storage/schema.ts';
import { createTicket, getTicket } from '../src/storage/tickets.ts';
import { commitFile, gitIn, makeRepo, tempDir, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let alpha: string;
let beta: string;

beforeEach(() => {
  store = tempStore();
  alpha = makeRepo('git@github.com:acme/alpha.git');
  beta = makeRepo('git@github.com:acme/beta.git');
});
afterEach(() => {
  store.cleanup();
});

const add = (title: string, extra: Record<string, unknown> = {}, repo = alpha) =>
  addTicket(store, { title, repo, ...extra });
const ids = (view: string, extra: Record<string, unknown> = {}) =>
  listTickets(store, { view, ...extra }).tickets.map((t) => t.id);

describe('pure rules', () => {
  const t = (id: number, o: Partial<Schedulable> = {}): Schedulable => ({
    id,
    status: 'open',
    type: 'bug',
    area: 'video',
    priority: 'P2',
    effort: 1,
    dependsOn: [],
    ...o,
  });

  it('orders dependencies first, then priority, effort, area, id (the old index order)', () => {
    const all = [
      t(1, { priority: 'P1', effort: 2 }),
      t(2, { priority: 'P1', effort: 0.5, area: 'admin', dependsOn: [1] }),
      t(3, { status: 'duplicate' }),
      t(4, { priority: 'P1', effort: 0.5, area: 'website' }),
    ];
    expect(orderTickets(all).map((x) => x.id)).toEqual([4, 1, 2]);
    // Deterministic whatever the input order.
    expect(orderTickets([...all].reverse()).map((x) => x.id)).toEqual([4, 1, 2]);
    // An in-progress dependency no longer holds its dependent back in the proposed order.
    const started = all.map((x) => (x.id === 1 ? { ...x, status: 'in-progress' as const } : x));
    expect(orderTickets(started).map((x) => x.id)).toEqual([2, 4]);
    expect(orderTickets([t(5, { area: 'b' }), t(6, { area: 'a' })]).map((x) => x.id)).toEqual([
      6, 5,
    ]);
  });

  it('places unranked P0 before P1 and P5 after P4, other keys equal', () => {
    const ids = (all: Schedulable[]) => orderTickets(all).map((x) => x.id);
    const all = [
      t(1, { priority: 'P5' }),
      t(2, { priority: 'P4' }),
      t(3, { priority: 'P1' }),
      t(4, { priority: 'P0' }),
    ];
    expect(ids(all)).toEqual([4, 3, 2, 1]);
    // A rank and a dependency still come first.
    expect(ids([...all, t(5, { priority: 'P5', rank: 1 })])).toEqual([5, 4, 3, 2, 1]);
    expect(ids([t(1, { priority: 'P5' }), t(2, { priority: 'P0', dependsOn: [1] })])).toEqual([
      1, 2,
    ]);
  });

  it('puts ranked tickets first, lowest rank first, dependencies still before them', () => {
    const order = (all: Schedulable[]) => orderTickets(all).map((x) => x.id);
    // (a) a ranked P4 beats an unranked P1; lower rank first.
    expect(
      order([t(1, { priority: 'P1' }), t(2, { priority: 'P4', rank: 2 }), t(3, { rank: 1 })]),
    ).toEqual([3, 2, 1]);
    // (b) a ranked ticket never passes its open unranked dependency.
    expect(order([t(1, { rank: 1, dependsOn: [2] }), t(2, { priority: 'P4' })])).toEqual([2, 1]);
    // (c) after the ranked ones, the unranked keep priority, effort, area, id.
    expect(
      order([
        t(1, { priority: 'P2' }),
        t(2, { rank: 7 }),
        t(3, { priority: 'P1', effort: 2 }),
        t(4, { priority: 'P1', effort: 0.5 }),
        t(5, { priority: 'P2', area: 'admin' }),
      ]),
    ).toEqual([2, 4, 3, 5, 1]);
    // (d) the dependency inherits its dependent's place: Y, X before every other ticket.
    expect(
      order([
        t(1, { priority: 'P1' }),
        t(2, { rank: 2 }),
        t(3, { rank: 1, dependsOn: [4] }),
        t(4, { priority: 'P4' }),
        t(5, { rank: 3 }),
        t(6, { priority: 'P1' }),
      ]),
    ).toEqual([4, 3, 2, 5, 1, 6]);
  });

  it('puts a blocker where its in-progress waiter would sort (ticket 0284)', () => {
    const order = (all: Schedulable[]) => orderTickets(all).map((x) => x.id);
    // B (1) blocks in-progress A (2, rank 1, P1): ahead of an unranked P1 and a rank-2 ticket.
    expect(
      order([
        t(1, { priority: 'P3' }),
        t(2, { status: 'in-progress', rank: 1, priority: 'P1', dependsOn: [1] }),
        t(3, { priority: 'P1' }),
        t(4, { rank: 2 }),
      ]),
    ).toEqual([1, 4, 3]);
    // Unranked in-progress P1 waiter: B sorts as P1, ahead of an unranked P2.
    expect(
      order([
        t(1, { priority: 'P3' }),
        t(2, { status: 'in-progress', priority: 'P1', dependsOn: [1] }),
        t(3, { priority: 'P2' }),
      ]),
    ).toEqual([1, 3]);
  });

  it('decides what an agent filing is stored as (ticket 0284)', () => {
    const f = (o: Partial<Parameters<typeof agentFiling>[0]> = {}) =>
      agentFiling({ type: 'bug', priority: 'P3', originPriority: 'P3', filed: 0, depth: 1, ...o });
    expect(f()).toEqual({ type: 'bug', priority: 'P3', reason: null, hold: null });
    expect(f({ type: 'chore', priority: 'P4' })).toEqual({
      type: 'chore',
      priority: 'P4',
      reason: null,
      hold: null,
    });
    expect(f({ priority: 'P0' })).toMatchObject({ type: 'bug', priority: 'P3' });
    expect(f({ priority: 'P0' }).reason).toMatch(/capped at P3/);
    expect(f({ priority: 'P0', originPriority: 'P0' }).priority).toBe('P2');
    expect(f({ priority: 'P1', originPriority: null }).priority).toBe('P2');
    expect(f({ priority: 'P2', originPriority: null }).reason).toBeNull();
    const feature = f({ type: 'feature' });
    expect(feature.type).toBe('question');
    expect(feature.reason).toMatch(/held as a question: an agent files a feature.*bug or chore/);
    // The hold's reason alone, for the brief's "why you're asked" (ticket 0510).
    expect(feature.hold).toBe('an agent files a feature for a person to accept');
    expect(f({ priority: 'P0' }).hold).toBeNull();
    expect(f({ filed: 4 }).type).toBe('bug');
    expect(f({ filed: 5 }).type).toBe('question');
    expect(f({ filed: 5 }).reason).toMatch(/at most 5 per job/);
    expect(f({ depth: 2 }).type).toBe('bug');
    expect(f({ depth: 3 }).type).toBe('question');
    expect(f({ depth: 3 }).reason).toMatch(/3 deep/);
    expect(f({ depth: 3 }).hold).toMatch(/^its chain of agent-filed tickets is 3 deep/);
    expect(f({ type: 'question', filed: 9 })).toEqual({
      type: 'question',
      priority: 'P3',
      reason: null,
      hold: null,
    });
  });

  it('measures how deep a chain of agent filings is (ticket 0284)', () => {
    const rows = new Map<number, Pick<Origin, 'origin' | 'originTicket'>>([
      [1, { origin: 'person', originTicket: null }],
      [2, { origin: 'agent', originTicket: 1 }],
      [3, { origin: 'agent', originTicket: 2 }],
      [4, { origin: 'orch', originTicket: null }],
      [5, { origin: 'agent', originTicket: 5 }],
    ]);
    const depth = (id: number | null) => filingDepth(id, (n) => rows.get(n));
    expect(depth(null)).toBe(1);
    expect(depth(1)).toBe(1);
    expect(depth(4)).toBe(1);
    expect(depth(2)).toBe(2);
    expect(depth(3)).toBe(3);
    // A self-referencing row never loops.
    expect(depth(5)).toBe(2);
  });

  it('plans moves as rank writes and refuses the ones that break the order', () => {
    const all = [
      t(1, { priority: 'P1' }),
      t(2, { priority: 'P2' }),
      t(3, { priority: 'P3', dependsOn: [2] }),
      t(4, { priority: 'P4' }),
      t(5, { status: 'done' }),
    ];
    const after = (id: number, to: MoveTo) => {
      const ranks = new Map(planMove(all, id, to).map((w) => [w.id, w.rank]));
      return orderTickets(all.map((x) => ({ ...x, rank: ranks.get(x.id) ?? null }))).map(
        (x) => x.id,
      );
    };
    expect(orderTickets(all).map((x) => x.id)).toEqual([1, 2, 3, 4]);
    expect(after(4, 'top')).toEqual([4, 1, 2, 3]);
    expect(after(3, 'top')).toEqual([2, 3, 1, 4]);
    expect(after(2, 'up')).toEqual([2, 1, 3, 4]);
    expect(after(1, 'down')).toEqual([2, 1, 3, 4]);
    expect(after(4, { before: 2 })).toEqual([1, 4, 2, 3]);
    expect(after(1, { before: 4 })).toEqual([2, 3, 1, 4]);
    // Every ticket above the moved one is ranked.
    expect(planMove(all, 4, { before: 3 }).map((w) => w.id)).toEqual([1, 2, 4]);
    // (e) refusals.
    const refused = (id: number, to: MoveTo) => () => planMove(all, id, to);
    expect(refused(1, 'up')).toThrow(/already first/);
    expect(refused(4, 'down')).toThrow(/already last/);
    expect(refused(3, 'up')).toThrow(/depends on 0002/);
    expect(refused(3, { before: 1 })).toThrow(/depends on 0002/);
    expect(refused(2, 'down')).toThrow(/0003 depends on it/);
    expect(refused(5, 'top')).toThrow(/not open/);
    expect(refused(1, { before: 5 })).toThrow(/not open/);
    expect(refused(1, { before: 1 })).toThrow(/itself/);
    expect(refused(1, 'up')).toThrow(ValidationError);
  });

  it('moves a ticket to a typed position, the others shifting by one', () => {
    const all = [
      t(1, { priority: 'P1' }),
      t(2, { priority: 'P2' }),
      t(3, { priority: 'P3' }),
      t(4, { priority: 'P4' }),
      t(5, { priority: 'P4', dependsOn: [4] }),
      t(6, { status: 'done' }),
    ];
    const after = (id: number, position: number) => {
      const ranks = new Map(planMove(all, id, { position }).map((w) => [w.id, w.rank]));
      return orderTickets(all.map((x) => ({ ...x, rank: ranks.get(x.id) ?? null }))).map(
        (x) => x.id,
      );
    };
    expect(orderTickets(all).map((x) => x.id)).toEqual([1, 2, 3, 4, 5]);
    expect(after(4, 1)).toEqual([4, 1, 2, 3, 5]);
    expect(after(3, 2)).toEqual([1, 3, 2, 4, 5]);
    expect(after(1, 3)).toEqual([2, 3, 1, 4, 5]);
    expect(after(2, 4)).toEqual([1, 3, 4, 2, 5]);
    // The last place, which --before cannot name.
    expect(after(1, 5)).toEqual([2, 3, 4, 5, 1]);
    const refused = (id: number, position: number) => () => planMove(all, id, { position });
    for (const bad of [0, 6, 1.5, Number.NaN]) {
      expect(refused(1, bad)).toThrow(ValidationError);
      expect(refused(1, bad)).toThrow(/from 1 to 5/);
    }
    expect(refused(3, 3)).toThrow(/already at position 3/);
    expect(refused(5, 3)).toThrow(/cannot move before 0004: it depends on 0004/);
    expect(refused(4, 5)).toThrow(/cannot move after 0005: 0005 depends on it/);
    expect(refused(6, 1)).toThrow(/not open/);
  });

  it('finds the path that would close a dependency cycle', () => {
    const deps = new Map([
      [3, [2]],
      [2, [1]],
    ]);
    expect(dependencyPath(deps, 3, 1)).toEqual([3, 2, 1]);
    expect(dependencyPath(deps, 1, 3)).toBeUndefined();
  });

  it('allows only the listed status changes', () => {
    expect(ticketTransition('open', 'start')).toBe('in-progress');
    expect(ticketTransition('in-progress', 'done')).toBe('done');
    expect(ticketTransition('open', 'done')).toBe('done');
    expect(ticketTransition('dropped', 'reopen')).toBe('open');
    expect(() => ticketTransition('done', 'start')).toThrow(WorkflowError);
    expect(() => ticketTransition('done', 'drop')).toThrow(/Cannot drop a ticket that is done/);
    expect(() => ticketTransition('open', 'reopen')).toThrow(WorkflowError);
  });

  it('a paused repository blocks with one repository reason that is never a checkout wait (ticket 0447)', () => {
    const facts = { dependencies: [], activeJob: null, repoProblem: null };
    const pausedRepo = 'github.com/acme/alpha';
    expect(blockReasons({ type: 'bug' }, { ...facts, pausedRepo: undefined })).toEqual([]);
    const [paused, ...rest] = blockReasons({ type: 'bug' }, { ...facts, pausedRepo });
    expect(rest).toEqual([]);
    expect(paused?.kind).toBe('repository');
    expect(paused).not.toHaveProperty('checkout');
    expect(paused?.detail).toMatch(/^repository paused/);
    // The command can be copied as it is: it names the repository, never a placeholder.
    expect(paused?.detail).toMatch(/orch repo resume github\.com\/acme\/alpha$/);
    expect(paused?.detail).not.toContain('<');
    // An identity with a space (a directory name, without origin) stays one shell argument.
    expect(blockReasons({ type: 'bug' }, { ...facts, pausedRepo: 'my repo' })[0]?.detail).toMatch(
      /orch repo resume "my repo"$/,
    );
    // A slow checkout clears by itself; a pause beside it does not.
    const both = blockReasons(
      { type: 'bug' },
      { ...facts, pausedRepo, repoProblem: 'did not answer Git in time', repoCheckout: '/c/x' },
    );
    expect(both.map((b) => b.checkout)).toEqual([undefined, '/c/x']);
    expect(checkoutWait(both)).toBeNull();
    expect(checkoutWait([...both].reverse())).toBeNull();
    expect(checkoutWait(both.slice(1))).not.toBeNull();
  });

  it('pausedRepoOf holds only an open ticket in a paused repository (ticket 0451)', () => {
    const paused = new Set(['github.com/acme/alpha']);
    expect(pausedRepoOf(paused, { status: 'open', repo: 'github.com/acme/alpha' })).toBe(
      'github.com/acme/alpha',
    );
    expect(
      pausedRepoOf(paused, { status: 'in-progress', repo: 'github.com/acme/alpha' }),
    ).toBeUndefined();
    expect(pausedRepoOf(paused, { status: 'open', repo: 'github.com/acme/beta' })).toBeUndefined();
  });

  it('only a done dependency is satisfied; questions, active jobs, and a missing repo block', () => {
    const facts = { dependencies: [], activeJob: null, repoProblem: null };
    expect(blockReasons({ type: 'bug' }, facts)).toEqual([]);
    const blocked = blockReasons(
      { type: 'question' },
      {
        dependencies: [
          { id: 1, status: 'done', duplicateOf: null },
          { id: 2, status: 'dropped', duplicateOf: null },
          { id: 3, status: 'duplicate', duplicateOf: 9 },
          { id: 4, status: 'in-progress', duplicateOf: null },
        ],
        activeJob: 'job-00000001',
        repoProblem: 'gone',
      },
    );
    expect(blocked.map((b) => b.kind)).toEqual([
      'dependency',
      'dependency',
      'dependency',
      'question',
      'active-job',
      'repository',
    ]);
    expect(blocked[0]?.detail).toMatch(/0002, which is dropped/);
    expect(blocked[1]?.detail).toMatch(/duplicate of 0009/);
  });

  it('reads and prints ticket ids', () => {
    expect(ticketKey(85)).toBe('0085');
    expect([
      parseTicketId('85'),
      parseTicketId('0085'),
      parseTicketId('#85'),
      parseTicketId(85),
    ]).toEqual([85, 85, 85, 85]);
    for (const bad of ['', 'x', '0', '-1', '1.5', null]) {
      expect(() => parseTicketId(bad)).toThrow(ValidationError);
    }
  });
});

describe('create, read, edit', () => {
  it('numbers tickets globally across repositories and applies defaults', () => {
    const a = add('First', { priority: 'p1', area: 'core', effort: '0.5', type: 'bug' });
    const b = add('Second', {}, beta);
    expect([a.id, b.id]).toEqual([1, 2]);
    expect(a).toMatchObject({
      key: '0001',
      repo: 'github.com/acme/alpha',
      status: 'open',
      priority: 'P1',
      effort: 0.5,
      classified: 'auto',
      revision: 1,
      ready: true,
    });
    expect(b).toMatchObject({
      repo: 'github.com/acme/beta',
      priority: 'P3',
      area: 'other',
      effort: 0.075,
    });
    // Every value of the scale is still accepted, the old default included.
    expect(add('Old default', { effort: 1 }).effort).toBe(1);
    expect(add('Largest', { effort: 5 }).effort).toBe(5);
    expect(showTicket(store, '0002').ticket.title).toBe('Second');
    expect(() => showTicket(store, 9)).toThrow(NotFoundError);
  });

  it('rejects bad values and unknown references, creating nothing', () => {
    for (const bad of [
      { priority: 'P6' },
      { priority: 'P-1' },
      { effort: 4 },
      { effort: 0.025 },
      { type: 'epic' },
      { area: 'nope' },
      { classified: 'maybe' },
      { title: ' ' },
      { dependsOn: [7] },
      { related: '7' },
    ]) {
      expect(() => add('T', bad)).toThrow(ValidationError);
    }
    expect(() => addTicket(store, { title: 'T', repo: tempDir() })).toThrow(
      /not inside a Git repository/,
    );
    expect(() => addTicket(store, { title: 'T' })).toThrow(/belongs to a repository/);
    expect(listTickets(store).total).toBe(0);
    // A failed create consumed no number.
    expect(add('ok').id).toBe(1);
  });

  it('keeps a Markdown body with checklists byte for byte', () => {
    const body =
      '## What\n\nText with "quotes", `code` and $vars.\n\n- [ ] one\n- [x] two\n\n## Notes\n\n- 2026-11-06: n';
    const t = add('Body', { body });
    expect(showTicket(store, t.id).ticket.body).toBe(body);
    const edited = ticketAction(store, t.id, {
      action: 'edit',
      body: body.replace('[ ] one', '[x] one'),
    });
    expect(edited.body).toContain('- [x] one');
    // History marks the body as changed without copying it.
    const last = ticketHistory(store, t.id).at(-1);
    expect(last).toMatchObject({ type: 'ticket.edited' });
    expect(JSON.stringify(last?.payload)).not.toContain('quotes');
  });

  it('records old and new values, and a priority change as its own event', () => {
    const t = add('T', { priority: 'P3', area: 'web' });
    const next = ticketAction(store, t.id, {
      action: 'edit',
      title: 'T2',
      priority: 'P1',
      area: 'core',
      effort: 0.1,
      classified: 'user',
      actor: 'me',
    });
    expect(next).toMatchObject({
      title: 'T2',
      priority: 'P1',
      area: 'core',
      effort: 0.1,
      revision: 2,
    });
    const events = ticketHistory(store, t.id);
    expect(events.map((e) => e.type)).toEqual([
      'ticket.created',
      'ticket.edited',
      'ticket.reclassified',
      'ticket.priority-changed',
    ]);
    expect(events[3]).toMatchObject({ payload: { from: 'P3', to: 'P1' }, actor: 'me' });
    expect(events[2]?.payload).toMatchObject({
      area: { from: 'web', to: 'core' },
      // A re-estimate keeps the original value in the history.
      effort: { from: 0.075, to: 0.1 },
    });
    expect(() => ticketAction(store, t.id, { action: 'edit', title: 'T2' })).toThrow(
      /Nothing to change/,
    );
    expect(() => ticketAction(store, t.id, { action: 'edit', effort: 7 })).toThrow(ValidationError);
    expect(() => ticketAction(store, t.id, { action: 'explode' })).toThrow(ValidationError);
  });

  it('refuses a stale revision and leaves the ticket as it was', () => {
    const t = add('T');
    ticketAction(store, t.id, { action: 'note', text: 'first', revision: 1 });
    expect(() => ticketAction(store, t.id, { action: 'edit', title: 'X', revision: 1 })).toThrow(
      OwnershipError,
    );
    expect(getTicket(store.db, t.id)).toMatchObject({ title: 'T', revision: 2 });
    expect(ticketAction(store, t.id, { action: 'edit', title: 'X', revision: 2 }).revision).toBe(3);
  });

  it('rolls the whole create back when a link fails', () => {
    // The dependency check runs inside the transaction, after nothing else could have failed.
    expect(() =>
      createTicket(store, { title: 'T', repo: 'r', repoPath: alpha, dependsOn: [1, 99] }),
    ).toThrow(/0099: no such ticket/);
    expect(store.db.select().from(tickets).all()).toEqual([]);
  });

  it('adds areas next to the built-in thirteen', () => {
    expect(ticketAreas(store).map((a) => a.name)).toEqual(DEFAULT_AREAS.map((a) => a.name));
    expect(DEFAULT_AREAS).toHaveLength(13);
    addTicketArea(store, { name: 'infra', description: 'deploys' });
    expect(add('T', { area: 'infra' }).area).toBe('infra');
    expect(() => addTicketArea(store, { name: 'infra', description: 'again' })).toThrow(
      /already exists/,
    );
    expect(() => addTicketArea(store, { name: 'Bad Name', description: 'x' })).toThrow(
      ValidationError,
    );
  });

  it('copies an asset into the private ticket directory', () => {
    const t = add('T');
    const shot = commitFile(alpha, 'shot one.png', 'png') && join(alpha, 'shot one.png');
    const d = addTicketAsset(store, t.id, shot);
    expect(d.assets).toEqual(['shot-one.png']);
    expect(d.assetDir.startsWith(store.home)).toBe(true);
    expect(() => addTicketAsset(store, t.id, shot)).toThrow(/already has an asset/);
    expect(() => addTicketAsset(store, t.id, join(alpha, 'missing.png'))).toThrow(ValidationError);
  });
});

describe('lifecycle', () => {
  it('start refuses a ticket with an unfinished dependency or a question, writing nothing (0315)', () => {
    const dep = add('Dep');
    const t = add('Blocked', { dependsOn: String(dep.id) });
    const refusal = (id: number) => {
      try {
        ticketAction(store, id, { action: 'start' });
      } catch (err) {
        return err as Error;
      }
      throw new Error('start was accepted');
    };
    const before = getTicket(store.db, t.id);
    const refused = refusal(t.id);
    expect(refused).toBeInstanceOf(WorkflowError);
    expect(refused.message).toContain(`Ticket 000${String(t.id)} cannot be started`);
    expect(refused.message).toContain(`depends on 000${String(dep.id)}, which is open`);
    expect(getTicket(store.db, t.id)).toEqual(before);
    expect(before.status).toBe('open');
    expect(ticketHistory(store, t.id).map((e) => e.type)).not.toContain('ticket.started');

    ticketAction(store, dep.id, { action: 'drop' });
    expect(refusal(t.id).message).toContain('(dropped: remove the dependency or reopen it)');
    ticketAction(store, dep.id, { action: 'reopen' });
    ticketAction(store, dep.id, { action: 'done' });
    expect(ticketAction(store, t.id, { action: 'start' }).status).toBe('in-progress');

    const removed = add('Dependency removed', { dependsOn: String(add('Other').id) });
    expect(refusal(removed.id)).toBeInstanceOf(WorkflowError);
    ticketAction(store, removed.id, { action: 'dep-remove', target: removed.dependsOn[0] });
    expect(ticketAction(store, removed.id, { action: 'start' }).status).toBe('in-progress');

    const question = add('Which way?', { type: 'question' });
    expect(refusal(question.id)).toBeInstanceOf(WorkflowError);
    expect(refusal(question.id).message).toContain('a question is a decision to make');
    expect(getTicket(store.db, question.id).status).toBe('open');
  });

  it('start still marks an open ticket whose job is unfinished (reopened under it)', () => {
    const t = add('Reopened under its job');
    createJob(store, {
      title: 'J',
      description: 'd',
      repo: 'github.com/acme/alpha',
      repoPath: alpha,
      baseBranch: 'main',
      ticketId: t.id,
    });
    ticketAction(store, t.id, { action: 'reopen' });
    expect(ticketAction(store, t.id, { action: 'start' }).status).toBe('in-progress');
  });

  it('walks the status machine and records each step', () => {
    const t = add('T');
    expect(ticketAction(store, t.id, { action: 'start', note: 'by hand' }).status).toBe(
      'in-progress',
    );
    expect(() => ticketAction(store, t.id, { action: 'start' })).toThrow(WorkflowError);
    expect(ticketAction(store, t.id, { action: 'done', note: 'merged PR 1' }).status).toBe('done');
    expect(() => ticketAction(store, t.id, { action: 'drop' })).toThrow(WorkflowError);
    expect(ticketAction(store, t.id, { action: 'reopen' }).status).toBe('open');
    expect(ticketAction(store, t.id, { action: 'drop' }).status).toBe('dropped');
    const events = ticketHistory(store, t.id);
    expect(events.map((e) => e.type)).toEqual([
      'ticket.created',
      'ticket.started',
      'ticket.completed',
      'ticket.reopened',
      'ticket.dropped',
    ]);
    expect(events[2]?.payload).toMatchObject({
      from: 'in-progress',
      to: 'done',
      note: 'merged PR 1',
    });
  });

  it('marks duplicates, and reopening clears the pointer', () => {
    const a = add('A');
    const b = add('B');
    const c = add('C');
    expect(() => ticketAction(store, b.id, { action: 'duplicate' })).toThrow(ValidationError);
    expect(() => ticketAction(store, b.id, { action: 'duplicate', of: b.id })).toThrow(/itself/);
    expect(() => ticketAction(store, b.id, { action: 'duplicate', of: 99 })).toThrow(NotFoundError);
    expect(ticketAction(store, b.id, { action: 'duplicate', of: a.id })).toMatchObject({
      status: 'duplicate',
      duplicateOf: a.id,
    });
    expect(() => ticketAction(store, c.id, { action: 'duplicate', of: b.id })).toThrow(
      /itself a duplicate of 0001/,
    );
    expect(ticketAction(store, b.id, { action: 'reopen' })).toMatchObject({
      status: 'open',
      duplicateOf: null,
    });
  });
});

describe('dependencies and readiness', () => {
  it('blocks across repositories until the dependency is done, and says why', () => {
    const dep = add('Dep in beta', {}, beta);
    const t = add('Needs it', { dependsOn: [dep.id] });
    const chained = add('Needs that', { dependsOn: String(t.id) });
    expect(ids('ready')).toEqual([dep.id]);
    expect(
      listTickets(store, { view: 'blocked' }).tickets.map((x) => [x.id, x.blockedBy[0]?.detail]),
    ).toEqual([
      [t.id, 'depends on 0001, which is open'],
      [chained.id, 'depends on 0002, which is open'],
    ]);
    // In progress is not done.
    ticketAction(store, dep.id, { action: 'start' });
    expect(ids('ready')).toEqual([]);
    ticketAction(store, dep.id, { action: 'done' });
    expect(ids('ready')).toEqual([t.id]);
    expect(showTicket(store, dep.id).dependents).toEqual([t.id]);
  });

  it('a dropped or duplicate dependency keeps blocking', () => {
    const a = add('A');
    const b = add('B');
    const t = add('T', { dependsOn: [a.id, b.id] });
    ticketAction(store, a.id, { action: 'drop' });
    ticketAction(store, b.id, { action: 'duplicate', of: a.id });
    const row = listTickets(store, { view: 'blocked' }).tickets[0];
    expect(row?.id).toBe(t.id);
    expect(row?.blockedBy.map((r) => r.detail)).toEqual([
      expect.stringMatching(/0001, which is dropped/),
      expect.stringMatching(/0002, which is duplicate \(a duplicate of 0001/),
    ]);
    ticketAction(store, t.id, { action: 'dep-remove', target: a.id });
    ticketAction(store, t.id, { action: 'dep-remove', target: b.id });
    expect(ids('ready')).toEqual([t.id]);
  });

  it('refuses self, missing, repeated, and cyclic dependencies, also across repositories', () => {
    const a = add('A');
    const b = add('B', {}, beta);
    const c = add('C');
    ticketAction(store, b.id, { action: 'dep-add', target: a.id });
    ticketAction(store, c.id, { action: 'dep-add', target: b.id });
    expect(() => ticketAction(store, a.id, { action: 'dep-add', target: a.id })).toThrow(
      /its own dependency/,
    );
    expect(() => ticketAction(store, a.id, { action: 'dep-add', target: 99 })).toThrow(
      /no such ticket/,
    );
    expect(() => ticketAction(store, b.id, { action: 'dep-add', target: a.id })).toThrow(
      /already has/,
    );
    expect(() => ticketAction(store, a.id, { action: 'dep-add', target: c.id })).toThrow(
      /Dependency cycle: 0001 -> 0003 -> 0002 -> 0001/,
    );
    expect(() => ticketAction(store, a.id, { action: 'dep-remove', target: c.id })).toThrow(
      /no such dependency/,
    );
    // The refused cycle changed nothing: no link, no history, no revision.
    expect(showTicket(store, a.id).ticket).toMatchObject({ dependsOn: [], revision: 1 });
    expect(ticketHistory(store, c.id).map((e) => e.type)).toEqual([
      'ticket.created',
      'ticket.dependency-added',
    ]);
  });

  it('related links never affect readiness', () => {
    const a = add('A');
    const b = add('B');
    const r = ticketAction(store, a.id, { action: 'related-add', target: b.id });
    expect(r).toMatchObject({ related: [b.id], ready: true });
    expect(ids('ready')).toEqual([a.id, b.id]);
    expect(ticketAction(store, a.id, { action: 'related-remove', target: b.id }).related).toEqual(
      [],
    );
    expect(
      ticketHistory(store, a.id)
        .map((e) => e.type)
        .slice(1),
    ).toEqual(['ticket.related-added', 'ticket.related-removed']);
  });

  it('a question is never ready; order, filters, and paging are global and stable', () => {
    const q = add('Decide', { type: 'question', priority: 'P1', effort: 1 });
    const p2 = add('Later', { priority: 'P2', area: 'web' }, beta);
    const p1 = add('Now', { priority: 'P1', effort: 2 });
    const quick = add('Quick', { priority: 'P1', effort: 0.25 }, beta);
    const done = add('Old');
    ticketAction(store, done.id, { action: 'done' });
    expect(ids('order')).toEqual([quick.id, q.id, p1.id, p2.id]);
    expect(ids('ready')).toEqual([quick.id, p1.id, p2.id]);
    expect(listTickets(store, { view: 'blocked' }).tickets[0]?.blockedBy[0]?.kind).toBe('question');
    expect(ids('all')).toEqual([1, 2, 3, 4, 5]);
    expect(ids('all', { status: 'done' })).toEqual([done.id]);
    expect(ids('all', { priority: 'p1', type: 'feature' })).toEqual([p1.id, quick.id]);
    expect(ids('all', { area: 'web' })).toEqual([p2.id]);
    expect(listTickets(store, { view: 'order', limit: '2', offset: 1 })).toMatchObject({
      total: 4,
      tickets: [{ id: q.id }, { id: p1.id }],
    });
    for (const bad of [
      { status: 'blocked' },
      { view: 'kanban' },
      { limit: 0 },
      { priority: 'P9' },
    ]) {
      expect(() => listTickets(store, bad)).toThrow(ValidationError);
    }
    // A list row carries no body.
    expect(listTickets(store).tickets[0]).not.toHaveProperty('body');
  });
});

describe('repository association', () => {
  it('a linked worktree files into its primary checkout, and --repo filters by repository', () => {
    const wt = join(tempDir('orch-wt-'), 'wt');
    gitIn(alpha, 'worktree', 'add', '-q', '-b', 'side', wt);
    const fromWorktree = addTicket(store, { title: 'From a worktree' }, wt);
    const inBeta = add('In beta', {}, beta);
    expect(fromWorktree.repoPath).toBe(showTicket(store, add('From primary').id).ticket.repoPath);
    // The global list is never narrowed to the caller's repository.
    expect(ids('all')).toEqual([1, 2, 3]);
    expect(ids('all', { repo: wt })).toEqual([1, 3]);
    expect(ids('all', { repo: alpha })).toEqual([1, 3]);
    expect(ids('ready', { repo: beta })).toEqual([inBeta.id]);
    expect(ids('all', { repo: 'beta' })).toEqual([inBeta.id]);
    expect(ids('all', { repo: 'github.com/acme/alpha' })).toEqual([1, 3]);
    expect(ids('all', { repo: 'nothing-like-it' })).toEqual([]);
  });

  it('follows a remote that was added or changed after the ticket was filed', () => {
    const local = makeRepo();
    const t = addTicket(store, { title: 'No remote yet', repo: local });
    expect(t.repo).not.toContain('/');
    gitIn(local, 'remote', 'add', 'origin', 'git@github.com:acme/gamma.git');
    expect(ids('all', { repo: local })).toEqual([t.id]);
    gitIn(local, 'remote', 'set-url', 'origin', 'git@github.com:acme/delta.git');
    expect(ids('all', { repo: local })).toEqual([t.id]);
    // Re-associating is an explicit, recorded edit.
    const moved = ticketAction(store, t.id, { action: 'edit', repo: local });
    expect(moved.repo).toBe('github.com/acme/delta');
    expect(ticketHistory(store, t.id).at(-1)?.payload).toMatchObject({
      repo: { to: 'github.com/acme/delta' },
    });
  });

  it('keeps two unrelated repositories with the same directory name apart', () => {
    const [one, two] = [join(tempDir(), 'same'), join(tempDir(), 'same')];
    for (const dir of [one, two]) {
      mkdirSync(dir);
      makeRepo(undefined, dir);
    }
    const a = addTicket(store, { title: 'One', repo: one });
    const b = addTicket(store, { title: 'Two', repo: two });
    expect(a.repo).toBe(b.repo);
    expect(ids('all', { repo: one })).toEqual([a.id]);
    expect(ids('all', { repo: two })).toEqual([b.id]);
  });

  it('a missing checkout blocks the ticket without losing or changing it', () => {
    const gone = makeRepo('git@github.com:acme/gone.git');
    const t = addTicket(store, { title: 'Stranded', repo: gone });
    rmSync(gone, { recursive: true, force: true });
    const row = listTickets(store, { view: 'blocked' }).tickets[0];
    expect(row).toMatchObject({ id: t.id, status: 'open', ready: false });
    expect(row?.blockedBy[0]).toMatchObject({ kind: 'repository' });
    expect(ids('ready')).toEqual([]);
    expect(ids('all', { repo: 'gone' })).toEqual([t.id]);
    expect(getTicket(store.db, t.id)).toMatchObject({ repoPath: t.repoPath, revision: 1 });
  });

  it('a short name that fits two repositories must be spelled in full', () => {
    add('A', {}, makeRepo('git@github.com:acme/web.git'));
    add('B', {}, makeRepo('git@github.com:other/web.git'));
    expect(() => ids('all', { repo: 'web' })).toThrow(/matches several repositories/);
    expect(ids('all', { repo: 'github.com/other/web' })).toEqual([2]);
  });
});

describe('causes (ticket 0273)', () => {
  const HOUR = 3_600_000;
  /** A finished job of `ticketId`; merged `mergedAgo` ms before now (negative: in the future). */
  const job = (ticketId?: number, mergedAgo: number | null = HOUR, prUrl?: string) => {
    const j = createJob(store, {
      title: 'J',
      description: 'd',
      repo: 'github.com/acme/alpha',
      repoPath: alpha,
      baseBranch: 'main',
      ticketId,
    });
    store.db
      .update(jobs)
      .set({ stage: 'completed', status: 'completed', prUrl: prUrl ?? null })
      .where(eq(jobs.id, j.id))
      .run();
    if (mergedAgo !== null) {
      store.db.update(jobs).set({ prState: 'merged' }).where(eq(jobs.id, j.id)).run();
      const ts = new Date(Date.now() - mergedAgo).toISOString();
      appendEvent(store.db, j.id, 'pr.merged', { ok: false, error: 'x' }, null, ts);
      appendEvent(store.db, j.id, 'pr.merged', { ok: true, mergeCommit: 'm' }, null, ts);
    }
    return j.id;
  };
  const revision = (id: number) => getTicket(store.db, id).revision;
  const history = (id: number) => ticketHistory(store, id).map((e) => e.type);

  it('pure: merge time and merged-before', () => {
    const merged = { prState: 'merged', completedAt: '2026-01-02' };
    expect(mergedAt(merged, '2026-01-01')).toBe('2026-01-01');
    expect(mergedAt(merged, null)).toBe('2026-01-02');
    expect(mergedAt({ prState: 'open', completedAt: '2026-01-02' }, '2026-01-01')).toBeNull();
    expect(mergedBefore('2026-01-01', '2026-01-02')).toBe(true);
    expect(mergedBefore('2026-01-02', '2026-01-02')).toBe(false);
    expect(mergedBefore(null, '2026-01-02')).toBe(false);
    expect(namesJob({ title: 't', body: 'see pull/7' }, { id: 'job-1', prUrl: 'pull/7' })).toBe(
      true,
    );
    expect(() => {
      validateCause({ status: 'maybe' });
    }).toThrow(ValidationError);
    expect(() => {
      validateCause({ category: 'typo' });
    }).toThrow(ValidationError);
  });

  it('adds, refuses, sets, lists, and shows causes (AC2-AC8)', () => {
    const t = add('Delivered');
    const j1 = job(t.id);
    const unmerged = job(undefined, null);
    const later = job(undefined, -HOUR);
    const empty = add('No merged job');
    const proposedJob = job(undefined, HOUR, 'https://github.com/acme/alpha/pull/9');
    const bug = add('Export breaks', {
      type: 'bug',
      body: `After ${j1} and https://github.com/acme/alpha/pull/9 and ${unmerged}.`,
    });
    const act = (raw: Record<string, unknown>) => ticketAction(store, bug.id, raw);
    const r0 = revision(bug.id);

    // Refusals write nothing (AC2, AC3).
    const refused: [Record<string, unknown>, typeof ValidationError][] = [
      [{ action: 'cause-add', job: unmerged }, ValidationError],
      [{ action: 'cause-add', job: later }, ValidationError],
      [{ action: 'cause-add', job: String(empty.id) }, ValidationError],
      [{ action: 'cause-add', job: 'job-nope' }, NotFoundError],
      [{ action: 'cause-add', job: '999' }, NotFoundError],
      [{ action: 'cause-add', job: j1, status: 'maybe' }, ValidationError],
      [{ action: 'cause-add', job: j1, category: 'typo' }, ValidationError],
    ];
    for (const [raw, err] of refused) expect(() => act(raw)).toThrow(err);
    expect(revision(bug.id)).toBe(r0);
    expect(history(bug.id)).not.toContain('ticket.cause-added');
    expect(showTicket(store, bug.id).corrects).toEqual([]);

    // A ticket id resolves to its newest job merged before the bug (AC4); default status suspected.
    act({ action: 'cause-add', job: `#${String(t.id)}`, basis: 'named in body', actor: 's1' });
    expect(() => act({ action: 'cause-add', job: j1 })).toThrow(/already has a cause/);
    const r1 = revision(bug.id);
    expect(r1).toBe(r0 + 1);
    const cause = {
      ticketId: bug.id,
      jobId: j1,
      correctedTicket: t.id,
      status: 'suspected',
      basis: 'named in body',
      category: null,
      recordedBy: 's1',
    };
    expect(showTicket(store, bug.id).corrects).toMatchObject([cause]);
    expect(showTicket(store, t.id).correctedBy).toMatchObject([cause]);

    // Set refusals (AC5).
    for (const raw of [
      { action: 'cause-set', job: j1 },
      { action: 'cause-set', job: j1, status: 'maybe' },
      { action: 'cause-set', job: j1, status: 'suspected' },
      { action: 'cause-set', job: unmerged, status: 'confirmed' },
    ])
      expect(() => act(raw)).toThrow(ValidationError);
    expect(revision(bug.id)).toBe(r1);
    act({ action: 'cause-set', job: j1, status: 'rejected', actor: 's2' });
    expect(showTicket(store, bug.id).corrects).toMatchObject([{ ...cause, status: 'rejected' }]);

    // History (AC6).
    const events = ticketHistory(store, bug.id).filter((e) => e.type.startsWith('ticket.cause'));
    expect(events).toMatchObject([
      {
        type: 'ticket.cause-added',
        actor: 's1',
        payload: {
          job: j1,
          ticket: t.id,
          status: 'suspected',
          basis: 'named in body',
          category: null,
        },
      },
      {
        type: 'ticket.cause-status-changed',
        actor: 's2',
        payload: { job: j1, from: 'suspected', to: 'rejected' },
      },
    ]);

    // Proposals: named, merged before, no row in any status (AC8).
    const list = causeList(store, bug.id);
    expect(list.corrects).toHaveLength(1);
    expect(list.proposed).toEqual([
      expect.objectContaining({ job: proposedJob, prUrl: 'https://github.com/acme/alpha/pull/9' }),
    ]);
    act({ action: 'cause-add', job: proposedJob, category: 'incomplete-fix', status: 'confirmed' });
    expect(causeList(store, bug.id).proposed).toEqual([]);
    expect(causeList(store, bug.id).corrects[1]).toMatchObject({
      jobId: proposedJob,
      status: 'confirmed',
      category: 'incomplete-fix',
      basis: 'manual',
    });
  });

  it('falls back to the completion time when a merge has no evidence event', () => {
    const j = job(undefined, null);
    const past = new Date(Date.now() - HOUR).toISOString();
    store.db.update(jobs).set({ prState: 'merged', completedAt: past }).where(eq(jobs.id, j)).run();
    const bug = add('Bug');
    ticketAction(store, bug.id, { action: 'cause-add', job: j });
    expect(showTicket(store, bug.id).corrects).toMatchObject([{ jobId: j }]);
  });
});
