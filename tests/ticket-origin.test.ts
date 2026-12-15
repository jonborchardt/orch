/** Ticket 0281: where a ticket came from (person, agent, orch), captured by `orch ticket add`. */
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import type { TicketDetail, TicketList, TicketView } from '../src/ops/tickets.ts';
import { openStore } from '../src/storage/client.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { createJob } from '../src/storage/jobs.ts';
import { artifacts, jobs } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import {
  gitIn,
  homePaths,
  json,
  makeRepo,
  makeRepoWithOrigin,
  orch,
  tempDir,
  tempStore,
} from './helpers.ts';

let home: string;
let alpha: string;
let jobId: string;
let head: string;
let parent: number;
let unknown: number;

beforeAll(() => {
  home = tempDir();
  alpha = makeRepoWithOrigin('git@github.com:acme/alpha.git').clone;
  const worktree = join(tempDir(), 'wt');
  gitIn(alpha, 'worktree', 'add', '-b', 'job-branch', worktree);
  head = gitIn(worktree, 'rev-parse', 'HEAD');
  const store = openStore(homePaths(home));
  const repo = 'github.com/acme/alpha';
  // A row as the migration leaves an existing ticket: no origin.
  unknown = createTicket(store, { title: 'Old', repo, repoPath: alpha }).id;
  parent = createTicket(store, { title: 'Parent', repo, repoPath: alpha }).id;
  const job = createJob(store, {
    title: 'j',
    description: 'd',
    repo,
    repoPath: alpha,
    baseBranch: 'main',
    ticketId: parent,
  });
  store.db.update(jobs).set({ worktreePath: worktree }).where(eq(jobs.id, job.id)).run();
  jobId = job.id;
  store.close();
});

const t = (env: NodeJS.ProcessEnv, ...args: string[]) =>
  orch(home, alpha, ['ticket', ...args, '--json'], env);
const add = (env: NodeJS.ProcessEnv, ...args: string[]) => {
  const r = t(env, 'add', ...args);
  if (r.code !== 0) throw new Error(`add exited ${String(r.code)}: ${r.err}`);
  return json<TicketView>(r);
};
const total = () => json<TicketList>(t({}, 'list')).total;
/** An agent's filing carries a `## What` with an example (ticket 0510). */
const WHAT = '--body=## What\nIt fails, for example on start. Guard it, because it loses work.';

describe('ticket origin', () => {
  it('records an agent from ORCH_JOB or --from-job, the flag winning, with the role', () => {
    const agent = {
      origin: 'agent',
      originJob: jobId,
      originTicket: parent,
      originCommit: head,
    };
    const fromEnv = add({ ORCH_JOB: jobId }, 'From env', WHAT);
    expect(fromEnv).toMatchObject({ ...agent, originRole: null });
    const history = json<{ type: string; payload: unknown }[]>(
      t({}, 'history', String(fromEnv.id)),
    );
    expect(history[0]).toMatchObject({ type: 'ticket.created', payload: agent });
    expect(add({}, 'From flag', '--from-job', jobId, '--role', 'builder', WHAT)).toMatchObject({
      ...agent,
      originRole: 'builder',
    });
    expect(
      add({ ORCH_JOB: 'job-doesnotexist' }, 'Flag wins', '--from-job', jobId, WHAT),
    ).toMatchObject(agent);
    const before = total();
    expect(t({}, 'add', 'Bad role', '--from-job', jobId, '--role', 'nonsense', WHAT).code).toBe(1);
    expect(t({}, 'add', 'No job', '--from-job', 'job-doesnotexist').code).toBe(3);
    expect(t({ ORCH_JOB: 'job-doesnotexist' }, 'add', 'No job').code).toBe(3);
    expect(total()).toBe(before);
  });

  it('records a person without a job and orch for a split follow-up', () => {
    const person = add({ ORCH_JOB: '' }, 'By hand', '--body=- [ ] one\n- [ ] two');
    expect(person).toMatchObject({
      origin: 'person',
      originJob: null,
      originTicket: null,
      originCommit: null,
      originRole: null,
    });
    const { followUp } = json<{ followUp: number }>(
      t({ ORCH_JOB: jobId }, 'split', String(person.id)),
    );
    expect(json<TicketDetail>(t({}, 'show', String(followUp))).ticket).toMatchObject({
      origin: 'orch',
      originJob: null,
    });
  });

  it('filters by origin, never matching an unknown one, and shows it', () => {
    const agents = json<TicketList>(t({}, 'list', '--origin', 'agent')).tickets;
    expect(agents.length).toBe(3);
    expect(agents.every((x) => x.origin === 'agent')).toBe(true);
    for (const o of ['agent', 'person', 'orch']) {
      const ids = json<TicketList>(t({}, 'list', '--origin', o)).tickets.map((x) => x.id);
      expect(ids).not.toContain(unknown);
    }
    expect(t({}, 'list', '--origin', 'bogus').code).toBe(1);

    const old = json<TicketDetail>(t({}, 'show', String(unknown)));
    expect(old.ticket.origin).toBeNull();
    const id = String(agents[1]?.id);
    expect(json<TicketDetail>(t({}, 'show', id)).ticket).toMatchObject({ origin: 'agent' });
    const text = orch(home, alpha, ['ticket', 'show', id]).out;
    expect(text).toContain(
      `agent, job ${jobId}, ticket ${String(parent).padStart(4, '0')}, commit ${head.slice(0, 7)}, role builder`,
    );
    expect(orch(home, alpha, ['ticket', 'show', String(unknown)]).out).toMatch(
      /originLine\s+unknown/,
    );
  });

  it('records a null commit when the job worktree is gone', () => {
    const store = openStore(homePaths(home));
    store.db
      .update(jobs)
      .set({ worktreePath: join(tempDir(), 'gone') })
      .where(eq(jobs.id, jobId))
      .run();
    store.close();
    expect(add({}, 'Gone', '--from-job', jobId, WHAT)).toMatchObject({
      origin: 'agent',
      originJob: jobId,
      originCommit: null,
    });
  });
});

