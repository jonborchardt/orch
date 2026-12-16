/**
 * The dashboard server: node:http bound to loopback, a small JSON API under /api, and the built
 * web app from web/dist. State-changing requests must come from the page itself: same-origin
 * Origin header, JSON content type, and the per-process CSRF token fetched from /api/session.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';

import {
  NotFoundError,
  OwnershipError,
  ToolError,
  UsageError,
  ValidationError,
  WorkflowError,
} from '../core/errors.ts';
import { DEFAULT_PORT, displayPath, displayPaths, webDistDir } from '../core/paths.ts';
import { isAcceptancePath } from '../core/acceptance.ts';
import { acceptanceBytes } from '../ops/acceptance.ts';
import {
  archiveFinished,
  DASHBOARD_SESSION,
  setRepositoryMerge,
  setRepositoryPause,
  stopController,
} from '../ops/actions.ts';
import { mailWatermark, reportJobMail } from '../ops/mail.ts';
import { metrics, parseWindow } from '../ops/metrics.ts';
import { runnerStatus } from '../ops/run.ts';
import {
  addTicket,
  listTickets,
  showTicket,
  ticketAction,
  jobFlow,
  ticketAreas,
  ticketFlow,
  ticketHistory,
} from '../ops/tickets.ts';
import type { Store } from '../storage/client.ts';
import {
  act,
  agents,
  artifactContent,
  assertJobId,
  board,
  detail,
  parseBulkArchive,
  parseRepoMerge,
  parseRepoPause,
  parseStop,
  readiness,
  repos,
  running,
  runs,
  sessionLog,
  tokenUsage,
} from './api.ts';
import { health } from './health.ts';
import { home, reposOverview } from './home.ts';
import { readCaches } from './read-cache.ts';
import type { ApiError, SessionInfo } from './types.ts';

const HOST = '127.0.0.1';
const BODY_LIMIT = 64 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

export interface ServerOptions {
  store: Store;
  port?: number | undefined;
  /** Directory of the built web app; defaults to <install root>/web/dist. */
  webRoot?: string | undefined;
}

export interface RunningServer {
  server: Server;
  url: string;
  port: number;
  csrf: string;
  close(): Promise<void>;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'HttpError';
  }
}

function statusFor(err: unknown): number {
  if (err instanceof HttpError) return err.status;
  if (err instanceof NotFoundError) return 404;
  if (err instanceof UsageError) return 400;
  if (err instanceof OwnershipError || err instanceof WorkflowError) return 409;
  if (err instanceof ValidationError) return 422;
  if (err instanceof ToolError) return 502;
  return 500;
}

