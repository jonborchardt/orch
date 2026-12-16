/**
 * The ticket page's factory map, read from storage: the authority that fixes its shape, the
 * current card's waiting line, what orch ran on the repository, and the job switcher.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { UsageError } from '../src/core/errors.ts';
import { displayPath } from '../src/core/paths.ts';
import { ticketKey } from '../src/core/tickets.ts';
import { addTicket, jobFlow, ticketFlow } from '../src/ops/tickets.ts';
import { upsertArtifact } from '../src/storage/artifacts.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { type Job, jobs, verificationRuns } from '../src/storage/schema.ts';
import { setTicketLink } from '../src/storage/tickets.ts';
import { commitFile, makeRepo, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let repo: string;

beforeAll(() => {
  store = tempStore();
  repo = makeRepo('git@github.com:acme/alpha.git');
});
afterAll(() => {
  store.cleanup();
});

/** A ticket whose job recorded `stages` started and completed in turn, then `next` started. */
function ticketWith(stages: string[], next: string | null): number {
  const ticket = addTicket(store, { title: `t ${String(Math.random())}`, repo }).id;
  const job = createJob(store, {
    title: 'j',
    description: 'd',
    repo: 'github.com/acme/alpha',
    repoPath: repo,
    baseBranch: 'main',
    ticketId: ticket,
  });
  const at = new Date().toISOString();
  for (const stage of stages) {
    appendEvent(store.db, job.id, 'stage.started', { stage }, null, at);
    appendEvent(store.db, job.id, 'stage.completed', { stage, round: 1 }, null, at);
  }
  if (next) appendEvent(store.db, job.id, 'stage.started', { stage: next }, null, at);
  return ticket;
}

describe('ticketFlow authority', () => {
  it('draws a job whose events go simplify → pr as ci, and simplify → review as local', () => {
    const ci = ticketFlow(store, ticketWith(['spec', 'build', 'simplify'], 'pr'));
    expect(ci.authority).toBe('ci');
    expect(ci.graph.authority).toBe('ci');
    expect(ci.graph.edges.find((e) => e.id === 'apply>pr')?.count).toBe(1);
    expect(ci.graph.edges.some((e) => e.id === 'apply>select')).toBe(false);

    const local = ticketFlow(store, ticketWith(['spec', 'build', 'simplify'], 'review'));
    expect(local.authority).toBe('local');
    expect(local.graph.edges.find((e) => e.id === 'apply>select')?.count).toBe(1);
    expect(local.graph.edges.some((e) => e.id === 'ci>select')).toBe(false);
  });

  it('keeps the recorded authority at an event before the evidence', () => {
    const id = ticketWith(['spec', 'build', 'simplify'], 'pr');
    const first = ticketFlow(store, id).steps[0]?.id ?? 0;
    expect(ticketFlow(store, id, { at: String(first) }).graph.authority).toBe('ci');
  });

  it('falls back to the policy at the base, else local', () => {
    expect(ticketFlow(store, ticketWith(['spec'], 'build')).authority).toBe('local');
    commitFile(
      repo,
      'factory.json',
      JSON.stringify({ verification: { authority: 'ci', commands: [] } }),
    );
    expect(ticketFlow(store, ticketWith(['spec'], 'build')).authority).toBe('ci');
  });
});

/** A ticket (with `body`) and its job, whose events started `stages` in turn; `row` patches the job. */
function jobWith(stages: string[], row: Partial<Job> = {}, body?: string) {
  const ticket = addTicket(store, { title: `w ${String(Math.random())}`, repo, body }).id;
  const job = createJob(store, {
    title: 'j',
    description: 'd',
    repo: 'github.com/acme/alpha',
    repoPath: repo,
    baseBranch: 'main',
    ticketId: ticket,
  });
  const at = new Date().toISOString();
  stages.forEach((stage, i) => {
    if (i > 0) appendEvent(store.db, job.id, 'stage.completed', { stage: stages[i - 1] }, null, at);
    appendEvent(store.db, job.id, 'stage.started', { stage }, null, at);
  });
  if (Object.keys(row).length > 0) store.db.update(jobs).set(row).where(eq(jobs.id, job.id)).run();
  return { ticket, id: job.id };
}

/** Held by a live session: no blocker to report. */
const running = (stage: Job['stage']): Partial<Job> => ({
  stage,
  status: 'running',
  ownerSession: 'sess',
  leaseExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});
const ITEM = '## Acceptance items\n\n- artifact report.html: The report\n';
const checks = (n: number, done: number) =>
  Array.from({ length: n }, (_, i) => ({
    name: `check ${String(i)}`,
    status: i < done ? 'completed' : 'in_progress',
    conclusion: i < done ? 'success' : '',
  }));
const CI_STAGES = ['spec', 'build', 'simplify', 'review', 'approve', 'pr', 'ci'];

function observe(id: string, head: string, n: number, done: number) {
  appendEvent(
    store.db,
    id,
    'ci.observed',
    { ciStatus: 'pending', head, checks: checks(n, done) },
    null,
    new Date().toISOString(),
  );
}

