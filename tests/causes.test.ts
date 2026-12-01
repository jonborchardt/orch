/**
 * Blame-inferred causes (ticket 0274): a real temporary repository whose earlier jobs were merged
 * by `--no-ff` merge commits recorded through `recordMerge`, then fixes of bug tickets on branches
 * off `main`. `tests/job-merge.test.ts` covers the call from `mergeJob` and its failure path.
 */
import { rmSync } from 'node:fs';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { classifyPath } from '../src/core/sensitive.ts';
import { rankCauses } from '../src/core/tickets.ts';
import { inferCauses } from '../src/ops/causes.ts';
import { addTicket, ticketAction } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { claimJob, createJob, getJob, recordMerge } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { listCauses } from '../src/storage/tickets.ts';
import { commitFile, gitIn, makeRepo, type TempStore, tempStore, TREE_MATCHES } from './helpers.ts';

let store: TempStore;
let repo: string;
let n = 0;
/** The earlier jobs, each of which added `src/<name>.ts` (lines `<name>1`...) through a merge. */
const earlier: Record<string, string> = {};

const lines = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${name}${String(i + 1)}\n`).join('');
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);

function job(ticketId?: number): { id: string; token: string } {
  n += 1;
  const j = createJob(store, {
    title: 'J',
    description: 'd',
    repo: 'github.com/acme/alpha',
    repoPath: repo,
    baseBranch: 'main',
    ticketId,
  });
  const prUrl = `https://github.com/acme/alpha/pull/${String(n)}`;
  store.db.update(jobs).set({ prUrl }).where(eq(jobs.id, j.id)).run();
  return { id: j.id, token: claimJob(store, j.id, { session: 's' }).token };
}

/** Commit `files` on a new branch off main; returns the base and the branch head. */
function branch(files: Record<string, string>): { baseSha: string; head: string } {
  const baseSha = gitIn(repo, 'rev-parse', 'main');
  gitIn(repo, 'checkout', '-q', '-b', `b${String(++n)}`, 'main');
  let head = baseSha;
  for (const [rel, body] of Object.entries(files)) head = commitFile(repo, rel, body);
  gitIn(repo, 'checkout', '-q', 'main');
  return { baseSha, head };
}

