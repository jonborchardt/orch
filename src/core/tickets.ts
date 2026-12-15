/**
 * Ticket rules: the allowed field values, the status machine, the dependency-cycle check, the
 * proposed order, and why a ticket is not ready. Pure; storage/tickets.ts applies them inside a
 * transaction and ops/tickets.ts supplies the facts that need the filesystem.
 */
import { parseAcceptanceItems } from './acceptance.ts';
import { ValidationError, WorkflowError } from './errors.ts';
import { displayPath } from './paths.ts';

export const TICKET_STATUSES = ['open', 'in-progress', 'done', 'dropped', 'duplicate'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
/** `question` is a decision to make, never executable work. */
export const TICKET_TYPES = ['bug', 'feature', 'chore', 'question'] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
/** Who filed a ticket: a person, an agent working on a job, or orch itself (a split's follow-up). */
export const TICKET_ORIGINS = ['person', 'agent', 'orch'] as const;
export type TicketOrigin = (typeof TICKET_ORIGINS)[number];

/** Where a ticket came from, as stored on its row; read-only once written. */
export interface Origin {
  origin: TicketOrigin | null;
  originJob: string | null;
  originTicket: number | null;
  originCommit: string | null;
  originRole: string | null;
}

/** One line for `orch ticket show`: kind, then job, ticket, short commit, and role when recorded. */
export function originLine(o: Origin): string {
  return [
    o.origin ?? 'unknown',
    o.originJob && `job ${o.originJob}`,
    o.originTicket !== null && `ticket ${ticketKey(o.originTicket)}`,
    o.originCommit && `commit ${o.originCommit.slice(0, 7)}`,
    o.originRole && `role ${o.originRole}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** P0 drop everything, P1 fix now, P2 next, P3 someday, P4 parked, P5 below parked. */
export const PRIORITIES = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** How many tickets one job may file before the rest are held. */
export const AGENT_FILING_LIMIT = 5;
/** A filing whose chain of agent origins is this deep or deeper is held. */
export const AGENT_DEPTH_LIMIT = 3;
/** The highest priority an agent's filing is stored with. */
export const AGENT_PRIORITY_CEILING: Priority = 'P2';

/**
 * How deep an agent's filing is: 1 plus one for each ticket up the chain from the job's ticket
 * (`originTicket`) that an agent filed; a person's or orch's ticket, or no ticket, ends it.
 */
export function filingDepth(
  originTicket: number | null,
  lookup: (id: number) => Pick<Origin, 'origin' | 'originTicket'> | undefined,
): number {
  let depth = 1;
  const seen = new Set<number>();
  for (let id = originTicket; id !== null && !seen.has(id);) {
    seen.add(id);
    const t = lookup(id);
    if (t?.origin !== 'agent') break;
    depth += 1;
    id = t.originTicket;
  }
  return depth;
}

/**
 * Whether a question's text carries an example: the word `example` ("for example, ...", an
 * `Example:` line). Only its presence is checked, never its quality (decision
 * 2026-12-14-agent-questions-stand-alone).
 */
export const hasExample = (text: string): boolean => /\bexample/i.test(text);

/** The shape of an agent filing's `## What`, as every refusal shows it. */
export const WHAT_SHAPE = [
  '## What',
  'What you saw, with an example: for example, the screen, values, or command, and what happened',
  'against what you expected. Then the change you propose, and why it is needed.',
].join('\n');

/**
 * The `## What` of an agent's filing `body`, trimmed and joined on one line: what was seen with
 * an example, the change proposed, and why. A ValidationError names the missing part (no
 * section, an empty one, or no example) and shows `WHAT_SHAPE`.
 */
export function agentWhat(body: string | null | undefined): string {
  const text = body ?? '';
  const what = markdownSection(text, 'What');
  const missing = !text.split(/\r?\n/).some((l) => l.trimEnd() === '## What')
    ? 'the body has no ## What section'
    : what === null
      ? 'its ## What section is empty'
      : hasExample(what)
        ? null
        : 'its ## What has no example (write "for example, ...")';
  if (missing === null && what !== null) return what.split(/\s*\r?\n\s*/).join(' ');
  throw new ValidationError(
    `Not filed: an agent's ticket says in its body what was seen, with an example; ${missing ?? ''}. ` +
      `File again with a body (--body or --body-file) that has:\n${WHAT_SHAPE}`,
  );
}

/**
 * What an agent's filing is stored as (decision 2026-12-01-agent-filed-ticket-eligibility): the
 * priority capped at the originating ticket's and never above P2; held as a `question` when it
 * is a `feature`, the job's sixth or later filing (`filed` counts the earlier ones), or `depth`
 * reaches the limit. `reason` says what changed and why, null when nothing did; `hold` is the
 * hold's reason alone, null when it is not held.
 */
export function agentFiling(req: {
  type: TicketType;
  priority: Priority;
  originPriority: Priority | null;
  filed: number;
  depth: number;
}): { type: TicketType; priority: Priority; reason: string | null; hold: string | null } {
  const reasons: string[] = [];
  const holds: [boolean, string][] = [
    [
      req.filed >= AGENT_FILING_LIMIT,
      `the job already filed ${String(req.filed)} tickets (at most ${String(AGENT_FILING_LIMIT)} per job)`,
    ],
    [
      req.depth >= AGENT_DEPTH_LIMIT,
      `its chain of agent-filed tickets is ${String(req.depth)} deep (at most ${String(AGENT_DEPTH_LIMIT - 1)})`,
    ],
    [req.type === 'feature', 'an agent files a feature for a person to accept'],
  ];
  const hold = req.type === 'question' ? null : (holds.find(([on]) => on)?.[1] ?? null);
  if (hold !== null) {
    reasons.push(
      `held as a question: ${hold}. It waits for a person to change its type; file a ticket ` +
        'your job must wait on as bug or chore.',
    );
  }
  const ceiling =
    PRIORITIES[
      Math.max(
        PRIORITIES.indexOf(AGENT_PRIORITY_CEILING),
        req.originPriority === null ? 0 : PRIORITIES.indexOf(req.originPriority),
      )
    ] ?? AGENT_PRIORITY_CEILING;
  const capped = PRIORITIES.indexOf(req.priority) < PRIORITIES.indexOf(ceiling);
  if (capped) {
    reasons.push(
      `priority ${req.priority} capped at ${ceiling}: an agent's filing is never above its job's ticket or ${AGENT_PRIORITY_CEILING}.`,
    );
  }
  return {
    type: hold === null ? req.type : 'question',
    priority: capped ? ceiling : req.priority,
    reason: reasons.length ? reasons.join(' ') : null,
    hold,
  };
}
/** Days of elapsed wall-clock time, start to merge; one day is 24 hours (docs/tickets.md). */
export const EFFORTS: readonly number[] = [0.05, 0.075, 0.1, 0.15, 0.25, 0.5, 1, 2, 3, 5];
/** The effort of a ticket filed without one: about the P70 of measured start-to-merge time (1.8 h). */
export const DEFAULT_EFFORT = 0.075;
export const CLASSIFIED = ['auto', 'user'] as const;
export type Classified = (typeof CLASSIFIED)[number];
export const LINK_KINDS = ['depends_on', 'related'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
/** How sure a record is that a corrective ticket corrects a job's work; `rejected` is kept, never deleted. */
export const CAUSE_STATUSES = ['suspected', 'inferred', 'confirmed', 'rejected'] as const;
export type CauseStatus = (typeof CAUSE_STATUSES)[number];
export const CAUSE_CATEGORIES = [
  'stranded-state',
  'controller-outcome',
  'incomplete-fix',
  'test-reliability',
  'presentation',
  'security',
  'other',
] as const;
export type CauseCategory = (typeof CAUSE_CATEGORIES)[number];

/** Reject a cause status or category outside the fixed lists. */
export function validateCause(c: { status?: string | undefined; category?: string | undefined }) {
  if (c.status !== undefined && !(CAUSE_STATUSES as readonly string[]).includes(c.status)) {
    throw new ValidationError(
      `status must be one of ${CAUSE_STATUSES.join(', ')} (got ${c.status})`,
    );
  }
  if (c.category !== undefined && !(CAUSE_CATEGORIES as readonly string[]).includes(c.category)) {
    throw new ValidationError(
      `category must be one of ${CAUSE_CATEGORIES.join(', ')} (got ${c.category})`,
    );
  }
}

/**
 * When a job's PR merged: its first successful `pr.merged` evidence, else its completion; null
 * when its PR is not merged.
 */
export function mergedAt(
  job: { prState: string | null; completedAt: string | null },
  mergeEventAt: string | null,
): string | null {
  return job.prState === 'merged' ? (mergeEventAt ?? job.completedAt) : null;
}

/** A job can be a cause of a ticket only when it merged before the ticket was created. */
export function mergedBefore(at: string | null, ticketCreatedAt: string): boolean {
  return at !== null && at < ticketCreatedAt;
}

/** A ticket names a job by its id or its PR URL, in its title or body. Proposes causes only. */
export function namesJob(
  t: { title: string; body: string },
  job: { id: string; prUrl: string | null },
): boolean {
  const text = `${t.title}\n${t.body}`;
  return text.includes(job.id) || (job.prUrl !== null && text.includes(job.prUrl));
}

export interface Area {
  name: string;
  description: string;
}

/** The shared areas every installation starts with; `orch ticket area add` appends more. */
export const DEFAULT_AREAS: readonly Area[] = [
  { name: 'cli', description: 'src/cli, argument parsing, text and JSON output, exit codes' },
  {
    name: 'core',
    description:
      'src/core domain rules: workflow transitions, artifact rules, ownership, roles, verification, sensitive paths, errors',
  },
  { name: 'storage', description: 'src/storage, SQLite schema, Drizzle migrations, job mutations' },
  { name: 'git', description: 'src/git, the Git runner, repo queries, worktrees' },
  {
    name: 'integrations',
    description: 'src/integrations, the Claude Code installer and the gh CLI',
  },
  {
    name: 'ops',
    description: 'src/ops, job sequencing: gates, verify, base integration, factory plan, actions',
  },
  { name: 'server', description: 'src/server, the orch ui HTTP server, API read models, status' },
  { name: 'web', description: 'web/, the React + MUI dashboard client' },
  { name: 'skills', description: 'skills/factory and agents/, the prose Claude follows' },
  {
    name: 'tests',
    description: 'tests/ and e2e/, Vitest suites, Playwright, fixtures, the gh shim',
  },
  { name: 'docs', description: 'README, docs/, decisions, CLAUDE.md' },
  {
    name: 'tooling',
    description: 'package scripts, lint, format, CI, .claude settings, local skills',
  },
  { name: 'other', description: 'nothing above fits' },
];

export const AREA_NAME = /^[a-z][a-z0-9-]*$/;

/** `85` -> `0085`, the form shown to people. */
export function ticketKey(id: number): string {
  return String(id).padStart(4, '0');
}

/** `85`, `0085`, `#85` -> 85. */
export function parseTicketId(value: unknown, what = 'ticket id'): number {
  const text = typeof value === 'number' ? String(value) : value;
  const m = typeof text === 'string' ? /^#?(\d{1,9})$/.exec(text.trim()) : null;
  const id = m ? Number(m[1]) : 0;
  if (id < 1)
    throw new ValidationError(`Bad ${what}: ${JSON.stringify(value)} (a number such as 85)`);
  return id;
}

export interface TicketFields {
  title?: string | undefined;
  type?: string | undefined;
  area?: string | undefined;
  priority?: string | undefined;
  effort?: number | undefined;
  classified?: string | undefined;
  body?: string | undefined;
}

/** Reject a value outside the allowed sets, or a malformed `## Acceptance items` section. `areas` is every known area name. */
export function validateFields(f: TicketFields, areas: readonly string[]): void {
  const oneOf = (value: string | undefined, allowed: readonly string[], name: string) => {
    if (value !== undefined && !allowed.includes(value)) {
      throw new ValidationError(`${name} must be one of ${allowed.join(', ')} (got ${value})`);
    }
  };
  if (f.title !== undefined && (!f.title.trim() || /[\r\n]/.test(f.title))) {
    throw new ValidationError('title must be one non-empty line');
  }
  oneOf(f.type, TICKET_TYPES, 'type');
  oneOf(f.priority, PRIORITIES, 'priority');
  oneOf(f.classified, CLASSIFIED, 'classified');
  oneOf(f.area, areas, 'area');
  if (f.effort !== undefined && !EFFORTS.includes(f.effort)) {
    throw new ValidationError(`effort is days, one of ${EFFORTS.join(', ')}`);
  }
  // A declaration a job could not snapshot is refused where it is written (core/acceptance.ts).
  if (f.body !== undefined) parseAcceptanceItems(f.body);
}

export const LIFECYCLE_ACTIONS = ['start', 'done', 'drop', 'reopen', 'duplicate'] as const;
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number];

const ACTIVE: readonly TicketStatus[] = ['open', 'in-progress'];
const LIFECYCLE: Record<LifecycleAction, { from: readonly TicketStatus[]; to: TicketStatus }> = {
  start: { from: ['open'], to: 'in-progress' },
  done: { from: ACTIVE, to: 'done' },
  drop: { from: ACTIVE, to: 'dropped' },
  duplicate: { from: ACTIVE, to: 'duplicate' },
  reopen: { from: ['in-progress', 'done', 'dropped', 'duplicate'], to: 'open' },
};

/** The status `action` leads to, or a WorkflowError naming why it is not allowed from `status`. */
export function ticketTransition(status: TicketStatus, action: LifecycleAction): TicketStatus {
  const rule = LIFECYCLE[action];
  if (!rule.from.includes(status)) {
    throw new WorkflowError(
      `Cannot ${action} a ticket that is ${status} (allowed from: ${rule.from.join(', ')}).`,
    );
  }
  return rule.to;
}

/**
 * Text of every unchecked Markdown task item (`- [ ] ...`) in a ticket body, in order. A merge
 * never closes a ticket while one remains, wherever in the body it is: nothing here judges
 * whether the merged code covered it.
 */
export function uncheckedItems(body: string): string[] {
  return checklistItems(body)
    .filter((b) => !b.ticked)
    .map((b) => b.item);
}

/** Every Markdown task item of a ticket body in order, ticked or not, with its text. */
export function checklistItems(body: string): { item: string; ticked: boolean }[] {
  return [...body.matchAll(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]*(.*)$/gm)].map((m) => ({
    item: (m[2] ?? '').trim(),
    ticked: m[1] !== ' ',
  }));
}

const UNCHECKED_LINE = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[) (\][ \t]*.*)$/gm;

/**
 * The unchecked boxes `boxes` names, numbered 1..n in `uncheckedItems` order (each once, sorted);
 * every one when `boxes` is undefined. A ValidationError when the body has none or a number is
 * not one of them.
 */
export function pickBoxes(
  body: string,
  boxes?: readonly number[],
): { numbers: number[]; items: string[] } {
  const all = uncheckedItems(body);
  if (all.length === 0) throw new ValidationError('The ticket has no unticked box.');
  const numbers = boxes ? [...new Set(boxes)].sort((a, b) => a - b) : all.map((_, i) => i + 1);
  const bad = numbers.filter((n) => !Number.isInteger(n) || n < 1 || n > all.length);
  if (numbers.length === 0 || bad.length > 0) {
    throw new ValidationError(
      `boxes must name unticked boxes 1 to ${String(all.length)} (got ${numbers.length === 0 ? 'none' : bad.join(', ')})`,
    );
  }
  return { numbers, items: numbers.map((n) => all[n - 1] ?? '') };
}

/**
 * `body` with the unchecked boxes `numbers` (1-based; `all` for every one) ticked, `suffix`
 * (a text, or one per box number) appended to each.
 */
export function tickBoxes(
  body: string,
  numbers: readonly number[] | 'all',
  suffix: string | ((n: number) => string) = '',
): string {
  let n = 0;
  return body.replace(UNCHECKED_LINE, (line: string, head: string, rest: string) => {
    n += 1;
    const end = typeof suffix === 'string' ? suffix : suffix(n);
    return numbers === 'all' || numbers.includes(n) ? `${head}x${rest.trimEnd()}${end}` : line;
  });
}

/** Body of the follow-up ticket that takes `items` over from `original`. */
export function followUpBody(
  original: { id: number; title: string },
  prUrl: string | null,
  items: readonly string[],
): string {
  const merged = prUrl === null ? '' : `, merged as ${prUrl}`;
  return [
    `Follow-up of ticket ${ticketKey(original.id)} (${original.title})${merged}. These boxes were left unticked there:`,
    '',
    ...items.map((i) => `- [ ] ${i}`),
    '',
  ].join('\n');
}

/** The text under `## <heading>` (to the next `## ` heading), trimmed; null when absent or empty. */
export function markdownSection(markdown: string, heading: string): string | null {
  const lines = markdown.split(/\r?\n/);
  const at = lines.findIndex((l) => l.trimEnd() === `## ${heading}`);
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && l.startsWith('## '));
  return (
    lines
      .slice(at + 1, end < 0 ? undefined : end)
      .join('\n')
      .trim() || null
  );
}

