/**
 * The user's `jobCheckouts` (ticket 0731, decision 2026-12-26-job-checkout-setting): a ticket's
 * job is created from the checkout the setting names for its repository, whatever checkout the
 * ticket recorded. Two real clones of one bare origin: the ticket is filed from A, the setting
 * names B.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { ValidationError } from '../src/core/errors.ts';
import { canonicalPath, displayPath } from '../src/core/paths.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { runnerStatus } from '../src/ops/run.ts';
import { addTicket, listTickets, showTicket } from '../src/ops/tickets.ts';
import { reposOverview } from '../src/server/home.ts';
import { listJobs } from '../src/storage/jobs.ts';
import {
  gitIn,
  json,
  makeRepo,
  makeRepoWithOrigin,
  orch,
  tempDir,
  type TempStore,
  tempStore,
} from './helpers.ts';

const ORIGIN = 'git@github.com:acme/alpha.git';
const ALPHA = 'github.com/acme/alpha';

let store: TempStore;
/** The working copy the ticket is filed from. */
let a: string;
/** The dedicated clone the setting names. */
let b: string;

/** A second clone of `bare` with the same `origin` URL as the first. */
function secondClone(bare: string): string {
  const dir = tempDir('orch-repo-');
  gitIn(dir, 'clone', '-q', bare, '.');
  gitIn(dir, 'config', 'user.email', 't@t');
  gitIn(dir, 'config', 'user.name', 't');
  gitIn(dir, 'remote', 'set-url', 'origin', ORIGIN);
  gitIn(dir, 'config', `url.${bare.split('\\').join('/')}.insteadOf`, ORIGIN);
  return dir;
}

const setting = (jobCheckouts: Record<string, string>) => {
  writeFileSync(join(store.paths.config, 'factory.json'), JSON.stringify({ jobCheckouts }));
};
const filed = () => addTicket(store, { title: 'Filed from the working copy', repo: a });
const dispatch = (ticket: number, repo?: string) =>
  dispatchJob(store, { ticket, repo, session: 's', cwd: a });
const same = (x: string, y: string) => {
  expect(canonicalPath(x)).toBe(canonicalPath(y));
};
const thrown = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
};

beforeEach(() => {
  store = tempStore();
  const first = makeRepoWithOrigin(ORIGIN);
  a = first.clone;
  b = secondClone(first.bare);
});
afterEach(() => {
  store.cleanup();
});

describe('dispatch', () => {
  it('creates the job in the named clone; the ticket keeps its recorded checkout', () => {
    const t = filed();
    setting({ [ALPHA]: b });

    const r = dispatch(t.id);

    same(r.job.repoPath, b);
    expect(r.job.repo).toBe(ALPHA);
    same(r.readiness.root ?? '', b);
    expect(showTicket(store, t.id).ticket.repoPath).toBe(t.repoPath);
    same(t.repoPath, a);
  });

  it('an explicit --repo still wins', () => {
    const t = filed();
    setting({ [ALPHA]: b });
    same(dispatch(t.id, a).job.repoPath, a);
  });

  it('without an entry for the repository nothing changes; another identity has no effect', () => {
    const t = filed();
    setting({ 'github.com/acme/other': b });
    same(dispatch(t.id).job.repoPath, a);
    const u = filed();
    rmSync(join(store.paths.config, 'factory.json'));
    same(dispatch(u.id).job.repoPath, a);
  });

  it.each([
    ['a missing path', () => join(tempDir(), 'gone'), /does not exist/],
    ['a directory that is not a repository', () => tempDir(), /is not a Git repository/],
    [
      'a clone of another repository',
      () => makeRepo('git@github.com:acme/other.git'),
      /is a clone of github\.com\/acme\/other, not of github\.com\/acme\/alpha/,
    ],
  ])('refuses %s, creates nothing, and blocks the ticket', (_name, make, reason) => {
    const t = filed();
    const path = make();
    setting({ [ALPHA]: path });

    const err = thrown(() => dispatch(t.id));

    expect(err).toBeInstanceOf(ValidationError);
    const message = (err as Error).message;
    expect(message).toContain('"jobCheckouts"');
    expect(message).toContain(displayPath(path));
    expect(message).toMatch(reason);
    expect(message.endsWith('Nothing was created.')).toBe(true);
    // Never the recorded checkout instead.
    expect(listJobs(store.db)).toEqual([]);

    const row = listTickets(store, { view: 'blocked' }).tickets.find((x) => x.id === t.id);
    expect(row).toMatchObject({ ready: false });
    expect(row?.blockedBy[0]).toMatchObject({ kind: 'repository' });
    expect(row?.blockedBy[0]?.detail).toMatch(reason);
  });

  it('judges readiness on the named clone: one without a policy refuses though A has one', () => {
    const t = filed();
    setting({ [ALPHA]: makeRepo(ORIGIN) });
    expect(() => dispatch(t.id)).toThrow(/not ready for the factory.*Nothing was created\./s);
    expect(listJobs(store.db)).toEqual([]);
  });
});

