/**
 * Ticket 0375: a question ticket carries a brief (what it asks, what the person must do or the
 * event it waits for, each box with evidence) and one-click resolutions, each one existing
 * ticket operation (decision 2026-12-05-question-tickets-carry-a-brief).
 */
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { UsageError, ValidationError, WorkflowError } from '../src/core/errors.ts';
import {
  briefFields,
  type QuestionBrief,
  questionOptions,
  questionState,
} from '../src/core/question.ts';
import { blockReasons } from '../src/core/tickets.ts';
import { type BoxNote, briefBoxes, parseBoxes, parseChoices } from '../src/core/workflow.ts';
import { dashboardAction, currentChoices } from '../src/ops/actions.ts';
import {
  addTicket,
  listTickets,
  questionLines,
  showTicket,
  type TicketDetail,
  type TicketList,
  type TicketView,
  ticketAction,
} from '../src/ops/tickets.ts';
import { claimJob, createJob, getJob, transitionJob } from '../src/storage/jobs.ts';
import {
  createTicket,
  getTicket,
  listTicketEvents,
  setTicketBrief,
  splitTicket,
  ticketBrief,
} from '../src/storage/tickets.ts';
import { json, makeRepo, orch, type TempStore, tempStore } from './helpers.ts';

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
const BODY = '- [x] written\n- [ ] measure it\n- [ ] decide the name\n- [ ] ship\n';
const question = (body = BODY, title = 'Ship the beta?') =>
  createTicket(store, { title, type: 'question', body, ...REPO }).id;
const cli = (...args: string[]) => orch(store.home, tmpdir(), args);
const t = (...args: string[]) => cli('ticket', ...args);
const view = (id: number) => showTicket(store, id).ticket;
const brief = (id: number) => ticketBrief(store.db, getTicket(store.db, id));
const kindsOf = (v: Pick<TicketView, 'questionOptions'>) => v.questionOptions.map((o) => o.finish);
const recommended = (v: Pick<TicketView, 'questionOptions'>) =>
  v.questionOptions.filter((o) => o.recommended).map((o) => o.finish);
const fields = (over: Partial<QuestionBrief> = {}): QuestionBrief => ({
  asks: 'Whether it ships',
  needs: 'say yes or no',
  waitsFor: null,
  recordedBy: null,
  boxes: [],
  recommend: null,
  type: null,
  of: null,
  ...over,
});
/** `fields` as `setTicketBrief` takes them: no box assessed. */
const written = (over: Partial<QuestionBrief> = {}) => ({ ...fields(over), boxes: undefined });
const note = (item: string, status: BoxNote['status']): BoxNote => ({
  item,
  status,
  evidence: 'e',
});

