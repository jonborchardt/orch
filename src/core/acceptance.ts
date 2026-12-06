/**
 * Acceptance items: evidence a person must accept before a job's PR merges (decision
 * 2026-12-05-acceptance-items-gate-the-merge). A ticket declares them in its body under
 * `## Acceptance items`; `createJob` snapshots them onto the job as an `acceptance.declared`
 * event, a session may add more (`acceptance.proposed`), and a person's answers are
 * `acceptance.decided` events. The files are ordinary artifact rows under `acceptance/<id>/`.
 * Everything here is pure: the parser, the per-kind file rules, the digest, and the one function
 * that derives each item's state for a head (`acceptanceOf`).
 */
import { createHash } from 'node:crypto';

import { ValidationError } from './errors.ts';

export const ACCEPTANCE_KINDS = [
  'screenshot',
  'video',
  'document',
  'question',
  'artifact',
] as const;
export type AcceptanceKind = (typeof ACCEPTANCE_KINDS)[number];

export type AcceptanceState = 'missing' | 'pending' | 'accepted' | 'rejected' | 'stale';

export const ACCEPTANCE_HEADING = 'Acceptance items';
const INSTRUCTION_MAX = 300;
/** Most items a job's sessions may propose. */
export const MAX_PROPOSALS = 10;
/** Largest registered acceptance file. */
export const MAX_ACCEPTANCE_BYTES = 50 * 1024 * 1024;

export const ACCEPTANCE_EVENTS = [
  'acceptance.declared',
  'acceptance.proposed',
  'acceptance.decided',
] as const;

export interface ItemSpec {
  kind: AcceptanceKind;
  /** `document`: a repository-relative path; `artifact`: a file name; null for the other kinds. */
  target: string | null;
  instruction: string;
}

export interface AcceptanceItem extends ItemSpec {
  /** `a1`, `a2`, ... in order of declaration, then of proposal. */
  id: string;
  /** `ticket`: declared by the ticket; `agent`: proposed by a session of the job. */
  source: 'ticket' | 'agent';
}

const IMAGE = /\.(png|jpe?g|webp)$/i;
const VIDEO = /\.(mp4|webm)$/i;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// The same characters notices strip (`stripControl` in flake.ts): an instruction is shown as one line.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const TRANSCRIPT_FILE = 'transcript.md';
export const ANSWER_FILE = 'answer.md';
export const ANSWER_HEADINGS = ['Proposed answer', 'Evidence'] as const;
export const isImage = (name: string): boolean => IMAGE.test(name);

/** Why `spec` is not a well-formed item, or null. The ticket parser and `propose` share it. */
export function itemProblem(spec: {
  kind: string;
  target: string | null;
  instruction: string;
}): string | null {
  if (!(ACCEPTANCE_KINDS as readonly string[]).includes(spec.kind)) {
    return `unknown kind "${spec.kind}" (one of ${ACCEPTANCE_KINDS.join(', ')})`;
  }
  const { target } = spec;
  if (spec.kind === 'document' || spec.kind === 'artifact') {
    if (target === null || target === '') {
      return spec.kind === 'document'
        ? 'a document item names the repository file: "- document <path>: <instruction>"'
        : 'an artifact item names its file: "- artifact <name.ext>: <instruction>"';
    }
    if (/\s/.test(target) || CONTROL.test(target)) return `target "${target}" contains whitespace`;
    if (spec.kind === 'document') {
      const parts = target.split('/');
      if (
        target.includes('\\') ||
        /^[A-Za-z]:/.test(target) ||
        parts.some((p) => p === '' || p === '.' || p === '..') ||
        !FILE_NAME.test(parts.at(-1) ?? '')
      ) {
        return `target "${target}" is not a repository-relative file path`;
      }
    } else if (!FILE_NAME.test(target) || !/\.[A-Za-z0-9]+$/.test(target)) {
      return `target "${target}" is not a file name with an extension`;
    }
  } else if (target !== null) {
    return `a ${spec.kind} item takes no target (got "${target}")`;
  }
  const text = spec.instruction;
  if (text.trim() === '') return 'the instruction is empty';
  if (/[\r\n]/.test(text)) return 'the instruction must be one line';
  if (CONTROL.test(text)) return 'the instruction contains control characters';
  if (text.length > INSTRUCTION_MAX) {
    return `the instruction is longer than ${String(INSTRUCTION_MAX)} characters`;
  }
  return null;
}

const HEADING = /^##\s+acceptance items\s*$/i;
const ITEM_LINE = /^- ([A-Za-z]+)(?: (\S+))?:(?: (.*))?$/;
const TASK_BOX = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/;

