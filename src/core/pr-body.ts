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

/** The one sentence on what the PR needs from a person; the first condition that holds wins. */
export function whatNeedsYou(facts: {
  merged: boolean;
  unaccepted: number;
  mergeAuthorized: boolean;
}): string {
  if (facts.merged) return 'Nothing: merged.';
  if (facts.unaccepted > 0) {
    return `Accept ${plural(facts.unaccepted, 'item')} on the dashboard before the merge.`;
  }
  if (!facts.mergeAuthorized) {
    return 'The merge is left to a person for this repository: Merge on the dashboard.';
  }
  return 'Nothing: orch merges this once CI passes.';
}