describe('the pure rules (AC5)', () => {
  const options = (body: string, notes: BoxNote[] = [], over: Partial<QuestionBrief> = {}) =>
    questionOptions(7, briefBoxes(body, notes), fields(over));
  const kinds = (o: ReturnType<typeof options>) => o.map((x) => x.finish);
  const best = (o: ReturnType<typeof options>) =>
    o.filter((x) => x.recommended).map((x) => x.finish);

  it('no unticked box: retype, close without --tick-met (recommended), drop, duplicate', () => {
    const o = options('- [x] done\n');
    expect(kinds(o)).toEqual(['retype', 'close-met', 'drop', 'duplicate']);
    expect(best(o)).toEqual(['close-met']);
    expect(o[1]?.command).toBe('orch ticket done 0007');
    expect(kinds(options(''))).toEqual(['retype', 'close-met', 'drop', 'duplicate']);
  });

  it('every box met: close-met is recommended and split-met is not offered', () => {
    const o = options('- [ ] a\n- [ ] b\n', [note('a', 'met'), note('b', 'met')]);
    expect(kinds(o)).toEqual(['retype', 'close-met', 'drop', 'duplicate']);
    expect(best(o)).toEqual(['close-met']);
    expect(o[1]?.label).toBe('Tick the met boxes and close');
    expect(o[1]?.command).toBe('orch ticket done 0007 --tick-met');
  });

  it('met and not-met boxes: close-met and split-met, retype recommended', () => {
    const o = options('- [ ] a\n- [ ] b\n- [ ] c\n', [note('a', 'met'), note('c', 'person')]);
    expect(kinds(o)).toEqual(['retype', 'close-met', 'split-met', 'drop', 'duplicate']);
    expect(best(o)).toEqual(['retype']);
    // Closing says what it leaves behind; with every box met (above) it says nothing more.
    expect(o[1]?.label).toBe('Tick the met boxes and close, leaving 2 unticked');
    // What each option ticks and leaves is sent with it, so no surface derives it again.
    expect(o.map((x) => [x.ticks, x.leaves])).toEqual([
      [[], []],
      [['a'], ['b', 'c']],
      [['a'], []],
      [[], []],
      [[], []],
    ]);
    // A box nobody assessed is not met: it moves with the one waiting on the person.
    expect(o[2]?.command).toBe('orch ticket split 0007 --boxes 2,3 --tick-met');
  });

  it('no met box: neither close-met nor split-met', () => {
    const o = options('- [ ] a\n- [ ] b\n', [note('a', 'not-met')]);
    expect(kinds(o)).toEqual(['retype', 'drop', 'duplicate']);
    expect(best(o)).toEqual(['retype']);
  });

  it('a recorded recommendation wins when offered, and falls back to the default when not', () => {
    const body = '- [ ] a\n- [ ] b\n';
    expect(best(options(body, [], { recommend: 'drop' }))).toEqual(['drop']);
    expect(best(options(body, [], { recommend: 'split-met' }))).toEqual(['retype']);
    expect(best(options('- [x] a\n', [], { recommend: 'split-met' }))).toEqual(['close-met']);
  });

  it('closing is never recommended with no brief or while the question waits on an event', () => {
    const best = (t: { id: number; body: string }, b: QuestionBrief | null) =>
      questionState(t, b)
        .options.filter((x) => x.recommended)
        .map((x) => x.finish);
    const event = { needs: null, waitsFor: 'the vendor ships', recordedBy: 'a session' };
    // No unticked box, where a briefed question waiting on the person recommends closing.
    for (const body of ['', '- [x] a\n']) {
      const t = { id: 7, body };
      expect(best(t, fields())).toEqual(['close-met']);
      expect(best(t, null)).toEqual(['retype']);
      expect(best(t, fields(event))).toEqual(['retype']);
      // Not even when the brief asks for it; another recorded option still wins.
      expect(best(t, fields({ ...event, recommend: 'close-met' }))).toEqual(['retype']);
      expect(best(t, fields({ ...event, recommend: 'drop' }))).toEqual(['drop']);
      // Closing stays offered: only the recommendation moves.
      expect(questionState(t, null).options.map((x) => x.finish)).toContain('close-met');
    }
    // Every box met, but the event has not been recorded as happened.
    const met = { id: 7, body: '- [ ] a\n' };
    expect(best(met, fields({ ...event, boxes: [note('a', 'met')] }))).toEqual(['retype']);
    expect(best(met, fields({ boxes: [note('a', 'met')] }))).toEqual(['close-met']);
  });

  it('the retype and duplicate commands name the recorded type and ticket, else chore and <id>', () => {
    const [retype, , duplicate] = options('- [ ] a\n', [], { type: 'bug', of: 12 });
    expect(retype).toMatchObject({
      label: 'Answer: make it a bug',
      command: 'orch ticket edit 0007 --type bug --note <answer>',
    });
    expect(duplicate?.command).toBe('orch ticket duplicate 0007 --of 0012');
    const bare = questionOptions(7, briefBoxes('- [ ] a\n'), null);
    expect(bare[0]?.command).toBe('orch ticket edit 0007 --type chore --note <answer>');
    expect(bare.at(-1)?.command).toBe('orch ticket duplicate 0007 --of <id>');
  });

  it('waits on an event only with waitsFor and no unticked person box; else on the person', () => {
    const ticket = { id: 7, body: '- [ ] a\n- [x] b\n' };
    const waits = (b: QuestionBrief | null) => questionState(ticket, b).waits;
    const event = { needs: null, waitsFor: 'the vendor ships', recordedBy: 'a session' };
    expect(waits(fields(event))).toBe('event');
    expect(waits(fields({ ...event, boxes: [note('a', 'event')] }))).toBe('event');
    expect(waits(fields({ ...event, boxes: [note('a', 'person')] }))).toBe('person');
    // A person note for a box since ticked no longer holds it.
    expect(waits(fields({ ...event, boxes: [note('b', 'person')] }))).toBe('event');
    expect(waits(fields())).toBe('person');
    expect(waits(null)).toBe('person');
    expect(questionState(ticket, fields(event)).detail).toBe('waits for the vendor ships');
    expect(questionState(ticket, fields()).detail).toBe('waits on you: say yes or no');
    expect(questionState(ticket, null).detail).toContain('orch ticket brief 0007');
  });

  it('the question block reason says who it waits on (AC8)', () => {
    const facts = { dependencies: [], activeJob: null, repoProblem: null };
    const [reason] = blockReasons({ type: 'question' }, { ...facts, question: 'waits for x' });
    expect(reason?.detail).toBe(
      'a question is a decision to make, not executable work; waits for x',
    );
  });

  it('briefFields refuses a brief with no asks, both needs and an event, or half an event', () => {
    const a = 'a, for example b';
    expect(() => briefFields({ needs: 'x' })).toThrow(ValidationError);
    expect(() => briefFields({ asks: a, needs: 'x', waitsFor: 'y', recordedBy: 'z' })).toThrow(
      /not both/,
    );
    expect(() => briefFields({ asks: a, waitsFor: 'y' })).toThrow(/go together/);
    expect(() => briefFields({ asks: a, recommend: 'close' })).toThrow(ValidationError);
    expect(() => briefFields({ asks: a, type: 'question' })).toThrow(ValidationError);
    expect(briefFields({ asks: ` ${a} ` })).toMatchObject({ asks: a, needs: null, type: null });
  });

  it('briefFields refuses an asks with no example (ticket 0510)', () => {
    expect(() => briefFields({ asks: 'Whether it ships', needs: 'x' })).toThrow(
      /--asks carries an example/,
    );
    expect(briefFields({ asks: 'Example: v2 drops Node 18' }).asks).toBe(
      'Example: v2 drops Node 18',
    );
  });

  it('every option says what it leads to; retype names the type and priority (ticket 0510)', () => {
    const o = questionOptions(
      7,
      briefBoxes('- [ ] a\n- [ ] b\n- [ ] c\n', [note('a', 'met'), note('c', 'person')]),
      fields({ type: 'feature', of: 12 }),
      'person',
      'P2',
    );
    expect(o.map((x) => [x.finish, x.outcome])).toEqual([
      ['retype', 'Make it a feature: the controller can take it on its next run (P2).'],
      [
        'close-met',
        'The met boxes are ticked and it closes as done; nothing is built; 2 boxes stay unticked.',
      ],
      [
        'split-met',
        'The met boxes are ticked, the other 2 boxes move to a new open ticket, and this one closes.',
      ],
      ['drop', 'Closed as dropped; nothing is built.'],
      ['duplicate', 'Closed as a duplicate of 0012; nothing is built here.'],
    ]);
    const done = questionState({ id: 7, body: '', priority: 'P3' }, null).options;
    expect(done.map((x) => x.outcome)).toEqual([
      'Make it a chore: the controller can take it on its next run (P3).',
      'Closed as done; nothing is built.',
      'Closed as dropped; nothing is built.',
      'Closed as a duplicate of the ticket you name; nothing is built here.',
    ]);
  });

  it('person and event are box statuses of a question only, never of an escalation', () => {
    expect(() => parseBoxes(['1:person=x'])).toThrow(UsageError);
    expect(() => parseBoxes(['1:event=x'])).toThrow(UsageError);
  });
});

