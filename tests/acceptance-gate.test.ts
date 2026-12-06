/**
 * Acceptance items through a real job (ticket 0376): declare on the ticket, snapshot onto the
 * job, produce as registered artifacts bound to HEAD, the pr-stage gate, the merge refused until
 * a person accepts, then the merge and its receipt. A fast job on a real temporary repository,
 * SQLite store, and the `gh` shim, driven through tests/drive.ts.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { formatMerge, mergeExitCode, runJob } from '../src/cli/job.ts';
import { MAX_ACCEPTANCE_BYTES } from '../src/core/acceptance.ts';
import { ValidationError } from '../src/core/errors.ts';
import { dashboardAction, needsHuman } from '../src/ops/actions.ts';
import { planJob } from '../src/ops/factory.ts';
import { addArtifact, resyncArtifact } from '../src/ops/gates.ts';
import { ensureDraftPr, pushBranch } from '../src/ops/github.ts';
import { mergeJob, setMergeAuthorization } from '../src/ops/merge.ts';
import { buildReceipt, receiptMarkdown } from '../src/ops/receipt.ts';
import { addTicket, showTicket, ticketAction } from '../src/ops/tickets.ts';
import { detail } from '../src/server/api.ts';
import type { AcceptanceView } from '../src/server/types.ts';
import { listArtifacts } from '../src/storage/artifacts.ts';
import { listEvents } from '../src/storage/events.ts';
import { tickets } from '../src/storage/schema.ts';
import { add, type Ctx, go, head, prBody, prFile, startFast, verify } from './drive.ts';
import { checks, clone, job, reconcile, run, store } from './ci-fixture.ts';
import { commitFile, fixture, tempDir, writeArtifact } from './helpers.ts';

const BODY = [
  '## What',
  '',
  'Reword the README.',
  '',
  '## Acceptance items',
  '',
  '- screenshot: Accept the empty state in light and dark',
  '- document README.md: Is this wording right for new users?',
  '- question: Should export be opt-in by default?',
  '',
].join('\n');
const BAD_BODY = '## Acceptance items\n\n- poem: no\n';
const ANSWER = '## Proposed answer\n\nYes.\n\n## Evidence\n\nThe survey.\n';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

const events = (c: Ctx, type: string) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === type);

/** A fast job on a ticket with `body`, built (README committed) and in pr, running, PR open. */
function inPr(body = BODY): { c: Ctx; ticketId: number } {
  setMergeAuthorization(store, clone, true);
  const ticketId = addTicket(store, { title: 'Reword the README', repo: clone, body }).id;
  const c = startFast(store, clone, ticketId);
  go(store, c, 'start');
  commitFile(c.wt, 'README.md', '# Export\n\nNew wording.\n');
  verify(store, c);
  add(store, c, 'build.md', fixture('build.md'));
  go(store, c, 'complete');
  go(store, c, 'start');
  pushBranch(store, c.id, { token: c.token });
  writeArtifact(c.dir, 'pr.md', prBody(store, c));
  ensureDraftPr(store, c.id, { token: c.token, bodyFile: prFile(c) });
  add(store, c, 'pr.md', prBody(store, c), true);
  return { c, ticketId };
}

/** Write bytes under the artifact directory and register them as the owner. */
function produce(c: Ctx, rel: string, bytes: Buffer | string, replace = false) {
  mkdirSync(join(c.dir, rel, '..'), { recursive: true });
  writeFileSync(join(c.dir, rel), bytes);
  return register(c, rel, replace);
}
const register = (c: Ctx, rel: string, replace = false) =>
  addArtifact(store, c.id, rel, { token: c.token, replace });

function toCompleted(c: Ctx): string {
  go(store, c, 'complete');
  go(store, c, 'start');
  const sha = head(c.wt);
  checks(sha, [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ action: 'complete' });
  expect(job(c).stage).toBe('completed');
  return sha;
}

