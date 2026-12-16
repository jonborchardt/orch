/**
 * Ticket 0377: a merge receipt that fails to write after a recorded merge is recorded as
 * `receipt.failed`, shown, and written again by `orch job receipt` once the cause is fixed. The
 * merge itself always stays recorded.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { mergeJob, refreshPr } from '../src/ops/merge.ts';
import { buildReceipt, receiptMarkdown } from '../src/ops/receipt.ts';
import { detail } from '../src/server/api.ts';
import { eventsOfTypes } from '../src/storage/events.ts';
import { checks, clone, ghCalls, job, reconcile, run, shim, store } from './ci-fixture.ts';
import { type Ctx, head, start, toCi } from './drive.ts';
import { json, orch, tempDir } from './helpers.ts';

const cli = (...args: string[]) => orch(store.home, tempDir(), args);
const receipts = (c: Ctx) =>
  eventsOfTypes(store.db, c.id, ['receipt.failed', 'receipt.written'])
    .reverse()
    .map((e): Record<string, unknown> => ({ type: e.type, ...e.payload }));
const DRIFT = 'pr.md changed on disk since it was registered';

/** A job completed on CI (its receipt written), whose pr.md is then edited on disk. */
function completedWithDrift(): Ctx {
  const c = start(store, clone);
  toCi(store, c);
  checks(head(c.wt), [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ action: 'complete', receipt: 'updated' });
  const file = join(c.dir, 'pr.md');
  writeFileSync(file, readFileSync(file, 'utf8') + '\n## Review\nPassed after CI.\n');
  return c;
}