describe('orch ticket brief and show (AC1)', () => {
  it('records the brief, and show prints Asked, Needs, Boxes, and Options with one recommended', () => {
    const id = question();
    const r = t(
      'brief',
      String(id),
      '--asks',
      'Whether the beta ships this week, for example on Friday',
      '--needs',
      'say yes or no',
      '--box',
      '1:met=p95 is 80 ms',
      '--box',
      '2:person=yours to choose',
      '--recommend',
      'split-met',
      '--type',
      'feature',
    );
    expect(r.code, r.err).toBe(0);
    expect(listTicketEvents(store.db, id).at(-1)).toMatchObject({
      type: 'ticket.brief',
      payload: {
        asks: 'Whether the beta ships this week, for example on Friday',
        needs: 'say yes or no',
        waitsFor: null,
        recordedBy: null,
        boxes: [
          { item: 'measure it', status: 'met', evidence: 'p95 is 80 ms' },
          { item: 'decide the name', status: 'person', evidence: 'yours to choose' },
        ],
        recommend: 'split-met',
        type: 'feature',
        of: null,
      },
    });

    const text = t('show', String(id)).out.split('\n');
    const at = text.indexOf('Options:');
    expect(text.slice(0, at)).toEqual([
      'Asked: ticket 0001 Whether the beta ships this week, for example on Friday',
      'Needs: say yes or no',
      'Boxes:',
      '  [met] written: ticked on the ticket',
      '  [met] measure it: p95 is 80 ms',
      '  [waiting on you] decide the name: yours to choose',
      '  [not-assessed] ship',
    ]);
    const options = text.slice(at + 1, text.indexOf('', at));
    expect(options).toEqual([
      '  Answer: make it a feature: Make it a feature: the controller can take it on its next run (P3). http://127.0.0.1:4777/#/tickets/0001?finish=retype (or orch ticket edit 0001 --type feature --note <answer>)',
      '  Tick the met boxes and close, leaving 2 unticked: The met boxes are ticked and it closes as done; nothing is built; 2 boxes stay unticked. http://127.0.0.1:4777/#/tickets/0001?finish=close-met (or orch ticket done 0001 --tick-met)',
      '  Tick the met boxes and split the rest into a follow-up (recommended): The met boxes are ticked, the other 2 boxes move to a new open ticket, and this one closes. http://127.0.0.1:4777/#/tickets/0001?finish=split-met (or orch ticket split 0001 --boxes 2,3 --tick-met)',
      '  Drop: Closed as dropped; nothing is built. http://127.0.0.1:4777/#/tickets/0001?finish=drop (or orch ticket drop 0001)',
      '  Mark a duplicate: Closed as a duplicate of the ticket you name; nothing is built here. http://127.0.0.1:4777/#/tickets/0001?finish=duplicate (or orch ticket duplicate 0001 --of <id>)',
    ]);

    const shown = json<TicketDetail>(t('show', String(id), '--json')).ticket;
    expect(shown).toMatchObject({
      waits: 'person',
      briefMissing: false,
      brief: {
        ticket: '0001',
        asks: 'Whether the beta ships this week, for example on Friday',
        needs: 'say yes or no',
        recommended: 2,
      },
    });
    expect(shown.brief?.boxes.map((b) => b.status)).toEqual([
      'met',
      'met',
      'person',
      'not-assessed',
    ]);
    expect(kindsOf(shown)).toEqual(['retype', 'close-met', 'split-met', 'drop', 'duplicate']);
    expect(recommended(shown)).toEqual(['split-met']);
    expect(shown.blockedBy[0]?.detail).toContain('waits on you: say yes or no');
  });

  it('a brief that waits for an event prints the event and who records it; writing again replaces it', () => {
    const id = question();
    const event = ['--waits-for', 'the vendor ships 2.0', '--recorded-by', 'the next session'];
    expect(
      t('brief', String(id), '--asks', 'Adopt it? For example, v2 drops Node 18', ...event).code,
    ).toBe(0);
    const text = t('show', String(id)).out;
    expect(text).toContain(
      'Needs: nothing yet: waits for the vendor ships 2.0\nEvidence recorded by: the next session\n',
    );
    expect(view(id)).toMatchObject({ waits: 'event' });
    expect(view(id).blockedBy[0]?.detail).toContain('waits for the vendor ships 2.0');
    // The session that sees the event records its evidence the same way.
    const again = t(
      'brief',
      String(id),
      '--asks',
      'Adopt it? For example, v2 drops Node 18',
      ...event,
      '--box',
      '1:met=2.0 is out',
    );
    expect(again.code, again.err).toBe(0);
    expect(brief(id)?.boxes).toEqual([
      { item: 'measure it', status: 'met', evidence: '2.0 is out' },
    ]);
    // A box waiting on the person makes the whole question wait on the person.
    setTicketBrief(store, id, {
      ...fields({ needs: null, waitsFor: 'x', recordedBy: 'y' }),
      boxes: parseBoxes(['2:person=choose'], ['person']),
    });
    expect(view(id).waits).toBe('person');
  });

  it('is refused on anything but an open question (exit 1), and a bad flag is a usage error (exit 2)', () => {
    const chore = createTicket(store, { title: 'Work', type: 'chore', ...REPO }).id;
    const closed = question();
    ticketAction(store, closed, { action: 'drop' });
    for (const id of [chore, closed]) {
      const r = t('brief', String(id), '--asks', 'x, for example y', '--needs', 'y');
      expect(r.code, r.err).toBe(1);
      expect(r.err).toContain('only an open question carries a brief');
    }
    expect(() => setTicketBrief(store, chore, written())).toThrow(WorkflowError);
    const id = question();
    const bad = (...more: string[]) =>
      t('brief', String(id), '--asks', 'x, for example y', ...more).code;
    expect(bad('--box', '1:done=x')).toBe(2);
    expect(bad('--box', '1:cannot=x')).toBe(2);
    expect(bad('--box', '1:met=')).toBe(2);
    // `close` finishes a merged ticket; it is not one of a question's options.
    expect(bad('--recommend', 'close')).toBe(2);
    expect(bad('--type', 'question')).toBe(2);
    expect(t('brief', String(id), '--needs', 'y').code).toBe(2);
    // Not one of the three unticked boxes, or half an event: refused, nothing written.
    expect(bad('--box', '4:met=x')).toBe(1);
    expect(bad('--waits-for', 'x')).toBe(1);
    expect(bad('--of', '99')).toBe(1);
    expect(brief(id)).toBeNull();
  });

  it('refuses --asks without an example (exit 1) and takes one with it (ticket 0510)', () => {
    const id = question();
    const r = t('brief', String(id), '--asks', 'x', '--needs', 'y');
    expect(r.code, r.err).toBe(1);
    expect(r.err).toContain('--asks carries an example');
    expect(brief(id)).toBeNull();
    const ok = t('brief', String(id), '--asks', 'x, for example y', '--needs', 'y');
    expect(ok.code, ok.err).toBe(0);
    expect(brief(id)?.asks).toBe('x, for example y');
  });
});

