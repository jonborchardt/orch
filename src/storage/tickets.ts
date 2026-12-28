/**
 * Every ticket mutation goes through here: one immediate transaction that loads the ticket,
 * checks the caller's revision, applies a rule from core/tickets.ts, bumps the revision, and
 * appends history. Ticket numbers come from SQLite's AUTOINCREMENT, so concurrent CLI processes
 * never share or reuse one. Tickets are never deleted.
 */
import { and, asc, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';

import { NotFoundError, OwnershipError, ValidationError, WorkflowError } from '../core/errors.ts';
import {
  type Area,
  AREA_NAME,
  type BlockFacts,
  type BlockReason,
  blockReasons,
  type CauseCategory,
  type CauseStatus,
  type Classified,
  DEFAULT_AREAS,
  DEFAULT_EFFORT,
  dependencyPath,
  followUpBody,
  type LifecycleAction,
  type LinkKind,
  mergedAt,
  mergedBefore,
  type MoveTo,
  type Origin,
  pausedRepoOf,
  pickBoxes,
  planMove,
  type Priority,
  tickBoxes,
  type TicketFields,
  ticketKey,
  type TicketStatus,
  ticketTransition,
  type TicketType,
  uncheckedItems,
  validateCause,
  validateFields,
  waitsOn,
} from '../core/tickets.ts';
import {
  type BriefFields,
  carryNotes,
  type QuestionBrief,
  said,
  questionState,
} from '../core/question.ts';
import {
  type BoxArg,
  type BoxNote,
  boxNotes,
  briefBoxes,
  type DispositionKind,
  now,
  TERMINAL_STATUSES,
} from '../core/workflow.ts';
import { repoAlias } from '../core/repo-alias.ts';
import type { Db, Store } from './client.ts';
import {
  events,
  type Job,
  jobs,
  type RepoAlias,
  repoAliases,
  repoPauses,
  type Ticket,
  ticketAreas,
  ticketCauses,
  type TicketCauseRow,
  type TicketEvent,
  ticketEvents,
  ticketLinks,
  tickets,
} from './schema.ts';

/** A ticket with its outgoing links. */
export interface LinkedTicket extends Ticket {
  dependsOn: number[];
  related: number[];
}

export interface TicketWrite {
  /** Optimistic concurrency: reject when the ticket's revision differs. */
  expectRevision?: number | undefined;
  actor?: string | undefined;
}

interface TicketEventInput {
  type: string;
  payload: Record<string, unknown>;
}

export function listAreas(db: Db): Area[] {
  return [...DEFAULT_AREAS, ...db.select().from(ticketAreas).orderBy(ticketAreas.name).all()];
}

export function addArea(store: Store, area: Area): Area[] {
  if (!AREA_NAME.test(area.name)) throw new ValidationError('area name must be kebab-case');
  if (!area.description.trim()) throw new ValidationError('area needs a description');
  return store.db.transaction(
    (tx) => {
      if (listAreas(tx).some((a) => a.name === area.name)) {
        throw new ValidationError(`area ${area.name} already exists`);
      }
      tx.insert(ticketAreas).values(area).run();
      return listAreas(tx);
    },
    { behavior: 'immediate' },
  );
}

export function appendTicketEvent(
  tx: Db,
  ticketId: number,
  e: TicketEventInput,
  actor: string | null,
  createdAt: string,
): void {
  tx.insert(ticketEvents)
    .values({ ticketId, ...e, actor, createdAt })
    .run();
}

export function getTicket(db: Db, id: number): Ticket {
  const ticket = db.select().from(tickets).where(eq(tickets.id, id)).get();
  if (!ticket) throw new NotFoundError(`No ticket ${ticketKey(id)}`);
  return ticket;
}

function linksOf(db: Db, id: number, kind: LinkKind): number[] {
  return db
    .select({ id: ticketLinks.targetId })
    .from(ticketLinks)
    .where(and(eq(ticketLinks.ticketId, id), eq(ticketLinks.kind, kind)))
    .orderBy(ticketLinks.targetId)
    .all()
    .map((r) => r.id);
}

export function getLinkedTicket(db: Db, id: number): LinkedTicket {
  return {
    ...getTicket(db, id),
    dependsOn: linksOf(db, id, 'depends_on'),
    related: linksOf(db, id, 'related'),
  };
}

/**
 * A question's brief: the payload of its latest `ticket.brief` event, null when it has none or
 * the ticket is not a question (decision 2026-12-05-question-tickets-carry-a-brief).
 * ponytail: a brief written before the ticket was last made a question still counts; compare
 * against its newest `ticket.reclassified` if that ever misleads.
 */
export function ticketBrief(db: Db, ticket: Pick<Ticket, 'id' | 'type'>): QuestionBrief | null {
  if (ticket.type !== 'question') return null;
  const row = db
    .select({ payload: ticketEvents.payload })
    .from(ticketEvents)
    .where(and(eq(ticketEvents.ticketId, ticket.id), eq(ticketEvents.type, 'ticket.brief')))
    .orderBy(desc(ticketEvents.id))
    .limit(1)
    .get();
  return row === undefined ? null : (row.payload as unknown as QuestionBrief);
}

/** The `ticket.brief` event for `brief`. */
const briefEvent = (brief: QuestionBrief): TicketEventInput => ({
  type: 'ticket.brief',
  payload: { ...brief },
});

/** What a brief is written from: its fields, and its boxes as `--box` values or as notes. */
export interface BriefInput extends BriefFields {
  /** `--box` values (`parseBoxes`), resolved against the ticket's body in the write. */
  boxes?: readonly BoxArg[] | undefined;
  /** Notes orch carries over by item text; they win over `boxes`. */
  notes?: readonly BoxNote[] | undefined;
}

/** `input` as the brief of a ticket with `body`; a ValidationError when a box or `of` does not fit. */
function resolveBrief(tx: Db, id: number, body: string, input: BriefInput): QuestionBrief {
  const { boxes, notes, ...fields } = input;
  const resolved = notes ?? boxNotes(body, boxes ?? []);
  if (typeof resolved === 'string') throw new ValidationError(`${resolved}.`);
  if (fields.of !== null) {
    if (fields.of === id) throw new ValidationError('A ticket cannot duplicate itself.');
    requireTickets(tx, [fields.of], 'of');
  }
  return { ...fields, boxes: [...resolved] };
}

/**
 * Write (or replace) the brief of an open question: what it asks, what the person must do or the
 * event it waits for, what is known of its boxes, and the recommended option. Refused for any
 * other ticket. Writing it again is how a session records an event's evidence.
 */
export function setTicketBrief(
  store: Store,
  id: number,
  input: BriefInput,
  w: TicketWrite = {},
): LinkedTicket {
  return mutateTicket(store, id, w, (ticket, tx) => {
    if (ticket.status !== 'open' || ticket.type !== 'question') {
      throw new WorkflowError(
        `Ticket ${ticketKey(id)} is ${ticket.status} and a ${ticket.type}; only an open question carries a brief. Nothing was changed.`,
      );
    }
    return { patch: {}, events: [briefEvent(resolveBrief(tx, id, ticket.body, input))] };
  });
}

/** The unticked boxes (numbered as `orch ticket split` numbers them) a question's brief records. */
function assessedBoxes(tx: Db, ticket: Ticket) {
  const open = briefBoxes(ticket.body, ticketBrief(tx, ticket)?.boxes ?? []).filter(
    (b) => !b.ticked,
  );
  const numbers = (met: boolean) =>
    open.flatMap((b) => (b.n !== null && (b.status === 'met') === met ? [b.n] : []));
  return { met: numbers(true), rest: numbers(false) };
}

/** Every ticket with its links, by id. ponytail: loads the whole queue; page in SQL if it gets large. */
export function allTickets(db: Db): LinkedTicket[] {
  const byId = new Map<number, LinkedTicket>(
    db
      .select()
      .from(tickets)
      .orderBy(tickets.id)
      .all()
      .map((t) => [t.id, { ...t, dependsOn: [], related: [] }]),
  );
  const links = db
    .select()
    .from(ticketLinks)
    .orderBy(ticketLinks.ticketId, ticketLinks.targetId)
    .all();
  for (const l of links) {
    byId.get(l.ticketId)?.[l.kind === 'depends_on' ? 'dependsOn' : 'related'].push(l.targetId);
  }
  return [...byId.values()];
}

/** Tickets that name `id` as a dependency. */
export function dependentsOf(db: Db, id: number): number[] {
  return db
    .select({ id: ticketLinks.ticketId })
    .from(ticketLinks)
    .where(and(eq(ticketLinks.targetId, id), eq(ticketLinks.kind, 'depends_on')))
    .orderBy(ticketLinks.ticketId)
    .all()
    .map((r) => r.id);
}

/** Newest last. */
export function listTicketEvents(db: Db, id: number, limit = 200): TicketEvent[] {
  getTicket(db, id);
  return db
    .select()
    .from(ticketEvents)
    .where(eq(ticketEvents.ticketId, id))
    .orderBy(desc(ticketEvents.id))
    .limit(limit)
    .all()
    .reverse();
}

/** Every ticket event of the listed types over all tickets, oldest first. */
export function ticketEventsOfTypes(db: Db, types: readonly string[]): TicketEvent[] {
  return db
    .select()
    .from(ticketEvents)
    .where(inArray(ticketEvents.type, [...types]))
    .orderBy(ticketEvents.id)
    .all();
}

/** Every job that ever worked on the ticket, oldest first. */
export function ticketJobs(db: Db, id: number): Job[] {
  getTicket(db, id);
  return db.select().from(jobs).where(eq(jobs.ticketId, id)).orderBy(asc(jobs.createdAt)).all();
}

/** The tickets filed from job `jobId` (`orch ticket add --from-job`), by id. */
export function ticketsFiledBy(db: Db, jobId: string): Pick<Ticket, 'id' | 'title' | 'status'>[] {
  return db
    .select({ id: tickets.id, title: tickets.title, status: tickets.status })
    .from(tickets)
    .where(eq(tickets.originJob, jobId))
    .orderBy(tickets.id)
    .all();
}

/** The unfinished job of each ticket that has one. */
export function activeJobsByTicket(db: Db): Map<number, string> {
  const rows = db
    .select({ id: jobs.id, ticketId: jobs.ticketId })
    .from(jobs)
    .where(notInArray(jobs.status, [...TERMINAL_STATUSES]))
    .all();
  return new Map(rows.flatMap((r) => (r.ticketId === null ? [] : [[r.ticketId, r.id]])));
}

/** The unfinished job working on ticket `id`, or null. */
export function activeJobOf(db: Db, id: number): string | null {
  return (
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.ticketId, id), notInArray(jobs.status, [...TERMINAL_STATUSES])))
      .get()?.id ?? null
  );
}