/** Percent-decode a URL path segment; malformed escapes are the client's fault, not ours. */
function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new HttpError(400, 'Malformed URL encoding');
  }
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const json = JSON.stringify(displayPaths(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(json);
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    let overflow = false;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      // Keep draining so the client gets a proper 413 instead of a reset connection.
      if (size > BODY_LIMIT) overflow = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (overflow) {
        reject(new HttpError(413, 'Request body too large'));
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) {
        resolvePromise({});
        return;
      }
      try {
        resolvePromise(JSON.parse(text));
      } catch {
        reject(new HttpError(400, 'Body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function startServer(opts: ServerOptions): Promise<RunningServer> {
  const { store } = opts;
  const webRoot = resolve(opts.webRoot ?? webDistDir());
  const csrf = randomBytes(24).toString('hex');
  // Git (and gh) answers the GET handlers may reuse for a stated lifetime; nothing else reads them.
  const caches = readCaches();
  // The web build this server started with: a newer one means `orch ui` should be restarted.
  const shell = join(webRoot, 'index.html');
  const mtime = () => (existsSync(shell) ? statSync(shell).mtimeMs : null);
  const startedWith = mtime();
  let allowedOrigins = new Set<string>();

  const isSameOrigin = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin;
    return origin !== undefined && allowedOrigins.has(origin);
  };

  /** A GET without Origin (same-origin fetch, new tab) passes; a foreign Origin is a 403. */
  const refuseForeignOrigin = (req: IncomingMessage) => {
    if (req.headers.origin !== undefined && !isSameOrigin(req)) {
      throw new HttpError(403, 'Foreign origin');
    }
  };

  const guardHost = (req: IncomingMessage) => {
    // Defeats DNS rebinding: the page must have been loaded from this loopback address.
    const host = req.headers.host ?? '';
    if (!allowedOrigins.has(`http://${host}`)) throw new HttpError(400, `Unexpected Host: ${host}`);
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') {
      throw new HttpError(403, 'Cross-site requests are not allowed');
    }
  };

  const guardMutation = (req: IncomingMessage) => {
    if (!isSameOrigin(req)) throw new HttpError(403, 'Missing or foreign Origin header');
    const type = req.headers['content-type'] ?? '';
    if (!type.startsWith('application/json')) {
      throw new HttpError(415, 'Content-Type must be application/json');
    }
    if (req.headers['x-orch-csrf'] !== csrf) throw new HttpError(403, 'Invalid CSRF token');
  };

  const serveStatic = (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    if (!existsSync(webRoot)) {
      send(res, 503, {
        error: {
          type: 'NotBuilt',
          message: `Dashboard assets not found at ${displayPath(webRoot)}. Run: npm run build`,
        },
      });
      return;
    }
    const decoded = decode(pathname);
    let file = normalize(join(webRoot, decoded));
    const inside = file === webRoot || file.startsWith(webRoot + sep);
    if (!inside) throw new HttpError(404, 'Not found');
    if (!existsSync(file) || statSync(file).isDirectory()) {
      // Single-page app: unknown extension-less paths load the shell.
      if (extname(decoded) !== '') throw new HttpError(404, 'Not found');
      file = join(webRoot, 'index.html');
      if (!existsSync(file)) throw new HttpError(404, 'Not found');
    }
    const ext = extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    res.end(readFileSync(file));
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const started = performance.now();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (!path.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      serveStatic(req, res, path);
      return;
    }
    // Time to headers for every /api/* response, whichever of `send`, a route's own
    // `writeHead`, or the server's catch writes it. Only a duration: never a path or a value.
    const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse;
    res.writeHead = (...args: unknown[]) => {
      res.setHeader('Server-Timing', `handler;dur=${(performance.now() - started).toFixed(1)}`);
      return writeHead(...args);
    };
    guardHost(req);
    const parts = path.slice(5).split('/').filter(Boolean);
    const [root, id, sub, ...rest] = parts;

    if (method === 'GET') {
      if (root === 'session' && !id) {
        // The token is only useful to the page; a foreign page cannot read this response.
        refuseForeignOrigin(req);
        const info: SessionInfo = { csrf };
        send(res, 200, info);
        return;
      }
      if (root === 'repos' && !id) {
        send(res, 200, repos(store));
        return;
      }
      // The Repos tab: runs Git per repository, so the page reads it on demand, never polled.
      if (root === 'repos' && id === 'overview' && !sub) {
        send(res, 200, reposOverview(store, Date.now(), caches));
        return;
      }
      if (root === 'home' && !id) {
        const now = mtime();
        send(
          res,
          200,
          home(store, startedWith !== null && now !== null && now > startedWith, caches),
        );
        return;
      }
      // Analytics read models: aggregates over persisted rows, never a write.
      if (root === 'runs' && !id) {
        const repo = url.searchParams.get('repo') ?? undefined;
        if (repo !== undefined && repo.length > 200) throw new HttpError(400, 'repo too long');
        const window = parseWindow(
          url.searchParams.get('since') ?? undefined,
          url.searchParams.get('until') ?? undefined,
        );
        send(res, 200, runs(store, repo, window, caches));
        return;
      }
      if (root === 'agents' && !id) {
        send(res, 200, agents(store));
        return;
      }
      // What `orch metrics --json` prints for the same `[since, until)`; the Tour's results read it.
      if (root === 'metrics' && !id) {
        const param = (name: string) => url.searchParams.get(name) ?? undefined;
        send(
          res,
          200,
          metrics(store, parseWindow(param('since'), param('until')), caches.repoSlots),
        );
        return;
      }
      // Token usage summed from transcripts: guarded like the Session tab, and never a write.
      if (root === 'usage' && !id) {
        refuseForeignOrigin(req);
        send(res, 200, tokenUsage(store, url.searchParams.get('hours')), {
          'X-Content-Type-Options': 'nosniff',
        });
        return;
      }
      // Health series per UTC hour, from recorded events and rows: display only, never a write.
      if (root === 'health' && !id) {
        send(res, 200, health(store, url.searchParams.get('hours')));
        return;
      }
      // What `orch status` prints. Read-only; a stop request is POST /api/controllers/stop.
      if (root === 'runner' && !id) {
        send(
          res,
          200,
          runnerStatus(store, {
            lookup: caches.lookup,
            installBuild: () => caches.installBuild(),
            drift: caches.drift,
          }),
        );
        return;
      }
      // The header's running dots (ticket 0519): controllers and live checkout claims. Read-only.
      if (root === 'running' && !id) {
        send(
          res,
          200,
          running(store, {
            lookup: caches.lookup,
            installBuild: () => caches.installBuild(),
            drift: caches.drift,
          }),
        );
        return;
      }
      // Tickets: the same operations as `orch ticket`, which do all the validation.
      if (root === 'tickets') {
        const reads = { lookup: caches.lookup, receipt: caches.receipt };
        if (!id) send(res, 200, listTickets(store, Object.fromEntries(url.searchParams), reads));
        else if (id === 'areas' && !sub) send(res, 200, ticketAreas(store));
        else if (!sub) send(res, 200, showTicket(store, id, reads));
        else if (sub === 'history' && rest.length === 0) {
          send(res, 200, ticketHistory(store, id, Object.fromEntries(url.searchParams)));
        } else if (sub === 'flow' && rest.length === 0) {
          // The ticket page's factory map; `?at=<eventId>` draws it at that event.
          send(res, 200, ticketFlow(store, id, Object.fromEntries(url.searchParams)));
        } else throw new HttpError(404, 'Not found');
        return;
      }
      if (root === 'jobs' && !id) {
        const repo = url.searchParams.get('repo') ?? undefined;
        if (repo !== undefined && repo.length > 200) throw new HttpError(400, 'repo too long');
        send(res, 200, board(store, { repo }, caches));
        return;
      }
      if (root === 'jobs' && id && !sub) {
        send(res, 200, detail(store, assertJobId(id), caches));
        return;
      }
      // The job page's factory map: the same model as its ticket's map, drawn at this job.
      if (root === 'jobs' && id && sub === 'flow' && rest.length === 0) {
        send(res, 200, jobFlow(store, assertJobId(id), Object.fromEntries(url.searchParams)));
        return;
      }
      // Advice for the Merge dialog, fetched when it opens; never part of the polled detail.
      if (root === 'jobs' && id && sub === 'readiness' && rest.length === 0) {
        send(res, 200, readiness(store, assertJobId(id), caches));
        return;
      }
      // No query or suffix selects a file: the job's own attached session decides what is read.
      if (root === 'jobs' && id && sub === 'session-log' && rest.length === 0) {
        // Transcripts hold secrets: a foreign page is refused outright, not only unable to read.
        refuseForeignOrigin(req);
        send(res, 200, sessionLog(store, assertJobId(id)), { 'X-Content-Type-Options': 'nosniff' });
        return;
      }
      // A document item's diff against the base: read from Git when its card opens, never polled,
      // and reused for JOB_READ_TTL_MS.
      if (
        root === 'jobs' &&
        id &&
        sub === 'acceptance' &&
        rest.length === 2 &&
        rest[1] === 'diff'
      ) {
        const diff = caches.acceptanceDiff(store, assertJobId(id), decode(rest[0] ?? ''));
        send(res, 200, diff, { 'X-Content-Type-Options': 'nosniff' });
        return;
      }
      if (root === 'jobs' && id && sub === 'artifacts' && rest.length > 0) {
        const rel = rest.map(decode).join('/');
        // No Windows separators, drive or stream colons, or NUL: only plain relative segments.
        if (
          rel.split('/').some((p) => p === '..' || p === '' || p === '.') ||
          /[\\:]/.test(rel) ||
          rel.includes('\u0000')
        ) {
          throw new HttpError(400, 'Bad artifact path');
        }
        // Evidence a person accepts: bytes an agent produced, so never run or sniffed by the
        // browser, and anything that is not a known image, video, or text type is a download.
        if (isAcceptancePath(rel)) {
          refuseForeignOrigin(req);
          const file = acceptanceBytes(store, assertJobId(id), rel);
          res.writeHead(200, {
            'Content-Type': file.mime,
            'Content-Length': String(file.bytes.length),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Cross-Origin-Resource-Policy': 'same-origin',
            ...(file.attachment
              ? { 'Content-Disposition': `attachment; filename="${file.name}"` }
              : {}),
          });
          res.end(file.bytes);
          return;
        }
        const text = artifactContent(store, assertJobId(id), rel);
        res.writeHead(200, {
          // Logs carry CI output an attacker may influence: never rendered, never sniffed.
          'Content-Type': rel.endsWith('.log')
            ? 'text/plain; charset=utf-8'
            : 'text/markdown; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(text);
        return;
      }
      throw new HttpError(404, 'Not found');
    }
    if (method === 'POST') {
      guardMutation(req);
      // Files the runner-state stop request for a live slot; never starts, resumes, or signals.
      if (root === 'controllers' && id === 'stop' && !sub) {
        send(res, 200, stopController(store, parseStop(await readBody(req))));
        return;
      }
      if (root === 'repos' && id === 'merge' && !sub) {
        const b = parseRepoMerge(await readBody(req));
        send(res, 200, setRepositoryMerge(store, b.repo, b.enabled));
        return;
      }
      if (root === 'repos' && id === 'pause' && !sub) {
        const b = parseRepoPause(await readBody(req));
        send(res, 200, setRepositoryPause(store, b.repo, b.paused));
        return;
      }
      if (root === 'jobs' && id === 'archive' && !sub) {
        send(res, 200, archiveFinished(store, parseBulkArchive(await readBody(req)).days));
        return;
      }
      if (root === 'tickets' && rest.length === 0 && (sub === undefined || sub === 'actions')) {
        const body = await readBody(req);
        if (typeof body !== 'object' || body === null || Array.isArray(body)) {
          throw new HttpError(400, 'Body must be a JSON object');
        }
        const raw = { actor: DASHBOARD_SESSION, ...(body as Record<string, unknown>) };
        // The dashboard is a person: a browser cannot claim an agent's origin.
        if (!id) send(res, 201, addTicket(store, { ...raw, fromJob: undefined, role: undefined }));
        else if (sub === 'actions') send(res, 200, ticketAction(store, id, raw));
        else throw new HttpError(404, 'Not found');
        return;
      }
      if (root === 'jobs' && id && sub === 'actions' && rest.length === 0) {
        const body = await readBody(req);
        const mark = mailWatermark(store);
        try {
          send(res, 200, act(store, assertJobId(id), body));
        } finally {
          // After the response: the mail never delays or changes it, and never throws.
          await reportJobMail(store, mark);
        }
        return;
      }
      throw new HttpError(404, 'Not found');
    }
    throw new HttpError(405, 'Method not allowed');
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      const status = statusFor(err);
      const body: ApiError = {
        error: {
          type: err instanceof Error ? err.name : 'Error',
          message:
            status === 500 ? 'Internal error' : err instanceof Error ? err.message : String(err),
        },
      };
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, body);
      else res.end();
    });
  });
  server.requestTimeout = 30_000;

  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? DEFAULT_PORT, HOST, () => {
      const { port } = server.address() as AddressInfo;
      allowedOrigins = new Set([
        `http://${HOST}:${String(port)}`,
        `http://localhost:${String(port)}`,
      ]);
      resolvePromise({
        server,
        port,
        url: `http://${HOST}:${String(port)}/`,
        csrf,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => {
              done();
            });
          }),
      });
    });
  });
}