/** The unchecked items (each once) approval must account for: none once the ticket is finished. */
export function openChecklist(ticket: { status: string; body: string }): string[] {
  return ticket.status === 'open' || ticket.status === 'in-progress'
    ? [...new Set(uncheckedItems(ticket.body))]
    : [];
}

/** The delimiter between an item and its reason in decision.md's Ticket checklist. */
export const CHECKLIST_DELIMITER = ' — ';

/**
 * The ticket's unchecked items (each once) that decision.md does not record as not delivered: a
 * `- [ ] <item> — <reason>` line under `## Ticket checklist` (up to the next `## ` heading), item
 * text matching exactly and a non-empty reason. A `- [x]` line there accounts for nothing: the
 * box itself must be ticked in the ticket.
 */
export function unaccountedItems(body: string, decision: string): string[] {
  const accounted = new Set(notDelivered(decision).map((l) => l.item));
  return [...new Set(uncheckedItems(body))].filter((item) => !accounted.has(item));
}

const NOT_DELIVERED_SECTIONS = {
  'Ticket checklist': /^## Ticket checklist[ \t]*\r?$([\s\S]*?)(?=^## |(?![\s\S]))/m,
  'Known gaps': /^## Known gaps[ \t]*\r?$([\s\S]*?)(?=^## |(?![\s\S]))/m,
};