function requireTickets(tx: Db, ids: readonly number[], what: string): void {
  if (ids.length === 0) return;
  const found = new Set(
    tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(inArray(tickets.id, [...ids]))
      .all()
      .map((r) => r.id),
  );
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) {
    throw new ValidationError(`${what} names ${missing.map(ticketKey).join(', ')}: no such ticket`);
  }
}

function dependencyMap(tx: Db): Map<number, number[]> {
  const map = new Map<number, number[]>();
  const rows = tx.select().from(ticketLinks).where(eq(ticketLinks.kind, 'depends_on')).all();
  for (const l of rows) map.set(l.ticketId, [...(map.get(l.ticketId) ?? []), l.targetId]);
  return map;
}

export interface CreateTicketInput extends TicketFields {
  title: string;
  repo: string;
  repoPath: string;
  dependsOn?: readonly number[] | undefined;
  related?: readonly number[] | undefined;
  actor?: string | undefined;
  /** Where it came from; absent leaves the origin unknown (null), as on a row older than the column. */
  origin?: Partial<Origin> | undefined;
  /** What the agent-filing rule changed and why (`agentFiling`), recorded on `ticket.created`. */
  filing?: string | null | undefined;
  /** The verification run an `orch` filing for an unreliable test came from, on `ticket.created`. */
  run?: number | undefined;
  /** A question's brief, written with the ticket; refused for any other type. */
  brief?: BriefInput | undefined;
  /** The pushed seed branch and commit (`adoptTicket` in ops/tickets.ts, its only writer). */
  seed?: { branch: string; sha: string } | undefined;
}

export function createTicket(store: Store, input: CreateTicketInput): LinkedTicket {
  return store.db.transaction((tx) => insertTicket(tx, input, now()), { behavior: 'immediate' });
}

/** Validate and insert one ticket with its links and `ticket.created`, inside the caller's transaction. */
function insertTicket(tx: Db, input: CreateTicketInput, ts: string): LinkedTicket {
  const dependsOn = [...new Set(input.dependsOn ?? [])];
  const related = [...new Set(input.related ?? [])];
  validateFields(
    input,
    listAreas(tx).map((a) => a.name),
  );
  requireTickets(tx, dependsOn, 'depends-on');
  requireTickets(tx, related, 'related');
  assignRepoAlias(tx, input.repo, input.repoPath, ts);
  const row = tx
    .insert(tickets)
    .values({
      repo: input.repo,
      repoPath: input.repoPath,
      title: input.title.trim(),
      status: 'open',
      type: (input.type ?? 'feature') as TicketType,
      area: input.area ?? 'other',
      priority: (input.priority ?? 'P3') as Priority,
      effort: input.effort ?? DEFAULT_EFFORT,
      classified: (input.classified ?? 'auto') as Classified,
      body: input.body ?? '',
      ...input.origin,
      seedBranch: input.seed?.branch ?? null,
      seedSha: input.seed?.sha ?? null,
      createdAt: ts,
      updatedAt: ts,
    })
    .returning()
    .get();
  // A new ticket has no dependents, so its dependencies cannot close a cycle.
  for (const [kind, ids] of [
    ['depends_on', dependsOn],
    ['related', related],
  ] as const) {
    for (const targetId of ids)
      tx.insert(ticketLinks).values({ ticketId: row.id, targetId, kind }).run();
  }
  appendTicketEvent(
    tx,
    row.id,
    {
      type: 'ticket.created',
      payload: {
        title: row.title,
        repo: row.repo,
        dependsOn,
        related,
        ...input.origin,
        ...(input.filing ? { filing: input.filing } : {}),
        ...(input.run !== undefined ? { run: input.run } : {}),
        ...(input.seed ? { seed: input.seed } : {}),
      },
    },
    input.actor ?? null,
    ts,
  );
  if (input.brief !== undefined) {
    if (row.type !== 'question') {
      throw new ValidationError('Only a question carries a brief (--asks and its flags).');
    }
    const brief = resolveBrief(tx, row.id, row.body, input.brief);
    appendTicketEvent(tx, row.id, briefEvent(brief), input.actor ?? null, ts);
  }
  return { ...row, dependsOn, related };
}

