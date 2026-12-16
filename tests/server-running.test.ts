/**
 * `GET /api/running` (ticket 0519): the header's running dots. Live controllers from
 * `runnerStatus`, live checkout claims from `listCheckouts`, and since when nothing has run.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { displayPath } from '../src/core/paths.ts';
import { acquireRunnerLock, type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import { runnerStatus } from '../src/ops/run.ts';
import { running } from '../src/server/api.ts';
import { startServer } from '../src/server/http.ts';
import type { RunningView } from '../src/server/types.ts';
import { claimCheckout } from '../src/storage/checkouts.ts';
import { tempDir, type TempStore, tempStore } from './helpers.ts';

const releases: (() => void)[] = [];
afterEach(() => {
  for (const r of releases.splice(0)) r();
});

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

/** A finished controller session in the unscoped slot: `runnerStatus().last`. */
const ended = (store: TempStore, at: string) => {
  writeSession(store.paths, session({ finished: { at, reason: 'queue empty' } }));
};

/** A live controller in the unscoped slot, working ticket 1 with a live Claude child. */
const live = (store: TempStore, startedAt = new Date().toISOString()) => {
  releases.push(acquireRunnerLock(store.paths));
  writeSession(
    store.paths,
    session({
      startedAt,
      inFlight: [{ ticketId: 1, pick: 'ready', jobId: null }],
      children: [{ pid: process.pid, startedAt: new Date().toISOString(), jobId: 'job-00000000' }],
    }),
  );
};

const claim = (store: TempStore, name: string, leaseMinutes?: number) => {
  const root = tempDir('orch-co-');
  claimCheckout(
    store.paths,
    { key: root, root, commonDir: root, kind: 'primary' },
    name,
    leaseMinutes === undefined ? {} : { leaseMinutes },
  );
  return root;
};

describe('GET /api/running (ticket 0519)', () => {
  it('nothing recorded: no controllers, no sessions, and no session seen (AC1)', async () => {
    const store = tempStore();
    const server = await startServer({ store, port: 0, webRoot: tempDir('orch-web-') });
    try {
      const res = await fetch(new URL('/api/running', server.url), {
        headers: { Connection: 'close' },
      });
      expect(res.status).toBe(200);
      expect((await res.json()) as RunningView).toEqual({
        controllers: [],
        sessions: [],
        idle: { since: null, source: 'none', last: null },
      });
    } finally {
      await server.close();
    }
  });

  it('with a last session, idle since is when it ended (AC1)', () => {
    const store = tempStore();
    ended(store, '2026-12-01T10:00:00.000Z');
    const { idle } = running(store);
    expect(idle).toMatchObject({ since: '2026-12-01T10:00:00.000Z', source: 'controller' });
    expect(idle.last).toMatchObject({ scope: 'every repository', reason: 'queue empty' });
  });

  it('one live controller: its scope, start, and tickets with their child (AC2)', () => {
    const store = tempStore();
    live(store, '2026-12-01T09:00:00.000Z');
    const view = running(store);
    expect(view.sessions).toEqual([]);
    expect(view.controllers).toMatchObject([
      {
        key: null,
        scope: 'every repository',
        repo: null,
        mode: 'queue',
        startedAt: '2026-12-01T09:00:00.000Z',
        inFlight: [{ ticket: '0001', waiting: null, childAlive: true }],
      },
    ]);
  });

  it('a live controller and a live claim: two running, the controller first (AC3)', () => {
    const store = tempStore();
    const root = claim(store, 's1');
    live(store);
    const view = running(store);
    expect(view.controllers).toHaveLength(1);
    expect(view.sessions).toEqual([
      expect.objectContaining({ session: 's1', checkout: displayPath(root) }),
    ]);
    const [s] = view.sessions;
    expect(s?.activeAt).toBe(s?.claimedAt);
  });

  it('an expired claim is not running; its end is idle since when later than the last controller (AC4)', () => {
    const store = tempStore();
    ended(store, '2026-12-01T10:00:00.000Z');
    claim(store, 'gone', 0);
    const view = running(store);
    expect(view.sessions).toEqual([]);
    expect(view.idle.source).toBe('session');
    expect((view.idle.since ?? '') > '2026-12-01T10:00:00.000Z').toBe(true);

    // A controller that ended later wins.
    const later = new Date(Date.now() + 60_000).toISOString();
    ended(store, later);
    expect(running(store).idle).toMatchObject({ since: later, source: 'controller' });
  });

  it('GET /api/runner is still runnerStatus alone (AC5)', async () => {
    const store = tempStore();
    claim(store, 's1');
    const server = await startServer({ store, port: 0, webRoot: tempDir('orch-web-') });
    try {
      const res = await fetch(new URL('/api/runner', server.url), {
        headers: { Connection: 'close' },
      });
      const body = (await res.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(Object.keys(runnerStatus(store)).sort());
      expect(body).not.toHaveProperty('sessions');
    } finally {
      await server.close();
    }
  });
});