/** A job whose branch was merged into main by a merge commit, recorded as verified. */
function mergedJob(files: Record<string, string>): string {
  const { baseSha, head } = branch(files);
  gitIn(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-ff', head);
  const j = job();
  const mergeCommit = gitIn(repo, 'rev-parse', 'HEAD');
  const m = { head, mergeCommit, verified: true, reason: null, ...TREE_MATCHES, baseSha };
  recordMerge(store, j.id, { token: j.token }, m);
  return j.id;
}

const bug = () => addTicket(store, { title: 'Bug', type: 'bug', repo }).id;

/** Run the inference for a fix of `ticket` that commits `files`; returns its job and event. */
function fix(ticket: number, files: Record<string, string>) {
  const j = job(ticket);
  inferCauses(store, getJob(store.db, j.id), branch(files), j.token);
  const events = listEvents(store.db, j.id, 100).filter((e) => e.type.startsWith('cause.'));
  expect(events.map((e) => e.type)).toEqual(['cause.inferred']);
  return { payload: events[0]?.payload ?? {}, causes: listCauses(store.db, { corrects: ticket }) };
}

beforeAll(() => {
  store = tempStore();
  repo = makeRepo();
  commitFile(repo, 'src/base.ts', lines('base', 3));
  earlier['a'] = mergedJob({ 'src/a.ts': lines('a', 5), 'tests/a.test.ts': lines('t', 3) });
  for (const name of ['b', 'c', 'd']) {
    earlier[name] = mergedJob({ [`src/${name}.ts`]: lines(name, 3) });
  }
  pause(); // a cause's job merged strictly before the bug ticket was created
});
afterAll(() => {
  store.cleanup();
  rmSync(repo, { recursive: true, force: true });
});

describe('pure rules', () => {
  it('tells test paths from the rest with the sensitive-path rule', () => {
    const isTestPath = (p: string) => classifyPath(p)?.kind === 'tests';
    for (const p of [
      'tests/a.ts',
      'src/test/a.ts',
      'a/__tests__/b.js',
      'e2e/x.ts',
      'src/a.test.ts',
      'a.spec.tsx',
      'web\\tests\\a.ts',
      'spec/a.rb',
      'pkg/a_test.go',
    ]) {
      expect([p, isTestPath(p)]).toEqual([p, true]);
    }
    for (const p of ['src/a.ts', 'src/testing.ts', 'latest/a.ts', 'src/contest.ts', 'test']) {
      expect([p, isTestPath(p)]).toEqual([p, false]);
    }
  });

  it('ranks by line count, ties by job id, and keeps three', () => {
    const counts = new Map([
      ['job-c', 1],
      ['job-b', 5],
      ['job-d', 1],
      ['job-a', 1],
    ]);
    expect(rankCauses(counts)).toEqual([
      { job: 'job-b', lines: 5 },
      { job: 'job-a', lines: 1 },
      { job: 'job-c', lines: 1 },
    ]);
    expect(rankCauses(new Map())).toEqual([]);
  });
});

describe('inferCauses', () => {
  it('records one inferred cause on the job whose lines the fix changed (AC1)', () => {
    const t = bug();
    const { payload, causes } = fix(t, {
      'src/a.ts': 'a1 fixed\na3\na4\na5\n', // a1 modified, a2 deleted
      'src/b.ts': lines('b', 3) + 'more\n', // added lines name nobody
      'tests/a.test.ts': 'rewritten\n', // test lines are not counted
    });
    expect(causes).toMatchObject([
      { jobId: earlier['a'], status: 'inferred', basis: 'blame: 2 lines', recordedBy: 'orch' },
    ]);
    expect(causes).toHaveLength(1);
    expect(payload).toMatchObject({
      ticketId: t,
      candidates: [{ job: earlier['a'], lines: 2, recorded: true }],
    });
    expect(payload['reason']).toBeUndefined();
  });

  it('orders candidates by line count and records at most three (AC2)', () => {
    const t = bug();
    const { payload, causes } = fix(t, {
      'src/a.ts': lines('a', 4), // 1 line
      'src/b.ts': 'b3\n', // 2 lines
      'src/c.ts': lines('c', 2), // 1 line
      'src/d.ts': lines('d', 2), // 1 line
    });
    const tied = [earlier['a'], earlier['c'], earlier['d']].sort().slice(0, 2);
    const expected = [
      { job: earlier['b'], lines: 2, recorded: true },
      ...tied.map((id) => ({ job: id, lines: 1, recorded: true })),
    ];
    expect(payload['candidates']).toEqual(expected);
    expect(causes.map((c) => c.jobId).sort()).toEqual(expected.map((c) => c.job).sort());
    expect(causes.every((c) => c.status === 'inferred')).toBe(true);
    expect(causes.find((c) => c.jobId === earlier['b'])?.basis).toBe('blame: 2 lines');
    expect(causes.find((c) => c.jobId === tied[0])?.basis).toBe('blame: 1 line');
  });

  it('names nobody for lines no recorded merge brought in (AC3)', () => {
    const t = bug();
    const { payload, causes } = fix(t, { 'src/base.ts': 'base1\n' });
    expect(causes).toEqual([]);
    expect(payload).toMatchObject({
      candidates: [],
      reason: expect.stringMatching(/recorded merge/) as string,
    });
  });

  it('says so when the fix only adds lines or only touches test files (AC4)', () => {
    const added = fix(bug(), { 'src/a.ts': lines('a', 5) + 'a6\n', 'src/new.ts': 'x\n' });
    expect(added.causes).toEqual([]);
    expect(added.payload).toMatchObject({ candidates: [], reason: 'the fix only adds lines' });

    mergedJob({ 'src/logo.bin': 'a\0b\n' });
    const binary = fix(bug(), { 'src/logo.bin': 'c\0d\n' });
    expect(binary.causes).toEqual([]);
    expect(binary.payload).toMatchObject({
      candidates: [],
      reason: 'the fix only adds lines or changes binary files',
    });

    // A base or head that is not a full commit id never reaches Git.
    const odd = job(bug());
    inferCauses(store, getJob(store.db, odd.id), { baseSha: '--all', head: 'main' }, odd.token);
    const failed = listEvents(store.db, odd.id, 100).filter((e) => e.type.startsWith('cause.'));
    expect(failed.map((e) => e.type)).toEqual(['cause.inference-failed']);
    expect(failed[0]?.payload['error']).toMatch(/not a commit id/);

    const tests = fix(bug(), { 'tests/a.test.ts': 't1\n' });
    expect(tests.causes).toEqual([]);
    expect(tests.payload).toMatchObject({
      candidates: [],
      reason: 'the fix only changes lines in test files',
    });
  });

  it('skips a pair that has a cause and a job merged after the ticket was filed (AC5)', () => {
    const t = bug();
    ticketAction(store, t, { action: 'cause-add', job: earlier['a'], status: 'rejected' });
    pause();
    const late = mergedJob({ 'src/late.ts': lines('late', 2) });
    const { payload, causes } = fix(t, { 'src/a.ts': 'a1\n', 'src/late.ts': 'late1\n' });
    expect(payload['candidates']).toEqual([
      {
        job: earlier['a'],
        lines: 4,
        recorded: false,
        reason: expect.stringMatching(/already has a cause/) as string,
      },
      {
        job: late,
        lines: 1,
        recorded: false,
        reason: expect.stringMatching(/did not merge before/) as string,
      },
    ]);
    expect(causes).toMatchObject([{ jobId: earlier['a'], status: 'rejected', basis: 'manual' }]);
    expect(causes).toHaveLength(1);
  });

  it('does nothing for a ticket that is not a bug, or no ticket', () => {
    const feature = addTicket(store, { title: 'F', repo }).id;
    for (const ticket of [feature, undefined]) {
      const j = job(ticket);
      const m = branch({ 'src/a.ts': 'a1\n' });
      inferCauses(store, getJob(store.db, j.id), m, j.token);
      expect(listEvents(store.db, j.id, 100).filter((e) => e.type.startsWith('cause.'))).toEqual(
        [],
      );
    }
    expect(listCauses(store.db, { corrects: feature })).toEqual([]);
  });
});
