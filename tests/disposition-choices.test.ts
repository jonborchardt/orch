/**
 * Ticket 0374: a needs-human escalation carries a brief (what was asked, each ticket box with a
 * status and evidence, why it stopped) and offers ticket decisions (`close`, `split`,
 * `split:hold`, `drop`, `question`) that cancel the job and decide its ticket in one write, from
 * the dashboard or `orch job answer` (decision 2026-12-05-escalation-brief-and-ticket-dispositions).
 */
import { tmpdir } from 'node:os';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OwnershipError, UsageError, ValidationError } from '../src/core/errors.ts';
import {
  type Choice,
  CHOICE_KINDS,
  DISPOSITION_KINDS,
  type DispositionKind,
  MAX_CI_REPAIRS_REASON,
  parseBoxes,
  parseChoices,
  withDefaultChoice,
} from '../src/core/workflow.ts';
import {
  answerFromCli,
  briefLines,
  cancelJob,
  currentChoices,
  dashboardAction,
  needsHuman,
} from '../src/ops/actions.ts';
import { listTickets } from '../src/ops/tickets.ts';
import { eventsOfTypes } from '../src/storage/events.ts';
import { claimJob, createJob, getJob, transitionJob } from '../src/storage/jobs.ts';
import { jobs, tickets } from '../src/storage/schema.ts';
import {
  allTickets,
  createTicket,
  getTicket,
  listTicketEvents,
  ticketLifecycle,
} from '../src/storage/tickets.ts';
import { makeRepo, orch, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let REPO: { repo: string; repoPath: string };
beforeEach(() => {
  store = tempStore();
  REPO = { repo: 'github.com/acme/alpha', repoPath: makeRepo() };
});
afterEach(() => {
  store.cleanup();
});

/** One ticked box, then three unticked ones: numbered 1 to 3 for `--box` and `orch ticket split`. */
const BODY =
  '## Done when\n\n- [x] written\n- [ ] run it by hand\n- [ ] decide the name\n- [ ] ship\n';
const ticket = (body = BODY) =>
  createTicket(store, { title: 'A manual exercise', type: 'chore', body, ...REPO }).id;
/** A started job on `ticketId` (none: a job with no ticket), held by session `s`. */
function started(ticketId?: number) {
  const base = { title: 'Job title', description: 'd', baseBranch: 'main', ...REPO };
  const id = createJob(store, ticketId === undefined ? base : { ...base, ticketId }).id;
  const { token } = claimJob(store, id, { session: 's' });
  transitionJob(store, id, 'start', { token });
  return { id, token };
}
/** A job on `ticketId` escalated from spec with `--choice` and `--box` values. */
function escalated(ticketId: number, choices: string[] = [], boxes: string[] = []) {
  const { id, token } = started(ticketId);
  transitionJob(store, id, 'escalate', {
    token,
    reason: 'not a code change',
    choices: parseChoices(choices),
    boxes: parseBoxes(boxes),
  });
  return id;
}
const job = (id: string) => getJob(store.db, id);
const kinds = (id: string) => (currentChoices(store, job(id)) ?? []).map((c) => c.kind);
const indexOf = (id: string, kind: Choice['kind']) => kinds(id).indexOf(kind);
/** Answer the offered choice of `kind` through the dashboard. */
const answer = (id: string, kind: Choice['kind']) =>
  dashboardAction(store, id, { action: 'answer', choice: indexOf(id, kind), force: true });
const cli = (...args: string[]) => orch(store.home, tmpdir(), args);
const ready = () => listTickets(store, { view: 'ready' }).tickets.map((t) => t.id);
/** Box 1 is met, box 2 cannot be done by the factory; box 3 is left unassessed. */
const BOXES = ['1:met=ran it on staging, log attached', '2:cannot=a person must choose'];

describe('--box and the brief (AC1, AC2)', () => {
  it('parseBoxes accepts <n>:<status>=<evidence> and refuses a malformed value', () => {
    expect(parseBoxes(undefined)).toBeUndefined();
    expect(parseBoxes(['2:not-met= no test covers it ', '1:cannot=x=y'])).toEqual([
      { n: 2, status: 'not-met', evidence: 'no test covers it' },
      { n: 1, status: 'cannot', evidence: 'x=y' },
    ]);
    for (const bad of [
      ['1:done=x'], // unknown status
      ['1:met=  '], // blank evidence
      ['one:met=x'], // not an integer
      ['1.5:met=x'],
      ['1:met'], // no evidence
      ['1:met=a', '1:cannot=b'], // repeated
    ]) {
      expect(() => parseBoxes(bad), bad.join(' ')).toThrow(UsageError);
    }
  });

  it('records the assessed boxes by item text; a bad box or a job with no ticket is refused', () => {
    const t = ticket();
    const { id, token } = started(t);
    const escalate = (...more: string[]) =>
      cli('job', 'transition', id, 'escalate', '--reason', 'r', '--token', token, ...more);
    // Usage mistakes: exit 2, before anything is read.
    expect(cli('job', 'transition', id, 'fail', '--box', '1:met=x', '--token', token).code).toBe(2);
    expect(escalate('--box', '1:done=x').code).toBe(2);
    // Not one of the ticket's three unticked boxes: exit 1, and the job did not escalate.
    for (const n of ['0', '4']) expect(escalate('--box', `${n}:met=x`).code, n).toBe(1);
    expect(job(id).stage).toBe('spec');

    const r = escalate('--box', BOXES[0] ?? '', '--box', BOXES[1] ?? '');
    expect(r.code, r.err).toBe(0);
    expect(eventsOfTypes(store.db, id, ['job.blocked'])[0]?.payload['boxes']).toEqual([
      { item: 'run it by hand', status: 'met', evidence: 'ran it on staging, log attached' },
      { item: 'decide the name', status: 'cannot', evidence: 'a person must choose' },
    ]);

    // A job with no ticket has no box and no ticket to decide: exit 1 for either.
    const loose = started();
    const on = (...more: string[]) =>
      cli('job', 'transition', loose.id, 'escalate', '--token', loose.token, ...more);
    expect(on('--box', '1:met=x').code).toBe(1);
    expect(on('--choice', 'drop=Drop it').code).toBe(1);
    expect(job(loose.id).stage).toBe('spec');
    // Escalating with no --box succeeds, as before.
    expect(on('--reason', 'r').code).toBe(0);
  });

  it('the brief names the ticket, every box with its status, the reason, and the first choice', () => {
    const t = ticket();
    const view = needsHuman(store, job(escalated(t, [], BOXES)));
    expect(view?.brief).toEqual({
      ticket: '0001',
      title: 'A manual exercise',
      boxes: [
        { item: 'written', ticked: true, n: null, status: 'met', evidence: 'ticked on the ticket' },
        {
          item: 'run it by hand',
          ticked: false,
          n: 1,
          status: 'met',
          evidence: 'ran it on staging, log attached',
        },
        {
          item: 'decide the name',
          ticked: false,
          n: 2,
          status: 'cannot',
          evidence: 'a person must choose',
        },
        { item: 'ship', ticked: false, n: 3, status: 'not-assessed', evidence: null },
      ],
      reason: 'not a code change',
      recommended: 0,
      acceptance: [],
    });

    // A job with no ticket: its own title, no boxes, and no ticket decision.
    const loose = started();
    transitionJob(store, loose.id, 'escalate', { token: loose.token, reason: 'which way' });
    const plain = needsHuman(store, job(loose.id));
    expect(plain?.brief).toEqual({
      ticket: null,
      title: 'Job title',
      boxes: [],
      reason: 'which way',
      recommended: 0,
      acceptance: [],
    });
    expect(plain?.needed).toBe(
      'The spec needs a decision from a person: pick "Send back to spec" or "Cancel".',
    );
    expect(kinds(loose.id)).toEqual(['resume', 'cancel']);
  });
});

describe('the ticket decisions a needs-human job offers (AC3, AC4, AC5, AC12)', () => {
  it('parseChoices takes the five kinds with no suffix', () => {
    expect(
      parseChoices(DISPOSITION_KINDS.map((k) => `${k}=Label ${k}`))?.map((c) => c.kind),
    ).toEqual([...DISPOSITION_KINDS]);
    expect(CHOICE_KINDS).toEqual(expect.arrayContaining([...DISPOSITION_KINDS]));
    for (const bad of [
      'close:1=x',
      'split:held=x',
      'split:hold:1=x',
      'drop:spec=x',
      'question:2=x',
    ]) {
      expect(() => parseChoices([bad]), bad).toThrow(UsageError);
    }
  });

  it('are derived after the recorded or default choices, in a fixed order, without moving an index', () => {
    // A session escalation with no --choice: the defaults, then every decision that applies.
    // Nothing is recorded as met, so `close` is not offered.
    const none = escalated(ticket());
    expect(currentChoices(store, job(none))).toEqual([
      { kind: 'resume', to: 'spec', label: 'Send back to spec' },
      { kind: 'cancel', label: 'Cancel' },
      { kind: 'split', label: 'Close ticket 0001 and move its open boxes to a follow-up' },
      { kind: 'split:hold', label: 'Close ticket 0001 and hold its open boxes for a person' },
      { kind: 'drop', label: 'Drop ticket 0001' },
      { kind: 'question', label: 'Make ticket 0001 a question for a person' },
    ]);
    expect(needsHuman(store, job(none))?.needed).toBe(
      'The spec needs a decision from a person: pick "Send back to spec" or "Cancel", or decide ticket 0001.',
    );

    // A box recorded as met: `close` leads the decisions. No unticked box: no split.
    expect(kinds(escalated(ticket(), [], BOXES)).slice(2)).toEqual([...DISPOSITION_KINDS]);
    expect(kinds(escalated(ticket('- [x] all done\n'))).slice(2)).toEqual([
      'close',
      'drop',
      'question',
    ]);

    // An escalation orch wrote itself (the CI repair limit) offers them too.
    const t = ticket();
    const { id, token } = started(t);
    const row = job(id);
    store.db
      .update(jobs)
      .set({ stage: 'ci', ciRepairs: row.maxCiRepairs })
      .where(eq(jobs.id, id))
      .run();
    transitionJob(store, id, 'rework', { token, reason: 'CI failed' });
    expect(eventsOfTypes(store.db, id, ['job.blocked'])[0]?.payload['reason']).toBe(
      MAX_CI_REPAIRS_REASON,
    );
    expect(kinds(id).filter((k) => (DISPOSITION_KINDS as readonly string[]).includes(k))).toEqual([
      'split',
      'split:hold',
      'drop',
      'question',
    ]);
  });

  it('a recorded decision comes first and keeps its label; the default primary follows it', () => {
    const recorded = parseChoices(['split=Close: the exercise is a follow-up', 'cancel=Stop']);
    const defaults: Choice[] = [
      { kind: 'resume', to: 'spec', label: 'Send back to spec' },
      { kind: 'cancel', label: 'Cancel' },
    ];
    expect(withDefaultChoice(recorded, defaults).map((c) => c.label)).toEqual([
      'Close: the exercise is a follow-up',
      'Stop',
      'Send back to spec',
    ]);
    // Without a decision the default primary still goes in front (decision 2026-11-24).
    expect(withDefaultChoice(parseChoices(['cancel=Stop']), defaults).map((c) => c.label)).toEqual([
      'Send back to spec',
      'Stop',
    ]);

    const t = ticket();
    const id = escalated(t, ['split=Close: the exercise is a follow-up', 'cancel=Stop']);
    const view = needsHuman(store, job(id));
    // The recorded kind is not derived a second time; the others follow.
    expect(view?.choices.map((c) => c.kind)).toEqual([
      'split',
      'cancel',
      'resume',
      'split:hold',
      'drop',
      'question',
    ]);
    expect(view?.needed).toBe(
      'The spec needs a decision from a person: pick "Close: the exercise is a follow-up", "Stop" or "Send back to spec", or decide ticket 0001.',
    );
    const lines = briefLines(id, view ?? (undefined as never));
    expect(lines[lines.indexOf('Choices:') + 1]).toBe(
      '  Close: the exercise is a follow-up (recommended): the job ends for good and ticket 0001 ' +
        'is closed as done; its boxes not met move to a new follow-up ticket the queue runs. ' +
        `http://127.0.0.1:4777/#/jobs/${id}?choose=0 (or orch job answer ${id} 0)`,
    );
    expect(lines.slice(0, 6)).toEqual([
      'Asked: ticket 0001 A manual exercise',
      'Boxes:',
      '  [met] written: ticked on the ticket',
      '  [not-assessed] run it by hand',
      '  [not-assessed] decide the name',
      '  [not-assessed] ship',
    ]);
    expect(lines[6]).toBe('Why: not a code change');
  });
});

describe('answering a ticket decision (AC6, AC7)', () => {
  const cancelled = (id: string, kind: DispositionKind) => {
    expect(job(id).status).toBe('cancelled');
    const event = eventsOfTypes(store.db, id, ['job.cancelled'])[0];
    expect(event?.payload['choice']).toMatchObject({ kind });
  };

  it('close ticks only the boxes recorded as met and closes the ticket as done', () => {
    const t = ticket();
    const id = escalated(t, [], BOXES);
    answer(id, 'close');
    cancelled(id, 'close');
    expect(getTicket(store.db, t)).toMatchObject({
      status: 'done',
      body: '## Done when\n\n- [x] written\n- [x] run it by hand\n- [ ] decide the name\n- [ ] ship\n',
    });
    const event = listTicketEvents(store.db, t).find((e) => e.type === 'ticket.completed');
    expect(event?.payload).toMatchObject({
      from: 'in-progress',
      to: 'done',
      disposition: 'close',
      cancelledJob: id,
      ticked: ['run it by hand'],
    });
    expect(allTickets(store.db)).toHaveLength(1);
  });

  it.each([
    ['split', 'chore'],
    ['split:hold', 'question'],
  ] as const)('%s also moves every other unticked box to a follow-up of type %s', (kind, type) => {
    const t = ticket();
    const id = escalated(t, [], BOXES);
    answer(id, kind);
    cancelled(id, kind);
    const followUp = allTickets(store.db).find((x) => x.id !== t);
    expect(followUp).toMatchObject({
      title: 'Follow-up of 0001: A manual exercise',
      type,
      status: 'open',
      related: [t],
    });
    expect(followUp?.body).toContain('- [ ] decide the name\n- [ ] ship\n');
    expect(followUp?.body).not.toContain('run it by hand');
    expect(getTicket(store.db, t)).toMatchObject({
      status: 'done',
      body:
        '## Done when\n\n- [x] written\n- [x] run it by hand\n' +
        '- [x] decide the name (moved to 0002)\n- [x] ship (moved to 0002)\n',
    });
    // A held follow-up is a question: no controller takes it.
    expect(ready().includes(followUp?.id ?? 0)).toBe(kind === 'split');
  });

  it('drop drops the ticket; question returns it to open as a question nobody runs', () => {
    const dropped = ticket();
    const first = escalated(dropped);
    answer(first, 'drop');
    cancelled(first, 'drop');
    expect(getTicket(store.db, dropped)).toMatchObject({ status: 'dropped', body: BODY });

    const asked = ticket();
    const second = escalated(asked);
    answer(second, 'question');
    cancelled(second, 'question');
    expect(getTicket(store.db, asked)).toMatchObject({ status: 'open', type: 'question' });
    expect(ready()).not.toContain(asked);
    expect(allTickets(store.db)).toHaveLength(2);
  });

  it('boxes are matched by item text against the body as it is when answered', () => {
    const t = ticket();
    const id = escalated(t, [], BOXES);
    // The met box moved down, and a new one came first: the note still finds its text.
    const edited = '- [ ] new first\n- [ ] decide the name\n- [ ] run it by hand\n';
    store.db.update(tickets).set({ body: edited }).where(eq(tickets.id, t)).run();
    answer(id, 'close');
    expect(getTicket(store.db, t).body).toBe(
      '- [ ] new first\n- [ ] decide the name\n- [x] run it by hand\n',
    );
  });

  it('refuses, leaving the job waiting and the ticket as it was', () => {
    const refused = (id: string, t: number, kind: DispositionKind, message: RegExp) => {
      const before = listTicketEvents(store.db, t).length;
      const count = allTickets(store.db).length;
      const offered = kinds(id);
      let thrown: unknown;
      try {
        dashboardAction(store, id, {
          action: 'answer',
          choice: offered.indexOf(kind),
          force: true,
        });
      } catch (err) {
        thrown = err;
      }
      expect(thrown, kind).toBeInstanceOf(ValidationError);
      expect((thrown as Error).message, kind).toMatch(message);
      expect(job(id)).toMatchObject({ stage: 'needs-human', status: 'blocked' });
      expect(kinds(id)).toEqual(offered);
      expect(listTicketEvents(store.db, t)).toHaveLength(before);
      expect(allTickets(store.db)).toHaveLength(count);
      expect(eventsOfTypes(store.db, id, ['job.cancelled'])).toHaveLength(0);
    };

    // close with unticked boxes and none met; the message names the two that apply.
    const none = ticket();
    refused(escalated(none, ['close=Close it']), none, 'close', /drop or split/);

    // split with no unticked box that is not met.
    const met = ticket('- [ ] only box\n');
    const id = escalated(met, ['split=Split', 'split:hold=Hold'], ['1:met=done by hand']);
    refused(id, met, 'split', /no unticked box left to move/);
    refused(id, met, 'split:hold', /no unticked box left to move/);
  });

  it('a recorded decision whose ticket is not in progress is unavailable and refuses; Cancel still works', () => {
    for (const status of ['open', 'done', 'dropped', 'duplicate'] as const) {
      const t = ticket();
      const id = escalated(
        t,
        DISPOSITION_KINDS.map((k) => `${k}=Label ${k}`),
      );
      // The ticket changes under its job: reopened, then closed another way.
      ticketLifecycle(store, t, 'reopen');
      store.db.update(tickets).set({ status }).where(eq(tickets.id, t)).run();
      const view = needsHuman(store, job(id));
      const decisions = view?.choices.filter((c) => c.command !== undefined) ?? [];
      expect(decisions).toHaveLength(5);
      expect(decisions.every((c) => !c.available)).toBe(true);
      const lines = briefLines(id, view ?? (undefined as never));
      expect(lines.filter((l) => l.includes('(not available now)'))).toHaveLength(5);
      expect(lines.join('\n')).not.toContain('orch job answer');
      for (const kind of DISPOSITION_KINDS) {
        expect(() => answer(id, kind), `${status} ${kind}`).toThrow(/Use plain Cancel/);
      }
      expect(job(id).stage).toBe('needs-human');
      expect(getTicket(store.db, t).status).toBe(status);
      cancelJob(store, id, { session: 's', source: 'cli', reason: 'next case', force: true });
      expect(getTicket(store.db, t).status).toBe(status);
    }
  });
});

describe('orch job answer (AC8, AC9)', () => {
  it('answers a ticket decision as a CLI session, and refuses any other choice', () => {
    const t = ticket();
    const id = escalated(t, [], BOXES);
    // Released: the manual session that escalated is gone.
    store.db
      .update(jobs)
      .set({ ownerSession: null, ownerToken: null, leaseExpiresAt: null })
      .where(eq(jobs.id, id))
      .run();
    const n = (kind: Choice['kind']) => String(indexOf(id, kind));

    const resume = cli('job', 'answer', id, n('resume'));
    expect(resume.code).toBe(1);
    expect(resume.err).toContain(`http://127.0.0.1:4777/#/jobs/${id}?choose=${n('resume')}`);
    expect(cli('job', 'answer', id, '99').code).toBe(1);
    expect(cli('job', 'answer', id).code).toBe(2);
    expect(job(id).stage).toBe('needs-human');

    const shown = cli('job', 'show', id);
    expect(shown.out).toContain(`(or orch job answer ${id} ${n('split')})`);
    expect(shown.out.split(/\r?\n/).slice(1, 8)).toEqual(
      briefLines(id, needsHuman(store, job(id)) ?? (undefined as never)).slice(0, 7),
    );
    const json = JSON.parse(cli('job', 'show', id, '--json').out) as {
      needsHuman: { brief: { ticket: string }; text: string[] };
    };
    expect(json.needsHuman.brief.ticket).toBe('0001');
    expect(json.needsHuman.text[0]).toBe('Asked: ticket 0001 A manual exercise');

    const r = cli('job', 'answer', id, n('split'), '--note', 'agreed', '--session', 'me');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('Ticket 0001 is now done.');
    expect(getTicket(store.db, t).status).toBe('done');
    const event = eventsOfTypes(store.db, id, ['job.cancelled'])[0];
    expect(event?.actor).toBe('me');
    expect(event?.payload).toMatchObject({
      source: 'cli',
      reason: 'cli: answer "Close ticket 0001 and move its open boxes to a follow-up": agreed',
      choice: { kind: 'split' },
    });
    expect(cli('job', '--help').out).toContain('answer <id> <n>');
  });

  it('respects a live lease held by another session unless forced; the dashboard needs no force', () => {
    const t = ticket();
    const id = escalated(t); // session `s` still holds a live lease
    const drop = indexOf(id, 'drop');
    expect(() => answerFromCli(store, id, { choice: drop, session: 'me' })).toThrow(OwnershipError);
    expect(job(id)).toMatchObject({ stage: 'needs-human', ownerSession: 's' });
    expect(getTicket(store.db, t).status).toBe('in-progress');
    expect(cli('job', 'answer', id, String(drop), '--session', 'me').code).toBe(4);

    answerFromCli(store, id, { choice: drop, session: 'me', force: true });
    expect(job(id).status).toBe('cancelled');
    expect(getTicket(store.db, t).status).toBe('dropped');

    // The dashboard's own rule: a needs-human job is answerable while its idle session holds it.
    const other = ticket();
    const held = escalated(other);
    dashboardAction(store, held, { action: 'answer', choice: indexOf(held, 'drop') });
    expect(getTicket(store.db, other).status).toBe('dropped');
  });
});
