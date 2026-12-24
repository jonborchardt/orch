/**
 * Ticket 0384: at a controller stop, orch files one corrective ticket per recurring intervention
 * cause, notes it on later occurrences, and files again only after a fix (decision
 * 2026-12-06-orch-files-corrective-tickets).
 */
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatMetrics } from '../src/cli/metrics.ts';
import { CORRECTIVE_JOBS, correctiveTitle, TEMPLATES } from '../src/core/corrective-tickets.ts';
import { ticketKey } from '../src/core/tickets.ts';
import { fileCorrectiveTickets } from '../src/ops/corrective-tickets.ts';
import { metrics } from '../src/ops/metrics.ts';
import { showTicket, ticketAction } from '../src/ops/tickets.ts';
import { appendEvent, listEvents } from '../src/storage/events.ts';
import { claimJob, createJob, releaseJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import {
  allTickets,
  createTicket,
  getLinkedTicket,
  listTicketEvents,
  ticketBrief,
  ticketLifecycle,
} from '../src/storage/tickets.ts';
import { gitIn, makeRepo, type TempStore, tempStore } from './helpers.ts';

const R = 'orch-runner';
const REPO = 'github.com/acme/alpha';
const HOUR = 3_600_000;
const T0 = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

let store: TempStore;
let repo: string;
beforeAll(() => {
  store = tempStore();
  repo = makeRepo('git@github.com:acme/alpha.git');
});
afterAll(() => {
  store.cleanup();
});

type Ev = [type: string, payload: Record<string, unknown>, actor?: string];
const blocked = (cause: string): Ev[] => [
  ['job.blocked', { cause, reason: 'seeded', from: 'ci' }],
  ['runner.stopped', { code: 'needs-human' }, R],
];
const stopped = (code: string): Ev[] => [['runner.stopped', { code, stage: 'build' }, R]];

/** A controller-run job with `evs` at `at`; `ticketId` links it to a ticket without claiming it. */
function job(evs: Ev[], at = T0 - HOUR, session = true): string {
  const { id } = createJob(store, {
    title: 'J',
    description: 'Seeded',
    repo: REPO,
    repoPath: repo,
    baseBranch: 'main',
  });
  const all: Ev[] = session ? [['runner.session', { seconds: 60 }, R], ...evs] : evs;
  for (const [type, payload, actor] of all) {
    appendEvent(store.db, id, type, payload, actor ?? 'claude-session', iso(at));
  }
  return id;
}

/** Evaluate `id` as the controller does: inside its claim. Returns the decisions it recorded. */
function evaluate(id: string, nowMs = T0): Record<string, unknown>[] {
  const before = decisions(id).length;
  const { token } = claimJob(store, id, { session: R });
  try {
    fileCorrectiveTickets(store, id, { token }, R, nowMs);
  } finally {
    releaseJob(store, id, { token });
  }
  return decisions(id).slice(before);
}
const decisions = (id: string) =>
  listEvents(store.db, id, 1000)
    .filter((e) => e.type === 'corrective.decision')
    .map((e) => e.payload);
const titled = (cause: string) =>
  allTickets(store.db).filter((t) => t.title === correctiveTitle(cause));
const notes = (ticket: number) =>
  listTicketEvents(store.db, ticket).filter((e) => e.type === 'ticket.note');

describe('orch files one corrective ticket per recurring intervention cause', () => {
  const CAUSE = 'ci-not-reported';
  let filed = 0;
  let c = '';

  it('files a ready bug at the third job, with every section, and one event per evaluation', () => {
    const none = (jobs: number) => [
      {
        kind: 'none',
        reason: 'below-threshold',
        cause: CAUSE,
        class: 'recoverable',
        jobs,
        ticket: null,
      },
    ];
    const a = job(blocked(CAUSE));
    expect(evaluate(a)).toEqual(none(1));
    // A job no controller ran, and one stopped outside the window, do not count.
    job(blocked(CAUSE), T0 - HOUR, false);
    job(blocked(CAUSE), T0 - 8 * 24 * HOUR);
    const b = job(blocked(CAUSE));
    expect(evaluate(b)).toEqual(none(2));
    expect(titled(CAUSE)).toEqual([]);

    const linked = createTicket(store, { title: 'Job c ticket', repo: REPO, repoPath: repo }).id;
    c = job(blocked(CAUSE));
    store.db.update(jobs).set({ ticketId: linked }).where(eq(jobs.id, c)).run();
    const [decision] = evaluate(c);
    const [ticket] = titled(CAUSE);
    filed = ticket?.id ?? 0;
    expect(decision).toEqual({
      kind: 'file',
      reason: null,
      cause: CAUSE,
      class: 'recoverable',
      jobs: 3,
      ticket: filed,
    });
    expect(ticket).toMatchObject({
      title: 'Recurring intervention: ci-not-reported',
      type: 'bug',
      priority: 'P2',
      status: 'open',
      origin: 'orch',
      originJob: c,
      originTicket: linked,
    });
    const body = ticket?.body ?? '';
    expect(body).toContain(`stopped 3 jobs of this repository in the last 7 days, 3 times in all`);
    expect(body).toContain(`Triggering job: ${c}.`);
    for (const id of [a, b, c]) expect(body).toMatch(new RegExp(`- ${id}.*, events \\d+, \\d+`));
    expect(body).toContain(`- ${c} (ticket ${ticketKey(linked)})`);
    for (const heading of [
      '## Jobs',
      '## Resolutions',
      '## Impact',
      '## Autonomous behaviour wanted',
      '## Related tickets',
      '## Outcome',
    ]) {
      expect(body).toContain(`\n${heading}\n`);
    }
    expect(body).toContain('- unresolved: 3');
    expect(body).toContain('- Jobs: 3\n- Stops handed to a person: 3\n- Hours in needs-human: 3.0');
    expect(body).toContain(TEMPLATES[CAUSE]?.wanted);
    expect(body).toContain(`- ${ticketKey(linked)}: the ticket of a job above`);
    for (const box of TEMPLATES[CAUSE]?.boxes ?? ['no boxes'])
      expect(body).toContain(`- [ ] ${box}`);
    expect(showTicket(store, filed).ticket).toMatchObject({ ready: true, blockedBy: [] });

    // The same occurrence is not evaluated twice.
    expect(evaluate(c)).toEqual([]);
  });

  it('notes the live ticket on a later occurrence, and a person’s ticket of the same title', () => {
    const d = job(blocked(CAUSE));
    expect(evaluate(d)).toMatchObject([{ kind: 'note', ticket: filed, jobs: 4 }]);
    expect(titled(CAUSE).map((t) => t.id)).toEqual([filed]);
    expect(notes(filed).map((e) => String(e.payload['text']))).toEqual([
      expect.stringContaining(`job ${d} stopped with \`${CAUSE}\``),
    ]);

    const mine = createTicket(store, {
      title: correctiveTitle('environment'),
      repo: REPO,
      repoPath: repo,
      origin: { origin: 'person' },
    }).id;
    const next = () => evaluate(job(stopped('bad-config')));
    expect([...next(), ...next()]).toMatchObject([
      { kind: 'none', class: 'external', jobs: 1 },
      { kind: 'none', reason: 'below-threshold', jobs: 2 },
    ]);
    expect(next()).toMatchObject([{ kind: 'note', cause: 'environment', ticket: mine }]);
    expect(titled('environment').map((t) => t.id)).toEqual([mine]);
    expect(notes(mine)).toHaveLength(1);
  });

  it('after the ticket is done, files again only for an occurrence after the fix', () => {
    // An occurrence from before the completion, never evaluated until now.
    const early = job(blocked(CAUSE));
    ticketLifecycle(store, filed, 'done');
    expect(evaluate(early)).toMatchObject([
      { kind: 'not-filed', reason: 'not-post-fix', ticket: filed },
    ]);

    // After the completion, but the job's head does not hold the fix's merge commit.
    const merged = (mergeCommit: string) =>
      appendEvent(
        store.db,
        c,
        'pr.merged',
        { ok: true, verified: true, mergeCommit, ticketId: filed },
        R,
        iso(T0),
      );
    merged('1234567890123456789012345678901234567890');
    const later = T0 + 2 * HOUR;
    const unmerged = job(blocked(CAUSE), T0 + HOUR);
    expect(evaluate(unmerged, later)).toMatchObject([
      { kind: 'not-filed', reason: 'not-post-fix', ticket: filed },
    ]);
    expect(titled(CAUSE)).toHaveLength(1);

    // After the fix, on a head that holds it: a new ticket, related to the done one.
    merged(gitIn(repo, 'rev-parse', 'HEAD'));
    const after = job(blocked(CAUSE), T0 + HOUR);
    const [decision] = evaluate(after, later);
    const [, fresh] = titled(CAUSE);
    expect(decision).toMatchObject({ kind: 'file', ticket: fresh?.id });
    expect(fresh).toMatchObject({
      status: 'open',
      type: 'bug',
      related: [filed],
      originJob: after,
    });
    expect(fresh?.body).toContain(`Ticket ${ticketKey(filed)} covered this cause and is done`);
    expect(fresh?.body).toContain(`- ${ticketKey(filed)}: covered this cause, done`);
    expect(getLinkedTicket(store.db, filed).status).toBe('done');
  });

  it('files a question with a brief for an unknown cause, and nothing for a person’s decision', () => {
    for (const jobs of [1, 2]) {
      expect(evaluate(job(stopped('needs-human')))).toMatchObject([{ kind: 'none', jobs }]);
    }
    const z = job(stopped('needs-human'));
    const [decision] = evaluate(z);
    const [question] = titled('unknown');
    expect(decision).toMatchObject({ kind: 'file', cause: 'unknown', class: 'unknown' });
    expect(question).toMatchObject({ type: 'question', origin: 'orch', originJob: z });
    const brief = question && ticketBrief(store.db, question);
    expect(brief?.asks).toBe(
      '`unknown` (unknown) stopped 3 jobs of this repository in the last 7 days.',
    );
    expect(brief?.needs).toContain('Decide what orch should do about it');
    expect(question?.body).not.toContain('## Outcome');
    const view = showTicket(store, question?.id ?? 0).ticket;
    expect(view.ready).toBe(false);
    expect(view.blockedBy.map((b) => b.kind)).toEqual(['question']);

    for (const jobs of [1, 2, 3]) {
      expect(evaluate(job(stopped('not-authorized')))).toEqual([
        {
          kind: 'none',
          reason: 'class',
          cause: 'merge-authorization',
          class: 'inherently-human',
          jobs,
          ticket: null,
        },
      ]);
    }
    expect(titled('merge-authorization')).toEqual([]);
  });

  it('records a filing error on the job and never throws', () => {
    const id = job(stopped('ci-pending'));
    store.db.run(sql`DROP TABLE ticket_links`);
    expect(evaluate(id)).toEqual([]);
    const errors = listEvents(store.db, id, 100).filter(
      (e) => e.type === 'corrective.filing-failed',
    );
    expect(errors.map((e) => typeof e.payload['error'])).toEqual(['string']);
  });
});

/** Ticket 0415: each describe below works in a store of its own. */
function ownStore(): void {
  let outer: TempStore;
  beforeAll(() => {
    outer = store;
    store = tempStore();
  });
  afterAll(() => {
    store.cleanup();
    store = outer;
  });
}
const REBUILT = 'orch-rebuilt';
function add(id: string, ...evs: Ev[]): void {
  for (const [type, payload, actor] of evs) {
    appendEvent(store.db, id, type, payload, actor ?? 'claude-session', iso(T0 - HOUR));
  }
}
/** The id of the job's newest `orch-rebuilt` stop. */
const rebuiltStop = (id: string) =>
  listEvents(store.db, id, 1000).findLast(
    (e) => e.type === 'runner.stopped' && e.payload['code'] === REBUILT,
  )?.id ?? 0;
/** A job whose `orch-rebuilt` stop the new build's resume recorded as handed off. */
function handedOff(): string {
  const id = job(stopped(REBUILT));
  add(id, ['runner.handoff', { stopped: rebuiltStop(id) }, R]);
  return id;
}
const each = <T>(make: () => T) => Array.from({ length: CORRECTIVE_JOBS }, make);

describe('a rebuild stop handed to the new build is not a recurring intervention (ticket 0415)', () => {
  ownStore();
  let handed: string[] = [];
  let filed = 0;

  it('evaluates nothing for handed-off stops, nor for the stop just recorded (AC7, AC8)', () => {
    handed = each(handedOff);
    for (const id of handed) expect(evaluate(id)).toEqual([]);

    // The stop just recorded: its hand-off is not decided yet. The job's other cause is evaluated.
    const pending = job([...stopped('conflict'), ...stopped(REBUILT)]);
    expect(evaluate(pending)).toMatchObject([{ kind: 'none', cause: 'merge-conflict', jobs: 1 }]);
    expect(titled(REBUILT)).toEqual([]);
  });

  it('still files for stops that were not handed off, counting no handed-off job (AC9, AC7)', () => {
    const [last] = each(() => job(stopped(REBUILT))).slice(-1);
    // A later stop of another code: the rebuild stop is no longer the newest, so it is evaluated.
    add(last ?? '', ...stopped('conflict'));
    const found = evaluate(last ?? '').find((d) => d['cause'] === REBUILT);
    filed = titled(REBUILT)[0]?.id ?? 0;
    // The jobs of this test and the pending one above; none of the handed-off ones.
    expect(found).toMatchObject({ kind: 'file', jobs: CORRECTIVE_JOBS + 1, ticket: filed });
    expect(titled(REBUILT)).toHaveLength(1);
    for (const id of handed) expect(titled(REBUILT)[0]?.body).not.toContain(id);
  });

  it('adds no note to the open ticket for a handed-off stop (AC7)', () => {
    const later = handedOff();
    add(later, ...stopped('conflict'));
    expect(evaluate(later).map((d) => d['cause'])).toEqual(['merge-conflict']);
    for (const id of handed) expect(evaluate(id)).toEqual([]);
    expect(notes(filed)).toEqual([]);
    expect(titled(REBUILT)).toHaveLength(1);
  });
});

describe('a job rebuilt again after a hand-off that did not happen (ticket 0415, AC10)', () => {
  ownStore();
  /** A job with a first, never handed-off rebuild stop, then a second one just recorded. */
  const rebuiltAgain = (id = job(stopped(REBUILT))) => {
    const first = rebuiltStop(id);
    add(id, ...stopped(REBUILT));
    return { id, first, second: rebuiltStop(id) };
  };

  it('files for the first stop at the second, then notes the open ticket naming the first', () => {
    const [, , w] = each(() => job(stopped(REBUILT)));
    const again = rebuiltAgain(w);
    const decided = evaluate(again.id);
    const [ticket] = titled(REBUILT);
    expect(decided).toMatchObject([
      { kind: 'file', cause: REBUILT, jobs: CORRECTIVE_JOBS, ticket: ticket?.id },
    ]);
    expect(ticket?.title).toBe('Recurring intervention: orch-rebuilt');

    const next = rebuiltAgain();
    expect(evaluate(next.id)).toMatchObject([{ kind: 'note', cause: REBUILT, ticket: ticket?.id }]);
    expect(titled(REBUILT)).toHaveLength(1);
    const [note, ...more] = notes(ticket?.id ?? 0).map((e) => String(e.payload['text']));
    expect(more).toEqual([]);
    expect(note).toContain(`Seen again: job ${next.id}`);
    expect(note).toContain(`(event ${String(next.first)})`);
    expect(note).not.toContain(`(event ${String(next.second)})`);
  });
});

describe('the two named causes of ticket 0594 file under their own name', () => {
  ownStore();

  it.each(['regression-not-deterministic', 'already-delivered'] as const)(
    'three jobs escalated with --cause %s file a question naming it, not unknown',
    (cause) => {
      const [, , third] = each(() => job(blocked(cause)));
      expect(evaluate(third ?? '')).toMatchObject([
        { kind: 'file', cause, class: 'recoverable', jobs: CORRECTIVE_JOBS },
      ]);
      const [ticket] = titled(cause);
      expect(ticket).toMatchObject({
        title: `Recurring intervention: ${cause}`,
        type: 'question',
        origin: 'orch',
      });
      const body = ticket?.body ?? '';
      expect(body.split('\n')[0]).toContain(`\`${cause}\` (recoverable)`);
      const wanted = body.split('## Autonomous behaviour wanted\n')[1]?.trim().split('\n')[0];
      expect(wanted).toBe(TEMPLATES[cause]?.wanted);
      expect(titled('unknown')).toEqual([]);
    },
  );
});

describe('a corrective question closed without a recorded fix is not a fix (ticket 0416)', () => {
  ownStore();
  /** A corrective question filed for the cause of stop `code`, then closed from the dashboard. */
  function closedQuestion(code: string, cause: string): number {
    const [, , third] = each(() => job(stopped(code)));
    evaluate(third ?? '');
    const [question] = titled(cause);
    expect(question).toMatchObject({ type: 'question', status: 'open' });
    ticketAction(store, question?.id, { action: 'done' });
    return question?.id ?? 0;
  }
  /** The cause recurs after the close: the ticket filed for it. */
  function recurs(code: string, cause: string, question: number) {
    const [decision] = evaluate(job(stopped(code), T0 + HOUR), T0 + 2 * HOUR);
    const [, fresh] = titled(cause);
    expect(decision).toMatchObject({ kind: 'file', cause, ticket: fresh?.id });
    expect(fresh).toMatchObject({ status: 'open', related: [question] });
    return fresh?.body ?? '';
  }

  it('says the earlier ticket was closed without a recorded fix, and reports no failed fix', () => {
    const question = closedQuestion('needs-human', 'unknown');
    expect(getLinkedTicket(store.db, question).status).toBe('done');
    const body = recurs('needs-human', 'unknown', question);
    const key = ticketKey(question);
    expect(body).toContain(
      `Ticket ${key} covered this cause and was closed without a recorded fix.`,
    );
    expect(body).toContain(`- ${key}: covered this cause, closed without a recorded fix`);
    expect(body).not.toContain('after its fix');
    expect(body).not.toContain('covered this cause and is done');

    // The corrective outcome: no fix merged, so nothing recurred after one.
    const m = metrics(store);
    expect(m.attribution.outcomes.find((o) => o.ticket === question)).toMatchObject({
      cause: 'unknown',
      fixedAt: null,
      verdict: 'too early',
    });
    const line = formatMetrics(m)
      .split('\n')
      .find((l) => l.includes(`ticket ${String(question)},`));
    expect(line).toContain('fixed not merged');
    expect(line).toContain('too early');
  });

  it('keeps "after its fix" when a merged ticket is linked as correcting it', () => {
    const question = closedQuestion('error', 'orch-defect');
    const fix = createTicket(store, {
      title: 'The fix',
      repo: REPO,
      repoPath: repo,
      related: [question],
    }).id;
    const merge = { ok: true, verified: true, mergeCommit: gitIn(repo, 'rev-parse', 'HEAD') };
    job([['pr.merged', { ...merge, ticketId: fix }, R]], T0, false);
    const body = recurs('error', 'orch-defect', question);
    const key = ticketKey(question);
    expect(body).toContain(
      `Ticket ${key} covered this cause and is done; this occurrence came after its fix.`,
    );
    expect(body).toContain(`- ${key}: covered this cause, done`);
    expect(body).not.toContain('without a recorded fix');
  });
});