/**
 * The items a ticket body declares under `## Acceptance items`, in order: one line per item,
 * `- <kind>[ <target>]: <instruction>`. No such section means no items. Anything else in the
 * section (a task box, a continuation line, prose) is a ValidationError naming the line, so a
 * declaration is never half read. A heading inside a code fence is not the section.
 */
export function parseAcceptanceItems(body: string): ItemSpec[] {
  const lines = body.split(/\r?\n/);
  const bad = (n: number, why: string): never => {
    throw new ValidationError(
      `"## ${ACCEPTANCE_HEADING}", line ${String(n + 1)} ("${(lines[n] ?? '').trim()}"): ${why}. ` +
        `Each line is "- <kind>[ <target>]: <instruction>", kind one of ${ACCEPTANCE_KINDS.join(', ')}.`,
    );
  };
  const items: ItemSpec[] = [];
  let fenced = false;
  /** Line of the section's heading; `open` while its lines are being read. */
  let heading = -1;
  let open = false;
  for (const [n, raw] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced;
    if (fenced) continue;
    if (HEADING.test(raw)) {
      if (heading >= 0) bad(n, 'the section appears twice');
      heading = n;
      open = true;
      continue;
    }
    if (!open || raw.trim() === '') continue;
    // The section ends at the next heading of its level or above.
    if (/^#{1,2}\s/.test(raw)) {
      open = false;
      continue;
    }
    if (TASK_BOX.test(raw)) bad(n, 'an acceptance item is not a task box (no "[ ]")');
    const m = ITEM_LINE.exec(raw.trimEnd());
    if (!m) bad(n, /^\s+\S/.test(raw) ? 'an instruction is one line' : 'not an item line');
    const spec = {
      kind: (m?.[1] ?? '').toLowerCase(),
      target: m?.[2] ?? null,
      instruction: (m?.[3] ?? '').trim(),
    };
    const problem = itemProblem(spec);
    if (problem !== null) bad(n, problem);
    items.push(spec as ItemSpec);
  }
  if (heading >= 0 && items.length === 0) bad(heading, 'the section has no item');
  return items;
}

/** `acceptance/<id>/<name>`: the only shape of an acceptance artifact path. */
const ACCEPTANCE_FILE = /^acceptance\/(a[1-9]\d*)\/([^/]+)$/;

export const isAcceptancePath = (relPath: string): boolean => relPath.startsWith('acceptance/');

/** The item id and file name of an acceptance path; null for any other shape. */
export function acceptanceFile(relPath: string): { id: string; name: string } | null {
  const m = ACCEPTANCE_FILE.exec(relPath);
  return m ? { id: m[1] ?? '', name: m[2] ?? '' } : null;
}

const baseName = (target: string | null): string => target?.split('/').at(-1) ?? '';

/** Where a session writes an item's files, as `orch factory plan` lists them. */
export function expectedPaths(item: Pick<AcceptanceItem, 'id' | 'kind' | 'target'>): string[] {
  const dir = `acceptance/${item.id}/`;
  switch (item.kind) {
    case 'screenshot':
      return [
        `${dir}<name>.png|.jpg|.jpeg|.webp (one or more; light.* and dark.* are shown as a pair)`,
      ];
    case 'video':
      return [
        `${dir}<name>.mp4|.webm (one)`,
        `${dir}${TRANSCRIPT_FILE} (what the recording shows, in words)`,
      ];
    case 'document':
      return [`${dir}${baseName(item.target)} (a byte copy of ${item.target ?? '?'} at HEAD)`];
    case 'question':
      return [`${dir}${ANSWER_FILE} (## ${ANSWER_HEADINGS.join(', ## ')})`];
    case 'artifact':
      return [`${dir}${item.target ?? '?'}`];
  }
}

/**
 * Why file `name` may not be registered for `item`, or null. `others` are the names already
 * registered for the item (without `name`): a video item holds one recording, and nothing
 * unregisters a row, so a second one under another name is refused instead of stranding the item.
 */
