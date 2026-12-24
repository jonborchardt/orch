/**
 * The merge receipt (ticket 0155): one summary of recorded evidence, written into the PR body when
 * the ci stage completes and shown on the ticket's detail. Read-only; it decides nothing.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { ticketKey } from '../src/core/tickets.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { resumeFactoryJob } from '../src/ops/factory.ts';
import { ensureDraftPr, pushBranch } from '../src/ops/github.ts';
import { setMergeAuthorization } from '../src/ops/merge.ts';
import { buildReceipt, receiptMarkdown, receiptSummary } from '../src/ops/receipt.ts';
import { addTicket, showTicket, type TicketDetail } from '../src/ops/tickets.ts';
import { startServer } from '../src/server/http.ts';
import { appendEvent } from '../src/storage/events.ts';
import { claimJob, getJob, recordMerge } from '../src/storage/jobs.ts';
import { events } from '../src/storage/schema.ts';
import { checks, clone, job, reconcile, run, shim, store } from './ci-fixture.ts';
import {
  add,
  type Ctx,
  go,
  head,
  prBody,
  prFile,
  SESSION,
  start,
  toCi,
  toPr,
  toReview,
  verdict,
} from './drive.ts';
import { gitIn, json, orch, SHIM_TREE, tempDir, TREE_MATCHES, writeArtifact } from './helpers.ts';

const markdown = (id: string) => receiptMarkdown(buildReceipt(store, getJob(store.db, id)));
const prBodyOnGitHub = () => (shim.read().prs[0] as { body: string }).body;
/** The role names the receipt's Models section lists, in order. */
const modelRoles = (md: string) =>
  (md.split('### Models\n\n')[1]?.split('\n\n')[0] ?? '')
    .split('\n')
    .map((l) => /^- ([a-z-]+): /.exec(l)?.[1] ?? l);

/** A full job for a new ticket, claimed, driven to ci with passing checks for its head. */
function ticketJobAtCi(): { c: Ctx; ticket: number; sha: string } {
  const ticket = addTicket(store, { title: 'Export CSV', repo: clone }).id;
  const { job: j } = dispatchJob(store, { ticket, session: SESSION, cwd: clone });
  const r = resumeFactoryJob(store, j.id, { source: 'cli', session: SESSION });
  const c = { id: j.id, token: r.token, dir: r.plan.artifactDir, wt: r.job.worktreePath ?? '' };
  toCi(store, c);
  const sha = head(c.wt);
  checks(sha, [run('test', 'success')]);
  return { c, ticket, sha };
}

