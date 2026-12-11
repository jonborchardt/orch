/**
 * The merge receipt and the job page of a job delivered through a base-merge-ci skip (ticket
 * 0457): both name the local run with its id and head, and the CI pass on the integrated head.
 */
import { describe, expect, it } from 'vitest';

import { buildReceipt, receiptMarkdown } from '../src/ops/receipt.ts';
import { detail } from '../src/server/api.ts';
import { listRuns } from '../src/storage/verification.ts';
import { deliveredThroughSkip, job, store } from './base-merge-ci-fixture.ts';

describe('evidence of a head delivered without a local run of its own (AC4)', () => {
  it('the receipt and the job detail name the run, its head, and the CI-passed integrated head', () => {
    const { c, h1, h2, tip } = deliveredThroughSkip();
    const run = listRuns(store.db, c.id)[0];
    expect(run).toMatchObject({ status: 'passed', head: h1 });
    const line =
      `Local verification run #${String(run?.id)} at \`${h1.slice(0, 7)}\`, before a clean merge of ` +
      `the base (\`${tip.slice(0, 7)}\`) that touched none of the job's files; no local run at the ` +
      `integrated head \`${h2.slice(0, 7)}\`, where GitHub CI passed.`;

    const receipt = buildReceipt(store, job(c));
    expect(receipt).toMatchObject({ verifiedHead: h2, skipped: line });
    // That run's checks, and the job's own changes against the base the merge brought in.
    expect(receipt.checks.map((x) => [x.id, x.status])).toEqual([['check', 'passed']]);
    expect(receipt.sensitive).not.toBeNull();
    const md = receiptMarkdown(receipt);
    expect(md).toContain(`### Verification checks\n\n${line}\n\n- check: passed`);
    expect(md).not.toContain('No verification run recorded');

    // The job page shows the same line as plain text: no Markdown backticks.
    expect(detail(store, c.id).verificationSkip).toBe(line.replaceAll('`', ''));
  });
});
