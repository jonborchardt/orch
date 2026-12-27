/**
 * Automatic repository aliases (ticket 0748, decision 2026-12-27-repository-aliases): the pure
 * rule, the storage writer and backfill on real SQLite, the shared `--repo` resolver, and the CLI
 * from a cwd outside every repository.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { repoAlias } from '../src/core/repo-alias.ts';
import { NotFoundError, ValidationError } from '../src/core/errors.ts';
import { canonicalPath } from '../src/core/paths.ts';
import { configPath } from '../src/ops/factory.ts';
import { listRepoAliases, type RepoAliasRow, resolveRepoArg } from '../src/ops/repo.ts';
import type { MergeOptIn } from '../src/ops/merge.ts';
import type { TicketList, TicketView } from '../src/ops/tickets.ts';
import { claimJob, createJob, setRepo } from '../src/storage/jobs.ts';
import { type Job, jobs, repoAliases, tickets } from '../src/storage/schema.ts';
import {
  backfillRepoAliases,
  createTicket,
  recordRepoAlias,
  repoAliasList,
  setRepoPaused,
  splitTicket,
} from '../src/storage/tickets.ts';
import { json, makeRepo, makeRepoWithOrigin, orch, tempDir, tempStore } from './helpers.ts';

describe('repoAlias (pure rule)', () => {
  it('takes the last segment, lowercase, numbered past every taken alias in any case', () => {
    expect(repoAlias('github.com/owner/orch', [])).toBe('orch');
    expect(repoAlias('my-tool', [])).toBe('my-tool');
    expect(repoAlias('github.com/b/orch', ['orch'])).toBe('orch2');
    expect(repoAlias('github.com/c/orch', ['orch', 'orch2'])).toBe('orch3');
    expect(repoAlias('github.com/d/orch', ['Orch'])).toBe('orch2');
    // A natural orch2 already taken is skipped.
    expect(repoAlias('github.com/e/orch', ['orch2', 'orch'])).toBe('orch3');
  });
});

describe('alias storage', () => {
  let store: ReturnType<typeof tempStore>;
  afterEach(() => {
    store.cleanup();
  });
  const aliases = () => repoAliasList(store.db).map((a) => [a.alias, a.repo]);
  const ticket = (repo: string, body = '') =>
    createTicket(store, { title: `t ${repo}`, repo, repoPath: `/r/${repo}`, body });

  it('assigns in the transaction that records an identity, and never changes one', () => {
    store = tempStore();
    const t = ticket('github.com/a/orch', '- [ ] one');
    expect(aliases()).toEqual([['orch', 'github.com/a/orch']]);
    const job = createJob(store, {
      title: 'j',
      description: 'd',
      repo: 'tool',
      repoPath: '/r/tool',
      baseBranch: 'main',
    });
    const { token } = claimJob(store, job.id, { session: 's' });
    setRepo(store, job.id, { token }, { repo: 'github.com/b/tool', repoPath: '/r/tool' });
    setRepoPaused(store, 'github.com/c/paused', true);
    splitTicket(store, t.id, { repo: 'github.com/d/split', repoPath: '/r/split' });
    ticket('github.com/other/orch');
    expect(aliases()).toEqual([
      ['orch', 'github.com/a/orch'],
      ['tool', 'tool'],
      ['tool2', 'github.com/b/tool'],
      ['paused', 'github.com/c/paused'],
      ['split', 'github.com/d/split'],
      ['orch2', 'github.com/other/orch'],
    ]);
  });

  it('backfills a store without aliases oldest first, then config-only identities sorted', () => {
    store = tempStore();
    ticket('github.com/new/orch');
    createJob(store, {
      title: 'j',
      description: 'd',
      repo: 'github.com/old/orch',
      repoPath: '/r/old',
      baseBranch: 'main',
    });
    setRepoPaused(store, 'github.com/p/paused', true);
    // Rewind to a store from before aliases: one older job, no alias rows.
    store.db.delete(repoAliases).run();
    store.db.update(jobs).set({ createdAt: '2020-01-01T00:00:00.000Z' }).run();
    backfillRepoAliases(store, ['github.com/z/conf', 'github.com/new/orch', 'github.com/y/conf']);
    expect(aliases()).toEqual([
      ['orch', 'github.com/old/orch'],
      ['orch2', 'github.com/new/orch'],
      ['paused', 'github.com/p/paused'],
      ['conf', 'github.com/y/conf'],
      ['conf2', 'github.com/z/conf'],
    ]);
    // Idempotent.
    backfillRepoAliases(store, []);
    expect(aliases()).toHaveLength(5);
  });

  it('backfills an identity only in baseMergeCiRepos on the first list', () => {
    store = tempStore();
    ticket('github.com/a/first');
    store.db.delete(repoAliases).run();
    const file = configPath(store);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ baseMergeCiRepos: ['github.com/a/conf'] }));
    expect(listRepoAliases(store).map((r) => [r.alias, r.repo, r.checkout])).toEqual([
      ['first', 'github.com/a/first', null],
      ['conf', 'github.com/a/conf', null],
    ]);
  });
});

describe('resolveRepoArg', () => {
  let store: ReturnType<typeof tempStore>;
  afterEach(() => {
    store.cleanup();
  });

  it('prefers the cwd checkout, else the newest existing one; two clones are one alias', () => {
    store = tempStore();
    const url = 'git@github.com:acme/twin.git';
    const older = makeRepo(url);
    const newer = makeRepo(url);
    const outside = tempDir();
    createTicket(store, { title: 'a', repo: 'github.com/acme/twin', repoPath: older });
    createTicket(store, { title: 'b', repo: 'github.com/acme/twin', repoPath: newer });
    // Both recorded in one millisecond: the later ticket is still the newer checkout.
    store.db.update(tickets).set({ createdAt: '2026-12-27T00:00:00.000Z' }).run();
    expect(repoAliasList(store.db).map((a) => a.alias)).toEqual(['twin']);
    expect(resolveRepoArg(store, 'twin', outside)).toBe(newer);
    expect(resolveRepoArg(store, 'TWIN', older)).toBe(older);
    expect(resolveRepoArg(store, 'twin', outside, 'identity')).toBe('github.com/acme/twin');
    // Paths and identities pass unchanged; an unknown bare name lists the aliases.
    for (const v of ['./twin', 'github.com/o/twin', outside]) {
      expect(resolveRepoArg(store, v, outside)).toBe(v);
    }
    mkdirSync(join(outside, 'dir'));
    expect(resolveRepoArg(store, 'dir', outside)).toBe('dir');
    expect(() => resolveRepoArg(store, 'nosuch', outside)).toThrow(NotFoundError);
    expect(() => resolveRepoArg(store, 'nosuch', outside)).toThrow(
      /twin \(github.com\/acme\/twin\)/,
    );
  });

  it('resolves to the identity when no checkout exists', () => {
    store = tempStore();
    createTicket(store, { title: 'a', repo: 'github.com/acme/gone', repoPath: '/no/such/dir' });
    expect(resolveRepoArg(store, 'gone', tempDir())).toBe('github.com/acme/gone');
    expect(() => resolveRepoArg(store, 'gone', tempDir(), 'path')).toThrow(ValidationError);
  });

  it('drops the stored checkout once its remote names another repository', () => {
    store = tempStore();
    const dir = makeRepo('git@github.com:acme/moved.git');
    recordRepoAlias(store, 'github.com/acme/moved', dir);
    const outside = tempDir();
    expect(canonicalPath(resolveRepoArg(store, 'moved', outside))).toBe(canonicalPath(dir));
    execFileSync('git', ['remote', 'set-url', 'origin', 'git@github.com:acme/else.git'], {
      cwd: dir,
    });
    expect(resolveRepoArg(store, 'moved', outside)).toBe('github.com/acme/moved');
    expect(listRepoAliases(store).find((r) => r.alias === 'moved')?.checkout).toBeNull();
  });
});

describe('--repo <alias> on the CLI', () => {
  const ORCH = 'github.com/acme/orch';
  let home: string;
  let outside: string;
  let clone: string;
  beforeAll(() => {
    home = tempDir();
    outside = tempDir();
    clone = makeRepoWithOrigin('git@github.com:acme/orch.git').clone;
  });
  const cli = (cwd: string, ...args: string[]) => orch(home, cwd, [...args, '--json']);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- caller picks the shape
  const ok = <T>(cwd: string, ...args: string[]): T => {
    const r = cli(cwd, ...args);
    if (r.code !== 0) throw new Error(`orch ${args.join(' ')} exited ${String(r.code)}: ${r.err}`);
    return json<T>(r);
  };

  it('acts on the same repository as the path form, from outside it', () => {
    const byPath = ok<TicketView>(outside, 'ticket', 'add', 'By path', '--repo', clone);
    const byAlias = ok<TicketView>(outside, 'ticket', 'add', 'By alias', '--repo', 'orch');
    expect([byAlias.repo, byAlias.repoPath]).toEqual([byPath.repo, byPath.repoPath]);
    const listed = ok<TicketList>(outside, 'ticket', 'list', '--repo', 'ORCH').tickets;
    expect(listed.map((t) => t.id).sort()).toEqual([byPath.id, byAlias.id].sort());
    const { job } = ok<{ job: Job }>(
      outside,
      'job',
      'create',
      '--title',
      'j',
      '--description',
      'd',
      '--repo',
      'orch',
    );
    expect(canonicalPath(job.repoPath)).toBe(canonicalPath(clone));
    const listedJobs = ok<{ id: string }[]>(outside, 'job', 'list', '--repo', 'orch');
    expect(listedJobs.map((j) => j.id)).toEqual([job.id]);
    const status = ok<MergeOptIn>(
      outside,
      'factory',
      'config',
      'merge',
      'status',
      '--repo',
      'orch',
    );
    expect(status.repo).toBe(ORCH);
    expect(cli(outside, 'stop', '--repo', 'orch')).toEqual(cli(outside, 'stop', '--repo', clone));
  });

  it('gives a repository opted in to merge an alias that resolves from anywhere', () => {
    const solo = makeRepoWithOrigin('git@github.com:acme/solo.git').clone;
    ok(outside, 'factory', 'config', 'merge', 'enable', '--repo', solo);
    const rows = ok<RepoAliasRow[]>(outside, 'repo', 'list');
    const row = rows.find((r) => r.alias === 'solo');
    expect(row?.repo).toBe('github.com/acme/solo');
    expect(canonicalPath(row?.checkout ?? '')).toBe(canonicalPath(solo));
    const status = ok<MergeOptIn>(
      outside,
      'factory',
      'config',
      'merge',
      'status',
      '--repo',
      'solo',
    );
    expect([status.repo, status.enabled]).toEqual(['github.com/acme/solo', true]);
    const text = orch(home, outside, ['repo', 'list']).out.split('\n');
    expect(text[0]).toMatch(/^ALIAS\s+IDENTITY\s+CHECKOUT$/);
    expect(text.some((l) => /^solo\s+github\.com\/acme\/solo\s+\S/.test(l))).toBe(true);
  });

  it('numbers a second remote of the same name, and refuses an unknown name with exit 3', () => {
    const other = makeRepoWithOrigin('git@github.com:other/orch.git').clone;
    ok(other, 'ticket', 'add', 'Other orch');
    const rows = ok<RepoAliasRow[]>(outside, 'repo', 'list');
    expect(rows.find((r) => r.repo === ORCH)?.alias).toBe('orch');
    expect(rows.find((r) => r.repo === 'github.com/other/orch')?.alias).toBe('orch2');
    const before = ok<TicketList>(outside, 'ticket', 'list').total;
    for (const args of [
      ['ticket', 'add', 'Nope', '--repo', 'nosuch'],
      ['ticket', 'list', '--repo', 'nosuch'],
      ['start', '--repo', 'nosuch'],
    ]) {
      const r = cli(outside, ...args);
      expect([args, r.code]).toEqual([args, 3]);
      expect(r.err).toContain(`orch (${ORCH})`);
    }
    expect(ok<TicketList>(outside, 'ticket', 'list').total).toBe(before);
  });
});

describe('--repo <alias> of a command that needs a checkout, without one', () => {
  it('names the alias and its identity, and exits non-zero', () => {
    const home = tempDir();
    const outside = tempDir();
    const { clone } = makeRepoWithOrigin('git@github.com:acme/lost.git');
    expect(orch(home, clone, ['ticket', 'add', 'Lost']).code).toBe(0);
    rmSync(clone, { recursive: true, force: true });
    for (const command of [
      ['start'],
      ['stop'],
      ['resume'],
      ['ticket', 'add', 'Other'],
      ['factory', 'config', 'merge', 'status'],
    ]) {
      const r = orch(home, outside, [...command, '--repo', 'lost']);
      expect([command, r.code]).toEqual([command, 1]);
      expect(r.err).toContain('The alias lost is github.com/acme/lost');
      expect(r.err).toContain('no checkout on this machine');
    }
  });
});
