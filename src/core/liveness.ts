/**
 * Queue liveness (docs/metrics.md "Queue liveness"): when a ticket was ready, replayed from its
 * recorded events and its jobs; which tickets a controller run could have taken at an instant;
 * and the queue waits and run ends that happened while one was. Pure: the caller passes the
 * events, the job spans, and each slot's session log lines. Nothing is estimated: what was not
 * recorded is not covered, never 0.
 */

/** A ready span longer than this is listed as untaken. */
export const UNTAKEN_MS = 24 * 3_600_000;

/** One sentence every surface prints beside the values. */
export const LIVENESS_LIMITS =
  'readiness is replayed from ticket events and job rows; retake rules, rank order, a pending ' +
  'orch stop next, and repository problems are not applied';

/** The ticket events the replay reads. */
export const READINESS_EVENTS = [
  'ticket.created',
  'ticket.imported',
  'ticket.started',
  'ticket.completed',
  'ticket.dropped',
  'ticket.reopened',
  'ticket.duplicate-marked',
  'ticket.reclassified',
  'ticket.dependency-added',
  'ticket.dependency-removed',
] as const;

const STATUS_AFTER: Record<string, string> = {
  'ticket.created': 'open',
  'ticket.started': 'in-progress',
  'ticket.completed': 'done',
  'ticket.dropped': 'dropped',
  'ticket.reopened': 'open',
  'ticket.duplicate-marked': 'duplicate',
};

export interface TicketFacts {
  id: number;
  repo: string;
  /** The ticket's type now; its earlier types come from the events' `type.from`. */
  type: string;
}