/** `- [ ] <item> — <reason>` lines (non-empty reason) under `## <heading>` (decision.md's `## Ticket checklist`). */
function notDelivered(
  decision: string,
  heading: keyof typeof NOT_DELIVERED_SECTIONS = 'Ticket checklist',
): { item: string; reason: string }[] {
  const section = NOT_DELIVERED_SECTIONS[heading].exec(decision);
  const lines: { item: string; reason: string }[] = [];
  for (const line of uncheckedItems(section?.[1] ?? '')) {
    const at = line.indexOf(CHECKLIST_DELIMITER);
    const reason = at < 0 ? '' : line.slice(at + CHECKLIST_DELIMITER.length).trim();
    if (reason !== '') lines.push({ item: line.slice(0, at).trim(), reason });
  }
  return lines;
}

/**
 * Boxes decision.md hands to a follow-up ticket: a not-delivered line whose reason starts with
 * `deferred to <id>` (`0116`, `#116`, `116`), optionally followed by `: <why>`. Approval then
 * requires the box gone from the ticket body and a note naming the follow-up, so the original
 * closes on its merge (decision 2026-11-22-deferred-box-leaves-the-ticket).
 */
export function deferredItems(decision: string): { item: string; to: number }[] {
  return notDelivered(decision).flatMap(({ item, reason }) => {
    const m = /^deferred to (#?\d{1,9})(?=$|[:\s])/.exec(reason);
    const to = m ? Number(m[1]?.replace('#', '')) : 0;
    return to > 0 ? [{ item, to }] : [];
  });
}

/**
 * Boxes decision.md says do not apply: a not-delivered line whose reason is
 * `does not apply: <why>` with a non-empty why. Approval then requires the box gone from the
 * ticket body and a note `<item>: does not apply`, so the ticket closes on its merge
 * (decision 2026-11-23-inapplicable-box-leaves-the-ticket).
 */
export function inapplicableItems(decision: string): { item: string; why: string }[] {
  return notDelivered(decision).flatMap(({ item, reason }) => {
    const why = /^does not apply:(.*)$/.exec(reason)?.[1]?.trim() ?? '';
    return why === '' ? [] : [{ item, why }];
  });
}

/**
 * Boxes that are a person's step after the merge, never undone work: a not-delivered line whose
 * reason is `post-merge step: <what to do>` with a non-empty step, under decision.md's
 * `## Ticket checklist` (the approver) or build.md's `## Known gaps` (the full workflow's
 * builder). Such a line accounts for its box at approval like any not-delivered reason (decision
 * 2026-12-05-escalation-brief-and-ticket-dispositions).
 */
export function postMergeItems(
  markdown: string,
  heading: 'Ticket checklist' | 'Known gaps' = 'Ticket checklist',
): { item: string; step: string }[] {
  return notDelivered(markdown, heading).flatMap(({ item, reason }) => {
    const step = /^post-merge step:(.*)$/.exec(reason)?.[1]?.trim() ?? '';
    return step === '' ? [] : [{ item, step }];
  });
}

/**
 * The path `from -> ... -> to` through existing dependencies, when there is one: adding
 * "`to` depends on `from`" would then close a cycle. `deps` maps a ticket to what it depends on.
 */
export function dependencyPath(
  deps: ReadonlyMap<number, readonly number[]>,
  from: number,
  to: number,
): number[] | undefined {
  const seen = new Set<number>();
  const walk = (id: number, path: number[]): number[] | undefined => {
    if (id === to) return [...path, id];
    if (seen.has(id)) return undefined;
    seen.add(id);
    for (const next of deps.get(id) ?? []) {
      const found = walk(next, [...path, id]);
      if (found) return found;
    }
    return undefined;
  };
  return walk(from, []);
}

/**
 * The ticket code of a job parked on another ticket (`orch job wait`, or a dependency a person
 * added): not run-ending, and no person is needed (decision
 * 2026-11-28-named-blocker-waits-on-a-ticket).
 */
export const WAITING_ON_TICKET = 'waiting-on-ticket';

/** What the waiting rule reads about a job. */
export interface WaitRow {
  ticketId: number | null;
  status: string;
  stage: string;
}

/**
 * The tickets a job waits on: its ticket's dependencies that are not `done`, while the job is
 * linked to a ticket, unfinished, and not in needs-human; empty when it does not wait. The one
 * waiting rule: no status, stage, or column says it.
 */
export function waitsOn(
  job: WaitRow,
  dependencies: readonly { id: number; status: TicketStatus }[],
): number[] {
  const finished = job.status === 'completed' || job.status === 'cancelled';
  if (job.ticketId === null || finished || job.stage === 'needs-human' || job.stage === 'completed')
    return [];
  return dependencies.filter((d) => d.status !== 'done').map((d) => d.id);
}

/**
 * Refuse `orch job wait` unless the job may wait on `targets`: linked to a ticket, unfinished, not
 * in needs-human, and every target another ticket that is open or in progress. The cycle check
 * needs every link and is storage's (`assertNoCycle`).
 */
export function assertMayWait(
  job: WaitRow & { id: string },
  targets: readonly { id: number; status: TicketStatus }[],
): void {
  if (job.ticketId === null) {
    throw new WorkflowError(
      `Job ${job.id} is not linked to a ticket, so it cannot wait on one; escalate instead.`,
    );
  }
  if (job.status === 'completed' || job.status === 'cancelled' || job.stage === 'completed') {
    throw new WorkflowError(`Job ${job.id} is ${job.status}; a finished job waits on nothing.`);
  }
  if (job.stage === 'needs-human') {
    throw new WorkflowError(
      `Job ${job.id} waits in needs-human; a person decides it (resume it first).`,
    );
  }
  for (const t of targets) {
    if (t.id === job.ticketId) {
      throw new ValidationError(`Ticket ${ticketKey(t.id)} is the job's own ticket.`);
    }
    if (t.status !== 'open' && t.status !== 'in-progress') {
      throw new ValidationError(
        `Ticket ${ticketKey(t.id)} is ${t.status}; only an open or in-progress ticket can be waited on.`,
      );
    }
  }
}

/**
 * The tickets of a wait that is over but not yet in the job's branch: the newest `job.waiting`
 * named only tickets that are now `done`, and no base integration started after it. Null
 * otherwise. Times are ISO strings, so they compare as text.
 */
export function waitToIntegrate(
  waited: { createdAt: string; on: readonly number[] } | undefined,
  status: (id: number) => TicketStatus,
  integrationsStartedAt: readonly string[],
): number[] | null {
  if (waited === undefined || waited.on.length === 0) return null;
  if (!waited.on.every((id) => status(id) === 'done')) return null;
  if (integrationsStartedAt.some((at) => at >= waited.createdAt)) return null;
  return [...waited.on];
}

/** What ordering and readiness need to know about a ticket. */
export interface Schedulable {
  id: number;
  status: TicketStatus;
  type: TicketType;
  area: string;
  priority: Priority;
  effort: number;
  dependsOn: readonly number[];
  /** A person's explicit place in the queue, lowest first; null (or absent) is unranked. */
  rank?: number | null;
}

/** Ascending, with null after every number. */
const byRank = (a: number | null, b: number | null) =>
  a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b;

/** Tickets of `open` that (transitively, through those tickets) depend on `id`. */
function openDependents(open: readonly Schedulable[], id: number): Set<number> {
  const out = new Set<number>();
  const walk = (target: number) => {
    for (const t of open) {
      if (!out.has(t.id) && t.dependsOn.includes(target)) {
        out.add(t.id);
        walk(t.id);
      }
    }
  };
  walk(id);
  return out;
}

/** Open tickets `id` (transitively, through open tickets) depends on. */
function openDependencies(open: readonly Schedulable[], id: number): Set<number> {
  const byId = new Map(open.map((t) => [t.id, t]));
  const out = new Set<number>();
  const walk = (from: number) => {
    for (const d of byId.get(from)?.dependsOn ?? []) {
      if (byId.has(d) && !out.has(d)) {
        out.add(d);
        walk(d);
      }
    }
  };
  walk(id);
  return out;
}

/**
 * Proposed order of the open tickets: dependencies before dependents; then ranked tickets by
 * rank, a dependency taking the lowest rank of its open or in-progress dependents (its effective
 * rank); then priority, a dependency likewise taking the best priority of those dependents; then
 * effort, area, id. An in-progress dependency is already under way, so its dependents are not
 * held back here (readiness is stricter). Kahn's algorithm, always taking the best-placed free
 * ticket.
 */
export function orderTickets<T extends Schedulable>(all: readonly T[]): T[] {
  const open = all.filter((t) => t.status === 'open');
  const openIds = new Set(open.map((t) => t.id));
  const own = (t: Schedulable | undefined) => t?.rank ?? null;
  const active = all.filter((t) => t.status === 'open' || t.status === 'in-progress');
  const byId = new Map(active.map((t) => [t.id, t]));
  const pri = (p: Priority) => PRIORITIES.indexOf(p);
  // ponytail: O(n^2) walk of each ticket's dependents; fine for a personal queue.
  const effective = new Map(
    open.map((t) => {
      const below = [...openDependents(active, t.id)].flatMap((d) => byId.get(d) ?? []);
      const ranks = [t, ...below].map(own).filter((r): r is number => r !== null);
      return [
        t.id,
        {
          rank: ranks.length ? Math.min(...ranks) : null,
          priority: Math.min(...[t, ...below].map((d) => pri(d.priority))),
        },
      ];
    }),
  );
  const cmp = (a: T, b: T) =>
    byRank(effective.get(a.id)?.rank ?? null, effective.get(b.id)?.rank ?? null) ||
    byRank(own(a), own(b)) ||
    (effective.get(a.id)?.priority ?? pri(a.priority)) -
      (effective.get(b.id)?.priority ?? pri(b.priority)) ||
    a.effort - b.effort ||
    (a.area < b.area ? -1 : a.area > b.area ? 1 : 0) ||
    a.id - b.id;
  const out: T[] = [];
  const placed = new Set<number>();
  // ponytail: O(n^2) pick, fine for a personal queue; keep a heap of free tickets if it grows.
  for (;;) {
    const free = open
      .filter(
        (t) => !placed.has(t.id) && t.dependsOn.every((d) => !openIds.has(d) || placed.has(d)),
      )
      .sort(cmp);
    const next = free[0];
    if (!next) return out;
    out.push(next);
    placed.add(next.id);
  }
}

/** Where `orch ticket move` puts a ticket in the global order. */
export type MoveTo = 'up' | 'down' | 'top' | { before: number } | { position: number };
export interface RankWrite {
  id: number;
  rank: number;
}

/**
 * The rank writes that put open ticket `id` where `to` says in `orderTickets(all)` and change no
 * other ticket's relative order, or a ValidationError naming why not: the ticket or `before` is
 * not open, `up` on the first, `down` on the last, a `position` (1-based final place) outside
 * the open order or equal to the current one, or the move would pass one of its open
 * dependencies (or let a dependent pass it). `top` lands right after its own open dependencies.
 * Every ticket from the top down to the moved one ends up ranked; tickets further down are ranked
 * only when that is what keeps their order.
 */
export function planMove(all: readonly Schedulable[], id: number, to: MoveTo): RankWrite[] {
  const order = orderTickets(all);
  const key = ticketKey(id);
  const at = order.findIndex((t) => t.id === id);
  const moved = order[at];
  if (!moved) throw new ValidationError(`Ticket ${key} is not open; only an open ticket moves.`);
  const open = all.filter((t) => t.status === 'open');
  const deps = openDependencies(open, id);
  const dependents = openDependents(open, id);
  const rest = order.filter((t) => t.id !== id);
  let target: Schedulable[];
  if (to === 'top') {
    target = [...rest.filter((t) => deps.has(t.id)), moved, ...rest.filter((t) => !deps.has(t.id))];
  } else {
    let pos: number;
    let passed: Schedulable[];
    if (to === 'up') {
      if (at === 0) throw new ValidationError(`Ticket ${key} is already first.`);
      pos = at - 1;
      passed = order.slice(at - 1, at);
    } else if (to === 'down') {
      if (at === order.length - 1) throw new ValidationError(`Ticket ${key} is already last.`);
      pos = at + 1;
      passed = order.slice(at + 1, at + 2);
    } else if ('position' in to) {
      const n = to.position;
      if (!Number.isInteger(n) || n < 1 || n > order.length) {
        throw new ValidationError(
          `Position must be a whole number from 1 to ${String(order.length)} (got ${String(n)}).`,
        );
      }
      if (n - 1 === at)
        throw new ValidationError(`Ticket ${key} is already at position ${String(n)}.`);
      pos = n - 1;
      passed = pos < at ? order.slice(pos, at) : order.slice(at + 1, pos + 1);
    } else {
      if (to.before === id) throw new ValidationError(`Ticket ${key} cannot move before itself.`);
      const j = order.findIndex((t) => t.id === to.before);
      if (j < 0) {
        throw new ValidationError(
          `Ticket ${ticketKey(to.before)} is not open; move before an open ticket.`,
        );
      }
      pos = j < at ? j : j - 1;
      passed = j < at ? order.slice(j, at) : order.slice(at + 1, j);
    }
    for (const p of passed) {
      if (deps.has(p.id)) {
        throw new ValidationError(
          `Ticket ${key} cannot move before ${ticketKey(p.id)}: it depends on ${ticketKey(p.id)}.`,
        );
      }
      if (dependents.has(p.id)) {
        throw new ValidationError(
          `Ticket ${key} cannot move after ${ticketKey(p.id)}: ${ticketKey(p.id)} depends on it.`,
        );
      }
    }
    target = [...rest.slice(0, pos), moved, ...rest.slice(pos)];
  }
  const want = target.map((t) => t.id).join(',');
  // Rank the shortest prefix that reproduces the target: ranks strictly rising down the prefix
  // and below every rank after it make the prefix come first, in that order.
  for (let end = target.indexOf(moved) + 1; end <= target.length; end++) {
    const writes = rankPrefix(target.slice(0, end), target.slice(end), id);
    const ranks = new Map(writes.map((w) => [w.id, w.rank]));
    const after = orderTickets(all.map((t) => ({ ...t, rank: ranks.get(t.id) ?? t.rank ?? null })));
    if (after.map((t) => t.id).join(',') === want) return writes;
  }
  // ponytail: a fractional rank halves its gap on every insert at the same spot; after about 50
  // doubles cannot split it. Renumbering the ranked tickets is the upgrade path.
  throw new ValidationError(`Ranks around ${key} ran out of precision; renumber them by hand.`);
}

/** Ranks for `prefix` that rise strictly and stay below every rank in `after`; existing ranks kept where they fit, `moved` always rewritten. */
function rankPrefix(
  prefix: readonly Schedulable[],
  after: readonly Schedulable[],
  moved: number,
): RankWrite[] {
  const below = Math.min(...after.flatMap((t) => t.rank ?? []));
  const ranks: (number | null)[] = [];
  let prev = -Infinity;
  for (const t of prefix) {
    const r = t.rank ?? null;
    const keep = t.id !== moved && r !== null && r > prev && r < below;
    ranks.push(keep ? r : null);
    if (keep) prev = r;
  }
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== null) continue;
    let k = i;
    while (k < ranks.length && ranks[k] === null) k++;
    const lo = i > 0 ? (ranks[i - 1] ?? null) : null;
    const hi = k < ranks.length ? (ranks[k] ?? null) : Number.isFinite(below) ? below : null;
    const m = k - i;
    for (let j = 0; j < m; j++) {
      ranks[i + j] =
        lo === null
          ? hi === null
            ? j + 1
            : hi - (m - j)
          : hi === null
            ? lo + j + 1
            : lo + ((hi - lo) * (j + 1)) / (m + 1);
    }
    i = k;
  }
  return prefix.flatMap((t, i) => {
    const r = ranks[i] ?? null;
    return r === null || r === (t.rank ?? null) ? [] : [{ id: t.id, rank: r }];
  });
}