describe('ticketFlow waiting line', () => {
  it('asks the person for an item with evidence', () => {
    const { ticket, id } = jobWith(['spec', 'build'], running('build'), ITEM);
    upsertArtifact(store.db, {
      jobId: id,
      stage: 'build',
      round: null,
      path: 'acceptance/a1/report.html',
      bytes: 3,
      sha256: 'x',
      marker: null,
      head: 'abc1234',
      specSha256: null,
      createdAt: new Date().toISOString(),
    });
    expect(ticketFlow(store, ticket).waiting).toBe(
      'Waiting on you: 1 item awaits acceptance (a1 pending)',
    );
  });

  it('counts the checks at the CI head, and passes a missing item over', () => {
    const { ticket, id } = jobWith(CI_STAGES, { ...running('ci'), ciHead: 'h1' }, ITEM);
    observe(id, 'old', 3, 3);
    observe(id, 'h1', 6, 2);
    const flow = ticketFlow(store, ticket);
    expect(flow.graph.current).toBe('ci');
    expect(flow.waiting).toBe('CI: 2 of 6 checks');
  });

  it('does not ask the person for a missing item during build', () => {
    const { ticket } = jobWith(['spec', 'build'], running('build'), ITEM);
    expect(ticketFlow(store, ticket).waiting ?? '').not.toMatch(/^Waiting on you/);
  });

  it('names the tickets the job is queued behind', () => {
    const other = addTicket(store, { title: 'first', repo }).id;
    const { ticket } = jobWith(['spec', 'build'], running('build'));
    setTicketLink(store, ticket, other, 'depends_on', true);
    expect(ticketFlow(store, ticket).waiting).toBe(`Queued behind ${ticketKey(other)}`);
  });

  it('is null once the job is finished, and at an earlier event', () => {
    const { ticket, id } = jobWith(CI_STAGES, { ...running('ci'), ciHead: 'h1' });
    observe(id, 'h1', 6, 2);
    const first = ticketFlow(store, ticket).steps[0]?.id ?? 0;
    expect(ticketFlow(store, ticket, { at: String(first) }).waiting).toBeNull();
    appendEvent(store.db, id, 'job.completed', {}, null, new Date().toISOString());
    store.db
      .update(jobs)
      .set({ stage: 'completed', status: 'completed' })
      .where(eq(jobs.id, id))
      .run();
    expect(ticketFlow(store, ticket).waiting).toBeNull();
  });
});

describe('ticketFlow repository activity', () => {
  it('lists verification runs on Local verification and CI reads on GitHub CI, up to `at`', () => {
    const { ticket, id } = jobWith(CI_STAGES, {
      ...running('ci'),
      ciHead: 'h1',
      worktreePath: repo,
      branch: 'factory/x',
    });
    const at = new Date().toISOString();
    const run = store.db
      .insert(verificationRuns)
      .values({
        jobId: id,
        head: 'h0',
        tree: 't',
        dirty: [],
        configFingerprint: 'f',
        policySource: 'baseline',
        status: 'passed',
        startedAt: at,
        completedAt: at,
      })
      .returning()
      .get();
    const started = appendEvent(store.db, id, 'verification.started', { runId: run.id }, null, at);
    appendEvent(
      store.db,
      id,
      'verification.completed',
      { runId: run.id, status: 'passed' },
      null,
      at,
    );
    appendEvent(store.db, id, 'branch.pushed', { branch: 'factory/x', head: 'h1' }, null, at);
    appendEvent(
      store.db,
      id,
      'pr.recorded',
      { url: 'https://github.com/acme/alpha/pull/7' },
      null,
      at,
    );
    observe(id, 'h1', 2, 1);

    const r = ticketFlow(store, ticket).repository;
    expect(r.verify.runs).toEqual([
      { id: run.id, head: 'h0', worktree: displayPath(repo), status: 'passed', at },
    ]);
    expect(r.ci.reads).toHaveLength(1);
    expect(r.ci.reads[0]?.head).toBe('h1');
    expect(r.ci.reads[0]?.checks).toEqual(checks(2, 1));
    expect(r.ci.prUrl).toBe('https://github.com/acme/alpha/pull/7');
    expect(r.pr.branch).toBe('factory/x');
    expect(r.pr.pushes.map((p) => p.head)).toEqual(['h1']);
    expect(r.merge).toBeNull();

    // At the run's start: still running, and nothing after it yet.
    const then = ticketFlow(store, ticket, { at: String(started) }).repository;
    expect(then.verify.runs.map((x) => x.status)).toEqual(['running']);
    expect(then.ci.reads).toEqual([]);
    expect(then.pr).toEqual({ branch: null, pushes: [], prUrl: null });
  });
});

describe('ticketFlow job switcher', () => {
  it('lists jobs newest first, draws the newest, a chosen one, and refuses another ticket’s', () => {
    const { ticket, id: older } = jobWith(['spec']);
    store.db.update(jobs).set({ status: 'cancelled' }).where(eq(jobs.id, older)).run();
    const newer = createJob(store, {
      title: 'j2',
      description: 'd',
      repo: 'github.com/acme/alpha',
      repoPath: repo,
      baseBranch: 'main',
      ticketId: ticket,
    }).id;
    const flow = ticketFlow(store, ticket);
    expect(flow.jobs).toEqual([newer, older]);
    expect(flow.jobId).toBe(newer);
    expect(ticketFlow(store, ticket, { job: older }).jobId).toBe(older);
    const { id: foreign } = jobWith(['spec']);
    expect(() => ticketFlow(store, ticket, { job: foreign })).toThrow(UsageError);
    // The job page's model is the ticket page's for that job.
    expect(jobFlow(store, older)).toEqual(ticketFlow(store, ticket, { job: older }));
  });
});
