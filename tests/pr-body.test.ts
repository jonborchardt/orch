/** Ticket 0466: the PR body's header line and What needs you sentence, as pure functions. */
import { describe, expect, it } from 'vitest';

import {
  humanReviewMarkdown,
  plainMarkdown,
  prHeaderLine,
  whatNeedsYou,
} from '../src/core/pr-body.ts';

const SHA = '602e1ef' + 'a'.repeat(33);
const DIFF = { files: 3, added: 212, deleted: 18 };

describe('prHeaderLine', () => {
  it('joins the ticket, job, verified commit, and diff size', () => {
    expect(
      prHeaderLine({ ticketId: 452, jobId: 'job-e5c8d444', verifiedHead: SHA, diff: DIFF }),
    ).toBe('**Ticket 0452** · job `job-e5c8d444` · verified at `602e1ef` · 3 files, +212/−18');
    expect(
      prHeaderLine({
        ticketId: 1,
        jobId: 'job-1',
        verifiedHead: SHA,
        diff: { files: 1, added: 0, deleted: 0 },
      }),
    ).toBe('**Ticket 0001** · job `job-1` · verified at `602e1ef` · 1 file, +0/−0');
  });

  it('leaves out a part it cannot read, never a placeholder (AC7)', () => {
    const base = { ticketId: 452, jobId: 'job-1', verifiedHead: SHA, diff: DIFF };
    expect(prHeaderLine({ ...base, ticketId: null })).toBe(
      'job `job-1` · verified at `602e1ef` · 3 files, +212/−18',
    );
    expect(prHeaderLine({ ...base, verifiedHead: null })).toBe(
      '**Ticket 0452** · job `job-1` · 3 files, +212/−18',
    );
    expect(prHeaderLine({ ...base, diff: null })).toBe(
      '**Ticket 0452** · job `job-1` · verified at `602e1ef`',
    );
    const bare = prHeaderLine({ ticketId: null, jobId: 'job-1', verifiedHead: null, diff: null });
    expect(bare).toBe('job `job-1`');
    expect(bare).not.toMatch(/unknown|null|undefined/);
  });
});

describe('whatNeedsYou', () => {
  const s = (merged: boolean, unaccepted: number, mergeAuthorized: boolean) =>
    whatNeedsYou({ merged, unaccepted, mergeAuthorized });

  it('says each sentence (AC8)', () => {
    expect(s(false, 0, true)).toBe('Nothing: orch merges this once CI passes.');
    expect(s(false, 1, true)).toBe('Accept 1 item on the dashboard before the merge.');
    expect(s(false, 2, true)).toBe('Accept 2 items on the dashboard before the merge.');
    expect(s(false, 0, false)).toBe(
      'The merge is left to a person for this repository: Merge on the dashboard.',
    );
    expect(s(true, 0, true)).toBe('Nothing: merged.');
  });

  it('the first condition that holds wins (AC8 precedence)', () => {
    expect(s(true, 2, false)).toBe('Nothing: merged.');
    expect(s(false, 2, false)).toBe('Accept 2 items on the dashboard before the merge.');
    // Accepted items count as none unaccepted.
    expect(s(false, 0, false)).toBe(
      'The merge is left to a person for this repository: Merge on the dashboard.',
    );
  });

  describe('a review the repository asked for (ticket 0472)', () => {
    const required = { required: true, reason: 'Guarded paths: infra/x' };
    const REVIEW =
      'Review required by this repository: Guarded paths: infra/x. Merge on the dashboard.';
    const r = (
      merged: boolean,
      unaccepted: number,
      mergeAuthorized: boolean,
      humanReview: { required: boolean; reason: string } | null = required,
    ) => whatNeedsYou({ merged, unaccepted, mergeAuthorized, humanReview });

    it('beats Nothing and the merge left to a person', () => {
      expect(r(false, 0, true)).toBe(REVIEW);
      expect(r(false, 0, false)).toBe(REVIEW);
    });

    it('names the unaccepted items as well', () => {
      expect(r(false, 2, true)).toBe(`${REVIEW} Accept 2 items on the dashboard before the merge.`);
    });

    it('merged still wins', () => {
      expect(r(true, 2, false)).toBe('Nothing: merged.');
    });

    it('not required or not declared changes nothing', () => {
      for (const review of [null, { required: false, reason: 'ok' }]) {
        expect(r(false, 0, true, review)).toBe(s(false, 0, true));
        expect(r(false, 1, true, review)).toBe(s(false, 1, true));
        expect(r(false, 0, false, review)).toBe(s(false, 0, false));
        expect(r(true, 0, true, review)).toBe(s(true, 0, true));
      }
    });

    it('shows the reason as plain text on one line: Markdown and HTML escaped', () => {
      const reason = '**bold** <b>y</b> [l](http://x) `c` &amp;\n  second line.\r\n';
      const escaped =
        '\\*\\*bold\\*\\* \\<b\\>y\\</b\\> \\[l\\](http://x) \\`c\\` \\&amp; second line.';
      expect(plainMarkdown(reason)).toBe(escaped);
      // The reason's own final full stop is not doubled.
      expect(r(false, 0, true, { required: true, reason })).toBe(
        `Review required by this repository: ${escaped.slice(0, -1)}. Merge on the dashboard.`,
      );
      expect(plainMarkdown('a \\ b')).toBe('a \\\\ b');
    });

    it('folds a lone carriage return: no line of the reason starts a Markdown block', () => {
      expect(plainMarkdown('title\r===\r---\r- item\r\r\n\nend')).toBe('title === --- - item end');
      expect(plainMarkdown('a\rb')).not.toMatch(/[\r\n]/);
      expect(r(false, 0, true, { required: true, reason: 'x\r# heading' })).toBe(
        'Review required by this repository: x \\# heading. Merge on the dashboard.',
      );
    });

    it('mentions nobody: a zero-width joiner follows every @', () => {
      expect(plainMarkdown('ask @alice and @acme/team, a@b.c')).toBe(
        'ask @‍alice and @‍acme/team, a@‍b.c',
      );
      for (const text of [
        r(false, 0, true, { required: true, reason: 'ask @alice' }),
        humanReviewMarkdown({ required: true, reason: 'ask @acme/team' }),
      ]) {
        expect(text).not.toMatch(/@[A-Za-z0-9]/);
      }
    });

    it('humanReviewMarkdown: the receipt line', () => {
      expect(humanReviewMarkdown(null)).toBe('not declared');
      expect(humanReviewMarkdown({ required: false, reason: 'ok' })).toBe('not required');
      expect(humanReviewMarkdown({ required: true, reason: 'a_b\nc' })).toBe('required — a\\_b c');
    });
  });
});