export const BLOCK_KINDS = ['dependency', 'question', 'active-job', 'repository'] as const;
export interface BlockReason {
  kind: (typeof BLOCK_KINDS)[number];
  /** The dependency's ticket id, for `dependency`. */
  ticket?: number;
  /** The unfinished job, for `active-job`. */
  job?: string;
  /**
   * The checkout, for a `repository` reason that clears without a person: its Git lookup timed out
   * or this read did not get to it. Never set for a missing checkout.
   */
  checkout?: string;
  detail: string;
}

export interface BlockFacts {
  /** Status of each ticket this one depends on. */
  dependencies: readonly { id: number; status: TicketStatus; duplicateOf: number | null }[];
  /** Unfinished job already working on the ticket. */
  activeJob: string | null;
  /** Why the ticket's repository cannot be used here, or null when it can. */
  repoProblem: string | null;
  /** The checkout path when `repoProblem` is a timeout or an unchecked lookup. */
  repoCheckout?: string | undefined;
  /** For a question: who or what it waits on (`questionState` in core/question.ts). */
  question?: string | undefined;
  /**
   * The ticket's repository identity, when the ticket is `open` and that repository is paused
   * (decision 2026-12-09-pause-stops-only-new-work). Never set for an in-progress ticket.
   */
  pausedRepo?: string | undefined;
}

