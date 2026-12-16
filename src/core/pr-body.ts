/**
 * The top of a published PR body (ticket 0466): a header line of recorded evidence and the one
 * `What needs you` sentence. Pure; `writeReceipt` in ops/github.ts feeds it facts the existing
 * rules produce and composes the body.
 */
import { ticketKey } from './tickets.ts';

export interface DiffSize {
  files: number;
  added: number;
  deleted: number;
}

export const plural = (n: number, word: string): string =>
  `${String(n)} ${word}${n === 1 ? '' : 's'}`;

/**
 * `**Ticket 0452** · job `job-…` · verified at `602e1ef` · 3 files, +212/−18`. A part whose fact
 * is null is left out, never guessed.
 */
export function prHeaderLine(facts: {
  ticketId: number | null;
  jobId: string;
  verifiedHead: string | null;
  diff: DiffSize | null;
}): string {
  const { ticketId, jobId, verifiedHead, diff } = facts;
  return [
    ticketId === null ? null : `**Ticket ${ticketKey(ticketId)}**`,
    `job \`${jobId}\``,
    verifiedHead ? `verified at \`${verifiedHead.slice(0, 7)}\`` : null,
    diff ? `${plural(diff.files, 'file')}, +${String(diff.added)}/−${String(diff.deleted)}` : null,
  ]
    .filter((p) => p !== null)
    .join(' · ');
}

/** Text on one line: every run of line breaks (LF, CRLF, or a lone CR) becomes one space. */
export function oneLine(text: string): string {
  return text
    .split(/\s*[\r\n]+\s*/)
    .filter(Boolean)
    .join(' ');
}

/**
 * Text orch did not write (the review command's stdout) as one line of Markdown that renders as
 * the same characters: line breaks folded, every character Markdown or HTML reads as syntax
 * backslash-escaped, and a zero-width joiner after each `@` so GitHub notifies nobody (a
 * backslash does not stop a mention).
 */
export function plainMarkdown(text: string): string {
  return oneLine(text)
    .replace(/[\\`*_[\]<>&~|!#$]/g, '\\$&')
    .replace(/@/g, '@\u200D');
}

/** "required — <reason>", "not required", or "not declared", as Markdown. */
export function humanReviewMarkdown(
  review: { required: boolean; reason: string } | null | undefined,
): string {
  if (!review) return 'not declared';
  return review.required ? `required — ${plainMarkdown(review.reason)}` : 'not required';
}

/**
 * What the PR needs from a person; the first condition that holds wins, except that a review the
 * repository's `humanReview` command asked for also names the unaccepted items.
 */
export function whatNeedsYou(facts: {
  merged: boolean;
  unaccepted: number;
  mergeAuthorized: boolean;
  /** The recorded answer for the verified head; null or absent when no command is declared. */
  humanReview?: { required: boolean; reason: string } | null;
}): string {
  if (facts.merged) return 'Nothing: merged.';
  const accept =
    facts.unaccepted > 0
      ? `Accept ${plural(facts.unaccepted, 'item')} on the dashboard before the merge.`
      : null;
  if (facts.humanReview?.required) {
    const reason = plainMarkdown(facts.humanReview.reason).replace(/\.+$/, '');
    return (
      `Review required by this repository: ${reason}. Merge on the dashboard.` +
      (accept ? ` ${accept}` : '')
    );
  }
  if (accept) return accept;
  if (!facts.mergeAuthorized) {
    return 'The merge is left to a person for this repository: Merge on the dashboard.';
  }
  return 'Nothing: orch merges this once CI passes.';
}
