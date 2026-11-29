/**
 * The scenario vocabulary (ticket 0260): each operation is one production call, the way a
 * person, a session, the dashboard, or the controller makes it. `scenario()` binds them to a
 * store, numbers every call, and checks the cross-feature invariants after each one, so a broken
 * state names the operations that led to it. No rule lives here: what an operation may do is
 * production's to refuse.
 */
import { eq } from 'drizzle-orm';

import { jobArtifactDir } from '../../src/core/paths.ts';
import type { LifecycleAction } from '../../src/core/tickets.ts';
import {
  type Choice,
  type CiStatus,
  type JobMode,
  reviewArtifact,
  type Stage,
} from '../../src/core/workflow.ts';
import { dashboardAction } from '../../src/ops/actions.ts';
import { type RunOptions, startSession } from '../../src/ops/run.ts';
import { addTicket, ticketAction } from '../../src/ops/tickets.ts';
import type { Store } from '../../src/storage/client.ts';
import {
  claimJob,
  type ConfirmedMerge,
  createJob,
  getJob,
  recordCi,
  recordMerge,
  recordPr,
  recordReview,
  registerArtifact,
  releaseJob,
  resumeJob,
  transitionJob,
  waitJob,
} from '../../src/storage/jobs.ts';
import { jobs } from '../../src/storage/schema.ts';
import { getTicket, ticketLifecycle } from '../../src/storage/tickets.ts';
import { fixture, writeArtifact } from '../helpers.ts';
import { assertInvariants } from './invariants.ts';

export const SESSION = 'scenario-session';

interface Ctx {
  store: Store;
  /** Checkout the scenario's tickets belong to. */
  repo: string;
  /** The token of each job's newest claim, as its session would hold it. */
  tokens: Map<string, string>;
}

const auth = (c: Ctx, job: string) => ({ token: c.tokens.get(job) });
const dir = (c: Ctx, job: string) => jobArtifactDir(job, c.store.paths);