interface TicketDecision {
  patch: Partial<Ticket>;
  events: TicketEventInput[];
}

function checkRevision(ticket: Ticket, w: TicketWrite): void {
  if (w.expectRevision !== undefined && w.expectRevision !== ticket.revision) {
    throw new OwnershipError(
      `Stale revision: expected ${String(w.expectRevision)}, ticket ${ticketKey(ticket.id)} is at ${String(ticket.revision)}.`,
    );
  }
}

/** Revision-checked, revision-bumping transaction around one decision about a ticket. */
function mutateTicket(
  store: Store,
  id: number,
  w: TicketWrite,
  decide: (ticket: Ticket, tx: Db) => TicketDecision,
): LinkedTicket {
  return store.db.transaction(
    (tx) => {
      const ticket = getTicket(tx, id);
      checkRevision(ticket, w);
      const { patch, events } = decide(ticket, tx);
      applyTicket(tx, ticket, patch, events, w.actor ?? null, now());
      return getLinkedTicket(tx, id);
    },
    { behavior: 'immediate' },
  );
}

function applyTicket(
  tx: Db,
  ticket: Ticket,
  patch: Partial<Ticket>,
  events: readonly TicketEventInput[],
  actor: string | null,
  ts: string,
): void {
  tx.update(tickets)
    .set({ ...patch, revision: ticket.revision + 1, updatedAt: ts })
    .where(eq(tickets.id, ticket.id))
    .run();
  for (const e of events) appendTicketEvent(tx, ticket.id, e, actor, ts);
}

export interface EditTicketInput extends TicketFields {
  /** Re-associate the ticket with another checkout (resolved by ops/tickets.ts). */
  repo?: string | undefined;
  repoPath?: string | undefined;
  /** A finite number, or null to unrank (checked by ops/tickets.ts). */
  rank?: number | null | undefined;
  /** Why, as a `ticket.note` in the same write: the answer that retypes a question. */
  note?: string | undefined;
}

const CLASSIFICATION = ['type', 'area', 'effort', 'classified'] as const;

/**
 * Change fields. History records old and new values, except the body, which is only marked as
 * changed. A priority change and a rank change are each their own event; type, area, effort,
 * and classified are one `ticket.reclassified`.
 */
export function editTicket(
  store: Store,
  id: number,
  input: EditTicketInput,
  w: TicketWrite = {},
): LinkedTicket {
  return mutateTicket(store, id, w, (ticket, tx) => {
    validateFields(
      input,
      listAreas(tx).map((a) => a.name),
    );
    const next: Partial<Ticket> = {};
    const changes = (keys: readonly (keyof Ticket & keyof EditTicketInput)[]) => {
      const out: Record<string, { from: unknown; to: unknown }> = {};
      for (const k of keys) {
        const to = k === 'title' ? input.title?.trim() : input[k];
        if (to === undefined || to === ticket[k]) continue;
        out[k] = { from: ticket[k], to };
        Object.assign(next, { [k]: to });
      }
      return out;
    };
    const events: TicketEventInput[] = [];
    const edited: Record<string, unknown> = changes(['title', 'repo', 'repoPath']);
    if (input.body !== undefined && input.body !== ticket.body) {
      next.body = input.body;
      edited['body'] = { bytes: Buffer.byteLength(input.body) };
    }
    if (Object.keys(edited).length) events.push({ type: 'ticket.edited', payload: edited });
    const reclassified = changes(CLASSIFICATION);
    if (Object.keys(reclassified).length) {
      events.push({ type: 'ticket.reclassified', payload: reclassified });
    }
    const priority = changes(['priority'])['priority'];
    if (priority) events.push({ type: 'ticket.priority-changed', payload: priority });
    const rank = changes(['rank'])['rank'];
    if (rank) events.push({ type: 'ticket.rank-changed', payload: rank });
    if (events.length === 0) throw new ValidationError('Nothing to change.');
    const note = input.note?.trim();
    if (note) events.push({ type: 'ticket.note', payload: { text: note } });
    return { patch: next, events };
  });
}

/**
 * Move open ticket `id` in the global order (core/tickets.ts `planMove`): every rank write, each
 * bumping that ticket's revision with its own `ticket.rank-changed`, in one transaction.
 * `w.expectRevision` guards the moved ticket only. A refusal writes nothing.
 */
export function moveTicket(
  store: Store,
  id: number,
  to: MoveTo,
  w: TicketWrite = {},
): LinkedTicket {
  return store.db.transaction(
    (tx) => {
      const ticket = getTicket(tx, id);
      checkRevision(ticket, w);
      if (typeof to === 'object' && 'before' in to) getTicket(tx, to.before);
      const all = allTickets(tx);
      const ts = now();
      for (const { id: other, rank } of planMove(all, id, to)) {
        const row = getTicket(tx, other);
        const event = { type: 'ticket.rank-changed', payload: { from: row.rank, to: rank } };
        applyTicket(tx, row, { rank }, [event], w.actor ?? null, ts);
      }
      return getLinkedTicket(tx, id);
    },
    { behavior: 'immediate' },
  );
}

const LIFECYCLE_EVENT: Record<LifecycleAction, string> = {
  start: 'ticket.started',
  done: 'ticket.completed',
  drop: 'ticket.dropped',
  reopen: 'ticket.reopened',
  duplicate: 'ticket.duplicate-marked',
};

export interface LifecycleInput extends TicketWrite {
  /** The ticket this one duplicates; required for `duplicate`. */
  of?: number | undefined;
  note?: string | undefined;
  /** `done` only: tick every unchecked box in the same transaction. */
  tickAll?: boolean | undefined;
  /** `done` only: tick the unticked boxes the question's brief records as met. */
  tickMet?: boolean | undefined;
}

/** Refuse marking `id` a duplicate of itself, of a missing ticket (NotFoundError), or of a duplicate. */
function assertDuplicateTarget(tx: Db, id: number, of: number): void {
  if (of === id) throw new ValidationError('A ticket cannot duplicate itself.');
  const original = getTicket(tx, of);
  if (original.status === 'duplicate') {
    throw new ValidationError(
      `${ticketKey(of)} is itself a duplicate of ${ticketKey(original.duplicateOf ?? 0)}; point at that.`,
    );
  }
}

/**
 * Move a ticket through its status machine. A ticket is not closed while a job is still working
 * on it (finish or cancel the job first), and never by a job finishing: closing is this explicit
 * call, a merge `recordMerge` records, or a person's disposition answer on a needs-human
 * escalation (`close`, `split`, `split:hold`: `disposeTicketForCancel`, decision
 * 2026-12-05-escalation-brief-and-ticket-dispositions). `start` refuses a ticket with an unfinished dependency or a question, as the claim does
 * (decision 2026-12-04-ticket-start-refuses-a-blocked-ticket).
 */
