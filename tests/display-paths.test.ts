/**
 * Ticket 0449: every path a person may copy is printed with `/` separators on Windows, on the
 * text and `--json` surfaces and the `/api` the dashboard reads, while path-valued data stays
 * native. These tests fail on Windows without the display helper and hold trivially elsewhere.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { displayPath, findProjectRoot } from '../src/core/paths.ts';
import { git } from '../src/git/run.ts';
import { runnerScope } from '../src/ops/repo.ts';
import { acquireRunnerLock, type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { startServer } from '../src/server/http.ts';
import { start } from './drive.ts';
import {
  cleanupTempDirs,
  commitFile,
  homePaths,
  json,
  makePolicyRepo,
  makeRepo,
  NOOP_POLICY,
  orch,
  tempDir,
  tempStore,
} from './helpers.ts';

afterAll(cleanupTempDirs);

const BACKSLASH = '\\';

describe('orch init --check', () => {
  it('prints the policy path with forward slashes, in text and --json', () => {
    const home = tempDir();
    const dir = makeRepo();
    commitFile(dir, 'factory.json', NOOP_POLICY);
    const root = findProjectRoot(dir) ?? dir;

    const text = orch(home, dir, ['init', '--check']).out;
    const policy = text.split('\n').find((l) => l.startsWith('policy'));
    expect(policy).toBeDefined();
    expect(policy).not.toContain(BACKSLASH);

    const data = json<{ path: string }>(orch(home, dir, ['--json', 'init', '--check']));
    expect(data.path).toBe(displayPath(join(root, 'factory.json')));
    expect(data.path).not.toContain(BACKSLASH);
  });
});

describe('orch status of a repository-scoped session without origin', () => {
  it('names its directory scope with forward slashes, in text and --json', () => {
    const home = tempDir();
    const repo = makeRepo();
    const scope = runnerScope(repo);
    const release = acquireRunnerLock(homePaths(home), scope.key, scope);
    try {
      const at = new Date().toISOString();
      const session: RunnerSession = {
        pid: process.pid,
        startedAt: at,
        beatAt: at,
        mode: 'queue',
        repo,
        scope: scope.name,
        ticket: null,
        inFlight: [],
        child: null,
        results: [],
        skipped: [],
        finished: null,
      };
      writeSession(homePaths(home), session, scope.key);

      const text = orch(home, tmpdir(), ['status']).out;
      const lines = text.split('\n').filter((l) => /^(controller|session) /.test(l));
      expect(lines).toHaveLength(2);
      for (const l of lines) expect(l).not.toContain(BACKSLASH);

      const data = json<{ controllers: { scope: string; repo: string | null }[] }>(
        orch(home, tmpdir(), ['--json', 'status']),
      );
      expect(data.controllers[0]?.scope).toBe(displayPath(scope.name));
      expect(JSON.stringify(data.controllers)).not.toContain(BACKSLASH);
    } finally {
      release();
    }
  });
});

describe('orch factory status --json', () => {
  it('gives the repository, worktree, and artifact paths with forward slashes', () => {
    const store = tempStore();
    try {
      const { clone } = makePolicyRepo();
      const c = start(store, clone);
      const plan = json<{
        repo: { path: string };
        worktree: { path: string };
        artifactDir: string;
      }>(orch(store.home, tmpdir(), ['--json', 'factory', 'status', c.id]));
      for (const p of [plan.repo.path, plan.worktree.path, plan.artifactDir]) {
        expect(p).not.toContain(BACKSLASH);
      }
      expect(plan.artifactDir).toBe(displayPath(c.dir));
    } finally {
      store.cleanup();
    }
  });
});

describe('/api responses', () => {
  it('carry ticket and Repos checkout paths with forward slashes', async () => {
    const store = tempStore();
    const webRoot = tempDir('orch-web-');
    mkdirSync(join(webRoot, 'assets'));
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>shell</title>');
    const server = await startServer({ store, port: 0, webRoot });
    try {
      const repo = makeRepo();
      addTicket(store, { title: 'Ready', repo });
      const get = async (path: string) =>
        (await fetch(new URL(path, server.url), { headers: { Connection: 'close' } })).text();
      const tickets = await get('/api/tickets');
      expect(tickets).toContain(displayPath(findProjectRoot(repo) ?? repo));
      expect(tickets).not.toContain(BACKSLASH);
      const overview = await get('/api/repos/overview');
      expect(overview).toContain('"checkout"');
      expect(overview).not.toContain(BACKSLASH);
    } finally {
      await server.close();
      store.cleanup();
    }
  });
});

describe('a path printed by orch, given back to it', () => {
  it('selects the same tickets with --repo as the native path', () => {
    const store = tempStore();
    try {
      const repo = makeRepo();
      addTicket(store, { title: 'Ready', repo });
      const list = (path: string) =>
        json<{ tickets: unknown[] }>(
          orch(store.home, tmpdir(), ['--json', 'ticket', 'list', '--repo', path]),
        ).tickets;
      const native = list(repo);
      expect(native).toHaveLength(1);
      expect(list(displayPath(repo, 'win32'))).toEqual(native);
    } finally {
      store.cleanup();
    }
  });
});

describe('a Git failure', () => {
  it('names the directory it ran in with forward slashes', () => {
    const dir = makeRepo();
    expect(() => git(dir, 'rev-parse', 'no-such-ref')).toThrow(
      `git rev-parse failed in ${displayPath(dir)}:`,
    );
    try {
      git(dir, 'rev-parse', 'no-such-ref');
    } catch (e) {
      expect((e as Error).message).not.toContain(BACKSLASH);
    }
  });
});