describe('orch ticket add (AC2)', () => {
  const add = (...args: string[]) => orch(store.home, REPO.repoPath, ['ticket', 'add', ...args]);

  it('stores the brief with the question, and flags a question filed without one', () => {
    const r = add(
      'Ship it?',
      '--type',
      'question',
      '--body=- [ ] a\n',
      '--asks',
      'Whether it ships, for example on Friday',
      '--needs',
      'decide',
      '--box',
      '1:met=seen',
      '--json',
    );
    expect(r.code, r.err).toBe(0);
    const added = json<TicketView>(r);
    expect(added).toMatchObject({
      briefMissing: false,
      brief: { asks: 'Whether it ships, for example on Friday' },
    });
    expect(listTicketEvents(store.db, added.id).map((e) => e.type)).toEqual([
      'ticket.created',
      'ticket.brief',
    ]);

    const bare = json<TicketView>(add('And this?', '--type', 'question', '--json'));
    const hint = `orch ticket brief ${bare.key} --asks <text> --needs <text>`;
    expect(bare).toMatchObject({ briefMissing: true, briefHint: hint, brief: null });
    expect(t('show', bare.key).out).toContain(`Write it: ${hint}`);
    const listed = json<TicketList>(t('list', '--json')).tickets.find((x) => x.id === bare.id);
    expect(listed).toMatchObject({ briefMissing: true, briefHint: hint, waits: 'person' });
    expect(json<TicketDetail>(t('show', bare.key, '--json')).ticket.briefMissing).toBe(true);
  });

  it('refuses brief flags on a ticket that is not a question (exit 2), filing nothing', () => {
    expect(add('Work', '--type', 'chore', '--asks', 'x').code).toBe(2);
    expect(add('Work', '--needs', 'x').code).toBe(2);
    expect(add('Q', '--type', 'question', '--asks', 'x', '--recommend', 'rework').code).toBe(2);
    // The same through the shared operation, as the API reaches it.
    expect(() =>
      addTicket(store, { title: 'Work', type: 'chore', asks: 'x', repo: REPO.repoPath }),
    ).toThrow(ValidationError);
    expect(listTickets(store).total).toBe(0);
  });
});