export function fileProblem(
  item: Pick<AcceptanceItem, 'id' | 'kind' | 'target'>,
  name: string,
  others: readonly string[] = [],
): string | null {
  if (!FILE_NAME.test(name)) return `"${name}" is not a plain file name`;
  const expects = `expected ${expectedPaths(item).join(' and ')}`;
  switch (item.kind) {
    case 'screenshot':
      return IMAGE.test(name) ? null : `a screenshot is a .png, .jpg, .jpeg, or .webp; ${expects}`;
    case 'video': {
      if (name === TRANSCRIPT_FILE) return null;
      if (!VIDEO.test(name)) {
        return `a video is a .mp4 or .webm with ${TRANSCRIPT_FILE}; ${expects}`;
      }
      const other = others.find((o) => VIDEO.test(o));
      return other === undefined
        ? null
        : `item ${item.id} already has the recording ${other}; replace that file (--replace)`;
    }
    case 'document':
      return name === baseName(item.target) ? null : `a document copy keeps its name; ${expects}`;
    case 'question':
      return name === ANSWER_FILE ? null : `a question is answered in ${ANSWER_FILE}; ${expects}`;
    case 'artifact':
      return name === item.target ? null : `the artifact is named by the item; ${expects}`;
  }
}

/** Whether `names` are every file the item's kind needs. */
function complete(
  item: Pick<AcceptanceItem, 'kind' | 'target'>,
  names: readonly string[],
): boolean {
  switch (item.kind) {
    case 'screenshot':
      return names.some((n) => IMAGE.test(n));
    case 'video':
      return names.filter((n) => VIDEO.test(n)).length === 1 && names.includes(TRANSCRIPT_FILE);
    case 'document':
      return names.includes(baseName(item.target));
    case 'question':
      return names.includes(ANSWER_FILE);
    case 'artifact':
      return item.target !== null && names.includes(item.target);
  }
}

/** Why `answer.md` is not a question's answer, or null. */
export function answerProblem(content: string): string | null {
  const missing = ANSWER_HEADINGS.filter(
    (h) => !new RegExp(`^#{1,6}\\s*${h}\\b`, 'im').test(content),
  );
  return missing.length === 0
    ? null
    : `${ANSWER_FILE} is missing required section(s): ${missing.map((h) => `"${h}"`).join(', ')}`;
}

/** A registered artifact row, as far as acceptance reads it. */
export interface AcceptanceFile {
  path: string;
  /** Null only on rows from before hashes were recorded. */
  sha256: string | null;
  bytes: number;
  head: string | null;
}

/** What a person accepts: sha256 over the item's sorted `path sha256` pairs. */
export function digestOf(files: readonly Pick<AcceptanceFile, 'path' | 'sha256'>[]): string {
  const h = createHash('sha256');
  for (const line of files.map((f) => `${f.path} ${f.sha256 ?? ''}\n`).sort()) h.update(line);
  return h.digest('hex');
}

export interface AcceptanceDecision {
  eventId: number;
  item: string;
  decision: 'accept' | 'reject';
  digest: string;
  head: string | null;
  note: string | null;
  /** A person's own answer to a `question` item, on a reject. */
  answer: string | null;
  /** Who decided, as recorded. */
  actor: string | null;
  source: string | null;
  at: string;
}

export interface AcceptanceEntry extends AcceptanceItem {
  state: AcceptanceState;
  /** Digest of the registered files; null when none is registered. */
  digest: string | null;
  files: AcceptanceFile[];
  /** The newest decision on the item, whatever digest it was for. */
  decision: AcceptanceDecision | null;
  expected: string[];
}

