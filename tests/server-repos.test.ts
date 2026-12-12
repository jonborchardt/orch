/**
 * Home and the Repos tab (ticket 0258): `GET /api/home`, `GET /api/repos/overview`, the runs
 * filter, and the four POST routes (controller stop request, auto-merge switch, pause, bulk
 * archive), all behind the dashboard's mutation guards.
 */
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { displayPath, runnerPaths } from '../src/core/paths.ts';
import { ROLES } from '../src/core/roles.ts';
import { runnerScope } from '../src/ops/repo.ts';
import {
  acquireRunnerLock,
  readSession,
  type RunnerLock,
  type RunnerSession,
  stopRequests,
  writeSession,
} from '../src/ops/runner-state.ts';
import { addTicket, type TicketList } from '../src/ops/tickets.ts';
import { type RunningServer, startServer } from '../src/server/http.ts';
import type { HomeView, ReposOverview, RunsView } from '../src/server/types.ts';
import { appendEvent, eventsOfTypes } from '../src/storage/events.ts';
import { claimJob, createJob, transitionJob } from '../src/storage/jobs.ts';
import { jobs, tickets } from '../src/storage/schema.ts';
import { pausedRepos, setRepoPaused } from '../src/storage/tickets.ts';
import { cleanupTempDirs, gitIn, makeRepo, tempDir, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let server: RunningServer;
let shell: string;
const alpha = makeRepo('git@github.com:acme/alpha.git');
const beta = makeRepo('git@github.com:acme/beta.git');
const ALPHA = 'github.com/acme/alpha';
const BETA = 'github.com/acme/beta';

beforeAll(async () => {
  store = tempStore();
  const webRoot = tempDir('orch-web-');
  shell = join(webRoot, 'index.html');
  writeFileSync(shell, '<!doctype html><title>shell</title>');
  server = await startServer({ store, port: 0, webRoot });
});
afterAll(async () => {
  await server.close();
  store.cleanup();
  cleanupTempDirs();
});

const get = async <T>(path: string): Promise<T> => {
  const r = await fetch(new URL(path, server.url), { headers: { Connection: 'close' } });
  expect(r.status).toBe(200);
  return (await r.json()) as T;
};
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(new URL(path, server.url), {
    method: 'POST',
    headers: {
      Origin: `http://127.0.0.1:${String(server.port)}`,
      'Content-Type': 'application/json',
      'X-Orch-Csrf': server.csrf,
      Connection: 'close',
      ...headers,
    },
    body: JSON.stringify(body),
  });
const job = (title: string, repo = ALPHA, repoPath = alpha) =>
  createJob(store, { title, description: title, repo, repoPath, baseBranch: 'main' }).id;
const set = (id: string, patch: Partial<typeof jobs.$inferInsert>) =>
  store.db.update(jobs).set(patch).where(eq(jobs.id, id)).run();
const configFile = () => join(store.paths.config, 'factory.json');

describe('Home', () => {
  it('says nothing needs you, then that the web build is newer than this server', async () => {
    expect(await get<HomeView>('/api/home')).toEqual({ needs: [], dashboardStale: false });
    const later = new Date(Date.now() + 60_000);
    utimesSync(shell, later, later);
    expect((await get<HomeView>('/api/home')).dashboardStale).toBe(true);
  });

  it('lists needs-human jobs with choice links, person-only merges, and idle in-progress tickets, each once', async () => {
    const blocked = job('Choose a way');
    set(blocked, { stage: 'build' });
    const { token } = claimJob(store, blocked, { session: 's' });
    transitionJob(store, blocked, 'start', { token });
    transitionJob(store, blocked, 'escalate', { token, reason: 'which way' });

    const merge = job('Workflow change');
    set(merge, {
      stage: 'completed',
      status: 'completed',
      prUrl: 'https://github.com/acme/alpha/pull/7',
      prState: 'ready',
      completedAt: new Date().toISOString(),
    });
    appendEvent(
      store.db,
      merge,
      'runner.stopped',
      { code: 'workflow-changed', stage: 'completed', status: 'completed', reason: 'r' },
      'runner',
      new Date().toISOString(),
    );

    const t = addTicket(store, { title: 'Left in progress', repo: alpha });
    store.db.update(tickets).set({ status: 'in-progress' }).where(eq(tickets.id, t.id)).run();

    const { needs } = await get<HomeView>('/api/home');
    expect(needs.map((n) => [n.kind, n.ref, n.repo])).toEqual([
      ['needs-human', blocked, ALPHA],
      ['person-merge', merge, ALPHA],
      ['ticket', t.key, ALPHA],
    ]);
    const [human, person, ticket] = needs;
    expect(human?.text).toMatch(/pick/);
    expect(human?.choices.length).toBeGreaterThan(0);
    expect(human?.choices.find((c) => c.link !== null)?.link).toMatch(
      new RegExp(`#/jobs/${blocked}\\?choose=\\d$`),
    );
    expect(person?.text).toMatch(/only a human click merges it/);
    expect(person?.href).toBe(`#/jobs/${merge}`);
    expect(ticket).toMatchObject({ text: 'in progress', href: `#/tickets/${t.key}`, finish: [] });

    // A later stop for the repository's review check: its step repeats the stop's reason.
    const stop = { stage: 'completed', status: 'completed', reason: 'Guarded paths: infra/x' };
    appendEvent(
      store.db,
      merge,
      'runner.stopped',
      { code: 'human-review-required', ...stop },
      'runner',
      new Date().toISOString(),
    );
    const asked = (await get<HomeView>('/api/home')).needs.find((n) => n.ref === merge);
    expect(asked?.text).toContain('Merge on the dashboard');
    expect(asked?.text.endsWith('Guarded paths: infra/x')).toBe(true);
  });
});

describe('Repos overview and runs filter', () => {
  it('has one row per identity from tickets, jobs, and mergeRepos, and the model table', async () => {
    writeFileSync(
      configFile(),
      JSON.stringify({ maxRounds: 4, mergeRepos: ['github.com/acme/ghost'] }),
    );
    // An archived job's stored PR state is never refreshed, so it is not an open PR.
    set(job('Archived with a stale PR'), {
      stage: 'completed',
      status: 'completed',
      prUrl: 'https://github.com/acme/alpha/pull/1',
      prState: 'ready',
      archivedAt: new Date().toISOString(),
    });
    addTicket(store, { title: 'Ready in beta', repo: beta });
    const o = await get<ReposOverview>('/api/repos/overview');
    expect(o.rows.map((r) => r.identity)).toEqual([ALPHA, BETA, 'github.com/acme/ghost']);
    const [a, b, ghost] = o.rows;
    expect(a?.checkout).not.toBeNull();
    expect(a?.slotKeys).toContain(runnerScope(alpha).key);
    expect(a?.readiness?.status).toBe('missing');
    expect(a?.flake).toEqual({ flaky: 0, runs: 0 });
    expect(a?.prs.map((p) => p.jobId)).toHaveLength(1);
    expect(b?.tickets).toEqual({ ready: 1, inProgress: 0, blocked: 0 });
    expect(ghost).toMatchObject({ checkout: null, autoMerge: true, readiness: null });
    expect(ghost?.checkoutReason).toMatch(/no ticket or job/);
    expect(o.models.map((m) => m.role)).toEqual(ROLES.map((r) => r.name));
    expect(o.configFile).toBe(displayPath(configFile()));
    // The existing route keeps its shape.
    expect(await get<string[]>('/api/repos')).toEqual([ALPHA]);
  });

  it('restricts the runs aggregate to one repository', async () => {
    job('In beta', BETA, beta);
    expect((await get<RunsView>(`/api/runs?repo=${encodeURIComponent(BETA)}`)).total).toBe(1);
    expect((await get<RunsView>('/api/runs')).total).toBe(4);
  });

  it('keeps every other row when one checkout does not answer Git', async () => {
    // A bare repository has a Git directory but no work tree, so describing it fails.
    const bare = tempDir('orch-bare-');
    gitIn(bare, 'init', '-q', '--bare');
    job('In a bare repository', 'github.com/acme/broken', bare);
    const o = await get<ReposOverview>('/api/repos/overview');
    const broken = o.rows.find((r) => r.identity === 'github.com/acme/broken');
    expect(broken).toMatchObject({ checkout: null, readiness: null });
    expect(broken?.checkoutReason).toMatch(/did not answer Git/);
    expect(o.rows.find((r) => r.identity === ALPHA)?.checkout).not.toBeNull();
  });
});

describe('controller stop request', () => {
  const session = (over: Partial<RunnerSession> = {}): RunnerSession => {
    const at = new Date().toISOString();
    return {
      pid: process.pid,
      startedAt: at,
      beatAt: at,
      mode: 'queue',
      repo: null,
      ticket: null,
      inFlight: [],
      children: [],
      results: [],
      skipped: [],
      finished: null,
      ...over,
    };
  };
  let lock: RunnerLock;
  afterAll(() => {
    lock();
  });

  it('files the stop request for a live slot and signals nothing', async () => {
    const scope = runnerScope(alpha);
    lock = acquireRunnerLock(store.paths, scope.key, scope);
    writeSession(store.paths, session({ repo: alpha, scope: scope.name }), scope.key);
    const kill = vi.spyOn(process, 'kill');
    try {
      const next = await post('/api/controllers/stop', {
        action: 'stop',
        which: 'next',
        slot: scope.key,
      });
      expect(next.status).toBe(200);
      const now = await post('/api/controllers/stop', {
        action: 'stop',
        which: 'now',
        slot: scope.key,
      });
      expect(now.status).toBe(200);
      expect(((await now.json()) as { message: string }).message).toMatch(/keeps the job/);
      expect(stopRequests(store.paths, scope.key)).toEqual({ next: true, now: true });
      expect(existsSync(runnerPaths(store.paths, scope.key).stopNow)).toBe(true);
      // Signal 0 is the liveness probe (`alive`); nothing is ever sent a real signal.
      expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
      expect(lock.owned()).toBe(true);
    } finally {
      kill.mockRestore();
    }
  });

  it('refuses an interrupted slot, an unknown slot, and a malformed body', async () => {
    // The unscoped slot: a session nobody runs.
    writeSession(store.paths, session({ pid: 2 ** 31 - 1 }));
    const before = readSession(store.paths);
    const r = await post('/api/controllers/stop', { action: 'stop', which: 'now', slot: null });
    expect(r.status).toBe(422);
    expect(((await r.json()) as { error: { message: string } }).error.message).toMatch(
      /No controller is running/,
    );
    expect(readSession(store.paths)).toEqual(before);
    expect(stopRequests(store.paths)).toEqual({ next: false, now: false });
    for (const body of [
      { action: 'stop', which: 'now', slot: '../../etc' },
      { action: 'stop', which: 'later', slot: null },
      { action: 'stop', which: 'now', slot: null, force: true },
      { action: 'start', which: 'now', slot: null },
    ]) {
      expect((await post('/api/controllers/stop', body)).status).toBe(422);
    }
    // The mutation guards apply.
    expect(
      (
        await post(
          '/api/controllers/stop',
          { action: 'stop', which: 'now', slot: null },
          { 'X-Orch-Csrf': 'x' },
        )
      ).status,
    ).toBe(403);
  });
});

describe('auto-merge switch', () => {
  const merged = () => JSON.parse(readFileSync(configFile(), 'utf8')) as Record<string, unknown>;

  it('enables and disables by identity, keeping every other key', async () => {
    expect((await post('/api/repos/merge', { repo: ALPHA, enabled: true })).status).toBe(200);
    expect(merged()).toEqual({ maxRounds: 4, mergeRepos: [ALPHA, 'github.com/acme/ghost'] });
    expect((await post('/api/repos/merge', { repo: ALPHA, enabled: false })).status).toBe(200);
    expect(merged()).toEqual({ maxRounds: 4, mergeRepos: ['github.com/acme/ghost'] });
    expect((await post('/api/repos/merge', { repo: ALPHA, enabled: 'yes' })).status).toBe(422);
    expect((await post('/api/repos/merge', { path: alpha, enabled: true })).status).toBe(422);
  });

  it('refuses a checkout that now resolves to another identity, and changes nothing', async () => {
    gitIn(beta, 'remote', 'set-url', 'origin', 'git@github.com:acme/other.git');
    const before = readFileSync(configFile(), 'utf8');
    for (const enabled of [true, false]) {
      const r = await post('/api/repos/merge', { repo: BETA, enabled });
      expect(r.status).toBe(422);
      expect(await r.text()).toMatch(/is now github\.com\/acme\/other, not .*nothing was changed/);
    }
    expect(readFileSync(configFile(), 'utf8')).toBe(before);
  });

  it('disables a mergeRepos-only identity, and refuses to enable one', async () => {
    expect(
      (await post('/api/repos/merge', { repo: 'github.com/acme/ghost', enabled: false })).status,
    ).toBe(200);
    expect(merged()).toEqual({ maxRounds: 4, mergeRepos: [] });
    const r = await post('/api/repos/merge', { repo: 'github.com/acme/ghost', enabled: true });
    expect(r.status).toBe(422);
    expect(merged()).toEqual({ maxRounds: 4, mergeRepos: [] });
  });
});

describe('pause and resume (ticket 0447)', () => {
  const row = async (identity: string) =>
    (await get<ReposOverview>('/api/repos/overview')).rows.find((r) => r.identity === identity);
  const reasons = async (id: number) =>
    (await get<TicketList>('/api/tickets?view=all')).tickets
      .find((t) => t.id === id)
      ?.blockedBy.map((b) => b.detail);

  it('pauses and resumes by identity; the row and the open tickets say so', async () => {
    const t = addTicket(store, { title: 'Held while paused', repo: alpha });
    expect((await row(ALPHA))?.paused).toBe(false);
    const jobsBefore = store.db.select().from(jobs).all();

    for (let i = 0; i < 2; i++) {
      const r = await post('/api/repos/pause', { repo: ALPHA, paused: true });
      expect(r.status).toBe(200);
      const body = (await r.json()) as { message: string };
      expect(body).toMatchObject({
        repo: ALPHA,
        paused: true,
        message: expect.stringMatching(/in progress.* continue/) as string,
      });
      // The row has a Resume button: the notice names no CLI command.
      expect(body.message).not.toContain('orch repo');
    }
    expect((await row(ALPHA))?.paused).toBe(true);
    expect(await reasons(t.id)).toEqual([expect.stringMatching(/^repository paused/)]);
    // Only the flag was written: every job row is as it was.
    expect(store.db.select().from(jobs).all()).toEqual(jobsBefore);

    expect((await post('/api/repos/pause', { repo: ALPHA, paused: false })).status).toBe(200);
    expect((await row(ALPHA))?.paused).toBe(false);
    expect(await reasons(t.id)).toEqual([]);
  });

  it('refuses a malformed body with 400, an unknown identity or a path with 404, and a bad token', async () => {
    for (const body of [
      { repo: ALPHA, paused: 'yes' },
      { repo: ALPHA },
      { repo: '', paused: true },
      { repo: ALPHA, paused: true, extra: 1 },
      { path: alpha, paused: true },
      [ALPHA, true],
    ]) {
      expect([body, (await post('/api/repos/pause', body)).status]).toEqual([body, 400]);
    }
    for (const repo of ['github.com/acme/nobody', 'alpha', alpha]) {
      const r = await post('/api/repos/pause', { repo, paused: true });
      expect([repo, r.status]).toEqual([repo, 404]);
    }
    const body = { repo: ALPHA, paused: true };
    expect((await post('/api/repos/pause', body, { 'X-Orch-Csrf': 'x' })).status).toBe(403);
    expect((await post('/api/repos/pause', body, { Origin: 'http://evil.test' })).status).toBe(403);
    expect([...pausedRepos(store.db)]).toEqual([]);
  });

  it('a paused repository with no ticket or job still has a row, so it can be resumed', async () => {
    const solo = 'github.com/acme/solo';
    setRepoPaused(store, solo, true);
    expect(await row(solo)).toMatchObject({
      paused: true,
      checkout: null,
      tickets: { ready: 0, inProgress: 0, blocked: 0 },
    });
    expect((await post('/api/repos/pause', { repo: solo, paused: false })).status).toBe(200);
    expect(await row(solo)).toBeUndefined();
  });
});

describe('bulk archive', () => {
  it('archives only finished jobs older than N days, each with its own job.archived event', async () => {
    const day = 86_400_000;
    const ago = (d: number) => new Date(Date.now() - d * day).toISOString();
    const old = job('Old done');
    set(old, { stage: 'completed', status: 'completed', completedAt: ago(30) });
    const oldCancelled = job('Old cancelled');
    set(oldCancelled, { status: 'cancelled' });
    appendEvent(store.db, oldCancelled, 'job.cancelled', { reason: 'r' }, 'x', ago(20));
    const recent = job('Recent done');
    set(recent, { stage: 'completed', status: 'completed', completedAt: ago(1) });
    const unknown = job('Finish unknown');
    set(unknown, { status: 'cancelled' });
    const archived = job('Already archived');
    set(archived, {
      stage: 'completed',
      status: 'completed',
      completedAt: ago(40),
      archivedAt: ago(39),
    });
    const open = job('Still open');

    expect((await post('/api/jobs/archive', { days: 0 })).status).toBe(422);
    const r = await post('/api/jobs/archive', { days: 14 });
    expect(r.status).toBe(200);
    const body = (await r.json()) as {
      archived: string[];
      skipped: { id: string; reason: string }[];
    };
    expect(body.archived.sort()).toEqual([old, oldCancelled].sort());
    expect(body.skipped).toEqual([{ id: unknown, reason: 'finish unknown' }]);
    for (const id of [old, oldCancelled]) {
      expect(eventsOfTypes(store.db, id, ['job.archived'])).toHaveLength(1);
    }
    for (const id of [recent, archived, open]) {
      expect(eventsOfTypes(store.db, id, ['job.archived'])).toHaveLength(0);
    }
  });
});
