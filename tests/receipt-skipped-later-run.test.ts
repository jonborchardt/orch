/**
 * Ticket 0473: once a passed run is recorded at a head delivered through a base-merge-ci skip,
 * the receipt and the job page no longer say there is no local run at that head.
 */
import { describe, expect, it } from 'vitest';

import { pushBranch } from '../src/ops/github.ts';
import { baseMergeCiOptIn } from '../src/ops/merge.ts';
import { buildReceipt, receiptMarkdown } from '../src/ops/receipt.ts';
import { detail } from '../src/server/api.ts';
import { listChecks, listRuns } from '../src/storage/verification.ts';
import {
  approvedInPr,
  enable,
  expectedMove,
  integrateClean,
  job,
  skips,
  store,
} from './base-merge-ci-fixture.ts';
import { checks, clone, reconcile, run } from './ci-fixture.ts';
import { deliverPr, go, verify } from './drive.ts';

describe('a skipped head that later gets a passed run of its own', () => {
  it('drops the skip line from the receipt and the job detail, keeping the event', () => {
    const c = approvedInPr();
    enable();
    expectedMove();
    const h2 = integrateClean(c);
    expect(pushBranch(store, c.id, { token: c.token }).pushed).toBe(true);
    expect(skips(c)).toHaveLength(1);

    // The setting is turned off, so orch verify runs at h2 instead of answering with the skip.
    baseMergeCiOptIn(store, clone, 'disable');
    expect(verify(store, c)).toMatchObject({ status: 'passed' });
    const later = listRuns(store.db, c.id)[0];
    expect(later).toMatchObject({ status: 'passed', head: h2 });
    // deliverPr pushes again: no second skip for the same head.
    deliverPr(store, c);
    go(store, c, 'start');
    checks(h2, [run('test', 'success')]);
    expect(reconcile(c)).toMatchObject({ outcome: 'passing', action: 'complete' });
    expect(skips(c)).toHaveLength(1);

    const receipt = buildReceipt(store, job(c));
    expect(receipt).toMatchObject({ verifiedHead: h2, skipped: null });
    expect(receipt.checks.map((x) => x.id)).toEqual(
      listChecks(store.db, later?.id ?? -1).map((x) => x.checkId),
    );
    expect(receipt.checks.length).toBeGreaterThan(0);
    // The merge base still comes through: the change sections are computed.
    expect(receipt.sensitive).not.toBeNull();
    expect(receipt.diff).not.toBeNull();
    const md = receiptMarkdown(receipt);
    expect(md).not.toContain('no local run at the integrated head');
    expect(md).not.toContain('No verification run recorded');

    expect(detail(store, c.id)).toMatchObject({
      verificationSkip: null,
      verificationSkipRun: null,
    });
  });
});
