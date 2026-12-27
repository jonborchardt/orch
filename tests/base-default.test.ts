/**
 * Ticket 0726: a job created without an explicit base gets origin's default branch, not the
 * branch the checkout is on, and its readiness is judged at that base (decision
 * 2026-12-26-new-job-base-is-origin-default-branch). Origin is a local bare repository behind
 * `url.<bare>.insteadOf`; nothing reaches the network.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { dispatchJob } from '../src/ops/dispatch.ts';
import { checkReadiness } from '../src/ops/init.ts';
import { describeBase, jobRepository, newJobBase } from '../src/ops/repo.ts';
import { listJobs } from '../src/storage/jobs.ts';
import { createTicket } from '../src/storage/tickets.ts';
import {
  commitFile,
  gitIn,
  json,
  makeRepo,
  makeRepoWithOrigin,
  NOOP_POLICY,
  orch,
  tempDir,
  type TempStore,
  tempStore,
} from './helpers.ts';

const ORIGIN = 'git@github.com:acme/alpha.git';
const OTHER_POLICY = JSON.stringify({
  verification: { commands: [{ id: 'other', command: 'node', args: ['-e', '1'] }] },
});

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makeRepoWithOrigin(ORIGIN));
  gitIn(clone, 'checkout', '-q', '-b', 'side');
});
afterEach(() => {
  store.cleanup();
  for (const d of [clone, bare]) rmSync(d, { recursive: true, force: true });
});

/** A dispatch as the controller makes it: a ticket, no base. */
const dispatch = (repo = clone, base?: string) => {
  const t = createTicket(store, {
    title: 'Do it',
    type: 'bug',
    body: 'b',
    repo: 'github.com/acme/alpha',
    repoPath: repo,
  });
  return dispatchJob(store, { ticket: t.id, session: 's', cwd: repo, base });
};
const push = () => gitIn(clone, 'push', '-q', '-u', 'origin', 'side');

