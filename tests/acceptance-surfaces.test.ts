/**
 * Where a person meets acceptance items (ticket 0376): the dashboard's read models, the route
 * that serves the registered bytes, the diff route, the POSTed answers, Home's group, the board
 * count the Tickets queue shows, and the status mail's link. Rows and files are written directly,
 * so no job is driven; tests/acceptance-gate.test.ts and acceptance-reject.test.ts drive real ones.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { now } from '../src/core/workflow.ts';
import { reportJobMail } from '../src/ops/mail.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { board } from '../src/server/api.ts';
import { home } from '../src/server/home.ts';
import { type RunningServer, startServer } from '../src/server/http.ts';
import type {
  AcceptanceDiff,
  ActionResponse,
  JobDetailView,
  SessionInfo,
} from '../src/server/types.ts';
import { upsertArtifact } from '../src/storage/artifacts.ts';
import { appendEvent, listEvents, maxEventId } from '../src/storage/events.ts';
import { createJob, getJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import {
  commitFile,
  gitIn,
  makeRepoWithOrigin,
  tempDir,
  type TempStore,
  tempStore,
} from './helpers.ts';
import { CERT, type FakeSmtp, fakeSmtp } from './mail-server.ts';

const BODY = [
  '## Acceptance items',
  '',
  '- screenshot: Accept the empty state',
  '- document README.md: Is this wording right?',
  '- artifact report.html: The generated report',
  '- artifact chart.svg: The chart',
  '- artifact data.bin: The raw data',
  '- video: The export flow',
  '',
].join('\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let store: TempStore;
let server: RunningServer;
let smtp: FakeSmtp;
let clone: string;
let id = '';
let head = '';
let ticketId = 0;
const dirs: string[] = [];

const api = (path: string, init: RequestInit = {}) =>
  fetch(new URL(path, server.url), {
    ...init,
    headers: {
      ...((init.headers as Record<string, string> | undefined) ?? {}),
      Connection: 'close',
    },
  });
/** Sent raw: `fetch` normalizes the path and refuses to override Host. */
const raw = (path: string, headers: Record<string, string> = {}) =>
  new Promise<number>((resolve) => {
    request({ host: '127.0.0.1', port: server.port, path, headers }, (res) => {
      resolve(res.statusCode ?? 0);
      res.resume();
    }).end();
  });
const file = (rel: string) => `/api/jobs/${id}/artifacts/${rel}`;
const dir = () => jobArtifactDir(id, store.paths);