/** The command that lifts a pause, its identity one shell argument (quoted when it has a space). */
export const resumeCommand = (repo: string): string =>
  `orch repo resume ${/\s/.test(repo) ? `"${repo}"` : repo}`;

/**
 * The `pausedRepo` block fact of `ticket`, given the paused identities. Only new work is held: an
 * in-progress ticket's later job (a re-land) is still claimed.
 */
export const pausedRepoOf = (
  paused: ReadonlySet<string>,
  ticket: Pick<Schedulable, 'status'> & { repo: string },
): string | undefined =>
  ticket.status === 'open' && paused.has(ticket.repo) ? ticket.repo : undefined;

/**
 * Why a ticket cannot be executed now; empty when nothing stands in the way. Only a `done`
 * dependency is satisfied: a dropped or duplicate one keeps blocking until the link is changed.
 */
export function blockReasons(ticket: Pick<Schedulable, 'type'>, facts: BlockFacts): BlockReason[] {
  const out: BlockReason[] = [];
  for (const d of facts.dependencies) {
    if (d.status === 'done') continue;
    const hint =
      d.status === 'dropped'
        ? ' (dropped: remove the dependency or reopen it)'
        : d.status === 'duplicate' && d.duplicateOf !== null
          ? ` (a duplicate of ${ticketKey(d.duplicateOf)}: depend on that instead)`
          : '';
    out.push({
      kind: 'dependency',
      ticket: d.id,
      detail: `depends on ${ticketKey(d.id)}, which is ${d.status}${hint}`,
    });
  }
  if (ticket.type === 'question') {
    out.push({
      kind: 'question',
      detail:
        'a question is a decision to make, not executable work' +
        (facts.question ? `; ${facts.question}` : ''),
    });
  }
  if (facts.activeJob !== null) {
    out.push({
      kind: 'active-job',
      job: facts.activeJob,
      detail: `job ${facts.activeJob} is already working on it`,
    });
  }
  if (facts.pausedRepo !== undefined) {
    out.push({
      kind: 'repository',
      detail: `repository paused: no new work starts on it until ${resumeCommand(facts.pausedRepo)}`,
    });
  }
  if (facts.repoProblem !== null) {
    out.push({
      kind: 'repository',
      ...(facts.repoCheckout === undefined ? {} : { checkout: facts.repoCheckout }),
      detail: facts.repoProblem,
    });
  }
  return out;
}

/**
 * What an open ticket waits for when only a checkout that did not answer Git stands in the way,
 * or null: any other blocker, or a missing checkout, needs a person or will not change by itself
 * (decision 2026-12-09-scoped-ticket-reads-check-their-own-checkouts).
 */
export function checkoutWait(blockedBy: readonly BlockReason[]): string | null {
  const [first] = blockedBy;
  if (first?.checkout === undefined) return null;
  return blockedBy.every((b) => b.kind === 'repository' && b.checkout !== undefined)
    ? `checkout ${displayPath(first.checkout)} to answer Git`
    : null;
}

/** How many causes one fix's blame may record. */
const MAX_INFERRED_CAUSES = 3;

/** Blame candidates from lines per job: most lines first, ties by job id, at most three. */
export function rankCauses(lines: ReadonlyMap<string, number>): { job: string; lines: number }[] {
  return [...lines]
    .map(([job, n]) => ({ job, lines: n }))
    .sort((a, b) => b.lines - a.lines || (a.job < b.job ? -1 : a.job > b.job ? 1 : 0))
    .slice(0, MAX_INFERRED_CAUSES);
}