export function ticketLifecycle(
  store: Store,
  id: number,
  action: LifecycleAction,
  input: LifecycleInput = {},
): LinkedTicket {
  return mutateTicket(store, id, input, (ticket, tx) => {
    const to = ticketTransition(ticket.status, action);
    const patch: Partial<Ticket> = { status: to, duplicateOf: null };
    // An unfinished job does not refuse: a ticket reopened under its job may be marked again.
    if (action === 'start') refuseBlocked(tx, ticket, 'changed', (r) => r.kind !== 'active-job');
    if (input.tickAll) {
      if (action !== 'done') throw new ValidationError('tickAll goes with done only.');
      patch.body = tickBoxes(ticket.body, 'all');
    }
    if (input.tickMet) {
      if (action !== 'done' || input.tickAll) {
        throw new ValidationError('tickMet goes with done only, and not with tickAll.');
      }
      const { met } = assessedBoxes(tx, ticket);
      if (met.length === 0) {
        throw new ValidationError(
          `Ticket ${ticketKey(id)} has no unticked box its brief records as met, so there is nothing to tick. Nothing was changed.`,
        );
      }
      patch.body = tickBoxes(ticket.body, met);
    }
    if (action !== 'start' && action !== 'reopen') {
      const job = activeJobOf(tx, id);
      if (job !== null) {
        throw new WorkflowError(
          `Job ${job} is still working on ticket ${ticketKey(id)}; let it finish or cancel it first.`,
        );
      }
    }
    if (action === 'duplicate') {
      if (input.of === undefined)
        throw new ValidationError('duplicate needs the ticket it duplicates');
      assertDuplicateTarget(tx, id, input.of);
      patch.duplicateOf = input.of;
    }
    return {
      patch,
      events: [
        {
          type: LIFECYCLE_EVENT[action],
          payload: {
            from: ticket.status,
            to,
            of: patch.duplicateOf ?? undefined,
            note: input.note,
          },
        },
      ],
    };
  });
}

/**
 * The follow-up ticket that takes `items` over from `ticket`, as a split files it. One filed as a
 * question (held, or split from a question) gets its brief in the same write: `needs` is the
 * split's note, else the escalation's reason, else the source brief's, else a fixed sentence; it
 * recommends retyping to the source's type (never `question`); box notes come from the escalation
 * or the source brief by item text, with the source brief's event.
 */
function insertFollowUp(
  tx: Db,
  ticket: Ticket,
  items: readonly string[],
  prUrl: string | null,
  input: Pick<SplitInput, 'hold' | 'area' | 'priority' | 'repo' | 'repoPath' | 'actor' | 'note'>,
  ts: string,
  escalation?: { reason: string | undefined; notes: readonly BoxNote[] },
): LinkedTicket {
  const title = `Follow-up of ${ticketKey(ticket.id)}: ${ticket.title}`;
  const type = input.hold ? 'question' : ticket.type;
  const source = ticketBrief(tx, ticket);
  const brief: BriefInput = {
    asks: title,
    needs:
      said(input.note) ??
      said(escalation?.reason) ??
      said(source?.needs) ??
      `Decide whether the boxes moved from ${ticketKey(ticket.id)} should be run: retype it to queue it, or drop it`,
    waitsFor: source?.waitsFor ?? null,
    recordedBy: source?.recordedBy ?? null,
    notes: carryNotes(escalation?.notes ?? source?.boxes ?? [], items),
    recommend: 'retype',
    type: ticket.type === 'question' ? (source?.type ?? 'chore') : ticket.type,
    of: null,
  };
  return insertTicket(
    tx,
    {
      title,
      repo: input.repo ?? ticket.repo,
      repoPath: input.repoPath ?? ticket.repoPath,
      type,
      area: input.area ?? ticket.area,
      priority: input.priority ?? ticket.priority,
      body: followUpBody(ticket, prUrl, items),
      related: [ticket.id],
      actor: input.actor,
      // orch writes the follow-up's text, whoever asked for the split; the ticket it came from
      // is its origin, so that ticket's job can show a held follow-up.
      origin: { origin: 'orch', originTicket: ticket.id },
      ...(type === 'question' ? { brief } : {}),
    },
    ts,
  );
}

export interface SplitInput extends TicketWrite {
  /** Unticked boxes to move, numbered 1..n in body order; every one when absent. */
  boxes?: readonly number[] | undefined;
  /** File the follow-up as a `question`, which no controller picks up. */
  hold?: boolean | undefined;
  area?: string | undefined;
  priority?: string | undefined;
  /** Another repository for the follow-up (resolved by ops/tickets.ts). */
  repo?: string | undefined;
  repoPath?: string | undefined;
  note?: string | undefined;
  /**
   * Also tick the unticked boxes the question's brief records as met. Refused when it records
   * none, or when `boxes` names one of them. Without `boxes`, every other unticked box moves.
   */
  tickMet?: boolean | undefined;
}

/**
 * Finish a ticket whose work is in but whose boxes are not: file a follow-up ticket holding the
 * chosen unticked boxes, tick them on the original as "(moved to NNNN)", and close the original
 * as done, all in one transaction. Refused, writing nothing, for a closed ticket, one a job is
 * still working on, or a box number that is not an unticked box.
 */
export function splitTicket(
  store: Store,
  id: number,
  input: SplitInput = {},
): { ticket: LinkedTicket; followUp: LinkedTicket } {
  return store.db.transaction(
    (tx) => {
      const ticket = getTicket(tx, id);
      checkRevision(ticket, input);
      const to = ticketTransition(ticket.status, 'done');
      const job = activeJobOf(tx, id);
      if (job !== null) {
        throw new WorkflowError(
          `Job ${job} is still working on ticket ${ticketKey(id)}; let it finish or cancel it first.`,
        );
      }
      const assessed: { met: number[]; rest?: number[] } = input.tickMet
        ? assessedBoxes(tx, ticket)
        : { met: [] };
      const named = input.boxes?.filter((n) => assessed.met.includes(n)) ?? [];
      if (input.tickMet && (assessed.met.length === 0 || named.length > 0)) {
        throw new ValidationError(
          assessed.met.length === 0
            ? `Ticket ${ticketKey(id)} has no unticked box its brief records as met, so --tick-met has nothing to tick. Nothing was changed.`
            : `Box ${named.join(', ')} of ticket ${ticketKey(id)} is recorded as met: it is ticked, not moved. Nothing was changed.`,
        );
      }
      const { numbers, items } = pickBoxes(ticket.body, input.boxes ?? assessed.rest);
      const prUrl = ticketJobs(tx, id).findLast((j) => j.prUrl !== null)?.prUrl ?? null;
      const ts = now();
      const followUp = insertFollowUp(tx, ticket, items, prUrl, input, ts);
      const key = ticketKey(followUp.id);
      const note = [
        input.note?.trim(),
        prUrl === null ? null : `merged ${prUrl}`,
        `${String(items.length)} unticked box(es) moved to follow-up ${key}`,
      ]
        .filter(Boolean)
        .join('; ');
      const event = {
        type: 'ticket.completed',
        payload: { from: ticket.status, to, followUp: followUp.id, prUrl, moved: items, note },
      };
      const body = tickBoxes(ticket.body, [...numbers, ...assessed.met], (n) =>
        numbers.includes(n) ? ` (moved to ${key})` : '',
      );
      applyTicket(
        tx,
        ticket,
        { status: to, duplicateOf: null, body },
        [event],
        input.actor ?? null,
        ts,
      );
      return { ticket: getLinkedTicket(tx, id), followUp };
    },
    { behavior: 'immediate' },
  );
}