describe('readiness', () => {
  it('a ticket whose recorded checkout is gone is ready when the named clone is usable', () => {
    const t = filed();
    rmSync(a, { recursive: true, force: true });
    expect(listTickets(store, { view: 'ready' }).tickets).toEqual([]);
    setting({ [ALPHA]: b });
    expect(listTickets(store, { view: 'ready' }).tickets.map((x) => x.id)).toEqual([t.id]);
  });

  it('an invalid factory.json leaves the ticket list on the recorded checkout', () => {
    const t = filed();
    writeFileSync(join(store.paths.config, 'factory.json'), '{"jobCheckouts": 3}');
    expect(listTickets(store, { view: 'ready' }).tickets.map((x) => x.id)).toEqual([t.id]);
  });
});

describe('orch status', () => {
  it('names the checkout of each configured repository, and why one is refused', () => {
    expect(runnerStatus(store).jobCheckouts).toEqual([]);
    expect(formatStatus(runnerStatus(store))).not.toContain('jobs from');

    const gone = join(tempDir(), 'gone');
    setting({ [ALPHA]: b, 'github.com/acme/beta': gone });
    const status = runnerStatus(store);
    expect(status.jobCheckouts).toEqual([
      { repo: ALPHA, path: b, refused: null },
      { repo: 'github.com/acme/beta', path: gone, refused: 'does not exist' },
    ]);
    const lines = formatStatus(status).split('\n');
    expect(lines).toContain(`jobs from   ${ALPHA}: ${displayPath(b)}`);
    expect(lines.find((l) => l.includes('github.com/acme/beta'))).toBe(
      `jobs from   github.com/acme/beta: ${displayPath(gone)} ` +
        '(refused: it does not exist; no ticket job is created)',
    );

    const cli = json<{ jobCheckouts: { repo: string; path: string; refused: string | null }[] }>(
      orch(store.home, tempDir(), ['status', '--json']),
    );
    expect(cli.jobCheckouts).toEqual([
      { repo: ALPHA, path: displayPath(b), refused: null },
      { repo: 'github.com/acme/beta', path: displayPath(gone), refused: 'does not exist' },
    ]);
  });
});

describe('Repos overview', () => {
  it('carries the job checkout per row, its readiness, and a row for a setting-only identity', () => {
    filed();
    const before = reposOverview(store).rows.find((r) => r.identity === ALPHA);
    expect(before).toMatchObject({ jobCheckout: null, readiness: { status: 'ready' } });

    // A clone without a committed policy: the row's readiness is the job checkout's, not A's.
    const bare = makeRepo(ORIGIN);
    const gone = join(tempDir(), 'gone');
    setting({ [ALPHA]: bare, 'github.com/acme/only': gone });
    const rows = reposOverview(store).rows;
    expect(rows.map((r) => r.identity)).toEqual([ALPHA, 'github.com/acme/only']);
    expect(rows[0]).toMatchObject({
      jobCheckout: { path: bare, refused: null },
      readiness: { status: 'missing' },
    });
    same(rows[0]?.checkout ?? '', a);
    expect(rows[1]).toMatchObject({
      checkout: null,
      jobCheckout: { path: gone, refused: 'does not exist' },
      readiness: null,
    });
  });

  it('a refused entry never shows the recorded checkout as ready', () => {
    filed();
    const gone = join(tempDir(), 'gone');
    setting({ [ALPHA]: gone });
    const row = reposOverview(store).rows.find((r) => r.identity === ALPHA);
    // A is intact and ready, but no ticket job is created: the row must not say ready.
    same(row?.checkout ?? '', a);
    expect(row).toMatchObject({
      jobCheckout: { path: gone, refused: 'does not exist' },
      readiness: null,
    });
  });
});