describe('acceptance items on a job', () => {
  it('declare, produce, block the merge, accept, merge', () => {
    const { c, ticketId } = inPr();

    // Declared: one snapshot on the job, ids in order; a later ticket edit changes nothing.
    expect(events(c, 'acceptance.declared').map((e) => e.payload)).toEqual([
      {
        ticket: ticketId,
        items: [
          {
            id: 'a1',
            kind: 'screenshot',
            target: null,
            instruction: 'Accept the empty state in light and dark',
          },
          {
            id: 'a2',
            kind: 'document',
            target: 'README.md',
            instruction: 'Is this wording right for new users?',
          },
          {
            id: 'a3',
            kind: 'question',
            target: null,
            instruction: 'Should export be opt-in by default?',
          },
        ],
      },
    ]);
    const { revision } = showTicket(store, ticketId).ticket;
    ticketAction(store, ticketId, { action: 'edit', revision, body: 'No items any more.\n' });
    const plan = planJob(store, c.id);
    expect(plan.acceptance.map((i) => [i.id, i.kind, i.target, i.source, i.state])).toEqual([
      ['a1', 'screenshot', null, 'ticket', 'missing'],
      ['a2', 'document', 'README.md', 'ticket', 'missing'],
      ['a3', 'question', null, 'ticket', 'missing'],
    ]);
    expect(plan.acceptance[1]?.expected).toEqual([
      'acceptance/a2/README.md (a byte copy of README.md at HEAD)',
    ]);
    expect(plan.reason).toContain('a1 screenshot is missing');
    expect(plan.commands.join('\n')).toContain(
      `orch job artifact add ${c.id} acceptance/a1/<file>`,
    );

    // pr does not complete while an item is not produced for HEAD.
    expect(() => go(store, c, 'complete')).toThrow(
      /acceptance item\(s\) a1 \(screenshot\), a2 \(document\), a3 \(question\) are not produced for HEAD/,
    );
    expect(job(c).stage).toBe('pr');

    // Produce: refusals first, each naming what is wrong.
    const refused = (rel: string, bytes: Buffer | string, why: RegExp) => {
      expect(() => produce(c, rel, Buffer.from(bytes))).toThrow(ValidationError);
      expect(() => produce(c, rel, Buffer.from(bytes))).toThrow(why);
    };
    writeFileSync(join(c.wt, 'dirty.txt'), 'x');
    refused('acceptance/a1/light.png', PNG, /uncommitted changes/);
    rmSync(join(c.wt, 'dirty.txt'));
    refused('acceptance/a9/light.png', PNG, /has no acceptance item a9/);
    refused('acceptance/a1/light.gif', PNG, /a screenshot is a \.png/);
    refused('acceptance/a1/sub/light.png', PNG, /acceptance\/<item>\/<file>/);
    refused('acceptance/notes.md', 'x', /acceptance\/<item>\/<file>/);
    refused('acceptance/a2/README.md', '# Other\n', /differs from README\.md at HEAD/);
    refused(
      'acceptance/a2/GUIDE.md',
      '# Export\n\nNew wording.\n',
      /a document copy keeps its name/,
    );
    refused('acceptance/a3/answer.md', '## Proposed answer\n\nYes.\n', /"Evidence"/);
    refused('acceptance/a3/notes.md', ANSWER, /a question is answered in answer\.md/);
    // Over the cap (a sparse file: only its size is read).
    mkdirSync(join(c.dir, 'acceptance', 'a1'), { recursive: true });
    writeFileSync(join(c.dir, 'acceptance', 'a1', 'big.png'), '');
    truncateSync(join(c.dir, 'acceptance', 'a1', 'big.png'), MAX_ACCEPTANCE_BYTES + 1);
    expect(() => register(c, 'acceptance/a1/big.png')).toThrow(/larger than 50 MB/);
    rmSync(join(c.dir, 'acceptance', 'a1', 'big.png'));
    // A link that leaves the artifact directory.
    const outside = tempDir('orch-outside-');
    writeFileSync(join(outside, 'light.png'), PNG);
    rmSync(join(c.dir, 'acceptance', 'a1'), { recursive: true, force: true });
    symlinkSync(outside, join(c.dir, 'acceptance', 'a1'), 'junction');
    expect(() => register(c, 'acceptance/a1/light.png')).toThrow(/not a link out/);
    rmSync(join(c.dir, 'acceptance', 'a1'), { recursive: true, force: true });
    expect(() => register(c, '../acceptance/a1/light.png')).toThrow(/must be inside/);
    expect(listArtifacts(store.db, c.id).filter((a) => a.path.startsWith('acceptance/'))).toEqual(
      [],
    );

    // Registered: bytes, a hash over the bytes, and the head.
    const sha = head(c.wt);
    const row = produce(c, 'acceptance/a1/light.png', PNG);
    expect(row).toMatchObject({
      path: 'acceptance/a1/light.png',
      bytes: PNG.length,
      sha256: createHash('sha256').update(PNG).digest('hex'),
      head: sha,
      marker: null,
    });
    // A Markdown artifact outside acceptance/ is hashed and ruled as before.
    const pr = listArtifacts(store.db, c.id).find((a) => a.path === 'pr.md');
    expect(pr?.sha256).toBe(
      createHash('sha256')
        .update(readFileSync(prFile(c), 'utf8'))
        .digest('hex'),
    );
    expect(() => go(store, c, 'complete')).toThrow(/a2 \(document\), a3 \(question\) are not/);
    produce(c, 'acceptance/a2/README.md', readFileSync(join(c.wt, 'README.md')));
    produce(c, 'acceptance/a3/answer.md', ANSWER);
    expect(planJob(store, c.id).acceptance.map((i) => i.state)).toEqual([
      'pending',
      'pending',
      'pending',
    ]);

    // Complete pr and ci: the job is completed, the PR ready, and the merge refused.
    toCompleted(c);
    const blocked = mergeJob(store, c.id, { session: 'orch-merge-test' });
    expect(blocked).toMatchObject({
      outcome: 'blocked',
      code: 'awaiting-acceptance',
      reason: '3 items await acceptance (a1 pending, a2 pending, a3 pending)',
    });
    // `orch job merge` prints that and exits 1; `orch job show --json` lists the items.
    expect(formatMerge(blocked)).toContain('BLOCKED (awaiting-acceptance): 3 items await');
    expect(mergeExitCode(blocked)).toBe(1);
    const shown = runJob(store, ['show', c.id], {}) as { acceptance: AcceptanceView };
    expect(
      shown.acceptance.items.map((i) => [i.id, i.kind, i.target, i.source, i.state, i.expected]),
    ).toEqual([
      ['a1', 'screenshot', null, 'ticket', 'pending', planJob(store, c.id).acceptance[0]?.expected],
      [
        'a2',
        'document',
        'README.md',
        'ticket',
        'pending',
        planJob(store, c.id).acceptance[1]?.expected,
      ],
      ['a3', 'question', null, 'ticket', 'pending', planJob(store, c.id).acceptance[2]?.expected],
    ]);
    expect(() => dashboardAction(store, c.id, { action: 'merge', force: true })).toThrow(
      /3 items await acceptance/,
    );
    expect(job(c).prState).toBe('ready');
    const view = detail(store, c.id).acceptance;
    expect(view).toMatchObject({ jobId: c.id, head: sha, awaiting: 3, open: true });
    expect(view?.items[0]?.files[0]).toMatchObject({
      name: 'light.png',
      url: `/api/jobs/${c.id}/artifacts/acceptance/a1/light.png`,
      mime: 'image/png',
      show: 'image',
      variant: 'light',
    });
    expect(view?.items[1]?.diff).toBe(true);
    expect(detail(store, c.id).contents['acceptance/a1/light.png']).toBeUndefined();
    expect(showTicket(store, ticketId).acceptance?.jobId).toBe(c.id);
    expect(planJob(store, c.id).reason).toContain('3 items await acceptance');

    // Accept: needs the item and the digest shown; a digest that is not current is refused.
    const accept = (item: string, digest: string | undefined) =>
      dashboardAction(store, c.id, { action: 'accept-item', item, digest, reason: 'looks right' });
    expect(() => accept('a1', undefined)).toThrow(/needs the item and the digest/);
    expect(() => accept('a1', 'f'.repeat(64))).toThrow(/changed since it was shown/);
    expect(() => accept('a7', 'f'.repeat(64))).toThrow(/has no acceptance item a7/);
    for (const i of view?.items ?? []) accept(i.id, i.digest ?? undefined);
    expect(events(c, 'acceptance.decided').map((e) => [e.actor, e.payload])).toEqual(
      (view?.items ?? []).map((i) => [
        'dashboard',
        {
          item: i.id,
          kind: i.kind,
          decision: 'accept',
          digest: i.digest,
          head: sha,
          note: 'looks right',
          source: 'dashboard',
        },
      ]),
    );
    expect(detail(store, c.id).acceptance).toMatchObject({ awaiting: 0, waiting: null });

    // Merge: nothing waits any more.
    expect(mergeJob(store, c.id, { session: 'orch-merge-test' })).toMatchObject({
      outcome: 'merged',
      verified: true,
    });
    expect(showTicket(store, ticketId).ticket.status).toBe('done');
    const receipt = buildReceipt(store, job(c));
    expect(receipt.acceptance?.items.map((i) => [i.id, i.state])).toEqual([
      ['a1', 'accepted'],
      ['a2', 'accepted'],
      ['a3', 'accepted'],
    ]);
    const text = receiptMarkdown(receipt);
    expect(text).toContain('### Acceptance');
    expect(text).toContain('- a1 (screenshot) accepted at this head: Accept the empty state');
    expect(text).toMatch(
      /- a2 \(document\) accepted by dashboard at \S+: evidence `[0-9a-f]{12}`, head `[0-9a-f]{7}`; note: looks right/,
    );
    // Evidence is never resynced on a finished job: only `artifact add` binds it to a commit.
    expect(() =>
      resyncArtifact(store, c.id, 'acceptance/a1/light.png', { session: 'orch-resync-test' }),
    ).toThrow(/acceptance evidence.*never resynced/);
    // A merged job's items are no longer decided.
    expect(() => accept('a1', view?.items[0]?.digest ?? undefined)).toThrow(/has a merged PR/);
  });

  it('an item that cannot be produced ends in needs-human, with the item in the brief', () => {
    const { c } = inPr('## Acceptance items\n\n- video: The export flow, start to finish\n');
    expect(() => go(store, c, 'complete')).toThrow(/a1 \(video\) are not produced for HEAD/);
    go(store, c, 'escalate', 'acceptance item a1 (video): no recorder on this machine');
    expect(job(c)).toMatchObject({ stage: 'needs-human', returnStage: 'pr' });
    const view = needsHuman(store, job(c));
    expect(view?.brief.reason).toBe('acceptance item a1 (video): no recorder on this machine');
    expect(view?.brief.acceptance).toEqual(['a1 missing: video: The export flow, start to finish']);
    expect(detail(store, c.id).brief?.acceptance).toEqual(view?.brief.acceptance);
    expect(detail(store, c.id).acceptance?.items[0]?.state).toBe('missing');
    // A job without items is untouched by any of this.
    const plain = inPr('No items.\n');
    expect(planJob(store, plain.c.id).acceptance).toEqual([]);
    expect(detail(store, plain.c.id).acceptance).toBeNull();
    toCompleted(plain.c);
    expect(mergeJob(store, plain.c.id, { session: 'orch-merge-test' }).outcome).toBe('merged');
  });

  it('a ticket whose stored section does not parse gets no job', () => {
    const id = addTicket(store, { title: 'Old ticket', repo: clone }).id;
    // A body stored before the section was validated: written past `orch ticket edit`.
    store.db.update(tickets).set({ body: BAD_BODY }).where(eq(tickets.id, id)).run();
    expect(() => startFast(store, clone, id)).toThrow(
      /Ticket 0001 cannot get a job: .*unknown kind "poem".*Nothing was created/,
    );
    expect(showTicket(store, id)).toMatchObject({ jobs: [], ticket: { status: 'open' } });
  });
});
