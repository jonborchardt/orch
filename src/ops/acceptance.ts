/**
 * Acceptance items of a job as people meet them (decision
 * 2026-12-05-acceptance-items-gate-the-merge): the read model the dashboard, the CLI, the plan,
 * the mail, and the receipt share; the bytes and the diff the panel shows; and the two answers a
 * person gives. Every rule is `core/acceptance.ts`; every write is `storage/jobs.ts`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join, sep } from 'node:path';

import {
  ACCEPTANCE_EVENTS,
  type AcceptanceDecision,
  type AcceptanceEntry,
  acceptanceFile,
  acceptanceOf,
  awaitingStep,
  awaitingText,
  isImage,
  unaccepted,
  viewHead,
} from '../core/acceptance.ts';
import { NotFoundError, OwnershipError, ValidationError } from '../core/errors.ts';
import { documentText, excerpt } from '../core/mail-report.ts';
import { jobArtifactDir } from '../core/paths.ts';
import { type ActionSource, TERMINAL_STATUSES } from '../core/workflow.ts';
import { baseRef, blobAt, fileDiff } from '../git/repo.ts';
import { tryGit } from '../git/run.ts';
import { findArtifact, listArtifacts } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import { eventsOfTypes } from '../storage/events.ts';
import {
  acceptAcceptance,
  acceptanceEntries,
  getJob,
  postNotice,
  rejectAcceptance,
  rejectionReason,
} from '../storage/jobs.ts';
import type { Job } from '../storage/schema.ts';
import { type LeaseMode, withLease } from './lease.ts';

/** How the panel shows a file; `download` is everything a browser must not render. */
export type AcceptanceShow = 'image' | 'video' | 'markdown' | 'text' | 'download';

/** The types served inline, by extension; anything else (`.html`, `.svg`, unknown) is an attachment. */
const INLINE: Record<string, { mime: string; show: AcceptanceShow }> = {
  '.png': { mime: 'image/png', show: 'image' },
  '.jpg': { mime: 'image/jpeg', show: 'image' },
  '.jpeg': { mime: 'image/jpeg', show: 'image' },
  '.webp': { mime: 'image/webp', show: 'image' },
  '.mp4': { mime: 'video/mp4', show: 'video' },
  '.webm': { mime: 'video/webm', show: 'video' },
  // Markdown and text are sent as plain text: the page renders Markdown itself, never the browser.
  '.md': { mime: 'text/plain; charset=utf-8', show: 'markdown' },
  '.txt': { mime: 'text/plain; charset=utf-8', show: 'text' },
  '.log': { mime: 'text/plain; charset=utf-8', show: 'text' },
  '.json': { mime: 'text/plain; charset=utf-8', show: 'text' },
  '.csv': { mime: 'text/plain; charset=utf-8', show: 'text' },
};
const ATTACHMENT = { mime: 'application/octet-stream', show: 'download' as const };
const typeOf = (name: string) => INLINE[extname(name).toLowerCase()] ?? ATTACHMENT;

export interface AcceptanceFileView {
  path: string;
  name: string;
  /** `GET` address of the bytes, relative to the dashboard origin. */
  url: string;
  mime: string;
  show: AcceptanceShow;
  /** `light.*` and `dark.*` screenshots are shown side by side. */
  variant: 'light' | 'dark' | null;
  bytes: number;
  sha256: string | null;
}

export interface AcceptanceItemView extends Omit<AcceptanceEntry, 'files'> {
  files: AcceptanceFileView[];
  /** A `document` item: `GET /api/jobs/<id>/acceptance/<item>/diff` has its diff against the base. */
  diff: boolean;
}

export interface AcceptanceView {
  jobId: string;
  /** The head the states are for (`viewHead`). */
  head: string | null;
  items: AcceptanceItemView[];
  /** Items not accepted. */
  awaiting: number;
  /** "N items await acceptance (...)"; null when every item is accepted. */
  waiting: string | null;
  /** What the person does about them (`awaitingStep`); null when every item is accepted. */
  step: string | null;
  /** A person can still decide: the job is not cancelled, superseded, or merged. */
  open: boolean;
}

