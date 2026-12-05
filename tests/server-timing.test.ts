/** Ticket 0363: every `/api/*` response carries `Server-Timing: handler;dur=<ms>`; static ones do not. */
import { request } from 'node:http';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { type RunningServer, startServer } from '../src/server/http.ts';
import { claimJob, createJob, registerArtifact, transitionJob } from '../src/storage/jobs.ts';
import { tempDir, tempStore, type TempStore, writeArtifact } from './helpers.ts';

const TIMING = /^handler;dur=\d+(\.\d+)?$/;

let store: TempStore;
let srv: RunningServer;
let id: string;

const get = (path: string) => fetch(new URL(path, srv.url), { headers: { Connection: 'close' } });

/** A request whose target is sent as written (`fetch` would normalize it) and whose raw headers are read. */
const raw = (path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; timing: unknown }>((resolve) => {
    request({ host: '127.0.0.1', port: srv.port, path, headers }, (res) => {
      // The raw header: an array here would mean two Server-Timing headers.
      resolve({ status: res.statusCode ?? 0, timing: res.headers['server-timing'] });
      res.resume();
    }).end();
  });

beforeAll(async () => {
  store = tempStore();
  id = createJob(store, {
    title: 'T',
    description: 'T',
    repo: 'github.com/o/r',
    repoPath: '/r',
    baseBranch: 'main',
  }).id;
  const { token } = claimJob(store, id, { session: 's1' });
  transitionJob(store, id, 'start', { token });
  writeArtifact(jobArtifactDir(id, store.paths), 'spec.md');
  registerArtifact(store, id, 'spec.md', { token });
  const webRoot = tempDir('orch-web-');
  writeArtifact(webRoot, 'index.html', '<!doctype html>');
  srv = await startServer({ store, port: 0, webRoot });
});
afterAll(async () => {
  await srv.close();
  store.cleanup();
});

it('times a successful read and nothing but the duration', async () => {
  const r = await get('/api/jobs?repo=secret-query');
  expect(r.status).toBe(200);
  expect(r.headers.get('server-timing')).toMatch(TIMING);
});

it('times error responses: wrong Host, unknown route, POST without the CSRF token', async () => {
  const wrongHost = await raw('/api/jobs', { Host: 'evil.example' });
  expect(wrongHost.status).toBe(400);
  expect(wrongHost.timing).toMatch(TIMING);

  const unknown = await get('/api/nope');
  expect(unknown.status).toBe(404);
  expect(unknown.headers.get('server-timing')).toMatch(TIMING);

  const post = await fetch(new URL('/api/jobs/archive', srv.url), {
    method: 'POST',
    headers: {
      Connection: 'close',
      Origin: new URL(srv.url).origin,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  expect(post.status).toBe(403);
  expect(post.headers.get('server-timing')).toMatch(TIMING);
});

it('times the artifact route, which writes its own headers, and keeps them', async () => {
  const r = await get(`/api/jobs/${id}/artifacts/spec.md`);
  expect(r.status).toBe(200);
  expect(r.headers.get('server-timing')).toMatch(TIMING);
  expect(r.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
  expect(r.headers.get('cache-control')).toBe('no-store');
  expect(r.headers.get('x-content-type-options')).toBe('nosniff');
});

it('leaves static responses alone', async () => {
  const r = await get('/');
  expect(r.status).toBe(200);
  expect(r.headers.has('server-timing')).toBe(false);
});

it('decides from the parsed path, the one the router uses, not the raw request target', async () => {
  const api = await raw('/./api/jobs');
  expect(api.status).toBe(200);
  expect(api.timing).toMatch(TIMING);

  const staticFile = await raw('/api/../index.html');
  expect(staticFile.status).toBe(200);
  expect(staticFile.timing).toBeUndefined();
});