describe('orch writes the brief when it holds a ticket (AC3)', () => {
  /** A started job on `ticketId`, escalated with two box notes. */
  function escalated(ticketId: number, reason = 'not a code change') {
    const base = { title: 'Job title', description: 'd', baseBranch: 'main', ...REPO };
    const id = createJob(store, { ...base, ticketId }).id;
    const { token } = claimJob(store, id, { session: 's' });
    transitionJob(store, id, 'start', { token });
    transitionJob(store, id, 'escalate', {
      token,
      reason,
      choices: parseChoices([]),
      boxes: parseBoxes(['1:met=ran it', '2:cannot=a person must choose']),
    });
    return id;
  }
  const answer = (job: string, kind: string) => {
    const choice = (currentChoices(store, getJob(store.db, job)) ?? []).findIndex(
      (c) => c.kind === kind,
    );
    return dashboardAction(store, job, { action: 'answer', choice, force: true });
  };
  const work = () =>
    createTicket(store, { title: 'Rename it', type: 'bug', body: BODY, ...REPO }).id;

  it('split --hold: needs from --note or the fixed sentence, retype to the source type', () => {
    const noted = work();
    const { followUp } = splitTicket(store, noted, { hold: true, note: 'check with legal first' });
    expect(brief(followUp.id)).toEqual({
      asks: 'Follow-up of 0001: Rename it',
      needs: 'check with legal first',
      waitsFor: null,
      recordedBy: null,
      boxes: [],
      recommend: 'retype',
      type: 'bug',
      of: null,
    });
    expect(followUp).toMatchObject({ type: 'question', origin: 'orch', originTicket: noted });
    // A manual split of a ticket that is not a question has assessed nothing.
    expect(view(followUp.id).brief?.boxes.map((b) => b.status)).toEqual([
      'not-assessed',
      'not-assessed',
      'not-assessed',
    ]);
    expect(recommended(view(followUp.id))).toEqual(['retype']);

    const bare = work();
    const second = splitTicket(store, bare, { hold: true }).followUp;
    expect(brief(second.id)?.needs).toBe(
      'Decide whether the boxes moved from 0003 should be run: retype it to queue it, or drop it',
    );
    // A split that is not held files executable work: no brief.
    const plain = splitTicket(store, work(), {}).followUp;
    expect(plain.type).toBe('bug');
    expect(listTicketEvents(store.db, plain.id).map((e) => e.type)).toEqual(['ticket.created']);
  });

  it('a split of a question carries its notes, event, and needs, and never retypes to question', () => {
    const id = question();
    setTicketBrief(store, id, {
      ...fields({ needs: null, waitsFor: 'the audit ends', recordedBy: 'ops', type: 'feature' }),
      boxes: parseBoxes(
        ['1:met=measured', '2:event=after the audit', '3:not-met=no owner'],
        ['met', 'not-met', 'event'],
      ),
    });
    const r = t('split', String(id), '--boxes', '2,3', '--tick-met', '--json');
    expect(r.code, r.err).toBe(0);
    const followUp = json<{ followUp: number }>(r).followUp;
    expect(getTicket(store.db, followUp).type).toBe('question');
    expect(brief(followUp)).toMatchObject({
      asks: 'Follow-up of 0001: Ship the beta?',
      waitsFor: 'the audit ends',
      recordedBy: 'ops',
      boxes: [
        { item: 'decide the name', status: 'event', evidence: 'after the audit' },
        { item: 'ship', status: 'not-met', evidence: 'no owner' },
      ],
      recommend: 'retype',
      type: 'feature',
    });
    expect(view(followUp).waits).toBe('event');

    // With no brief on the source: the fixed sentence, and chore.
    const bare = question('- [ ] a\n', 'Bare?');
    const held = splitTicket(store, bare, { hold: true }).followUp;
    expect(brief(held.id)).toMatchObject({ type: 'chore', recommend: 'retype' });
    expect(brief(held.id)?.needs).toContain('Decide whether the boxes moved from');
    // The source brief's needs is carried when the split gave no note.
    const asked = question('- [ ] a\n', 'Asked?');
    setTicketBrief(store, asked, written({ needs: 'pick a vendor' }));
    expect(brief(splitTicket(store, asked, {}).followUp.id)?.needs).toBe('pick a vendor');
  });

  it('the question answer: needs is the escalation reason, notes are carried, retype to what it was', () => {
    const id = work();
    answer(escalated(id), 'question');
    expect(getTicket(store.db, id)).toMatchObject({ status: 'open', type: 'question' });
    expect(brief(id)).toEqual({
      asks: 'Rename it',
      needs: 'not a code change',
      waitsFor: null,
      recordedBy: null,
      boxes: [
        { item: 'measure it', status: 'met', evidence: 'ran it' },
        { item: 'decide the name', status: 'person', evidence: 'a person must choose' },
      ],
      recommend: 'retype',
      type: 'bug',
      of: null,
    });
    const v = view(id);
    expect(v).toMatchObject({ waits: 'person', briefMissing: false });
    expect(recommended(v)).toEqual(['retype']);
    expect(v.questionOptions[0]?.label).toBe('Answer: make it a bug');
  });

  it('the split:hold answer: the follow-up carries the reason and the moved boxes notes', () => {
    const id = work();
    answer(escalated(id, 'two boxes need a person'), 'split:hold');
    const followUp = listTickets(store, { type: 'question' }).tickets[0];
    expect(followUp).toMatchObject({ originTicket: id, briefMissing: false, waits: 'person' });
    expect(brief(followUp?.id ?? 0)).toEqual({
      asks: 'Follow-up of 0001: Rename it',
      needs: 'two boxes need a person',
      waitsFor: null,
      recordedBy: null,
      boxes: [{ item: 'decide the name', status: 'person', evidence: 'a person must choose' }],
      recommend: 'retype',
      type: 'bug',
      of: null,
    });
  });

  it('an agent filing held as a question says why, and recommends the type that was asked for', () => {
    const job = createJob(store, {
      title: 'j',
      description: 'd',
      baseBranch: 'main',
      ticketId: work(),
      ...REPO,
    }).id;
    const what =
      'Builder on r3 shows only one pass, for example `r2 · committed`; `r1` is hidden. ' +
      'Show every pass on the strip, because a person cannot see that r1 ran.';
    const held = addTicket(store, {
      title: 'Add a dark theme',
      type: 'feature',
      fromJob: job,
      repo: REPO.repoPath,
      body: `## What\n${what.replace('. Show', '.\nShow')}\n\n## Notes\nnone\n`,
    });
    expect(held).toMatchObject({ type: 'question', briefMissing: false, waits: 'person' });
    // Ticket 0510: it asks the filing's ## What on one line, never the title; needs says what
    // the person decides, and why orch asks at all is its own field.
    expect(brief(held.id)).toMatchObject({
      asks: what,
      needs: 'Build this as a feature, or drop it?',
      why: 'an agent files a feature for a person to accept',
      recommend: 'retype',
      type: 'feature',
    });
    expect(held.filing).toContain('held as a question');
    expect(held.questionOptions[0]?.label).toBe('Answer: make it a feature');
    const lines = questionLines(view(held.id));
    expect(lines.slice(0, 3)).toEqual([
      `Asked: ticket ${held.key} ${what}`,
      'Needs: Build this as a feature, or drop it?',
      "Why you're asked: an agent files a feature for a person to accept",
    ]);
    expect(lines.filter((l) => l.startsWith('Needs:') && l.includes('held as a question'))).toEqual(
      [],
    );
    // The limit and depth holds give the same shape with their own reason.
    const bugs = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        addTicket(store, {
          title: `Bug number ${String(i + 1)}`,
          type: 'bug',
          fromJob: job,
          repo: REPO.repoPath,
          body: '## What\nIt crashes, for example on start. Guard it, because it loses work.',
        }),
      );
    const sixth = bugs(5).at(-1);
    expect(sixth?.type).toBe('question');
    expect(brief(sixth?.id ?? 0)).toMatchObject({
      asks: 'It crashes, for example on start. Guard it, because it loses work.',
      needs: 'Build this as a bug, or drop it?',
      why: 'the job already filed 5 tickets (at most 5 per job)',
    });
    // A filing that is not held has no brief.
    const filed = addTicket(store, {
      title: 'Fix a typo',
      type: 'chore',
      fromJob: createJob(store, {
        title: 'j2',
        description: 'd',
        baseBranch: 'main',
        ticketId: work(),
        ...REPO,
      }).id,
      repo: REPO.repoPath,
      body: '## What\nA typo, for example "teh". Fix it, because it reads badly.',
    });
    expect(listTicketEvents(store.db, filed.id).map((e) => e.type)).toEqual(['ticket.created']);
  });
});

