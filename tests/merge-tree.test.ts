/**
 * After GitHub confirms a merge, `mergeJob` reads the merge commit and the verified head from
 * GitHub and compares their trees (ticket 0276): a match is verified, a mismatch or an unreadable
 * commit is recorded unverified and the ticket stays open; which protection applied is recorded as
 * `assurance`. The race is real here: the base moves on a real bare origin after the compare said
 * `behind_by: 0`, and the shim reports the real merge commit of that base and the verified head.
 * Uses tests/ci-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { mergeExitCode } from '../src/cli/job.ts';
import { mergeJob, setMergeAuthorization } from '../src/ops/merge.ts';
import { showTicket } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { advanceBase, clone, completed, job, shim, store } from './ci-fixture.ts';
import type { Ctx } from './drive.ts';
import { gitIn, SHIM_BASE_SHA, SHIM_TREE } from './helpers.ts';

const merge = (c: Ctx) => mergeJob(store, c.id, { session: 'merger' });
const merged = (c: Ctx) =>
  listEvents(store.db, c.id, 1000)
    .filter((e) => e.type === 'pr.merged' && e.payload['ok'] === true)
    .map((e) => e.payload);
const ticketStatus = (id: number) => showTicket(store, id).ticket.status;
const prBody = () => (shim.read().prs[0] as { body: string }).body;

/** GitHub's answer for `git/commits/<sha>`: the commit's real tree and parents in the clone. */
function reportCommit(sha: string): { tree: string; parents: string[] } {
  const [tree = '', ...parents] = gitIn(clone, 'log', '-1', '--format=%T %P', sha).split(' ');
  shim.write({
    api: {
      ...shim.read().api,
      [`repos/acme/alpha/git/commits/${sha}`]: {
        sha,
        tree: { sha: tree },
        parents: parents.map((p) => ({ sha: p })),
      },
    },
  });
  return { tree, parents };
}

/**
 * The race: the compare already answered `behind_by: 0` for `h1` (the shim's default), then the
 * base moves on origin, and GitHub's merge commit is the real merge of that moved base and `h1`.
 */
function baseMovesInTheWindow(h1: string): { tip: string; mergeSha: string } {
  advanceBase('docs/notes.md');
  const tip = gitIn(clone, 'rev-parse', 'HEAD');
  gitIn(clone, 'merge', '--no-ff', '-q', '-m', 'Merge pull request #1', h1);
  const mergeSha = gitIn(clone, 'rev-parse', 'HEAD');
  shim.write({ mergeOid: mergeSha });
  reportCommit(h1);
  reportCommit(mergeSha);
  return { tip, mergeSha };
}

