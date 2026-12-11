/** Ticket 0466: the PR body's header line and What needs you sentence, as pure functions. */
import { describe, expect, it } from 'vitest';

import { prHeaderLine, whatNeedsYou } from '../src/core/pr-body.ts';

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
});