export interface TicketEventFacts {
  ticketId: number;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

/** A job's unfinished time: creation to finish, `finishedAt` null while unfinished. */
export interface JobSpan {
  ticketId: number | null;
  createdAt: number;
  finishedAt: number | null;
}

export type ReadyBecause =
  | 'created'
  | 'dependency-done'
  | 'dependency-removed'
  | 'reopened'
  | 'reclassified'
  | 'job-finished';

/** A maximal interval `[from, to)` in which a ticket was ready; `to` null when it still is. */
export interface ReadySpan {
  from: number;
  to: number | null;
  readyBecause: ReadyBecause;
  /** `taken`, `closed`, `blocked:question`, or `blocked:dependency`; null while still ready. */
  endedBy: string | null;
}

/** The status an event leaves its ticket in; undefined when it sets none. */
function statusAfter(e: TicketEventFacts): string | undefined {
  if (e.type === 'ticket.imported') {
    const s = e.payload['status'];
    return typeof s === 'string' ? s : undefined;
  }
  return STATUS_AFTER[e.type];
}

/** The `{ from, to }` of a type change on `e`, if it has one. */
function typeChange(e: TicketEventFacts): { from?: unknown; to?: unknown } | undefined {
  const t = e.payload['type'];
  return typeof t === 'object' && t !== null ? t : undefined;
}

/**
 * The ready spans of every ticket with a `ticket.created` event, up to `cutoff` (a change at or
 * after it is not replayed). Ready: status `open`, type not `question`, every dependency then
 * applied `done`, and no job of the ticket unfinished. Changes at one instant are applied together.
 */
export function readySpans(
  tickets: readonly TicketFacts[],
  events: readonly TicketEventFacts[],
  jobs: readonly JobSpan[],
  cutoff: number,
): Map<number, ReadySpan[]> {
  const byTicket = new Map<number, TicketEventFacts[]>();
  for (const e of events) {
    const l = byTicket.get(e.ticketId) ?? [];
    l.push(e);
    byTicket.set(e.ticketId, l);
  }
  const statusChanges = (id: number) =>
    (byTicket.get(id) ?? []).flatMap((e) => {
      const status = statusAfter(e);
      return status === undefined ? [] : [{ at: Date.parse(e.createdAt), status }];
    });

  const out = new Map<number, ReadySpan[]>();
  for (const ticket of tickets) {
    const own = byTicket.get(ticket.id) ?? [];
    if (!own.some((e) => e.type === 'ticket.created')) continue;
    let status: string | undefined;
    const was = own.map(typeChange).find((c) => c !== undefined)?.from;
    let type = typeof was === 'string' ? was : ticket.type;
    const deps = new Set<number>();
    const depStatus = new Map<number, string>();
    let active = 0;
    const changes: { at: number; apply: () => void; created?: true }[] = [];
    const everDep = new Set<number>();
    for (const e of own) {
      const at = Date.parse(e.createdAt);
      const p = e.payload;
      const created = e.type === 'ticket.created';
      if (created && Array.isArray(p['dependsOn']))
        p['dependsOn'].forEach((d) => everDep.add(Number(d)));
      if (e.type.startsWith('ticket.dependency-')) everDep.add(Number(p['ticket']));
      changes.push({
        at,
        ...(created ? { created } : {}),
        apply: () => {
          status = statusAfter(e) ?? status;
          const to = typeChange(e)?.to;
          if (typeof to === 'string') type = to;
          if (created && Array.isArray(p['dependsOn']))
            p['dependsOn'].forEach((d) => deps.add(Number(d)));
          if (e.type === 'ticket.dependency-added') deps.add(Number(p['ticket']));
          if (e.type === 'ticket.dependency-removed') deps.delete(Number(p['ticket']));
        },
      });
    }
    for (const dep of everDep) {
      for (const c of statusChanges(dep)) {
        changes.push({ at: c.at, apply: () => depStatus.set(dep, c.status) });
      }
    }
    for (const j of jobs) {
      if (j.ticketId !== ticket.id) continue;
      changes.push({ at: j.createdAt, apply: () => (active += 1) });
      if (j.finishedAt !== null)
        changes.push({ at: Math.max(j.finishedAt, j.createdAt), apply: () => (active -= 1) });
    }
    changes.sort((a, b) => a.at - b.at);

    const flags = () => ({
      open: status === 'open',
      closed: status !== 'open' && status !== 'in-progress',
      executable: type !== 'question',
      depsDone: [...deps].every((d) => depStatus.get(d) === 'done'),
      deps: deps.size,
      free: active === 0,
    });
    const spans: ReadySpan[] = [];
    let current: ReadySpan | null = null;
    let before = flags();
    for (let i = 0; i < changes.length;) {
      const at = changes[i]?.at ?? NaN;
      if (!(at < cutoff)) break;
      let created = false;
      for (; changes[i]?.at === at; i++) {
        changes[i]?.apply();
        created ||= changes[i]?.created === true;
      }
      const now = flags();
      const ready = now.open && now.executable && now.depsDone && now.free;
      if (ready && current === null) {
        current = {
          from: at,
          to: null,
          readyBecause: created
            ? 'created'
            : !before.open
              ? 'reopened'
              : !before.executable
                ? 'reclassified'
                : !before.depsDone
                  ? now.deps < before.deps
                    ? 'dependency-removed'
                    : 'dependency-done'
                  : 'job-finished',
          endedBy: null,
        };
        spans.push(current);
      } else if (!ready && current !== null) {
        current.to = at;
        current.endedBy = now.closed
          ? 'closed'
          : !now.open || !now.free
            ? 'taken'
            : !now.executable
              ? 'blocked:question'
              : 'blocked:dependency';
        current = null;
      }
      before = now;
    }
    out.set(ticket.id, spans);
  }
  return out;
}

/** One `start`, `resume`, or `end` line of a slot's session log. */
export interface LogLine {
  kind: 'start' | 'resume' | 'end';
  session: string | null;
  at: string;
  code?: string;
  reason?: string;
}

/** One `take`, `wait`, or `admission` line; only the fields the measures read. */
export interface EvidenceLine {
  kind: string;
  session: string | null;
  at: string;
  ticket?: number | null;
  job?: string | null;
  phase?: string;
  wait?: string;
  outcome?: string;
  startedAt?: string;
}

/** One controller run with the evidence lines written during it. */
export interface Run<E extends LogLine = LogLine> {
  slot: string | null;
  open: E;
  end: E | null;
  /** The index of `end` among the slot's entries. */
  endIndex: number | null;
  evidence: EvidenceLine[];
  /**
   * The session's `take` lines are whole: the slot has one, and the session's first run in the
   * slot did not end before the slot's first. Otherwise what the session took is not known.
   */
  covered: boolean;
  /** Every `take` of the run's session in the slot (of this run alone without a session id). */
  takes: { ticket: number; at: number }[];
}

export interface SlotRuns<E extends LogLine = LogLine> {
  slot: string | null;
  entries: readonly E[];
  /** The runs `keep` admits. */
  runs: Run<E>[];
  /** The slot's first `take` line; null when it has none. */
  firstTakeAt: number | null;
}

/**
 * A slot's runs (a `start` or `resume` with the next `end`, as docs/metrics.md "Units") with
 * their evidence: a line belongs to the last run opened at or before it was written.
 */
export function slotRuns<E extends LogLine>(
  slot: string | null,
  entries: readonly E[],
  evidence: readonly EvidenceLine[],
  keep: (open: E) => boolean = () => true,
): SlotRuns<E> {
  const runs: Run<E>[] = [];
  const run = (open: E, end: E | null, endIndex: number | null): Run<E> => ({
    slot,
    open,
    end,
    endIndex,
    evidence: [],
    covered: false,
    takes: [],
  });
  let open: E | null = null;
  for (const [i, e] of entries.entries()) {
    if (e.kind !== 'end') {
      if (open !== null) runs.push(run(open, null, null));
      open = e;
    } else if (open !== null) {
      runs.push(run(open, e, i));
      open = null;
    }
  }
  if (open !== null) runs.push(run(open, null, null));

  for (const line of evidence) {
    const at = Date.parse(line.at);
    runs.findLast((r) => Date.parse(r.open.at) <= at)?.evidence.push(line);
  }
  const takesOf = (r: Run<E>) =>
    r.evidence.flatMap((l) =>
      l.kind === 'take' && typeof l.ticket === 'number'
        ? [{ ticket: l.ticket, at: Date.parse(l.at) }]
        : [],
    );
  const first = Math.min(...runs.flatMap(takesOf).map((t) => t.at));
  for (const r of runs) {
    const session = runs.filter(
      (x) => x === r || (r.open.session !== null && x.open.session === r.open.session),
    );
    const firstEnd = session[0]?.end ?? null;
    r.covered = firstEnd === null ? Number.isFinite(first) : Date.parse(firstEnd.at) >= first;
    r.takes = session.flatMap(takesOf);
  }
  return {
    slot,
    entries,
    runs: runs.filter((r) => keep(r.open)),
    firstTakeAt: Number.isFinite(first) ? first : null,
  };
}

export interface IdleWait {
  slot: string | null;
  session: string | null;
  from: string;
  to: string;
  /** The wait's span inside the window. */
  ms: number;
  /** The part of it with at least one eligible ticket; null when the run is not covered. */
  eligibleMs: number | null;
  /** The tickets eligible at some instant of it, ascending; null when the run is not covered. */
  tickets: number[] | null;
}

export interface EligibleEnd {
  slot: string | null;
  session: string | null;
  at: string;
  code: string | null;
  reason: string | null;
  /** The tickets eligible at the end, ascending. */
  tickets: number[];
}

export interface UntakenSpan {
  ticket: number;
  repo: string;
  from: string;
  /** Null while the ticket is still ready at the cut-off. */
  to: string | null;
  /** To the cut-off for a span still open. */
  ms: number;
  readyBecause: ReadyBecause;
  endedBy: string | null;
}

export interface LivenessRows {
  /** Every queue wait in the window; `n` of them in covered runs. */
  waits: IdleWait[];
  /** Covered ends with an eligible ticket, of the `of` run ends in the window (`n` covered). */
  ends: { rows: EligibleEnd[]; n: number; of: number };
  /** Longest first. */
  untaken: UntakenSpan[];
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * The queue waits, run ends, and untaken spans of `[lo, hi)`. A ticket is eligible for a run at
 * `t` when it is ready at `t`, `inSlot` puts its repository in the run's slot, and the run's
 * session has no `take` line for it before `t`.
 */
export function liveness(input: {
  slots: readonly SlotRuns[];
  tickets: readonly TicketFacts[];
  ready: ReadonlyMap<number, readonly ReadySpan[]>;
  inSlot: (repo: string, slot: string | null) => boolean;
  lo: number;
  hi: number;
  /** Where a span still open is measured to. */
  cutoff: number;
}): LivenessRows {
  const { slots, tickets, ready, inSlot, lo, hi, cutoff } = input;
  /** The parts of `[a, b]` in which `ticket` was eligible for `run`; `a === b` asks one instant. */
  const eligible = (ticket: TicketFacts, run: Run, a: number, b: number): [number, number][] => {
    if (!inSlot(ticket.repo, run.slot)) return [];
    const taken = Math.min(...run.takes.filter((t) => t.ticket === ticket.id).map((t) => t.at));
    return (ready.get(ticket.id) ?? []).flatMap((s): [number, number][] => {
      const from = Math.max(s.from, a);
      const to = Math.min(s.to ?? Infinity, b, taken);
      if (a === b) return s.from <= a && a < (s.to ?? Infinity) && a <= taken ? [[a, a]] : [];
      return from < to ? [[from, to]] : [];
    });
  };

  const waits: IdleWait[] = [];
  const ends: LivenessRows['ends'] = { rows: [], n: 0, of: 0 };
  for (const { runs } of slots) {
    for (const run of runs) {
      const closed = run.end === null ? null : Date.parse(run.end.at);
      const spans: [number, number][] = [];
      let pending: number | null = null;
      const unpaired = () => {
        // A wait with no `end` line lasted to the run's end; that of an open run is not measured.
        if (pending !== null && closed !== null) spans.push([pending, Math.max(pending, closed)]);
        pending = null;
      };
      for (const l of run.evidence) {
        if (l.kind !== 'wait' || l.wait !== 'queue') continue;
        if (l.phase === 'start') {
          unpaired();
          pending = Date.parse(l.at);
        } else {
          const from = l.startedAt === undefined ? pending : Date.parse(l.startedAt);
          if (from !== null) spans.push([from, Date.parse(l.at)]);
          pending = null;
        }
      }
      unpaired();
      for (const [from, to] of spans) {
        if (from >= hi || to <= lo) continue;
        const [a, b] = [Math.max(from, lo), Math.min(to, hi)];
        const parts = run.covered
          ? tickets.map((t) => ({ id: t.id, parts: eligible(t, run, a, b) }))
          : null;
        // The union of the tickets' eligible parts, so two tickets ready at once count once.
        let eligibleMs = 0;
        let reached = a;
        for (const [x, y] of (parts ?? []).flatMap((p) => p.parts).sort((p, q) => p[0] - q[0])) {
          eligibleMs += Math.max(0, y - Math.max(x, reached));
          reached = Math.max(reached, y);
        }
        waits.push({
          slot: run.slot,
          session: run.open.session,
          from: iso(from),
          to: iso(to),
          ms: Math.max(0, b - a),
          eligibleMs: parts === null ? null : eligibleMs,
          tickets:
            parts === null
              ? null
              : parts.flatMap((p) => (p.parts.length > 0 ? [p.id] : [])).sort((x, y) => x - y),
        });
      }

      if (closed === null || run.end === null || closed < lo || closed >= hi) continue;
      ends.of += 1;
      if (!run.covered) continue;
      ends.n += 1;
      const ids = tickets
        .filter((t) => eligible(t, run, closed, closed).length > 0)
        .map((t) => t.id)
        .sort((x, y) => x - y);
      if (ids.length > 0) {
        ends.rows.push({
          slot: run.slot,
          session: run.open.session,
          at: run.end.at,
          code: run.end.code ?? null,
          reason: run.end.reason ?? null,
          tickets: ids,
        });
      }
    }
  }

  const untaken = tickets
    .flatMap((t) =>
      (ready.get(t.id) ?? []).flatMap((s): UntakenSpan[] => {
        const to = s.to ?? cutoff;
        if (to - s.from <= UNTAKEN_MS || s.from >= hi || to <= lo) return [];
        return [
          {
            ticket: t.id,
            repo: t.repo,
            from: iso(s.from),
            to: s.to === null ? null : iso(s.to),
            ms: to - s.from,
            readyBecause: s.readyBecause,
            endedBy: s.endedBy,
          },
        ];
      }),
    )
    .sort((x, y) => y.ms - x.ms || x.ticket - y.ticket);
  return { waits, ends, untaken };
}