describe('the merged tree is the verified tree', () => {
  it('a normal merge records the trees, the base, and the level, closes the ticket, and rewrites the PR body (AC1, AC8)', () => {
    const { c, h1, ticketId } = completed();

    const r = merge(c);

    expect(r).toMatchObject({
      outcome: 'merged',
      verified: true,
      treeMatches: true,
      baseSha: SHIM_BASE_SHA,
      assurance: 'detected',
    });
    expect(mergeExitCode(r)).toBe(0);
    expect(merged(c)[0]).toMatchObject({
      ok: true,
      head: h1,
      verifiedHead: h1,
      baseSha: SHIM_BASE_SHA,
      verifiedTree: SHIM_TREE,
      mergedTree: SHIM_TREE,
      treeMatches: true,
      assurance: 'detected',
      verified: true,
      base: 'main',
    });
    expect(ticketStatus(ticketId)).toBe('done');
    expect(r.reason).toContain('Removed the worktree');
    expect(job(c).worktreePath).toBeNull();

    const lines = ['- Trees match: yes', `tree \`${SHIM_TREE}\``, 'Assurance detected: '];
    for (const l of lines) expect(prBody()).toContain(l);
    expect(prBody()).not.toContain('Not merged.');
    const receipt = showTicket(store, ticketId).receipt?.markdown ?? '';
    for (const l of lines) expect(receipt).toContain(l);
  });

  it('a base that moved in the window is a mismatch: unverified, ticket open, exit 1; a repeat records nothing (AC2, AC3)', () => {
    const { c, h1, ticketId } = completed();
    const { tip, mergeSha } = baseMovesInTheWindow(h1);

    const r = merge(c);

    expect(r).toMatchObject({
      outcome: 'merged',
      verified: false,
      treeMatches: false,
      baseSha: tip,
      mergeCommit: mergeSha,
    });
    expect(mergeExitCode(r)).toBe(1);
    expect(r.reason).toContain(`run the base's checks on ${mergeSha}, or revert it`);
    expect(merged(c)).toHaveLength(1);
    expect(merged(c)[0]).toMatchObject({ verified: false, treeMatches: false, baseSha: tip });
    expect(ticketStatus(ticketId)).toBe('in-progress');
    // An unverified merge keeps its worktree, as before.
    expect(job(c).worktreePath).not.toBeNull();

    // Recorded evidence is final: no second event, no upgrade, the ticket stays open.
    const again = merge(c);
    expect(again).toMatchObject({ outcome: 'already_merged', verified: false, treeMatches: false });
    expect(merged(c)).toHaveLength(1);
    expect(ticketStatus(ticketId)).toBe('in-progress');
  });

  it('a merge commit GitHub cannot find is recorded unverified with treeMatches null (AC4)', () => {
    const { c, ticketId } = completed();
    shim.write({
      fail: `api repos/acme/alpha/git/commits/${'c'.repeat(40)}`,
      failMessage: 'gh: Not Found (HTTP 404)',
    });

    const r = merge(c);

    expect(r).toMatchObject({
      outcome: 'merged',
      verified: false,
      treeMatches: null,
      baseSha: null,
    });
    expect(r.reason).toContain('could not be read from GitHub');
    expect(merged(c)[0]).toMatchObject({
      verified: false,
      treeMatches: null,
      verifiedTree: SHIM_TREE,
    });
    expect(ticketStatus(ticketId)).toBe('in-progress');
  });

  it('a verified head GitHub cannot read is unverified too (AC4)', () => {
    const { c, h1, ticketId } = completed();
    shim.write({ api: { [`repos/acme/alpha/git/commits/${h1}`]: 'not json' } });

    const r = merge(c);

    expect(r).toMatchObject({ outcome: 'merged', verified: false, treeMatches: null });
    expect(r.reason).toContain('the verified head could not be read from GitHub');
    expect(ticketStatus(ticketId)).toBe('in-progress');
  });

  it('assurance is prevented under a strict rule, and a mismatch under it is still unverified (AC5)', () => {
    const { c, h1, ticketId } = completed();
    shim.write({ protection: { strict: true, contexts: ['test'] } });
    baseMovesInTheWindow(h1);

    const r = merge(c);

    expect(r).toMatchObject({ outcome: 'merged', assurance: 'prevented', verified: false });
    expect(ticketStatus(ticketId)).toBe('in-progress');
  });

  it.each([
    [
      'a strict required_status_checks rule',
      [
        {
          type: 'required_status_checks',
          parameters: { strict_required_status_checks_policy: true, required_status_checks: [] },
        },
      ],
      'prevented',
    ],
    ['a merge_queue rule', [{ type: 'merge_queue' }], 'prevented'],
    [
      'a non-strict rule',
      [{ type: 'required_status_checks', parameters: { required_status_checks: [] } }],
      'detected',
    ],
  ])('%s is %s (AC5)', (_name, rules, level) => {
    const { c } = completed();
    shim.write({ rules });
    expect(merge(c)).toMatchObject({ verified: true, assurance: level });
  });

  it('rule endpoints that fail are detected (AC5)', () => {
    const { c } = completed();
    shim.write({ fail: 'api repos/acme/alpha/rules' });
    expect(merge(c)).toMatchObject({ outcome: 'merged', verified: true, assurance: 'detected' });
  });

  it('a PR GitHub already merged gets the same check, without the opt-in (AC6)', () => {
    const matching = completed();
    setMergeAuthorization(store, clone, false);
    const pr = shim.read().prs;
    shim.write({
      prs: pr.map((p) => ({ ...p, state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } })),
    });

    expect(merge(matching.c)).toMatchObject({
      outcome: 'already_merged',
      verified: true,
      treeMatches: true,
    });
    expect(ticketStatus(matching.ticketId)).toBe('done');
  });

  it('a PR GitHub already merged with a different tree stays unverified (AC6)', () => {
    const { c, h1, ticketId } = completed();
    setMergeAuthorization(store, clone, false);
    const { mergeSha, tip } = baseMovesInTheWindow(h1);
    const pr = shim.read().prs;
    shim.write({ prs: pr.map((p) => ({ ...p, state: 'MERGED', mergeCommit: { oid: mergeSha } })) });

    expect(merge(c)).toMatchObject({
      outcome: 'already_merged',
      verified: false,
      treeMatches: false,
      baseSha: tip,
    });
    expect(ticketStatus(ticketId)).toBe('in-progress');
  });

  it('a failing PR body rewrite leaves the merge and its record as they are (AC8)', () => {
    const { c, ticketId } = completed();
    shim.write({ fail: 'pr edit' });

    expect(merge(c)).toMatchObject({ outcome: 'merged', verified: true, treeMatches: true });
    expect(merged(c)).toHaveLength(1);
    expect(ticketStatus(ticketId)).toBe('done');
    expect(job(c).prState).toBe('merged');
  });
});
