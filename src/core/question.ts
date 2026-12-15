/**
 * Question-ticket rules (decision 2026-12-05-question-tickets-carry-a-brief): what a question's
 * brief holds, whether it waits on the person or on an event, and the options that resolve it.
 * Pure; storage/tickets.ts writes the brief as a `ticket.brief` event and ops/tickets.ts shows it.
 */
import { ValidationError } from './errors.ts';
import { hasExample, ticketKey } from './tickets.ts';
import { type BoxNote, briefBoxes, type BriefBox } from './workflow.ts';

/** The ways to resolve an open question, in the order every surface lists them: (a) to (e). */
export const QUESTION_OPTIONS = ['retype', 'close-met', 'split-met', 'drop', 'duplicate'] as const;
export type QuestionOptionKind = (typeof QUESTION_OPTIONS)[number];
/** What a question can be answered into: never `question`. */
export const ANSWER_TYPES = ['bug', 'feature', 'chore'] as const;
export type AnswerType = (typeof ANSWER_TYPES)[number];

/** A question's brief, as the payload of its latest `ticket.brief` event. */
export interface QuestionBrief {
  /** What the question asks. */
  asks: string;
  /** What the person must do or decide; null when it only waits for an event. */
  needs: string | null;
  /** The event it waits for, and who records its evidence (`orch ticket brief` again). */
  waitsFor: string | null;
  recordedBy: string | null;
  /** What is known of its boxes, by item text. */
  boxes: BoxNote[];
  recommend: QuestionOptionKind | null;
  /** The type the retype option makes it; null reads as `chore`. */
  type: AnswerType | null;
  /** The ticket the duplicate option points at, when one is known. */
  of: number | null;
  /**
   * Why orch asks the person at all (a held agent filing's hold reason), shown as "Why you're
   * asked"; absent on a brief a person or a session writes, and on older briefs.
   */
  why?: string | null;
}

/** `v` trimmed; null when it is absent or blank. */
export function said(v: string | null | undefined): string | null {
  const text = v?.trim();
  return text === undefined || text === '' ? null : text;
}

/** The fields of a brief a person or a session gives; boxes are resolved against the body apart. */
export type BriefFields = Omit<QuestionBrief, 'boxes'>;

/** Trim and check what `orch ticket brief` was given; a ValidationError says what is wrong. */
export function briefFields(raw: {
  asks?: string | undefined;
  needs?: string | undefined;
  waitsFor?: string | undefined;
  recordedBy?: string | undefined;
  recommend?: string | undefined;
  type?: string | undefined;
  of?: number | undefined;
}): BriefFields {
  const asks = said(raw.asks);
  const needs = said(raw.needs);
  const waitsFor = said(raw.waitsFor);
  const recordedBy = said(raw.recordedBy);
  if (asks === null) throw new ValidationError('A brief says what the question asks: --asks.');
  if (!hasExample(asks)) {
    throw new ValidationError(
      `A brief's --asks carries an example, so it makes sense on its own: add "for example, ..." with what was seen (got: ${asks}).`,
    );
  }
  if (needs !== null && waitsFor !== null) {
    throw new ValidationError(
      'A brief says what the person must do (--needs) or the event it waits for (--waits-for), not both.',
    );
  }
  if ((waitsFor === null) !== (recordedBy === null)) {
    throw new ValidationError(
      '--waits-for and --recorded-by go together: the event, and who records its evidence.',
    );
  }
  const among = <T extends string>(v: string | undefined, allowed: readonly T[], name: string) => {
    if (v !== undefined && !(allowed as readonly string[]).includes(v)) {
      throw new ValidationError(`${name} must be one of ${allowed.join(', ')} (got ${v})`);
    }
    return (v ?? null) as T | null;
  };
  return {
    asks,
    needs,
    waitsFor,
    recordedBy,
    recommend: among(raw.recommend, QUESTION_OPTIONS, 'recommend'),
    type: among(raw.type, ANSWER_TYPES, 'the type a brief answers into'),
    of: raw.of ?? null,
  };
}

/** `notes` for `items` by item text (each note once); an escalation's `cannot` waits on the person. */
export function carryNotes(notes: readonly BoxNote[], items: readonly string[]): BoxNote[] {
  const left = [...notes];
  return items.flatMap((item) => {
    const at = left.findIndex((n) => n.item === item);
    const note = at < 0 ? undefined : left.splice(at, 1)[0];
    return note === undefined
      ? []
      : [{ ...note, status: note.status === 'cannot' ? ('person' as const) : note.status }];
  });
}

/** One way to resolve a question: the shape of ops/tickets.ts `FinishOption`, never a step. */
export interface QuestionOption {
  /** The option's kind, and the `?finish=` value of the confirm it opens. */
  finish: QuestionOptionKind;
  label: string;
  command: string;
  item: null;
  recommended: boolean;
  /** The unticked boxes it ticks (recorded met): close-met and split-met; else none. */
  ticks: string[];
  /** The unticked boxes it leaves on the closed ticket, moved nowhere: close-met; else none. */
  leaves: string[];
  /** What taking it leads to, in one line. */
  outcome: string;
}