/** Write a file under the artifact directory and register its row, as `artifact add` leaves it. */
function put(rel: string, bytes: Buffer | string, at = head): void {
  const abs = join(dir(), ...rel.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
  upsertArtifact(store.db, {
    jobId: id,
    stage: 'pr',
    round: null,
    path: rel,
    bytes: Buffer.byteLength(bytes),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    marker: null,
    head: at,
    specSha256: null,
    createdAt: now(),
  });
}

beforeAll(async () => {
  smtp = await fakeSmtp();
  setDefaultCACertificates([...getCACertificates('default'), CERT]);
  store = tempStore();
  const webRoot = tempDir('orch-web-');
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>shell</title>');
  server = await startServer({ store, port: 0, webRoot });
  const repo = makeRepoWithOrigin();
  clone = repo.clone;
  dirs.push(webRoot, repo.clone, repo.bare);
  // README.md exists on the base and changes on the job's branch.
  commitFile(clone, 'README.md', '# Export\n\nOld wording.\n');
  gitIn(clone, 'push', '-q', 'origin', 'main');
  gitIn(clone, 'checkout', '-q', '-b', 'factory/job');
  head = commitFile(clone, 'README.md', '# Export\n\nNew wording.\n');
  commitFile(clone, 'NEW.md', '# New\n');
  head = gitIn(clone, 'rev-parse', 'HEAD');
  gitIn(clone, 'checkout', '-q', 'main');

  ticketId = addTicket(store, { title: 'Reword the README', repo: clone, body: BODY }).id;
  const job = createJob(store, {
    title: 'Ticket: Reword the README',
    description: 'reword',
    repo: 'github.com/acme/alpha',
    repoPath: clone,
    baseBranch: 'main',
    ticketId,
  });
  id = job.id;
  // Completed on a passing CI verdict with the PR ready: what `orch gh ci` leaves.
  store.db
    .update(jobs)
    .set({
      stage: 'completed',
      status: 'completed',
      branch: 'factory/job',
      prUrl: 'https://github.com/acme/alpha/pull/1',
      prState: 'ready',
      ciStatus: 'passing',
      ciHead: head,
      completedAt: now(),
    })
    .where(eq(jobs.id, id))
    .run();
  appendEvent(store.db, id, 'job.completed', { head, prUrl: 'x' }, null, now());
  put('acceptance/a1/light.png', PNG);
  put('acceptance/a1/dark.png', Buffer.concat([PNG, PNG]));
  put('acceptance/a2/README.md', '# Export\n\nNew wording.\n');
  put('acceptance/a3/report.html', '<script>alert(1)</script>');
  put('acceptance/a4/chart.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  put('acceptance/a5/data.bin', Buffer.from([0, 1, 2]));
  put('acceptance/a6/run.webm', Buffer.from([0x1a, 0x45]));
  put('acceptance/a6/transcript.md', 'The export runs start to finish.\n');
}, 120_000);
afterAll(async () => {
  await server.close();
  await smtp.close();
  store.cleanup();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('acceptance on the dashboard API', () => {
  it('the job and ticket details carry the view: items, state, files, digest, awaiting', async () => {
    const d = (await (await api(`/api/jobs/${id}`)).json()) as JobDetailView;
    const view = d.acceptance;
    expect(view).toMatchObject({
      jobId: id,
      head,
      awaiting: 6,
      open: true,
      waiting:
        '6 items await acceptance (a1 pending, a2 pending, a3 pending, a4 pending, a5 pending, a6 pending)',
    });
    expect(view?.items.map((i) => [i.id, i.kind, i.state, i.source, i.diff])).toEqual([
      ['a1', 'screenshot', 'pending', 'ticket', false],
      ['a2', 'document', 'pending', 'ticket', true],
      ['a3', 'artifact', 'pending', 'ticket', false],
      ['a4', 'artifact', 'pending', 'ticket', false],
      ['a5', 'artifact', 'pending', 'ticket', false],
      ['a6', 'video', 'pending', 'ticket', false],
    ]);
    expect(view?.items[0]?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(view?.items[0]?.decision).toBeNull();
    const shows = view?.items.flatMap((i) =>
      i.files.map((f) => [f.name, f.show, f.variant, f.mime]),
    );
    expect(shows).toEqual([
      ['light.png', 'image', 'light', 'image/png'],
      ['dark.png', 'image', 'dark', 'image/png'],
      ['README.md', 'markdown', null, 'text/plain; charset=utf-8'],
      ['report.html', 'download', null, 'application/octet-stream'],
      ['chart.svg', 'download', null, 'application/octet-stream'],
      ['data.bin', 'download', null, 'application/octet-stream'],
      ['run.webm', 'video', null, 'video/webm'],
      ['transcript.md', 'markdown', null, 'text/plain; charset=utf-8'],
    ]);
    expect(view?.items[0]?.files[0]?.url).toBe(file('acceptance/a1/light.png'));
    // Binary evidence is never inlined into the polled detail.
    expect(Object.keys(d.contents).filter((p) => p.startsWith('acceptance/'))).toEqual([]);
    // The ticket shows the same view for its job.
    expect(showTicket(store, ticketId).acceptance).toEqual(view);
    const t = (await (await api(`/api/tickets/${String(ticketId)}`)).json()) as {
      acceptance: unknown;
    };
    expect(t.acceptance).toEqual(view);
  });

  it('serves registered bytes only, never to be run or sniffed', async () => {
    const png = await api(file('acceptance/a1/light.png'));
    expect(png.status).toBe(200);
    expect(Buffer.from(await png.arrayBuffer())).toEqual(PNG);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect(png.headers.get('x-content-type-options')).toBe('nosniff');
    expect(png.headers.get('cache-control')).toBe('no-store');
    expect(png.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(png.headers.get('content-disposition')).toBeNull();
    // Markdown is plain text to the browser; the page renders it itself.
    const md = await api(file('acceptance/a2/README.md'));
    expect(md.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await md.text()).toBe('# Export\n\nNew wording.\n');
    // .html, .svg, and an unknown type are downloads.
    for (const rel of [
      'acceptance/a3/report.html',
      'acceptance/a4/chart.svg',
      'acceptance/a5/data.bin',
    ]) {
      const r = await api(file(rel));
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toBe('application/octet-stream');
      expect(r.headers.get('content-disposition')).toBe(
        `attachment; filename="${rel.split('/').at(-1) ?? ''}"`,
      );
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    }
    expect((await api(file('acceptance/a6/run.webm'))).headers.get('content-type')).toBe(
      'video/webm',
    );
  });

  it('refuses an unregistered path, a path out, a link out, a changed file, and a foreign caller', async () => {
    writeFileSync(join(dir(), 'acceptance', 'a1', 'stray.png'), PNG);
    expect(await raw(file('acceptance/a1/stray.png'))).toBe(404);
    // `..` is resolved by the URL parser before any route: it names another artifact path, which
    // is not registered; an encoded one reaches the route and is refused there.
    writeFileSync(join(dir(), 'secret.md'), '# not registered\n');
    expect(await raw(file('acceptance/a1/../../secret.md'))).toBe(422);
    expect(await raw(file('acceptance/a1/..%2f..%2fsecret.md'))).toBe(400);
    expect(await raw(file('acceptance/a1/%2e%2e/%2e%2e/secret.md'))).toBe(422);
    expect(await raw(file('acceptance/C:/Windows/win.ini'))).toBe(400);
    expect(await raw(file('acceptance//etc/passwd'))).toBe(404);
    expect(await raw(file('acceptance/a1/light.png'), { Host: 'evil.example' })).toBe(400);
    expect(await raw(file('acceptance/a1/light.png'), { Origin: 'http://evil.example' })).toBe(403);
    expect(await raw(file('acceptance/a1/light.png'), { 'Sec-Fetch-Site': 'cross-site' })).toBe(
      403,
    );
    expect(await raw(`/api/jobs/job-00000000/artifacts/acceptance/a1/light.png`)).toBe(404);
    // Changed on disk since it was registered: not what was registered, so not served.
    writeFileSync(join(dir(), 'acceptance', 'a5', 'data.bin'), Buffer.from([9, 9, 9]));
    expect(await raw(file('acceptance/a5/data.bin'))).toBe(422);
    writeFileSync(join(dir(), 'acceptance', 'a5', 'data.bin'), Buffer.from([0, 1, 2]));
    // The item's directory replaced by a link that leaves the artifact directory.
    const outside = tempDir('orch-outside-');
    dirs.push(outside);
    writeFileSync(join(outside, 'chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    rmSync(join(dir(), 'acceptance', 'a4'), { recursive: true });
    symlinkSync(outside, join(dir(), 'acceptance', 'a4'), 'junction');
    expect(await raw(file('acceptance/a4/chart.svg'))).toBe(422);
    rmSync(join(dir(), 'acceptance', 'a4'), { recursive: true });
    mkdirSync(join(dir(), 'acceptance', 'a4'));
    writeFileSync(
      join(dir(), 'acceptance', 'a4', 'chart.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
    );
    expect(await raw(file('acceptance/a4/chart.svg'))).toBe(200);
  });

  it('gives a document its diff against the merge base, on demand', async () => {
    const r = await api(`/api/jobs/${id}/acceptance/a2/diff`);
    expect(r.status).toBe(200);
    const d = (await r.json()) as AcceptanceDiff;
    expect(d).toMatchObject({ target: 'README.md', head, existed: true });
    expect(d.base).toBe(gitIn(clone, 'rev-parse', 'main'));
    expect(d.diff).toContain('-Old wording.');
    expect(d.diff).toContain('+New wording.');
    expect((await api(`/api/jobs/${id}/acceptance/a1/diff`)).status).toBe(422);
    expect((await api(`/api/jobs/${id}/acceptance/a9/diff`)).status).toBe(404);
    expect(await raw(`/api/jobs/${id}/acceptance/a2/diff`, { Host: 'evil.example' })).toBe(400);
  });

  it('Home groups the job under awaiting acceptance, and the board counts its items', () => {
    // The job once, as awaiting acceptance; its in-progress ticket keeps its own entry, as ever.
    expect(home(store, false).needs.map((n) => [n.kind, n.ref, n.href])).toEqual([
      ['awaiting-acceptance', id, `#/jobs/${id}?panel=acceptance`],
      ['ticket', '0001', '#/tickets/0001'],
    ]);
    expect(home(store, false).needs[0]?.text).toContain('6 items await acceptance');
    expect(board(store).find((r) => r.id === id)?.awaitingAcceptance).toBe(6);
  });

  it('the status mail links straight to the panel', async () => {
    const mark = maxEventId(store.db);
    appendEvent(
      store.db,
      id,
      'runner.stopped',
      { outcome: 'needs-human', code: 'awaiting-acceptance', reason: 'x', next: 'y' },
      null,
      now(),
    );
    const out = await reportJobMail(store, mark, smtp.env());
    expect(out).toEqual([expect.objectContaining({ jobId: id, error: null })]);
    const body = smtp.messages.at(-1)?.body.replace(/\r\n/g, '\n') ?? '';
    const line = body.split('\n').find((l) => l.startsWith('Acceptance: '));
    expect(line).toContain('6 items await acceptance');
    expect(line).toMatch(new RegExp(`http://127\\.0\\.0\\.1:\\d+/#/jobs/${id}\\?panel=acceptance`));
  });

  it('accept and reject are POSTed actions behind the CSRF guard, recorded as events', async () => {
    const { csrf } = (await (await api('/api/session')).json()) as SessionInfo;
    const same = {
      Origin: `http://127.0.0.1:${String(server.port)}`,
      'Content-Type': 'application/json',
    };
    const post = (body: unknown, headers: Record<string, string>) =>
      api(`/api/jobs/${id}/actions`, { method: 'POST', headers, body: JSON.stringify(body) });
    const d = (await (await api(`/api/jobs/${id}`)).json()) as JobDetailView;
    const digest = d.acceptance?.items[0]?.digest ?? '';
    const accept = { action: 'accept-item', item: 'a1', digest, reason: 'both look right' };
    expect((await post(accept, same)).status).toBe(403);
    expect(
      (await post(accept, { ...same, Origin: 'http://evil.example', 'X-Orch-Csrf': csrf })).status,
    ).toBe(403);
    const h = { ...same, 'X-Orch-Csrf': csrf };
    expect((await post({ action: 'accept-item', item: 'a1' }, h)).status).toBe(422);
    expect((await post({ ...accept, digest: 'f'.repeat(64) }, h)).status).toBe(422);
    expect((await post({ ...accept, item: 'a9' }, h)).status).toBe(404);
    expect((await post({ ...accept, answer: 'mine' }, h)).status).toBe(422);
    expect((await post({ action: 'cancel', item: 'a1' }, h)).status).toBe(422);
    const ok = await post(accept, h);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as ActionResponse).message).toContain('Accepted a1');
    const decided = listEvents(store.db, id, 1000).filter((e) => e.type === 'acceptance.decided');
    expect(decided.map((e) => [e.actor, e.payload])).toEqual([
      [
        'dashboard',
        {
          item: 'a1',
          kind: 'screenshot',
          decision: 'accept',
          digest,
          head,
          note: 'both look right',
          source: 'dashboard',
        },
      ],
    ]);
    const after = (await (await api(`/api/jobs/${id}`)).json()) as JobDetailView;
    expect(after.acceptance?.awaiting).toBe(5);
    expect(after.acceptance?.items[0]).toMatchObject({
      state: 'accepted',
      decision: { decision: 'accept', actor: 'dashboard', note: 'both look right' },
    });
    // A reject without a note is refused before anything is written; with one it reopens the job.
    const a3 = after.acceptance?.items[2]?.digest ?? '';
    expect((await post({ action: 'reject-item', item: 'a3', digest: a3 }, h)).status).toBe(422);
    expect(getJob(store.db, id).stage).toBe('completed');
    const rejected = await post(
      { action: 'reject-item', item: 'a3', digest: a3, reason: 'no HTML' },
      h,
    );
    expect(rejected.status).toBe(200);
    expect(getJob(store.db, id)).toMatchObject({ stage: 'build', status: 'pending' });
    // Reopened: it is being worked on again, not waiting on Home.
    expect(home(store, false).needs.filter((n) => n.kind === 'awaiting-acceptance')).toEqual([]);
    expect(board(store).find((r) => r.id === id)?.awaitingAcceptance).toBe(0);
  });
});