const OPS = {
  // Tickets, as `orch ticket` and the dashboard change them.
  addTicket: (c: Ctx, title: string, fields: Record<string, unknown> = {}) =>
    addTicket(c.store, { title, repo: c.repo, ...fields }).id,
  depAdd: (c: Ctx, ticket: number, target: number) =>
    ticketAction(c.store, ticket, { action: 'dep-add', target }),
  depRemove: (c: Ctx, ticket: number, target: number) =>
    ticketAction(c.store, ticket, { action: 'dep-remove', target }),
  /** Field values; a checklist box is ticked or removed by writing the body back. */
  edit: (c: Ctx, ticket: number, fields: Record<string, unknown>) =>
    ticketAction(c.store, ticket, { action: 'edit', ...fields }),
  note: (c: Ctx, ticket: number, text: string) =>
    ticketAction(c.store, ticket, { action: 'note', text }),
  /** Defer unticked boxes to a follow-up and close the ticket; returns the follow-up's id. */
  split: (c: Ctx, ticket: number, boxes?: number[]) =>
    ticketAction(c.store, ticket, { action: 'split', boxes }).followUp,
  ticketDone: (c: Ctx, ticket: number, fields: Record<string, unknown> = {}) =>
    ticketAction(c.store, ticket, { action: 'done', ...fields }),
  lifecycle: (c: Ctx, ticket: number, action: LifecycleAction) =>
    ticketLifecycle(c.store, ticket, action),

  // Jobs, as a session changes them.
  createJob: (c: Ctx, ticket: number, mode?: JobMode) => {
    const t = getTicket(c.store.db, ticket);
    return createJob(c.store, {
      title: t.title,
      description: `Ticket ${String(ticket)}`,
      repo: t.repo,
      repoPath: t.repoPath,
      baseBranch: 'main',
      ticketId: ticket,
      mode,
    }).id;
  },
  claim: (c: Ctx, job: string, session = SESSION) => {
    c.tokens.set(job, claimJob(c.store, job, { session }).token);
  },
  release: (c: Ctx, job: string) => releaseJob(c.store, job, auth(c, job)),
  resumeJob: (c: Ctx, job: string, session = SESSION) => {
    c.tokens.set(job, resumeJob(c.store, job, { session }).token);
  },
  wait: (c: Ctx, job: string, on: number[], reason: string) =>
    waitJob(c.store, job, auth(c, job), { on, reason }),
  start: (c: Ctx, job: string) => transitionJob(c.store, job, 'start', auth(c, job)),
  complete: (c: Ctx, job: string) => transitionJob(c.store, job, 'complete', auth(c, job)),
  fail: (c: Ctx, job: string, reason: string) =>
    transitionJob(c.store, job, 'fail', { ...auth(c, job), reason }),
  escalate: (c: Ctx, job: string, reason: string, choices?: Choice[]) =>
    transitionJob(c.store, job, 'escalate', { ...auth(c, job), reason, choices }),
  resume: (c: Ctx, job: string, to: Stage) =>
    transitionJob(c.store, job, 'resume', { ...auth(c, job), to }),
  cancel: (c: Ctx, job: string, reason: string) =>
    transitionJob(c.store, job, 'cancel', { ...auth(c, job), reason }),
  /** Write the rule-compliant fixture for `rel` and register it, as `orch artifact add` does. */
  artifact: (c: Ctx, job: string, rel: string, marker?: string) => {
    writeArtifact(dir(c, job), rel, fixture(rel, marker));
    return registerArtifact(c.store, job, rel, auth(c, job));
  },
  /** A reviewer's PASS for the job's round, read from its own file. */
  review: (c: Ctx, job: string, reviewer: string) => {
    writeArtifact(dir(c, job), reviewArtifact(getJob(c.store.db, job).round, reviewer));
    return recordReview(c.store, job, { ...auth(c, job), reviewer, verdict: 'pass' });
  },
  recordPr: (c: Ctx, job: string, url: string) =>
    recordPr(c.store, job, { ...auth(c, job), url, state: 'draft' }),
  recordCi: (c: Ctx, job: string, ciStatus: CiStatus, head: string | null) =>
    recordCi(c.store, job, { ...auth(c, job), ciStatus, head }),
  recordMerge: (c: Ctx, job: string, merge: ConfirmedMerge) =>
    recordMerge(c.store, job, auth(c, job), merge),

  // A person's answer to a needs-human choice, from the dashboard.
  answer: (c: Ctx, job: string, choice: number) =>
    dashboardAction(c.store, job, { action: 'answer', choice }),

  /** One controller pass over one ticket (`orch do`), with a scripted Claude child and no waits. */
  controllerPass: (c: Ctx, ticket: number, launch: NonNullable<RunOptions['launch']>) =>
    startSession(
      c.store,
      { mode: 'ticket', ticket },
      { launch, sleep: () => Promise.resolve(), pollMs: 1, githubBackoff: [0, 0, 0, 0, 0] },
    ),

  /** Time passing: the lease ran out a minute ago. The one row write, as in tests/run-fixture.ts. */
  expireLease: (c: Ctx, job: string) => {
    const leaseExpiresAt = new Date(Date.now() - 60_000).toISOString();
    c.store.db.update(jobs).set({ leaseExpiresAt }).where(eq(jobs.id, job)).run();
  },
};

export type OpName = keyof typeof OPS;
export const OP_NAMES = Object.keys(OPS) as OpName[];
/** Every operation a scenario in this test file has called (Vitest loads this module per file). */
export const usedOps = new Set<string>();

type Bound<F> = F extends (c: Ctx, ...args: infer A) => infer R ? (...args: A) => R : never;
export type Scenario = { [K in OpName]: Bound<(typeof OPS)[K]> } & {
  /** The numbered operations so far, in order. */
  steps: string[];
};

const show = (arg: unknown): string => (typeof arg === 'function' ? '<fn>' : JSON.stringify(arg));

/** The vocabulary bound to `store`: every call is recorded, run, and followed by the invariants. */
export function scenario(store: Store, repo: string): Scenario {
  const c: Ctx = { store, repo, tokens: new Map() };
  const steps: string[] = [];
  const checked = <T>(result: T): T => {
    assertInvariants(store, steps);
    return result;
  };
  const bound = Object.fromEntries(
    Object.entries(OPS).map(([name, op]) => [
      name,
      (...args: unknown[]) => {
        steps.push(`${String(steps.length + 1)}. ${name}(${args.map(show).join(', ')})`);
        usedOps.add(name);
        const result = (op as (c: Ctx, ...args: unknown[]) => unknown)(c, ...args);
        return result instanceof Promise ? result.then(checked) : checked(result);
      },
    ]),
  );
  return { ...(bound as Omit<Scenario, 'steps'>), steps };
}