const fileUrl = (jobId: string, path: string): string =>
  `/api/jobs/${jobId}/artifacts/${path.split('/').map(encodeURIComponent).join('/')}`;

/** The job's acceptance view; null for a job without items. */
export function acceptanceView(store: Store, job: Job): AcceptanceView | null {
  const events = eventsOfTypes(store.db, job.id, ACCEPTANCE_EVENTS);
  if (events.length === 0) return null;
  const artifacts = listArtifacts(store.db, job.id);
  const head = viewHead(job, artifacts);
  const entries = acceptanceOf(events, artifacts, head);
  const left = unaccepted(entries);
  return {
    jobId: job.id,
    head,
    items: entries.map((e) => ({
      ...e,
      diff: e.kind === 'document' && e.files.length > 0,
      files: e.files.map((f) => {
        const name = acceptanceFile(f.path)?.name ?? f.path;
        const stem = name.slice(0, name.length - extname(name).length).toLowerCase();
        return {
          path: f.path,
          name,
          url: fileUrl(job.id, f.path),
          ...typeOf(name),
          variant: isImage(name) && (stem === 'light' || stem === 'dark') ? stem : null,
          bytes: f.bytes,
          sha256: f.sha256,
        };
      }),
    })),
    awaiting: left.length,
    waiting: left.length === 0 ? null : awaitingText(left),
    step: left.length === 0 ? null : awaitingStep(left),
    open: job.status !== 'cancelled' && job.prState !== 'merged' && job.supersededBy === null,
  };
}

/** Text lines for `orch job show` and the mail: each item, its state, and who decided. */
export function acceptanceLines(view: AcceptanceView | null): string[] {
  return (view?.items ?? []).map((i) => {
    const d = i.decision;
    const who =
      d === null
        ? ''
        : ` (${d.decision}ed by ${d.actor ?? '?'} at ${d.at}${d.note === null ? '' : `: ${d.note}`})`;
    const target = i.target === null ? '' : ` ${i.target}`;
    const proposed = i.source === 'agent' ? ' [proposed by the job]' : '';
    return `${i.id} ${i.state}: ${i.kind}${target}: ${i.instruction}${proposed}${who}`;
  });
}

/**
 * The status mail's lines under its `Acceptance:` line (ticket 0399): each unaccepted item's line,
 * then, for an item produced for the head, its text evidence excerpted under each file name. A
 * `document` copy is text when its bytes are (`documentText`); other kinds only show the files the
 * panel shows as text. Bytes come only through `acceptanceBytes`; a file it refuses is one line.
 */
export function acceptanceMailLines(store: Store, view: AcceptanceView): string[] {
  const lines = acceptanceLines(view);
  return view.items.flatMap((item, i) => {
    if (item.state === 'accepted') return [];
    const out = [`  ${lines[i] ?? item.id}`];
    if (item.state === 'missing') return out;
    for (const f of item.files) {
      const doc = item.kind === 'document';
      if (!doc && f.show !== 'markdown' && f.show !== 'text') continue;
      let bytes: Buffer;
      try {
        bytes = acceptanceBytes(store, view.jobId, f.path).bytes;
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        out.push(`      ${f.name}: could not be read (${why}); see the acceptance panel`);
        continue;
      }
      const text = doc ? documentText(bytes) : bytes.toString('utf8');
      if (text === null) {
        out.push(`      ${f.name}: not text; see it in the acceptance panel`);
        continue;
      }
      out.push(`      ${f.name}:`, ...excerpt(text).map((l) => `        ${l}`));
    }
    return out;
  });
}

export interface ServedFile {
  bytes: Buffer;
  mime: string;
  /** Sent with `Content-Disposition: attachment`; never rendered by the browser. */
  attachment: boolean;
  name: string;
}