interface EventLike {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  actor: string | null;
  createdAt: string;
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The job's items from its events, in id order of the events that added them. */
export function itemsOf(events: readonly EventLike[]): AcceptanceItem[] {
  const out: AcceptanceItem[] = [];
  for (const e of [...events].sort((a, b) => a.id - b.id)) {
    const raw =
      e.type === 'acceptance.declared'
        ? e.payload['items']
        : e.type === 'acceptance.proposed'
          ? [e.payload['item']]
          : [];
    for (const i of Array.isArray(raw) ? (raw as Partial<AcceptanceItem>[]) : []) {
      if (typeof i.id !== 'string' || typeof i.kind !== 'string') continue;
      out.push({
        id: i.id,
        kind: i.kind,
        target: i.target ?? null,
        instruction: i.instruction ?? '',
        source: e.type === 'acceptance.declared' ? 'ticket' : 'agent',
      });
    }
  }
  return out;
}

/** Every recorded decision, oldest first. */
export function decisionsOf(events: readonly EventLike[]): AcceptanceDecision[] {
  return events
    .filter((e) => e.type === 'acceptance.decided')
    .sort((a, b) => a.id - b.id)
    .map((e) => ({
      eventId: e.id,
      item: text(e.payload['item']) ?? '',
      decision: e.payload['decision'] === 'accept' ? ('accept' as const) : ('reject' as const),
      digest: text(e.payload['digest']) ?? '',
      head: text(e.payload['head']),
      note: text(e.payload['note']),
      answer: text(e.payload['answer']),
      actor: text(e.payload['by']) ?? e.actor,
      source: text(e.payload['source']),
      at: e.createdAt,
    }));
}

/**
 * Each item's state for `head`, the one rule every gate and view reads. An item is produced for
 * `head` when its file set is complete and every registered file of it was registered at `head`;
 * otherwise it is `missing`, whatever was decided before. A produced item is `accepted` or
 * `rejected` only by its newest decision and only for the same digest: an accept of other bytes
 * is `stale`, a reject of other bytes leaves the new evidence `pending`.
 */
export function acceptanceOf(
  events: readonly EventLike[],
  artifacts: readonly AcceptanceFile[],
  head: string | null,
): AcceptanceEntry[] {
  const decisions = decisionsOf(events);
  return itemsOf(events).map((item) => {
    const files = artifacts
      .filter((a) => acceptanceFile(a.path)?.id === item.id)
      .map(({ path, sha256, bytes, head: h }) => ({ path, sha256, bytes, head: h }));
    const names = files.map((f) => acceptanceFile(f.path)?.name ?? '');
    const produced = head !== null && complete(item, names) && files.every((f) => f.head === head);
    const digest = files.length === 0 ? null : digestOf(files);
    const decision = decisions.findLast((d) => d.item === item.id) ?? null;
    const state: AcceptanceState = !produced
      ? 'missing'
      : decision === null
        ? 'pending'
        : decision.digest === digest
          ? decision.decision === 'accept'
            ? 'accepted'
            : 'rejected'
          : decision.decision === 'accept'
            ? 'stale'
            : 'pending';
    return { ...item, state, digest, files, decision, expected: expectedPaths(item) };
  });
}

/** The entries not accepted: what the merge waits for. */
export const unaccepted = <T extends Pick<AcceptanceEntry, 'state'>>(entries: readonly T[]): T[] =>
  entries.filter((e) => e.state !== 'accepted');

/** "2 items await acceptance (a1 pending, a3 stale)"; the merge refusal and the Merge button say it. */
export function awaitingText(entries: readonly Pick<AcceptanceEntry, 'id' | 'state'>[]): string {
  const n = entries.length;
  return (
    `${String(n)} item${n === 1 ? ' awaits' : 's await'} acceptance ` +
    `(${entries.map((e) => `${e.id} ${e.state}`).join(', ')})`
  );
}

/**
 * What a person does about unaccepted entries: decide the ones with evidence; a missing one has
 * nothing to accept, the job produces it. Home and the Merge button say it after `awaitingText`.
 */
export function awaitingStep(entries: readonly Pick<AcceptanceEntry, 'id' | 'state'>[]): string {
  const missing = entries.filter((e) => e.state === 'missing').map((e) => e.id);
  const one = missing.length === 1;
  return [
    ...(missing.length < entries.length
      ? ['look at each in the panel and accept or reject it']
      : []),
    ...(missing.length > 0
      ? [
          `${missing.join(', ')} ${one ? 'is' : 'are'} not produced for this head yet: the job must ` +
            `produce ${one ? 'it' : 'them'}, and there is nothing to accept until then`,
        ]
      : []),
  ].join('; ');
}

/**
 * The entries a completed job's merge waits for, judged for its CI-verified head as
 * `mergeDecision` is fed them; none for a job that is not completed on an open PR.
 */
export function awaitingMerge(
  job: {
    stage: string;
    status: string;
    prState: string | null;
    supersededBy: string | null;
    ciHead: string | null;
  },
  events: readonly EventLike[],
  artifacts: readonly AcceptanceFile[],
): AcceptanceEntry[] {
  if (events.length === 0) return [];
  const open = job.stage === 'completed' && job.status === 'completed';
  if (!open || job.prState === 'merged' || job.supersededBy !== null) return [];
  return unaccepted(acceptanceOf(events, artifacts, job.ciHead));
}

/**
 * The head a view shows states for: the CI-verified head once the job is completed (what the
 * merge gate judges), else the head the newest acceptance file was registered at, so a person
 * can decide while CI still runs.
 */
export function viewHead(
  job: { stage: string; ciHead: string | null },
  artifacts: readonly (AcceptanceFile & { createdAt: string })[],
): string | null {
  if (job.stage === 'completed') return job.ciHead;
  const newest = artifacts
    .filter((a) => acceptanceFile(a.path) !== null)
    .reduce<(AcceptanceFile & { createdAt: string }) | null>(
      (best, a) => (best === null || a.createdAt >= best.createdAt ? a : best),
      null,
    );
  return newest?.head ?? job.ciHead;
}