describe('merge receipt', () => {
  it('completing ci writes pr.md plus the collapsed receipt into the PR body, and the ticket shows it (AC1, AC3, AC4, AC6; ticket 0464)', async () => {
    const { c, ticket, sha } = ticketJobAtCi();
    expect(showTicket(store, ticket).receipt).toBeNull();
    const prMdBefore = readFileSync(join(c.dir, 'pr.md'), 'utf8');

    const r = reconcile(c);
    expect(r).toMatchObject({ action: 'complete', receipt: 'updated', receiptError: null });
    expect(job(c).stage).toBe('completed');
    const prMd = readFileSync(join(c.dir, 'pr.md'), 'utf8').trimEnd();
    const body = prBodyOnGitHub();
    expect(body).toContain('## Merge receipt');
    // Ticket 0464: the receipt is collapsed under its one-line summary, SHAs as <code>.
    const line = `Merge receipt: verified \`${sha.slice(0, 7)}\`, 1 check passed, 1 review round`;
    expect(receiptSummary(buildReceipt(store, job(c)))).toBe(line);
    // Ticket 0466 AC6: header line of recorded evidence, What needs you, pr.md, then the receipt.
    // The diff size is Git's numstat for the job's change (one new one-line file).
    const base = buildReceipt(store, job(c)).diff;
    expect(base).toEqual({ files: 1, added: 1, deleted: 0 });
    expect(gitIn(clone, 'diff', '--numstat', `main...${sha}`, '--')).toBe('1\t0\tsrc/export.ts');
    expect(body).toBe(
      `**Ticket ${ticketKey(ticket)}** · job \`${c.id}\` · verified at \`${sha.slice(0, 7)}\` · ` +
        `1 file, +1/−0\n\n## What needs you\n\n` +
        `The merge is left to a person for this repository: Merge on the dashboard.\n\n` +
        `${prMd}\n\n<details>\n<summary>Merge receipt: verified <code>${sha.slice(0, 7)}</code>, ` +
        `1 check passed, 1 review round</summary>\n\n${markdown(c.id)}\n</details>\n`,
    );
    expect(body.match(/<\/?details>/g)).toEqual(['<details>', '</details>']);
    expect(readFileSync(join(c.dir, 'ci', 'pr-body.md'), 'utf8')).toBe(body);
    expect(readFileSync(join(c.dir, 'pr.md'), 'utf8')).toBe(prMdBefore);
    expect(body).toContain(`Verified commit: \`${sha}\``);

    const md = markdown(c.id);
    expect(md).toContain(`Verified commit: \`${sha}\``);
    expect(md).toMatch(/- check: passed, \d+\.\d s/);
    expect(md).toContain('- Round 1: ');
    for (const reviewer of ['security', 'correctness', 'code-quality']) {
      expect(md).toContain(`${reviewer} pass`);
    }
    const j = job(c);
    expect(md).toContain(
      `Review rounds ${String(j.round)}/${String(j.maxRounds)}, CI repairs 0/${String(j.maxCiRepairs)}, CI re-runs 0`,
    );
    // The job changed src/export.ts only: nothing sensitive.
    expect(md).toContain('- Sensitive changes: none');
    expect(md).toContain('Not merged.');
    expect(md).not.toMatch(/<details>|<summary>/);
    // Only the roles that ran: no UI reviewer, no fast builder.
    expect(modelRoles(md)).toEqual([
      'spec-writer',
      'spec-challenger',
      'builder',
      'simplifier',
      'security',
      'correctness',
      'code-quality',
      'approver',
    ]);
    const shown = { jobId: c.id, markdown: md, summary: line };
    expect(showTicket(store, ticket).receipt).toEqual(shown);
    const cli = orch(store.home, tempDir(), ['--json', 'ticket', 'show', String(ticket)]);
    expect(json<TicketDetail>(cli).receipt).toEqual(shown);
    const server = await startServer({ store, port: 0, webRoot: tempDir('orch-web-') });
    try {
      const res = await fetch(new URL(`/api/tickets/${String(ticket)}`, server.url), {
        headers: { Connection: 'close' },
      });
      expect(((await res.json()) as TicketDetail).receipt).toEqual(shown);
    } finally {
      await server.close();
    }

    // Once merged, the receipt carries the merge evidence.
    const { token } = claimJob(store, c.id, { session: SESSION });
    const mergeCommit = gitIn(clone, 'rev-parse', 'HEAD');
    recordMerge(
      store,
      c.id,
      { token },
      {
        head: sha,
        mergeCommit,
        verified: true,
        reason: null,
        ...TREE_MATCHES,
        baseSha: 'b'.repeat(40),
      },
    );
    expect(showTicket(store, ticket).receipt?.summary).toBe(
      `${line}, merged as \`${mergeCommit.slice(0, 7)}\``,
    );
    const merged = showTicket(store, ticket).receipt?.markdown ?? '';
    expect(merged).toContain(
      `Merged head \`${sha}\`, merge commit \`${mergeCommit}\`, verified: yes`,
    );
    expect(merged).toContain(`- Verified head: \`${sha}\`, tree \`${SHIM_TREE}\``);
    expect(merged).toContain(
      `- Merge commit: \`${mergeCommit}\`, base \`${'b'.repeat(40)}\`, tree \`${SHIM_TREE}\``,
    );
    expect(merged).toContain('- Trees match: yes');
    expect(merged).toContain('Assurance detected: ');
    expect(merged).not.toContain('Not merged.');
  });

  it('a pr.md from the old template publishes verbatim under the header, opted in (ticket 0466 AC10)', () => {
    setMergeAuthorization(store, clone, true);
    try {
      const ticket = addTicket(store, { title: 'Old template', repo: clone }).id;
      const { job: j } = dispatchJob(store, { ticket, session: SESSION, cwd: clone });
      const r = resumeFactoryJob(store, j.id, { source: 'cli', session: SESSION });
      const c = { id: j.id, token: r.token, dir: r.plan.artifactDir, wt: r.job.worktreePath ?? '' };
      toPr(store, c);
      const old = prBody(store, c).replace(
        '# PR\n',
        `# Old template\n\nFactory job \`${c.id}\` on \`branch\` → \`main\`. Spec, build notes, ` +
          `and reviews are in the job's artifact directory.\n`,
      );
      pushBranch(store, c.id, { token: c.token });
      writeArtifact(c.dir, 'pr.md', old);
      ensureDraftPr(store, c.id, { token: c.token, bodyFile: prFile(c) });
      add(store, c, 'pr.md', old, true);
      go(store, c, 'complete');
      go(store, c, 'start');
      const sha = head(c.wt);
      checks(sha, [run('test', 'success')]);
      expect(reconcile(c)).toMatchObject({ action: 'complete', receiptError: null });
      const body = prBodyOnGitHub();
      expect(body).toBe(
        `**Ticket ${ticketKey(ticket)}** · job \`${c.id}\` · verified at \`${sha.slice(0, 7)}\` · ` +
          `1 file, +1/−0\n\n## What needs you\n\nNothing: orch merges this once CI passes.\n\n` +
          `${old.trimEnd()}\n\n<details>\n<summary>Merge receipt: verified <code>${sha.slice(0, 7)}</code>, ` +
          `1 check passed, 1 review round</summary>\n\n${markdown(c.id)}\n</details>\n`,
      );
      expect(readFileSync(join(c.dir, 'pr.md'), 'utf8')).toBe(old);
    } finally {
      setMergeAuthorization(store, clone, false);
    }
  });

  it('states the assurance level in exactly one sentence, and unknown values as unknown (ticket 0276 AC7)', () => {
    const c = start(store, clone);
    const base = buildReceipt(store, getJob(store.db, c.id));
    const facts = {
      head: 'a'.repeat(40),
      mergeCommit: 'c'.repeat(40),
      verified: false,
      verifiedHead: 'a'.repeat(40),
      verifiedTree: 'd'.repeat(40),
      baseSha: 'b'.repeat(40),
      mergedTree: 'e'.repeat(40),
      treeMatches: false,
    };
    const level = (md: string) => md.split('\n').filter((l) => l.startsWith('Assurance '));

    const prevented = receiptMarkdown({ ...base, merge: { ...facts, assurance: 'prevented' } });
    expect(level(prevented)).toEqual([
      'Assurance prevented: the base branch required an up-to-date head, so the merged tree was the checked one.',
    ]);
    expect(prevented).toContain(
      `- Verified head: \`${'a'.repeat(40)}\`, tree \`${'d'.repeat(40)}\``,
    );
    expect(prevented).toContain(
      `- Merge commit: \`${'c'.repeat(40)}\`, base \`${'b'.repeat(40)}\`, tree \`${'e'.repeat(40)}\``,
    );
    expect(prevented).toContain('- Trees match: no');

    const detected = receiptMarkdown({ ...base, merge: { ...facts, assurance: 'detected' } });
    expect(level(detected)).toEqual([
      'Assurance detected: nothing prevented the base from moving before the merge, so the merged tree was compared with the verified one after it.',
    ]);

    const legacy = receiptMarkdown({
      ...base,
      merge: {
        head: null,
        mergeCommit: 'c'.repeat(40),
        verified: true,
        verifiedHead: null,
        verifiedTree: null,
        baseSha: null,
        mergedTree: null,
        treeMatches: null,
        assurance: null,
      },
    });
    expect(legacy).toContain('- Verified head: unknown, tree unknown');
    expect(legacy).toContain(`- Merge commit: \`${'c'.repeat(40)}\`, base unknown, tree unknown`);
    expect(legacy).toContain('- Trees match: unknown');
    expect(level(legacy)).toEqual([
      'Assurance not recorded: this merge was recorded before orch compared trees.',
    ]);
  });

  it('the summary line is a pure function of the receipt (ticket 0464 AC4)', () => {
    const base = buildReceipt(store, getJob(store.db, start(store, clone).id));
    // A job that only started: nothing verified, no role ran yet.
    expect(receiptSummary(base)).toBe(
      'Merge receipt: no verified commit, 0 checks passed, 0 review rounds',
    );
    expect(receiptMarkdown(base)).toContain('### Models\n\nNone.\n');
    const check = (status: string) => ({ id: 'check', status, durationMs: 1 });
    const review = (round: number, reviewer: string) => ({
      round,
      reviewer,
      verdict: 'pass',
      model: null,
      sameAsAuthor: null,
      carriedFromRound: null,
      carriedFromHead: null,
    });
    const merge = {
      head: null,
      mergeCommit: null,
      verified: null,
      verifiedHead: null,
      verifiedTree: null,
      baseSha: null,
      mergedTree: null,
      treeMatches: null,
      assurance: null,
    };
    expect(
      receiptSummary({
        ...base,
        verifiedHead: 'a'.repeat(40),
        checks: [check('passed'), check('failed'), check('passed')],
        reviews: [review(1, 'security'), review(1, 'correctness'), review(2, 'security')],
        merge,
      }),
    ).toBe('Merge receipt: verified `aaaaaaa`, 2 of 3 checks passed, 2 review rounds, merged');
    expect(
      receiptSummary({
        ...base,
        verifiedHead: 'a'.repeat(40),
        checks: [check('passed'), check('passed')],
        merge: { ...merge, mergeCommit: 'c'.repeat(40) },
      }),
    ).toBe(
      'Merge receipt: verified `aaaaaaa`, 2 checks passed, 0 review rounds, merged as `ccccccc`',
    );
  });

  it('a failed PR body write leaves the completed job as it is and reports the error (AC5)', () => {
    const { c, sha } = ticketJobAtCi();
    shim.write({ fail: 'pr edit' });
    const r = reconcile(c);
    expect(r).toMatchObject({ action: 'complete', receipt: 'failed' });
    expect(r.receiptError).toContain('simulated failure');
    expect(job(c)).toMatchObject({
      stage: 'completed',
      status: 'completed',
      ciStatus: 'passing',
      ciHead: sha,
      prState: 'ready',
      ownerToken: null,
    });
    expect(prBodyOnGitHub()).not.toContain('## Merge receipt');
  });

  it('lists human decisions with their reasons and targets (AC2)', () => {
    const c = start(store, clone);
    const at = new Date().toISOString();
    const seed = (type: string, payload: Record<string, unknown>, actor: string) =>
      appendEvent(store.db, c.id, type, payload, actor, at);
    seed('job.blocked', { from: 'review', reason: 'Round budget spent' }, SESSION);
    seed('job.resumed', { to: 'build', maxRounds: 4 }, 'jon');
    seed('job.blocked', { from: 'ci', reason: 'No required checks are configured' }, SESSION);
    seed('job.resumed', { to: 'completed' }, 'jon');
    seed(
      'job.completed',
      { acceptedByHuman: true, reason: 'CI is not set up for this repo', ciStatus: 'none' },
      'jon',
    );
    const md = markdown(c.id);
    expect(md).toContain('- Blocked in review: Round budget spent; resumed to build by jon');
    expect(md).toContain(
      '- Blocked in ci: No required checks are configured; resumed to completed by jon',
    );
    expect(md).toContain('- Delivery accepted by jon: CI is not set up for this repo (CI none)');
    // Nothing verified, nothing merged: said plainly.
    expect(md).toContain('Verified commit: unknown');
    expect(md).toContain('No verification run recorded for this commit.');
    expect(md).toContain('Not merged.');
  });

  it('shows the drawn model of each role that ran and each review, or "not recorded" (tickets 0168 AC8, 0464)', () => {
    writeFileSync(
      join(store.paths.config, 'factory.json'),
      JSON.stringify({ models: { builder: 'opus', security: 'opus', correctness: 'sonnet' } }),
    );
    const c = start(store, clone);
    toReview(store, c);
    go(store, c, 'start');
    verdict(store, c, 'security');
    verdict(store, c, 'correctness');
    const r = buildReceipt(store, getJob(store.db, c.id));
    expect(r.models?.['builder']).toEqual({ model: 'opus' });
    expect(r.models?.['correctness']).toEqual({ model: 'sonnet', sameAsAuthor: false });
    expect(r.reviews).toContainEqual(
      expect.objectContaining({ reviewer: 'security', model: 'opus', sameAsAuthor: true }),
    );
    const md = receiptMarkdown(r);
    expect(md).toContain('### Models');
    expect(md).toContain('- builder: opus\n');
    expect(md).toContain('- spec-challenger: sonnet, same as author: no');
    expect(md).toContain('security pass (opus, same as author: yes)');
    expect(md).toContain('correctness pass (sonnet, same as author: no)');
    // In review, before a decision: the roles with evidence so far, in the draw's order.
    expect(modelRoles(md)).toEqual([
      'spec-writer',
      'spec-challenger',
      'builder',
      'simplifier',
      'security',
      'correctness',
    ]);
    // A UI reviewer is listed once it has a review row.
    verdict(store, c, 'ux');
    expect(modelRoles(markdown(c.id))).toEqual([
      'spec-writer',
      'spec-challenger',
      'builder',
      'simplifier',
      'security',
      'correctness',
      'ux',
    ]);

    // A job from before pools: no event, null review columns.
    const legacy = start(store, clone, 'Legacy job');
    store.db
      .delete(events)
      .where(and(eq(events.jobId, legacy.id), eq(events.type, 'models.drawn')))
      .run();
    toReview(store, legacy);
    go(store, legacy, 'start');
    verdict(store, legacy, 'security');
    const old = buildReceipt(store, getJob(store.db, legacy.id));
    expect(old.models).toBeNull();
    expect(old.reviews[0]).toMatchObject({ model: null, sameAsAuthor: null });
    const oldMd = receiptMarkdown(old);
    expect(oldMd).toContain('### Models\n\nNot recorded.');
    expect(oldMd).toContain('security pass (model not recorded, same as author: not recorded)');
  });
});