/**
 * The bytes of one registered acceptance file, for `GET /api/jobs/<id>/artifacts/acceptance/...`.
 * Only a path with an artifact row is read, only from inside the job's real artifact directory
 * (a link out is refused), and only while the file still has the registered hash: what a person
 * sees is what was registered.
 */
export function acceptanceBytes(store: Store, id: string, relPath: string): ServedFile {
  const file = acceptanceFile(relPath);
  const row = file === null ? undefined : findArtifact(store.db, id, relPath);
  if (file === null || row === undefined) {
    throw new NotFoundError(`Acceptance artifact ${relPath} is not registered for ${id}.`);
  }
  const dir = jobArtifactDir(id, store.paths);
  let bytes: Buffer;
  try {
    const root = realpathSync(dir);
    const real = realpathSync(join(dir, ...relPath.split('/')));
    if (!real.startsWith(root + sep)) {
      throw new ValidationError(`Artifact ${relPath} is outside the job's artifact directory.`);
    }
    bytes = readFileSync(real);
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new NotFoundError(`Artifact ${relPath} is missing on disk.`);
  }
  if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
    throw new ValidationError(`Artifact ${relPath} changed on disk since it was registered.`);
  }
  const type = typeOf(file.name);
  return { bytes, mime: type.mime, attachment: type.show === 'download', name: file.name };
}

export interface AcceptanceDiff {
  target: string;
  /** The merge base the head is compared with; null when Git could not find one. */
  base: string | null;
  head: string | null;
  /** The target exists on the base: the document changes an existing file. */
  existed: boolean;
  /** Unified diff of the target between `base` and `head`; empty when new or unchanged. */
  diff: string;
}

/** A `document` item's target between the merge base and the head its copy was registered at. */
export function acceptanceDiff(store: Store, id: string, itemId: string): AcceptanceDiff {
  const job = getJob(store.db, id);
  const item = acceptanceEntries(store.db, job).find((e) => e.id === itemId);
  if (item === undefined) throw new NotFoundError(`${id} has no acceptance item ${itemId}.`);
  if (item.kind !== 'document' || item.target === null) {
    throw new ValidationError(`Acceptance item ${itemId} is a ${item.kind}, not a document.`);
  }
  const head = item.files[0]?.head ?? null;
  const none = { target: item.target, base: null, head, existed: false, diff: '' };
  const cwd = [job.worktreePath, job.repoPath].find((p) => p !== null && existsSync(p));
  if (head === null || cwd === undefined || cwd === null) return none;
  const ref = baseRef(cwd, job.baseBranch);
  const base = ref === undefined ? undefined : tryGit(cwd, 'merge-base', ref, head);
  if (base === undefined) return none;
  const existed = blobAt(cwd, base, item.target) !== undefined;
  return {
    ...none,
    base,
    existed,
    diff: existed ? (fileDiff(cwd, base, head, item.target) ?? '') : '',
  };
}

/** Longest note or answer: both, with the instruction, fit one notice (`NOTICE_MAX`). */
const NOTE_MAX = 700;

export interface DecideInput {
  item: string;
  digest?: string | undefined;
  note?: string | undefined;
  answer?: string | undefined;
  /** Who decides: the lease session of a reject, the recorded actor of an accept. */
  session: string;
  source: ActionSource;
  force?: boolean | undefined;
  mode?: LeaseMode | undefined;
  /** The caller's `ORCH_JOB`: set only in a factory session the controller started. */
  factoryJob?: string | undefined;
}

/**
 * A decision from the terminal is a person's: refused inside a factory session (the controller
 * sets `ORCH_JOB` for its child) and for the session that holds the job, so a job cannot accept
 * or reject its own evidence. The dashboard is behind its CSRF token instead.
 */