/**
 * The options of open question `id`, in the fixed order, exactly one recommended. Retype, drop,
 * and duplicate always; close-met when an unticked box is recorded met or none is unticked;
 * split-met when unticked boxes are both met and not. The brief's `recommend` wins when that
 * option is offered; else close-met when no unticked box is short of met, else retype. Closing
 * is never recommended for a question with no brief or one that waits on an event (`waits`):
 * nothing says it is answered, so retype is. A box with no note is not met. Each option's
 * `outcome` says what it leads to; `priority` is the ticket's, named in retype's outcome.
 */
export function questionOptions(
  id: number,
  boxes: readonly BriefBox[],
  brief: Pick<QuestionBrief, 'recommend' | 'type' | 'of'> | null,
  waits: 'person' | 'event' = 'person',
  priority: string | null = null,
): QuestionOption[] {
  const key = ticketKey(id);
  const open = boxes.filter((b) => !b.ticked);
  const met = open.filter((b) => b.status === 'met');
  const rest = open.filter((b) => b.status !== 'met');
  const type = brief?.type ?? 'chore';
  const of = brief?.of == null ? '<id>' : ticketKey(brief.of);
  const count = (n: number) => `${String(n)} box${n === 1 ? '' : 'es'}`;
  const all: [QuestionOptionKind, string, string, string][] = [
    [
      'retype',
      `Answer: make it a ${type}`,
      `orch ticket edit ${key} --type ${type} --note <answer>`,
      `Make it a ${type}: the controller can take it on its next run${priority === null ? '' : ` (${priority})`}.`,
    ],
  ];
  if (open.length === 0) {
    all.push([
      'close-met',
      'Close as done',
      `orch ticket done ${key}`,
      'Closed as done; nothing is built.',
    ]);
  } else if (met.length > 0) {
    // Said in the label, so this cannot be taken for the split: the other boxes go nowhere.
    const left = rest.length === 0 ? '' : `, leaving ${String(rest.length)} unticked`;
    all.push([
      'close-met',
      `Tick the met boxes and close${left}`,
      `orch ticket done ${key} --tick-met`,
      `The met boxes are ticked and it closes as done; nothing is built${rest.length === 0 ? '' : `; ${count(rest.length)} stay unticked`}.`,
    ]);
  }
  if (met.length > 0 && rest.length > 0) {
    all.push([
      'split-met',
      'Tick the met boxes and split the rest into a follow-up',
      `orch ticket split ${key} --boxes ${rest.map((b) => String(b.n)).join(',')} --tick-met`,
      `The met boxes are ticked, the other ${count(rest.length)} move to a new open ticket, and this one closes.`,
    ]);
  }
  all.push(
    ['drop', 'Drop', `orch ticket drop ${key}`, 'Closed as dropped; nothing is built.'],
    [
      'duplicate',
      'Mark a duplicate',
      `orch ticket duplicate ${key} --of ${of}`,
      `Closed as a duplicate of ${brief?.of == null ? 'the ticket you name' : of}; nothing is built here.`,
    ],
  );
  const closable = brief !== null && waits === 'person';
  const offered = (kind: QuestionOptionKind | null | undefined) =>
    all.some(([k]) => k === kind) && (closable || kind !== 'close-met');
  const asked = offered(brief?.recommend) ? brief?.recommend : undefined;
  const recommended = asked ?? (closable && rest.length === 0 ? 'close-met' : 'retype');
  return all.map(([finish, label, command, outcome]) => ({
    finish,
    label,
    command,
    outcome,
    item: null,
    recommended: finish === recommended,
    ticks: finish === 'close-met' || finish === 'split-met' ? met.map((b) => b.item) : [],
    leaves: finish === 'close-met' ? rest.map((b) => b.item) : [],
  }));
}

/** An open question as every surface reads it. */
export interface QuestionState {
  /** Every box of the ticket with the brief's note for it. */
  boxes: BriefBox[];
  /** `event` only when the brief names an event and no unticked box waits on the person. */
  waits: 'person' | 'event';
  /** The `question` block reason's detail: `waits on you: <needs>` or `waits for <event>`. */
  detail: string;
  options: QuestionOption[];
}

export function questionState(
  ticket: { id: number; body: string; priority?: string },
  brief: QuestionBrief | null,
): QuestionState {
  const boxes = briefBoxes(ticket.body, brief?.boxes ?? []);
  const event = brief?.waitsFor ?? null;
  const waits =
    event !== null && !boxes.some((b) => !b.ticked && b.status === 'person') ? 'event' : 'person';
  const needs =
    brief === null
      ? `no brief says what (orch ticket brief ${ticketKey(ticket.id)} --asks <text> --needs <text>)`
      : (brief.needs ?? brief.asks);
  return {
    boxes,
    waits,
    detail: waits === 'event' ? `waits for ${event ?? ''}` : `waits on you: ${needs}`,
    options: questionOptions(ticket.id, boxes, brief, waits, ticket.priority ?? null),
  };
}