/**
 * Add or remove "`id` depends on `target`" or "`id` is related to `target`". A dependency on
 * itself, on a missing ticket, or one that would close a cycle is refused.
 */
export function setTicketLink(
  store: Store,
  id: number,
  target: number,
  kind: LinkKind,
  add: boolean,
  w: TicketWrite = {},
): LinkedTicket {
  return mutateTicket(store, id, w, (_ticket, tx) => {
    const key = and(
      eq(ticketLinks.ticketId, id),
      eq(ticketLinks.targetId, target),
      eq(ticketLinks.kind, kind),
    );
    const exists = tx.select().from(ticketLinks).where(key).get() !== undefined;
    const name = kind === 'depends_on' ? 'dependency' : 'related';
    if (add) {
      if (target === id) throw new ValidationError(`A ticket cannot be its own ${name}.`);
      requireTickets(tx, [target], name);
      if (exists) throw new ValidationError(`${ticketKey(id)} already has that ${name}.`);
      if (kind === 'depends_on') assertNoCycle(tx, id, target);
      tx.insert(ticketLinks).values({ ticketId: id, targetId: target, kind }).run();
    } else {
      if (!exists) throw new ValidationError(`${ticketKey(id)} has no such ${name}.`);
      tx.delete(ticketLinks).where(key).run();
    }
    return {
      patch: {},
      events: [
        { type: `ticket.${name}-${add ? 'added' : 'removed'}`, payload: { ticket: target } },
      ],
    };
  });
}

/** Inside the caller's transaction: refuse "`id` depends on `target`" when it would close a cycle. */
function assertNoCycle(tx: Db, id: number, target: number): void {
  const path = dependencyPath(dependencyMap(tx), target, id);
  if (path) {
    throw new ValidationError(
      `Dependency cycle: ${[id, ...path].map(ticketKey).join(' -> ')}. Nothing was changed.`,
    );
  }
}

/**
 * Inside the transaction that parks job `jobId` (`waitJob`): "`ticketId` depends on" each of `on`,
 * with its `ticket.dependency-added`; a link that already exists is kept. Throws on a cycle, so
 * the job's write rolls back with it.
 */
export function addWaitDependencies(
  tx: Db,
  ticketId: number,
  on: readonly number[],
  actor: string | null,
  ts: string,
): void {
  const ticket = getTicket(tx, ticketId);
  const have = new Set(linksOf(tx, ticketId, 'depends_on'));
  const events: TicketEventInput[] = [];
  for (const target of on) {
    if (have.has(target)) continue;
    assertNoCycle(tx, ticketId, target);
    tx.insert(ticketLinks).values({ ticketId, targetId: target, kind: 'depends_on' }).run();
    have.add(target);
    events.push({ type: 'ticket.dependency-added', payload: { ticket: target } });
  }
  if (events.length > 0) applyTicket(tx, ticket, {}, events, actor, ts);
}

/** The tickets job `job` waits on (core `waitsOn`); empty when it does not wait. */
export function waitingOn(db: Db, job: Pick<Job, 'ticketId' | 'status' | 'stage'>): number[] {
  // Finished, unlinked, and needs-human jobs never wait: no query for them (the board asks per job).
  if (
    job.ticketId === null ||
    TERMINAL_STATUSES.includes(job.status) ||
    job.stage === 'needs-human'
  )
    return [];
  const deps = linksOf(db, job.ticketId, 'depends_on');
  return waitsOn(
    job,
    deps.map((id) => ({ id, status: getTicket(db, id).status })),
  );
}

/** Append a dated note to the ticket's history. */
export function addTicketNote(
  store: Store,
  id: number,
  text: string,
  w: TicketWrite = {},
): LinkedTicket {
  if (!text.trim()) throw new ValidationError('A note needs text.');
  return recordTicketEvent(store, id, { type: 'ticket.note', payload: { text: text.trim() } }, w);
}

/** Append one history row (a note, an attached asset) and bump the revision. */
export function recordTicketEvent(
  store: Store,
  id: number,
  event: TicketEventInput,
  w: TicketWrite = {},
): LinkedTicket {
  return mutateTicket(store, id, w, () => ({ patch: {}, events: [event] }));
}

/** The identities of every paused repository. */
export function pausedRepos(db: Db): Set<string> {
  return new Set(
    db
      .select({ repo: repoPauses.repo })
      .from(repoPauses)
      .all()
      .map((r) => r.repo),
  );
}

/** Pause or resume the repository `repo` (an identity); the only writer. Idempotent. */
export function setRepoPaused(store: Store, repo: string, paused: boolean): void {
  if (paused) {
    store.db.transaction(
      (tx) => {
        const ts = now();
        assignRepoAlias(tx, repo, null, ts);
        tx.insert(repoPauses).values({ repo, pausedAt: ts }).onConflictDoNothing().run();
      },
      { behavior: 'immediate' },
    );
  } else {
    store.db.delete(repoPauses).where(eq(repoPauses.repo, repo)).run();
  }
}

/** Every repository alias, in assignment order. */
export function repoAliasList(db: Db): RepoAlias[] {
  return db
    .select()
    .from(repoAliases)
    .orderBy(sql`rowid`)
    .all();
}

/**
 * Give the identity `repo` its alias unless it has one (decision 2026-12-27-repository-aliases),
 * inside the caller's transaction that records the identity. The only writer of `repo_aliases`.
 */
export function assignRepoAlias(tx: Db, repo: string, repoPath: string | null, ts: string): void {
  const rows = tx
    .select({ repo: repoAliases.repo, alias: repoAliases.alias })
    .from(repoAliases)
    .all();
  if (rows.some((r) => r.repo === repo)) return;
  tx.insert(repoAliases)
    .values({
      repo,
      alias: repoAlias(
        repo,
        rows.map((r) => r.alias),
      ),
      repoPath,
      assignedAt: ts,
    })
    .run();
}

/** `assignRepoAlias` in its own transaction, for an identity recorded outside the database. */
export function recordRepoAlias(store: Store, repo: string, repoPath: string | null): void {
  store.db.transaction(
    (tx) => {
      assignRepoAlias(tx, repo, repoPath, now());
    },
    {
      behavior: 'immediate',
    },
  );
}

/** Identities recorded in the database or `configured` that have no alias, in assignment order. */
function unaliased(
  db: Db,
  configured: readonly string[],
): { repo: string; repoPath: string | null }[] {
  const have = new Set(repoAliasList(db).map((a) => a.repo));
  const rows = [
    ...db
      .select({ repo: tickets.repo, repoPath: tickets.repoPath, at: tickets.createdAt })
      .from(tickets)
      .all(),
    ...db.select({ repo: jobs.repo, repoPath: jobs.repoPath, at: jobs.createdAt }).from(jobs).all(),
    ...db
      .select({ repo: repoPauses.repo, at: repoPauses.pausedAt })
      .from(repoPauses)
      .all()
      .map((r) => ({ ...r, repoPath: null })),
  ];
  const recorded: { repo: string; repoPath: string | null }[] = [];
  const seen = new Set<string>();
  for (const r of rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) {
    if (have.has(r.repo) || seen.has(r.repo)) continue;
    seen.add(r.repo);
    recorded.push({ repo: r.repo, repoPath: r.repoPath });
  }
  const fromConfig = [...new Set(configured)].filter((r) => !have.has(r) && !seen.has(r)).sort();
  return [...recorded, ...fromConfig.map((repo) => ({ repo, repoPath: null }))];
}