function assertPerson(store: Store, id: string, input: DecideInput): void {
  if (input.source !== 'cli') return;
  const factory = input.factoryJob?.trim();
  // Before the job is read: a factory session is refused whatever it names.
  const who = factory
    ? `inside the session of ${factory} (ORCH_JOB)`
    : getJob(store.db, id).ownerSession === input.session
      ? `for ${input.session}, the session that holds ${id}`
      : null;
  if (who === null) return;
  throw new OwnershipError(
    `Acceptance items are decided by a person, not by a factory session: refused ${who}. ` +
      'The person decides on the dashboard panel or from their own terminal.',
  );
}

function checkText(input: DecideInput): void {
  for (const [what, value] of [
    ['note', input.note],
    ['answer', input.answer],
  ] as const) {
    if (value !== undefined && value.length > NOTE_MAX) {
      throw new ValidationError(`${what} is at most ${String(NOTE_MAX)} characters.`);
    }
  }
}

export interface DecideResult {
  job: Job;
  item: AcceptanceItemView | null;
  /** The decision as recorded. */
  decision: AcceptanceDecision | null;
  message: string;
}

function decidedView(store: Store, id: string, itemId: string, message: string): DecideResult {
  const job = getJob(store.db, id);
  const item = acceptanceView(store, job)?.items.find((i) => i.id === itemId) ?? null;
  return { job, item, decision: item?.decision ?? null, message };
}

/** `orch job accept` and the panel's Accept: record that a person accepts the item's evidence. */
export function acceptItem(store: Store, id: string, input: DecideInput): DecideResult {
  assertPerson(store, id, input);
  checkText(input);
  if (input.answer !== undefined) {
    throw new ValidationError('An answer of your own goes with a reject, not an accept.');
  }
  const entry = acceptAcceptance(store, id, {
    item: input.item,
    digest: input.digest,
    note: input.note,
    source: input.source,
    actor: input.session,
  });
  const left = unaccepted(acceptanceEntries(store.db, getJob(store.db, id)));
  return decidedView(
    store,
    id,
    input.item,
    `Accepted ${entry.id} (${entry.kind}: ${entry.instruction}) at ${entry.digest?.slice(0, 12) ?? '?'}. ` +
      (left.length === 0
        ? 'Every acceptance item is accepted; the merge no longer waits for them.'
        : `${awaitingText(left)}.`),
  );
}

/**
 * `orch job reject` and the panel's Reject: record the rejection and send the job back to build
 * in one write (`rejectAcceptance`), in a short lease; then leave the note (or the person's own
 * answer to a question) as a notice for the job's next session.
 */
export function rejectItem(store: Store, id: string, input: DecideInput): DecideResult {
  assertPerson(store, id, input);
  checkText(input);
  const before = getJob(store.db, id);
  if (!input.note?.trim() && !input.answer?.trim()) {
    throw new ValidationError('Rejecting needs a note (or, for a question, your own answer).');
  }
  const item = acceptanceEntries(store.db, before).find((e) => e.id === input.item);
  if (item === undefined) throw new NotFoundError(`${id} has no acceptance item ${input.item}.`);
  if (input.answer?.trim() && item.kind !== 'question') {
    throw new ValidationError(
      `Only a question item takes an answer; ${item.id} is a ${item.kind}.`,
    );
  }
  if (before.status === 'cancelled') throw new ValidationError(`Job is already ${before.status}.`);
  withLease(
    store,
    before,
    input.session,
    input.force,
    (token) => rejectAcceptance(store, id, { token }, input),
    input.mode ?? 'dashboard',
  );
  const job = getJob(store.db, id);
  // Outside the write: if this fails the job has moved, and the reason is on its events.
  if (!TERMINAL_STATUSES.includes(job.status)) {
    postNotice(store, id, {
      text: `Human: ${rejectionReason(input)} (${item.kind}: ${item.instruction})`,
      actor: input.session,
    });
  }
  return decidedView(
    store,
    id,
    input.item,
    `Rejected ${item.id} (${item.kind}: ${item.instruction}): the job returned to ${job.stage} ` +
      `(${job.status}) with your ${input.answer?.trim() ? 'answer' : 'note'} as the rework reason ` +
      'and a notice for its next session. Its new evidence will wait for you again.',
  );
}
