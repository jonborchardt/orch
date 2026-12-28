/**
 * `orch repo pause|resume` end to end (ticket 0447, decision
 * 2026-12-09-pause-stops-only-new-work): spawned from source, cwd outside this repository, temp
 * ORCH_HOME. The pause is a row per repository identity that the block rule reads.
 */
import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import type { RepoPause, TicketList, TicketView } from '../src/ops/tickets.ts';
import { openStore } from '../src/storage/client.ts';
import { pausedRepos } from '../src/storage/tickets.ts';
import { gitIn, homePaths, json, makeRepo, makeRepoWithOrigin, orch, tempDir } from './helpers.ts';

const ALPHA = 'github.com/acme/alpha';
let home: string;
let alpha: string;
let beta: string;
let outside: string;

beforeAll(() => {
  home = tempDir();
  outside = tempDir();
  alpha = makeRepoWithOrigin('git@github.com:acme/alpha.git').clone;
  beta = makeRepoWithOrigin('git@github.com:acme/beta.git').clone;
});

const cli = (cwd: string, ...args: string[]) => orch(home, cwd, [...args, '--json']);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- caller picks the shape
const ok = <T>(cwd: string, ...args: string[]): T => {
  const r = cli(cwd, ...args);
  if (r.code !== 0) throw new Error(`orch ${args.join(' ')} exited ${String(r.code)}: ${r.err}`);
  return json<T>(r);
};
const add = (cwd: string, title: string) => ok<TicketView>(cwd, 'ticket', 'add', title);
const ids = (view: 'ready' | 'blocked') =>
  ok<TicketList>(outside, 'ticket', view).tickets.map((t) => t.id);
const paused = () => {
  const store = openStore(homePaths(home));
  try {
    return [...pausedRepos(store.db)];
  } finally {
    store.close();
  }
};