/**
 * Give every known repository without an alias one: the database's identities, oldest first,
 * then the user's `configured` opt-in identities (`mergeRepos`, `baseMergeCiRepos`) sorted.
 * Idempotent; writes only when something is missing. Returns every alias.
 */
export function backfillRepoAliases(store: Store, configured: readonly string[]): RepoAlias[] {
  const missing = unaliased(store.db, configured);
  if (missing.length > 0) {
    store.db.transaction(
      (tx) => {
        const ts = now();
        for (const r of missing) assignRepoAlias(tx, r.repo, r.repoPath, ts);
      },
      { behavior: 'immediate' },
    );
  }
  return repoAliasList(store.db);
}

/**
 * What the scheduler rules need about `id`'s dependencies, jobs, and pause; the repository's
 * checkout is the caller's to judge.
 */
export function blockFacts(db: Db, ticket: LinkedTicket | Ticket): Omit<BlockFacts, 'repoProblem'> {
  const deps = 'dependsOn' in ticket ? ticket.dependsOn : linksOf(db, ticket.id, 'depends_on');
  return {
    dependencies: deps.map((d) => {
      const t = getTicket(db, d);
      return { id: d, status: t.status, duplicateOf: t.duplicateOf };
    }),
    activeJob: activeJobOf(db, ticket.id),
    pausedRepo: pausedRepoOf(pausedRepos(db), ticket),
    ...(ticket.type === 'question'
      ? { question: questionState(ticket, ticketBrief(db, ticket)).detail }
      : {}),
  };
}

/**
 * Throw when the scheduler rules block `ticket` for a reason that `counts`. The repository's
 * checkout is never judged here: it is the caller's (ops/tickets.ts).
 */
function refuseBlocked(
  tx: Db,
  ticket: LinkedTicket | Ticket,
  nothingWas: 'created' | 'changed',
  counts: (r: BlockReason) => boolean = () => true,
): void {
  const reasons = blockReasons(ticket, { ...blockFacts(tx, ticket), repoProblem: null }).filter(
    counts,
  );
  if (reasons.length) {
    throw new WorkflowError(
      `Ticket ${ticketKey(ticket.id)} cannot be started: ${reasons.map((r) => r.detail).join('; ')}. Nothing was ${nothingWas}.`,
    );
  }
}

/**
 * Inside the transaction that inserts job `jobId`: check the ticket may be worked on (open or
 * already in progress, not a question, every dependency done, no other unfinished job), mark it
 * in progress, and record the association. Throws, so the job insert rolls back with it.
 */
export function claimTicketForJob(
  tx: Db,
  ticketId: number,
  job: { id: string; repo: string; repoPath: string },
  actor: string | null,
  ts: string,
): void {
  const ticket = getTicket(tx, ticketId);
  const key = ticketKey(ticketId);
  if (ticket.status !== 'open' && ticket.status !== 'in-progress') {
    throw new WorkflowError(
      `Ticket ${key} is ${ticket.status}; only an open or in-progress ticket gets a job.`,
    );
  }
  refuseBlocked(tx, ticket, 'created');
  const events: TicketEventInput[] = [];
  const patch: Partial<Ticket> = {};
  if (ticket.status === 'open') {
    patch.status = 'in-progress' satisfies TicketStatus;
    events.push({
      type: 'ticket.started',
      payload: { from: 'open', to: 'in-progress', job: job.id },
    });
  }
  // The job was resolved from the ticket's own checkout: a remote added or re-pointed since the
  // ticket was filed shows up here as a new identity.
  if (ticket.repo !== job.repo) {
    patch.repo = job.repo;
    events.push({ type: 'ticket.edited', payload: { repo: { from: ticket.repo, to: job.repo } } });
  }
  events.push({ type: 'ticket.job-linked', payload: { job: job.id } });
  applyTicket(tx, ticket, patch, events, actor, ts);
}

/**
 * Inside the transaction that cancels `jobId`: return its ticket to `open` when the ticket is
 * still in progress, so a cancelled job never strands its ticket. `jobs_active_ticket_idx` makes
 * the cancelled job the ticket's only unfinished one. Any other ticket is left as it is.
 */
export function releaseTicketForCancel(
  tx: Db,
  ticketId: number,
  jobId: string,
  reason: string | undefined,
  actor: string | null,
  ts: string,
): void {
  const ticket = getTicket(tx, ticketId);
  if (ticket.status !== 'in-progress') return;
  const note = `job ${jobId} was cancelled${reason ? `: ${reason}` : ''}`;
  const event = {
    type: 'ticket.reopened',
    payload: { from: 'in-progress', to: 'open', job: jobId, note },
  };
  applyTicket(tx, ticket, { status: 'open' }, [event], actor, ts);
}

/**
 * Inside the transaction that cancels `jobId` on a `duplicate` answer: close its in-progress
 * ticket as a duplicate of `of` instead of reopening it, so no controller runs it again (decision
 * 2026-12-05-duplicate-choice-closes-the-ticket). A bad `of` throws and the cancel rolls back.
 * Any other ticket is left as it is.
 */
export function closeTicketAsDuplicateForCancel(
  tx: Db,
  ticketId: number,
  of: number,
  jobId: string,
  reason: string | undefined,
  actor: string | null,
  ts: string,
): void {
  const ticket = getTicket(tx, ticketId);
  if (ticket.status !== 'in-progress') return;
  // An answer naming a ticket that is not there is a refused answer, not a missing job (exit 3).
  if (tx.select().from(tickets).where(eq(tickets.id, of)).get() === undefined) {
    throw new ValidationError(`No ticket ${ticketKey(of)} to be a duplicate of.`);
  }
  assertDuplicateTarget(tx, ticketId, of);
  const note = `job ${jobId} was cancelled as a duplicate${reason ? `: ${reason}` : ''}`;
  const event = {
    type: 'ticket.duplicate-marked',
    payload: { from: 'in-progress', to: 'duplicate', of, job: jobId, note },
  };
  applyTicket(tx, ticket, { status: 'duplicate', duplicateOf: of }, [event], actor, ts);
}

/**
 * Inside the transaction that cancels `jobId` on a person's disposition answer: decide its
 * in-progress ticket instead of reopening it (decision
 * 2026-12-05-escalation-brief-and-ticket-dispositions). `close` ticks the unticked boxes the
 * escalation recorded as met and closes it; `split` and `split:hold` also move every other
 * unticked box to a follow-up (a `question` when held), as `splitTicket` does; `drop` drops it;
 * `question` returns it to `open` as a question no controller takes. Boxes are matched by item
 * text against the body as it is now. Unlike `duplicate`, a ticket that is not in progress
 * refuses: the answer is a decision about the ticket, not about the job. A refusal throws, and
 * the cancel rolls back.
 */