describe('dispatch from a checkout on a side branch', () => {
  const states: [string, () => void][] = [
    ['factory.json identical to main (local-only branch)', () => undefined],
    ['factory.json identical to main (pushed branch)', push],
    [
      'factory.json committed with different commands',
      () => {
        commitFile(clone, 'factory.json', OTHER_POLICY);
        push();
      },
    ],
    [
      'factory.json deleted in a commit',
      () => {
        gitIn(clone, 'rm', '-q', 'factory.json');
        gitIn(clone, 'commit', '-q', '-m', 'drop policy');
      },
    ],
    [
      'factory.json edited and uncommitted',
      () => {
        writeFileSync(join(clone, 'factory.json'), OTHER_POLICY);
      },
    ],
  ];
  it.each(states)('takes main as the base and is ready on its policy: %s (AC1)', (_, arrange) => {
    arrange();
    const { job, readiness } = dispatch();
    expect(job.baseBranch).toBe('main');
    expect(readiness).toMatchObject({
      status: 'ready',
      baseRef: 'origin/main',
      checks: ['noop'],
      next: null,
    });
    expect(readiness.detail).toContain('side is checked out; jobs start from origin/main');
  });

  it('keeps an explicit base: a pushed one is taken, a local-only one refused (AC4)', () => {
    expect(() => dispatch(clone, 'side')).toThrow(
      /Base branch side does not exist on origin; push it first with git push -u origin side\. Nothing was created\./,
    );
    expect(listJobs(store.db)).toEqual([]);
    push();
    expect(dispatch(clone, 'side').job.baseBranch).toBe('side');
  });

  it('follows origin when its default branch was renamed, and the local origin/HEAD when origin does not answer (AC7)', () => {
    gitIn(clone, 'push', '-q', 'origin', 'main:trunk');
    gitIn(bare, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    expect(dispatch().job.baseBranch).toBe('trunk');

    // Origin now unreachable (a directory that is not a repository); the local origin/HEAD says main.
    gitIn(clone, 'remote', 'set-head', 'origin', 'main');
    gitIn(clone, 'config', '--unset-all', `url.${bare.split('\\').join('/')}.insteadOf`);
    const gone = tempDir('orch-gone-');
    gitIn(clone, 'config', `url.${gone.split('\\').join('/')}.insteadOf`, ORIGIN);
    expect(newJobBase(clone)).toEqual({ branch: 'main', source: 'origin', checkedOut: 'side' });
    expect(jobRepository(clone).base).toBe('main');
  });
});

describe('origin renamed its default branch and the clone never fetched it', () => {
  it('refuses with no-base-branch, names git fetch origin, and creates nothing (ticket 0735)', () => {
    // Made on the bare side, so the clone has neither origin/trunk nor a local trunk.
    gitIn(bare, 'branch', 'trunk', 'main');
    gitIn(bare, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    expect(() => dispatch()).toThrow(/\(no-base-branch\).*git fetch origin/s);
    expect(listJobs(store.db)).toEqual([]);
  });
});

describe('the default branch has no policy yet', () => {
  it('refuses with unconfigured, naming origin/main, and creates nothing (AC2)', () => {
    const empty = tempDir('orch-bare-');
    gitIn(empty, 'init', '-q', '--bare', '-b', 'main');
    const repo = makeRepo(ORIGIN);
    try {
      gitIn(repo, 'config', `url.${empty.split('\\').join('/')}.insteadOf`, ORIGIN);
      gitIn(repo, 'push', '-q', '-u', 'origin', 'main');
      gitIn(repo, 'checkout', '-q', '-b', 'chore/orch-setup');
      commitFile(repo, 'factory.json', NOOP_POLICY);
      expect(() => dispatch(repo)).toThrow(
        /\(unconfigured\).*origin\/main.*Nothing was created\./s,
      );
      expect(listJobs(store.db)).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('without an origin to ask', () => {
  it('takes the checked-out branch when origin is absent or was never fetched (AC6)', () => {
    for (const repo of [makeRepo(), makeRepo('git@github.com:acme/never-fetched.git')]) {
      try {
        gitIn(repo, 'checkout', '-q', '-b', 'side');
        commitFile(repo, 'factory.json', NOOP_POLICY);
        expect(newJobBase(repo)).toEqual({
          branch: 'side',
          source: 'checkout',
          checkedOut: 'side',
        });
        expect(dispatch(repo).job.baseBranch).toBe('side');
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    }
  });

  it('words the checkout base without implying an origin exists (ticket 0735)', () => {
    const repo = makeRepo();
    try {
      gitIn(repo, 'checkout', '-q', '-b', 'side');
      const base = newJobBase(repo);
      expect(base).toEqual({ branch: 'side', source: 'checkout', checkedOut: 'side' });
      const line = base === null ? '' : describeBase(base);
      expect(line).not.toContain('origin names');
      expect(line).toBe('side, the checked-out branch (no origin default branch to use)');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('does not suggest git fetch origin for a missing branch without an origin (ticket 0735)', () => {
    const repo = makeRepo();
    try {
      commitFile(repo, 'factory.json', NOOP_POLICY);
      const r = checkReadiness(repo, undefined, 'absent');
      expect(r.status).toBe('no-base-branch');
      expect(r.next).not.toContain('git fetch origin');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('orch factory start and orch job create', () => {
  it('record main without --base and the side branch with it (AC5)', () => {
    push();
    const base = (args: string[]) => {
      const r = orch(store.home, clone, [...args, '--description', 'd', '--json']);
      expect(r.code, r.err).toBe(0);
      return json<{ job: { baseBranch: string } }>(r).job.baseBranch;
    };
    expect(base(['job', 'create', '--title', 'a'])).toBe('main');
    expect(base(['job', 'create', '--title', 'b', '--base', 'side'])).toBe('side');
    expect(base(['factory', 'start', '--title', 'c', '--session', 's'])).toBe('main');
    expect(base(['factory', 'start', '--title', 'd', '--session', 's', '--base', 'side'])).toBe(
      'side',
    );
  });
});