describe('orch repo pause|resume', () => {
  it('holds every open ticket of the repository, also one filed later, until resume', () => {
    const a1 = add(alpha, 'Alpha one').id;
    const a2 = add(alpha, 'Alpha two').id;
    const b1 = add(beta, 'Beta one').id;
    expect(ids('ready')).toEqual([a1, a2, b1]);

    // By identity in full, from anywhere; repeating it changes nothing.
    for (let i = 0; i < 2; i++) {
      expect(ok<RepoPause>(outside, 'repo', 'pause', ALPHA)).toEqual({ repo: ALPHA, paused: true });
    }
    expect(paused()).toEqual([ALPHA]);
    const a3 = add(alpha, 'Alpha three, filed while paused').id;
    expect(ids('ready')).toEqual([b1]);
    const blocked = ok<TicketList>(outside, 'ticket', 'blocked').tickets;
    expect(blocked.map((t) => t.id).sort()).toEqual([a1, a2, a3]);
    for (const t of blocked) {
      expect(t.blockedBy).toHaveLength(1);
      expect(t.blockedBy[0]?.kind).toBe('repository');
      expect(t.blockedBy[0]?.detail).toMatch(/^repository paused/);
      expect(t.blockedBy[0]?.detail).toContain(`orch repo resume ${ALPHA}`);
    }
    const text = orch(home, outside, ['ticket', 'blocked']);
    expect(text.out.match(/repository paused/g)).toHaveLength(3);

    // orch ticket start refuses it like any blocked ticket, and it stays open.
    const start = cli(outside, 'ticket', 'start', String(a1));
    expect(start.code).toBe(1);
    expect(start.err).toContain('repository paused');
    expect(ok<{ ticket: TicketView }>(outside, 'ticket', 'show', String(a1)).ticket.status).toBe(
      'open',
    );

    // By path; repeating it changes nothing.
    for (let i = 0; i < 2; i++) {
      expect(ok<RepoPause>(outside, 'repo', 'resume', alpha)).toEqual({
        repo: ALPHA,
        paused: false,
      });
    }
    expect(paused()).toEqual([]);
    expect(ids('ready').sort()).toEqual([a1, a2, b1, a3]);
  });

  it('says in text what the pause does and does not do', () => {
    const p = orch(home, alpha, ['repo', 'pause']);
    expect(p.code).toBe(0);
    expect(p.out).toContain(`${ALPHA} is paused`);
    expect(p.out).toMatch(/in progress.* continue/);
    expect(p.out).toContain(`orch repo resume ${ALPHA}`);
    const r = orch(home, alpha, ['repo', 'resume']);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`${ALPHA} is not paused`);
  });

  it('exits 3 and writes nothing for an unknown identity, an unknown alias, and a path outside Git', () => {
    for (const [cwd, ...value] of [
      [outside, 'github.com/acme/nope'],
      [outside, 'nosuch'],
      [outside, join(outside, 'missing')],
      [outside, outside],
      [outside],
    ] as [string, ...string[]][]) {
      for (const verb of ['pause', 'resume']) {
        const r = cli(cwd, 'repo', verb, ...value);
        expect([value, r.code]).toEqual([value, 3]);
        expect(r.err).toMatch(/nothing was changed/);
      }
    }
    // An unknown bare name lists the known aliases.
    expect(cli(outside, 'repo', 'pause', 'nosuch').err).toContain(`alpha (${ALPHA})`);
    // A path says it is not inside a Git repository, never "pass a path inside its checkout".
    for (const path of [outside, join(outside, 'missing')]) {
      const { err } = cli(outside, 'repo', 'pause', path);
      expect(err).toMatch(/not inside a Git repository/);
      expect(err).not.toMatch(/is known here/);
    }
    expect(cli(outside, 'repo', 'pause', 'github.com/acme/nope').err).toMatch(/is known here/);
    expect(paused()).toEqual([]);
  });

  it('pauses and resumes by alias, in any case, keyed by the identity', () => {
    expect(ok<RepoPause>(outside, 'repo', 'pause', 'alpha')).toEqual({ repo: ALPHA, paused: true });
    expect(paused()).toEqual([ALPHA]);
    expect(ok<RepoPause>(outside, 'repo', 'resume', 'ALPHA')).toEqual({
      repo: ALPHA,
      paused: false,
    });
    expect(paused()).toEqual([]);
  });

  it('exits 2 for a missing or unknown subcommand', () => {
    expect(cli(alpha, 'repo').code).toBe(2);
    expect(cli(alpha, 'repo', 'status').code).toBe(2);
    expect(cli(alpha, 'repo', 'pause', alpha, 'extra').code).toBe(2);
    expect(paused()).toEqual([]);
  });

  it('pauses a repository no ticket or job names, by cwd, by path, and from a linked worktree', () => {
    const solo = makeRepo();
    const byCwd = ok<RepoPause>(solo, 'repo', 'pause');
    expect(byCwd.paused).toBe(true);
    const filed = add(solo, 'Solo, filed while paused');
    expect(filed.repo).toBe(byCwd.repo);
    expect(filed.blockedBy.map((b) => b.detail)).toEqual([
      expect.stringMatching(/^repository paused/),
    ]);
    expect(ids('blocked')).toContain(filed.id);
    expect(ok<RepoPause>(solo, 'repo', 'resume')).toEqual({ repo: byCwd.repo, paused: false });

    const other = makeRepo();
    const byPath = ok<RepoPause>(outside, 'repo', 'pause', other);
    expect(add(other, 'Other, filed while paused').repo).toBe(byPath.repo);
    expect(paused()).toEqual([byPath.repo]);
    ok(outside, 'repo', 'resume', other);

    const worktree = join(tempDir(), 'wt');
    gitIn(alpha, 'worktree', 'add', '-q', '-b', 'wt', worktree);
    expect(ok<RepoPause>(worktree, 'repo', 'pause')).toEqual({ repo: ALPHA, paused: true });
    expect(ok<RepoPause>(alpha, 'repo', 'resume')).toEqual({ repo: ALPHA, paused: false });
    expect(paused()).toEqual([]);
  });
});