describe('the artifact that raised an agent ticket (ticket 0510)', () => {
  it("is the origin job's artifact for the role: the first at or after the filing, else the latest", () => {
    const store = tempStore();
    try {
      const repoPath = makeRepo('git@github.com:acme/alpha.git');
      const job = createJob(store, {
        title: 'j',
        description: 'd',
        repo: 'github.com/acme/alpha',
        repoPath,
        baseBranch: 'main',
      }).id;
      const PAST = '2000-01-01T00:00:00.000Z';
      const rows: [string, string][] = [
        ['round-1/review-correctness.md', PAST],
        ['round-3/review-correctness.md', '2999-02-01T00:00:00.000Z'],
        ['round-2/review-correctness.md', '2999-01-01T00:00:00.000Z'],
        ['round-1/review-security.md', PAST],
        ['decision.md', PAST],
        ['build.md', '2999-01-01T00:00:00.000Z'],
        ['round-1/simplify-review.md', PAST],
        ['spec.md', PAST],
      ];
      for (const [path, createdAt] of rows) {
        store.db
          .insert(artifacts)
          .values({ jobId: job, stage: 'review', round: null, path, bytes: 1, createdAt })
          .run();
      }
      const raised = (role: string | undefined, fromJob: string | null = job) =>
        showTicket(
          store,
          addTicket(store, {
            title: `Raised by ${role ?? 'nobody'} ${fromJob === null ? 'by hand' : 'in a job'}`,
            repo: repoPath,
            type: 'bug',
            ...(fromJob === null ? {} : { fromJob }),
            ...(role === undefined ? {} : { role }),
            body: '## What\nIt fails, for example on start. Guard it, because it loses work.',
          }).id,
        ).originArtifact;
      expect(raised('correctness')).toBe('round-2/review-correctness.md');
      expect(raised('security')).toBe('round-1/review-security.md');
      expect(raised('approver')).toBe('decision.md');
      expect(raised('builder')).toBe('build.md');
      expect(raised('simplifier')).toBe('round-1/simplify-review.md');
      expect(raised('spec-writer')).toBe('spec.md');
      // No role, no job, or no artifact the role writes: null.
      expect(raised(undefined)).toBeNull();
      expect(raised(undefined, null)).toBeNull();
      expect(raised('ux')).toBeNull();
      expect(raised('spec-challenger')).toBeNull();
    } finally {
      store.cleanup();
    }
  });
});