describe('the options work end to end (AC4, AC5)', () => {
  const assessed = (...boxes: string[]) => {
    const id = question();
    setTicketBrief(store, id, {
      ...fields(),
      boxes: parseBoxes(boxes, ['met', 'not-met', 'person', 'event']),
    });
    return id;
  };
  const ready = () => listTickets(store, { view: 'ready' }).tickets.map((x) => x.id);

  it('edit --type --note makes it ready, with the answer in its history', () => {
    const id = assessed();
    expect(ready()).not.toContain(id);
    const r = t('edit', String(id), '--type', 'chore', '--note', 'yes: do it this sprint');
    expect(r.code, r.err).toBe(0);
    expect(ready()).toContain(id);
    expect(
      listTicketEvents(store.db, id)
        .slice(-2)
        .map((e) => [e.type, e.payload['text'] ?? e.payload['type']]),
    ).toEqual([
      ['ticket.reclassified', { from: 'question', to: 'chore' }],
      ['ticket.note', 'yes: do it this sprint'],
    ]);
    // It is no longer a question: nothing of a question is shown.
    expect(view(id)).toMatchObject({ waits: null, brief: null, questionOptions: [] });
    expect(questionLines(view(id))).toEqual([]);
    // A note alone changes nothing: orch ticket note is the command for that.
    expect(t('edit', String(id), '--note', 'again').code).toBe(1);
  });

  it('done --tick-met ticks exactly the met boxes and closes; refused when none is met', () => {
    const id = assessed('1:met=measured', '3:met=shipped', '2:person=choose');
    expect(t('done', String(id), '--tick-met').code).toBe(0);
    expect(getTicket(store.db, id)).toMatchObject({
      status: 'done',
      body: '- [x] written\n- [x] measure it\n- [ ] decide the name\n- [x] ship\n',
    });
    const none = assessed('1:not-met=slow');
    const r = t('done', String(none), '--tick-met');
    expect(r.code).toBe(1);
    expect(r.err).toContain('no unticked box its brief records as met');
    expect(getTicket(store.db, none)).toMatchObject({ status: 'open', body: BODY });
    // A ticket with no unticked box closes with a plain done, as its option says.
    const empty = question('- [x] all\n');
    expect(view(empty).questionOptions[1]?.command).toBe(`orch ticket done ${view(empty).key}`);
    expect(t('done', String(empty)).code).toBe(0);
  });

  it('split --tick-met ticks the met boxes, moves the rest, and closes the ticket', () => {
    const id = assessed('2:met=named');
    const option = view(id).questionOptions.find((o) => o.finish === 'split-met');
    expect(option?.command).toBe('orch ticket split 0001 --boxes 1,3 --tick-met');
    const r = t('split', String(id), '--boxes', '1,3', '--tick-met', '--json');
    expect(r.code, r.err).toBe(0);
    expect(getTicket(store.db, id)).toMatchObject({
      status: 'done',
      body:
        '- [x] written\n- [x] measure it (moved to 0002)\n- [x] decide the name\n' +
        '- [x] ship (moved to 0002)\n',
    });
    expect(getTicket(store.db, 2).body).toContain('- [ ] measure it\n- [ ] ship\n');
    // Without --boxes, every box that is not met moves.
    const all = assessed('1:met=measured');
    expect(t('split', String(all), '--tick-met').code).toBe(0);
    expect(getTicket(store.db, all).body).toBe(
      '- [x] written\n- [x] measure it\n- [x] decide the name (moved to 0004)\n' +
        '- [x] ship (moved to 0004)\n',
    );
  });

  it('split --tick-met is refused with no met box, and with a met box named in --boxes', () => {
    const none = assessed('1:not-met=slow');
    const first = t('split', String(none), '--boxes', '1', '--tick-met');
    expect(first.code).toBe(1);
    expect(first.err).toContain('--tick-met has nothing to tick');
    const met = assessed('1:met=measured');
    const second = t('split', String(met), '--boxes', '1,2', '--tick-met');
    expect(second.code).toBe(1);
    expect(second.err).toContain('Box 1 of ticket 0002 is recorded as met');
    for (const id of [none, met]) {
      expect(getTicket(store.db, id)).toMatchObject({ status: 'open', body: BODY });
    }
    expect(listTickets(store).total).toBe(2);
  });

  it('drop and duplicate --of close the question as before', () => {
    const dropped = assessed();
    expect(t('drop', String(dropped)).code).toBe(0);
    expect(getTicket(store.db, dropped).status).toBe('dropped');
    const twin = assessed();
    expect(t('duplicate', String(twin), '--of', String(dropped)).code).toBe(0);
    expect(getTicket(store.db, twin)).toMatchObject({ status: 'duplicate', duplicateOf: dropped });
  });

  it('orch ticket blocked lists questions waiting on you apart from those waiting on an event', () => {
    const you = assessed();
    const event = question(BODY, 'Adopt the runner?');
    setTicketBrief(store, event, written({ needs: null, waitsFor: 'v2 ships', recordedBy: 'ops' }));
    const bare = question(BODY, 'No brief?');
    const text = t('blocked').out;
    expect(text).toContain(
      [
        'Questions waiting on you (2)',
        `${view(you).key} Ship the beta?: say yes or no`,
        `${view(bare).key} No brief?: orch ticket brief ${view(bare).key} --asks <text> --needs <text>`,
        '',
        'Questions waiting on an event (1)',
        `${view(event).key} Adopt the runner?: waits for v2 ships; evidence recorded by: ops`,
      ].join('\n'),
    );
    expect(text).toContain(
      'a question is a decision to make, not executable work; waits for v2 ships',
    );
    expect(t('list').out).not.toContain('Questions waiting on you');
  });
});