describe('a merge receipt that fails to write', () => {
  it('records the failure, keeps the merge, shows it, and the retry writes the receipt', () => {
    const c = completedWithDrift();
    // Refused before the merge is recorded: nothing written, nothing recorded.
    const early = cli('job', 'receipt', c.id);
    expect(early.code).toBe(1);
    expect(early.err).toContain('has no recorded merge');
    expect(receipts(c)).toEqual([]);
    const edits = ghCalls('edit').length;

    const r = mergeJob(store, c.id, { session: 'merger', mode: 'dashboard' });
    expect(r).toMatchObject({ outcome: 'merged', verified: true });
    expect(r.reason).toContain(`orch job receipt ${c.id}`);
    expect(job(c).prState).toBe('merged');
    expect(eventsOfTypes(store.db, c.id, ['pr.merged'])).toHaveLength(1);
    expect(ghCalls('edit')).toHaveLength(edits);
    expect(receipts(c)).toEqual([
      { type: 'receipt.failed', reason: expect.stringContaining(DRIFT) as string, source: 'merge' },
    ]);

    // Shown on orch job show (JSON and text) and the dashboard detail.
    const shown = json<{ receiptFailed?: { reason: string } }>(cli('--json', 'job', 'show', c.id));
    expect(shown.receiptFailed?.reason).toContain(DRIFT);
    expect(cli('job', 'show', c.id).out).toMatch(/receiptFailed[\s\S]*changed on disk/);
    expect(detail(store, c.id).merge?.receiptError).toContain(DRIFT);

    // The cause is still there: another failure, exit 1.
    const again = cli('job', 'receipt', c.id);
    expect(again.code).toBe(1);
    expect(again.err).toContain(DRIFT);
    expect(receipts(c).map((e) => e['source'])).toEqual(['merge', 'retry']);

    // Fixed: the retry writes the PR body and records receipt.written.
    expect(cli('job', 'artifact', 'resync', c.id, 'pr.md').code).toBe(0);
    const ok = cli('--json', 'job', 'receipt', c.id);
    expect(ok.code).toBe(0);
    expect(ghCalls('edit')).toHaveLength(edits + 1);
    expect(shim.read().prs[0]?.['body']).toContain('## Merge receipt');
    // The retry writes the collapsed shape, under the merged summary (ticket 0464).
    expect(shim.read().prs[0]?.['body']).toMatch(
      /\n\n<details>\n<summary>Merge receipt: verified <code>[0-9a-f]{7}<\/code>, 1 check passed, 1 review round, merged as <code>[0-9a-f]{7}<\/code><\/summary>\n\n## Merge receipt\n[\s\S]*\n<\/details>\n$/,
    );
    expect(receipts(c).at(-1)).toEqual({ type: 'receipt.written' });
    expect(json(cli('--json', 'job', 'show', c.id))).not.toHaveProperty('receiptFailed');
    expect(detail(store, c.id).merge?.receiptError).toBeNull();
    expect(job(c)).toMatchObject({ prState: 'merged', ownerToken: null });
  });

  it('records a refused receipt when Refresh PR finds a merge a person made', () => {
    const c = completedWithDrift();
    const sha = head(c.wt);
    shim.write({ bare: undefined });
    const st = shim.read();
    st.prs[0] = {
      ...st.prs[0],
      state: 'MERGED',
      headRefOid: sha,
      mergeCommit: { oid: 'c'.repeat(40) },
    };
    shim.write({ prs: st.prs });
    const r = refreshPr(store, c.id, { session: 'refresher' });
    expect(r.outcome).toBe('recorded');
    expect(r.message).toContain(`orch job receipt ${c.id}`);
    expect(job(c).prState).toBe('merged');
    expect(receipts(c)).toEqual([
      {
        type: 'receipt.failed',
        reason: expect.stringContaining(DRIFT) as string,
        source: 'refresh-pr',
      },
    ]);
  });

  it('records a PR body edit that fails at CI completion, and the merge write clears it (ticket 0478)', () => {
    const c = start(store, clone);
    toCi(store, c);
    checks(head(c.wt), [run('test', 'success')]);
    const draft = readFileSync(join(c.dir, 'pr.md'), 'utf8');
    shim.write({ fail: 'pr edit' });
    const r = reconcile(c);
    expect(r).toMatchObject({ action: 'complete', receipt: 'failed' });
    expect(receipts(c)).toEqual([
      {
        type: 'receipt.failed',
        reason: expect.stringContaining('simulated failure') as string,
        source: 'complete',
      },
    ]);
    expect(job(c)).toMatchObject({
      stage: 'completed',
      status: 'completed',
      ciStatus: 'passing',
      ownerToken: null,
    });
    // GitHub never received ci/pr-body.md, so the read model shows the draft.
    expect(readFileSync(join(c.dir, 'ci', 'pr-body.md'), 'utf8')).toContain('## Merge receipt');
    expect(detail(store, c.id).prBody).toEqual({ text: draft, published: false });

    // GitHub answers again: the merge's own write publishes the body and clears the failure.
    shim.write({ fail: undefined });
    const m = mergeJob(store, c.id, { session: 'merger', mode: 'dashboard' });
    expect(m).toMatchObject({ outcome: 'merged', verified: true });
    expect(m.reason).not.toContain('receipt');
    expect(receipts(c).at(-1)).toEqual({ type: 'receipt.written' });
    const d = detail(store, c.id);
    expect(d.prBody).toMatchObject({ published: true });
    expect(d.prBody?.text).toContain('## Merge receipt');
    expect(d.merge?.receiptError).toBeNull();
  });

  it('records no receipt event when the receipt is written, collapsed under the merged summary (ticket 0464)', () => {
    const c = start(store, clone);
    toCi(store, c);
    const sha = head(c.wt);
    checks(sha, [run('test', 'success')]);
    expect(reconcile(c)).toMatchObject({ action: 'complete' });
    const r = mergeJob(store, c.id, { session: 'merger', mode: 'dashboard' });
    expect(r).toMatchObject({ outcome: 'merged', verified: true });
    expect(r.reason).not.toContain('receipt');
    expect(receipts(c)).toEqual([]);
    const receipt = buildReceipt(store, job(c));
    const merged = (receipt.merge?.mergeCommit ?? '').slice(0, 7);
    expect(merged).toMatch(/^[0-9a-f]{7}$/);
    const pr = readFileSync(join(c.dir, 'pr.md'), 'utf8').trimEnd();
    // Ticket 0466 AC9: after the recorded merge (tryReceipt), What needs you says it is merged.
    // No ticket: the header has no ticket part.
    expect(shim.read().prs[0]?.['body']).toBe(
      `job \`${c.id}\` · verified at \`${sha.slice(0, 7)}\` · 1 file, +1/−0\n\n` +
        `## What needs you\n\nNothing: merged.\n\n` +
        `${pr}\n\n<details>\n<summary>Merge receipt: verified <code>${sha.slice(0, 7)}</code>, ` +
        `1 check passed, 1 review round, merged as <code>${merged}</code></summary>\n\n` +
        `${receiptMarkdown(receipt)}\n</details>\n`,
    );
  });
});