export function disposeTicketForCancel(
  tx: Db,
  ticketId: number,
  kind: DispositionKind,
  by: {
    notes: readonly BoxNote[];
    jobId: string;
    reason: string | undefined;
    /** Why the job escalated (`job.blocked`): what a question made here asks of the person. */
    escalated?: string | undefined;
    actor: string | null;
    ts: string;
  },
): void {
  const ticket = getTicket(tx, ticketId);
  const key = ticketKey(ticketId);
  if (ticket.status !== 'in-progress') {
    throw new ValidationError(
      `Ticket ${key} is ${ticket.status}, not in-progress, so "${kind}" cannot decide it. ` +
        'Use plain Cancel to end the job.',
    );
  }
  const open = briefBoxes(ticket.body, by.notes).filter((b) => !b.ticked);
  const met = open.filter((b) => b.status === 'met');
  const rest = open.filter((b) => b.status !== 'met');
  const why = `job ${by.jobId} was cancelled on the answer "${kind}"${by.reason ? `: ${by.reason}` : ''}`;
  // `cancelledJob`, not `job`: `job` on ticket.completed names the job whose merge closed it.
  const base = { from: ticket.status, disposition: kind, cancelledJob: by.jobId };
  const ticked = tickBoxes(
    ticket.body,
    met.flatMap((b) => (b.n === null ? [] : [b.n])),
  );
  let patch: Partial<Ticket>;
  let event: TicketEventInput;
  const events: TicketEventInput[] = [];
  if (kind === 'drop') {
    const to = ticketTransition(ticket.status, 'drop');
    patch = { status: to };
    event = { type: 'ticket.dropped', payload: { ...base, to, note: why } };
  } else if (kind === 'question') {
    const to = ticketTransition(ticket.status, 'reopen');
    patch = { status: to, type: 'question', classified: 'user' };
    event = {
      type: 'ticket.reopened',
      payload: { ...base, to, type: { from: ticket.type, to: 'question' }, note: why },
    };
    // The question says what it asks of the person, and recommends going back to what it was.
    events.push(
      briefEvent({
        asks: ticket.title,
        needs:
          said(by.escalated) ??
          said(by.reason) ??
          `Decide what ticket ${key} becomes: job ${by.jobId} stopped on it and a person made it a question`,
        waitsFor: null,
        recordedBy: null,
        boxes: carryNotes(
          by.notes,
          open.map((b) => b.item),
        ),
        recommend: 'retype',
        type: ticket.type === 'question' ? 'chore' : ticket.type,
        of: null,
      }),
    );
  } else if (kind === 'close') {
    if (open.length > 0 && met.length === 0) {
      throw new ValidationError(
        `Ticket ${key} has ${String(open.length)} unticked box(es) and none is recorded as met, ` +
          'so it cannot be closed as done: answer drop or split instead.',
      );
    }
    const to = ticketTransition(ticket.status, 'done');
    patch = { status: to, body: ticked };
    event = {
      type: 'ticket.completed',
      payload: { ...base, to, ticked: met.map((b) => b.item), note: why },
    };
  } else {
    if (rest.length === 0) {
      throw new ValidationError(
        `Ticket ${key} has no unticked box left to move to a follow-up` +
          (met.length > 0 ? ': answer close instead.' : ': answer close or drop instead.'),
      );
    }
    const to = ticketTransition(ticket.status, 'done');
    const items = rest.map((b) => b.item);
    const followUp = insertFollowUp(
      tx,
      ticket,
      items,
      null,
      { hold: kind === 'split:hold', actor: by.actor ?? undefined },
      by.ts,
      { reason: by.escalated ?? by.reason, notes: by.notes },
    );
    const moved = `${String(items.length)} unticked box(es) moved to follow-up ${ticketKey(followUp.id)}`;
    // The met boxes are ticked already, so every box still unticked is one that moves.
    patch = { status: to, body: tickBoxes(ticked, 'all', ` (moved to ${ticketKey(followUp.id)})`) };
    event = {
      type: 'ticket.completed',
      payload: {
        ...base,
        to,
        followUp: followUp.id,
        ticked: met.map((b) => b.item),
        moved: items,
        note: `${why}; ${moved}`,
      },
    };
  }
  applyTicket(tx, ticket, { duplicateOf: null, ...patch }, [event, ...events], by.actor, by.ts);
}

/**
 * Who found a merge: absent for one `mergeJob` made or finished recording, `refresh-pr` for one a
 * refresh found on GitHub, merged there by a person (decision
 * 2026-12-04-refresh-pr-records-a-merge).
 */
export type MergeSource = 'refresh-pr';

/** A job's PR that GitHub reports merged, as the ticket needs to know it. */
export interface TicketMerge {
  job: Pick<Job, 'id' | 'supersededBy' | 'ciHead'>;
  source?: MergeSource | undefined;
  prUrl: string;
  /** The PR head GitHub merged. */
  head: string | null;
  mergeCommit: string;
  /** The merged head is the one the job's passing CI verdict was recorded for. */
  verified: boolean;
  /** Why not, when `verified` is false. */
  reason: string | null;
}

export interface TicketMergeOutcome {
  id: number;
  status: TicketStatus;
  /** The ticket is done after this call (by this merge now or earlier, or by someone else). */
  completed: boolean;
  /** Why the merge did not close it; null when it is done. */
  reason: string | null;
  /** Unchecked checklist items that keep it open. */
  remaining: string[];
  /** This call wrote to the ticket (or would, when planning). */
  changed: boolean;
}

/**
 * Why a merge left the ticket open for its boxes: the count, the ticket to finish, then the first
 * box on one short line (ticket 0757). The full list stays in `remaining`.
 */
function uncheckedReason(remaining: string[], key: string): string {
  const first = (remaining[0] ?? '').replace(/\s+/g, ' ').trim();
  const cut = first.length > 40 ? `${first.slice(0, 39).trimEnd()}…` : first;
  return `${String(remaining.length)} unchecked checklist item(s) remain; finish ticket ${key} (first: "${cut}")`;
}

/**
 * Inside the transaction that records a job's merge: close the job's ticket when the merge was
 * verified (or a refresh found it: a person chose to merge, so `verified: false` is recorded on
 * the ticket instead of keeping it open), the job was not superseded, no other job is working on
 * the ticket, and no checklist item is unchecked; otherwise leave its status alone and record
 * once why (`ticket.job-merged`).
 * A ticket someone already closed, dropped, or marked duplicate is never touched. Safe to repeat:
 * the same state writes nothing the second time. `write: false` only reports what would happen.
 */
export function settleTicketForMerge(
  tx: Db,
  ticketId: number,
  m: TicketMerge,
  actor: string | null,
  ts: string,
  write = true,
): TicketMergeOutcome {
  const ticket = getTicket(tx, ticketId);
  const out = (o: Partial<TicketMergeOutcome>): TicketMergeOutcome => ({
    id: ticketId,
    status: ticket.status,
    completed: false,
    reason: null,
    remaining: [],
    changed: false,
    ...o,
  });
  if (ticket.status === 'done') return out({ completed: true });
  if (ticket.status !== 'open' && ticket.status !== 'in-progress') {
    return out({ reason: `ticket ${ticketKey(ticketId)} is ${ticket.status}; left as it is` });
  }
  const other = activeJobOf(tx, ticketId);
  const remaining = uncheckedItems(ticket.body);
  const refreshFound = m.source === 'refresh-pr';
  const reason =
    !m.verified && !refreshFound
      ? (m.reason ?? 'the merged head is not the verified one')
      : m.job.supersededBy !== null
        ? `job ${m.job.id} was superseded by ${m.job.supersededBy}`
        : other !== null
          ? `job ${other} is still working on the ticket`
          : remaining.length > 0
            ? uncheckedReason(remaining, ticketKey(ticketId))
            : null;
  const evidence = {
    job: m.job.id,
    prUrl: m.prUrl,
    head: m.head,
    mergeCommit: m.mergeCommit,
    ...(refreshFound ? { source: m.source } : {}),
  };
  if (reason === null) {
    const unverified = m.verified ? '' : `; not verified: ${m.reason ?? 'the head differs'}`;
    const refreshNote = refreshFound
      ? {
          prNumber: Number(/\/pull\/(\d+)/.exec(m.prUrl)?.[1]) || null,
          verified: m.verified,
          verifiedHead: m.job.ciHead,
          note: `Refresh PR found ${m.prUrl} merged on GitHub by a person (job ${m.job.id})${unverified}`,
        }
      : {};
    const event = {
      type: 'ticket.completed',
      payload: {
        from: ticket.status,
        to: 'done',
        ...evidence,
        note: `merged ${m.prUrl} (job ${m.job.id})`,
        ...refreshNote,
      },
    };
    if (write) applyTicket(tx, ticket, { status: 'done', duplicateOf: null }, [event], actor, ts);
    return out({ status: 'done', completed: true, changed: true });
  }
  // Said once per reason: a retry with nothing new to say leaves the history alone.
  const said = tx
    .select()
    .from(ticketEvents)
    .where(and(eq(ticketEvents.ticketId, ticketId), eq(ticketEvents.type, 'ticket.job-merged')))
    .all()
    .some((e) => e.payload['job'] === m.job.id && e.payload['reason'] === reason);
  const listed =
    (m.verified || refreshFound) && other === null && m.job.supersededBy === null ? remaining : [];
  if (!said && write) {
    const payload = { ...evidence, verified: m.verified, reason, remaining: listed };
    applyTicket(tx, ticket, {}, [{ type: 'ticket.job-merged', payload }], actor, ts);
  }
  return out({ reason, remaining: listed, changed: !said });
}

/** A cause row with the ticket its job worked on (`correctedTicket`, null for a job without one). */
export interface TicketCause extends TicketCauseRow {
  correctedTicket: number | null;
}

/** Causes recorded by ticket `corrects`, or against the jobs of ticket `correctedBy`; every one when absent. */
export function listCauses(
  db: Db,
  side: { corrects: number } | { correctedBy: number } | null = null,
): TicketCause[] {
  const where =
    side === null
      ? undefined
      : 'corrects' in side
        ? eq(ticketCauses.ticketId, side.corrects)
        : eq(jobs.ticketId, side.correctedBy);
  return db
    .select({ cause: ticketCauses, correctedTicket: jobs.ticketId })
    .from(ticketCauses)
    .innerJoin(jobs, eq(jobs.id, ticketCauses.jobId))
    .where(where)
    .orderBy(ticketCauses.createdAt, ticketCauses.ticketId, ticketCauses.jobId)
    .all()
    .map((r) => ({ ...r.cause, correctedTicket: r.correctedTicket }));
}

/** When job `job` merged (core `mergedAt`), from its first successful `pr.merged` event. */
export function jobMergedAt(db: Db, job: Job): string | null {
  const first = db
    .select({ at: events.createdAt, payload: events.payload })
    .from(events)
    .where(and(eq(events.jobId, job.id), eq(events.type, 'pr.merged')))
    .orderBy(asc(events.id))
    .all()
    .find((e) => e.payload['ok'] === true);
  return mergedAt(job, first?.at ?? null);
}

/** Every job with a merged PR, with its merge time. */
export function mergedJobs(db: Db): { job: Job; mergedAt: string }[] {
  return db
    .select()
    .from(jobs)
    .where(eq(jobs.prState, 'merged'))
    .orderBy(asc(jobs.createdAt))
    .all()
    .flatMap((job) => {
      const at = jobMergedAt(db, job);
      return at === null ? [] : [{ job, mergedAt: at }];
    });
}

export interface CauseInput extends TicketWrite {
  /** A job id, or a ticket id naming that ticket's newest job merged before this ticket. */
  job: { id: string } | { ticket: number };
  status?: string | undefined;
  basis?: string | undefined;
  category?: string | undefined;
}

/**
 * Record that ticket `id` corrects the work of a job that merged before `id` was created. A job
 * that did not, a ticket with no such job, or a pair already recorded is refused, writing nothing.
 */
export function addTicketCause(store: Store, id: number, input: CauseInput): LinkedTicket {
  return mutateTicket(store, id, input, (ticket, tx) => {
    validateCause(input);
    const status = (input.status ?? 'suspected') as CauseStatus;
    const before = (j: Job) => mergedBefore(jobMergedAt(tx, j), ticket.createdAt);
    let job: Job;
    if ('id' in input.job) {
      const found = tx.select().from(jobs).where(eq(jobs.id, input.job.id)).get();
      if (!found) throw new NotFoundError(`No job with id ${input.job.id}`);
      if (!before(found)) {
        throw new ValidationError(
          `Job ${found.id} did not merge before ticket ${ticketKey(id)} was created. Nothing was changed.`,
        );
      }
      job = found;
    } else {
      const t = input.job.ticket;
      const found = ticketJobs(tx, t).filter(before).at(-1);
      if (!found) {
        throw new ValidationError(
          `Ticket ${ticketKey(t)} has no job that merged before ticket ${ticketKey(id)} was created. Nothing was changed.`,
        );
      }
      job = found;
    }
    const key = and(eq(ticketCauses.ticketId, id), eq(ticketCauses.jobId, job.id));
    if (tx.select().from(ticketCauses).where(key).get()) {
      throw new ValidationError(`Ticket ${ticketKey(id)} already has a cause on job ${job.id}.`);
    }
    const ts = now();
    const row = {
      ticketId: id,
      jobId: job.id,
      status,
      basis: input.basis?.trim() ? input.basis.trim() : 'manual',
      category: (input.category ?? null) as CauseCategory | null,
      recordedBy: input.actor ?? null,
      createdAt: ts,
      updatedAt: ts,
    };
    tx.insert(ticketCauses).values(row).run();
    return {
      patch: {},
      events: [
        {
          type: 'ticket.cause-added',
          payload: {
            job: job.id,
            ticket: job.ticketId,
            status,
            basis: row.basis,
            category: row.category,
          },
        },
      ],
    };
  });
}

/** Change the status of ticket `id`'s cause on job `jobId`; the same status, or no such cause, is refused. */
export function setTicketCauseStatus(
  store: Store,
  id: number,
  jobId: string,
  status: string,
  w: TicketWrite = {},
): LinkedTicket {
  return mutateTicket(store, id, w, (_ticket, tx) => {
    validateCause({ status });
    const key = and(eq(ticketCauses.ticketId, id), eq(ticketCauses.jobId, jobId));
    const cause = tx.select().from(ticketCauses).where(key).get();
    if (!cause) throw new ValidationError(`Ticket ${ticketKey(id)} has no cause on job ${jobId}.`);
    if (cause.status === status) {
      throw new ValidationError(`That cause is already ${status}. Nothing was changed.`);
    }
    tx.update(ticketCauses)
      .set({ status: status as CauseStatus, updatedAt: now() })
      .where(key)
      .run();
    return {
      patch: {},
      events: [
        {
          type: 'ticket.cause-status-changed',
          payload: { job: jobId, from: cause.status, to: status },
        },
      ],
    };
  });
}
