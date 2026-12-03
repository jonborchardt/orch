/**
 * The scenario vocabulary (ticket 0260): each operation is one production call, the way a
 * person, a session, the dashboard, or the controller makes it. `scenario()` binds them to a
 * store, numbers every call, and checks the cross-feature invariants after each one, so a broken
 * state names the operations that led to it. No rule lives here: what an operation may do is
 * production's to refuse.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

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
import { type ActionInput, dashboardAction, type DashboardAction } from '../../src/ops/actions.ts';
import { configPath, resumeFactoryJob } from '../../src/ops/factory.ts';
import { ValidationError } from '../../src/core/errors.ts';
import { TERMINAL_STATUSES } from '../../src/core/workflow.ts';
import { runnerScope } from '../../src/ops/repo.ts';
import { resumeSession, type RunOptions, startSession, stopSession } from '../../src/ops/run.ts';
import {
  type RunnerSession,
  runnerSlots,
  slotOpen,
  writeSession,
} from '../../src/ops/runner-state.ts';
import { addTicket, ticketAction } from '../../src/ops/tickets.ts';
import { createWorktree } from '../../src/ops/worktree.ts';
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
  type TransitionOptions,
  waitJob,
} from '../../src/storage/jobs.ts';
import { jobs } from '../../src/storage/schema.ts';
import { getTicket, ticketJobs, ticketLifecycle } from '../../src/storage/tickets.ts';
import { finishIntegration, startIntegration } from '../../src/storage/verification.ts';
import { fixture, writeArtifact } from '../helpers.ts';
import { assertInvariants, type SessionWatch, watchSessions } from './invariants.ts';

const SESSION = 'scenario-session';

interface Ctx {
  store: Store;
  /** Checkout the scenario's tickets belong to. */
  repo: string;
  /** The token of each job's newest claim, as its session would hold it. */
  tokens: Map<string, string>;
  /** Looks at the session records after every controller step, and counts live children. */
  watch: SessionWatch;
}

const auth = (c: Ctx, job: string) => ({ token: c.tokens.get(job) });
/** A controller pass without real waits: stubbed sleep, 1 ms polls, a zero GitHub backoff. */
const QUICK = {
  sleep: () => Promise.resolve(),
  pollMs: 1,
  githubBackoff: [0, 0, 0, 0, 0],
  // No empty-queue wait at a 1 ms poll; a scenario that waits passes its own bound.
  queueWaits: { boundSeconds: 0 },
};
const dir = (c: Ctx, job: string) => jobArtifactDir(job, c.store.paths);
/** A controller pass's options: the quick ones, `opts`, and the session watch on every step and launch. */
const pass = (c: Ctx, launch: NonNullable<RunOptions['launch']>, opts: RunOptions = {}) => ({
  ...QUICK,
  ...opts,
  launch: c.watch.launch(launch),
  onStep: (s: Parameters<NonNullable<RunOptions['onStep']>>[0]) => {
    c.watch.look();
    opts.onStep?.(s);
  },
});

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
  /** `gate`: what ops/gates.ts computes and passes (the policy's authority, an approval holding). */
  complete: (c: Ctx, job: string, gate: Pick<TransitionOptions, 'authority' | 'approved'> = {}) =>
    transitionJob(c.store, job, 'complete', { ...auth(c, job), ...gate }),
  fail: (c: Ctx, job: string, reason: string) =>
    transitionJob(c.store, job, 'fail', { ...auth(c, job), reason }),
  escalate: (c: Ctx, job: string, reason: string, choices?: Choice[]) =>
    transitionJob(c.store, job, 'escalate', { ...auth(c, job), reason, choices }),
  resume: (c: Ctx, job: string, to: Stage) =>
    transitionJob(c.store, job, 'resume', { ...auth(c, job), to }),
  cancel: (c: Ctx, job: string, reason: string) =>
    transitionJob(c.store, job, 'cancel', { ...auth(c, job), reason }),
  /**
   * Write the rule-compliant fixture for `rel` (or `text`) and register it, as `orch artifact
   * add` does; `head` is the worktree commit ops/gates.ts would bind it to.
   */
  artifact: (
    c: Ctx,
    job: string,
    rel: string,
    marker?: string,
    o: { text?: string; head?: string } = {},
  ) => {
    writeArtifact(dir(c, job), rel, o.text ?? fixture(rel, marker));
    return registerArtifact(c.store, job, rel, { ...auth(c, job), head: o.head });
  },
  /** A reviewer's PASS for the job's round, read from its own file, given against `head`. */
  review: (c: Ctx, job: string, reviewer: string, head?: string) => {
    writeArtifact(dir(c, job), reviewArtifact(getJob(c.store.db, job).round, reviewer));
    return recordReview(c.store, job, { ...auth(c, job), reviewer, verdict: 'pass', head });
  },
  recordPr: (c: Ctx, job: string, url: string) =>
    recordPr(c.store, job, { ...auth(c, job), url, state: 'draft' }),
  /** `detail` is what `orch gh ci` adds to the `ci.observed` event (its outcome, the base's verdict). */
  recordCi: (
    c: Ctx,
    job: string,
    ciStatus: CiStatus,
    head: string | null,
    detail?: Record<string, unknown>,
  ) => recordCi(c.store, job, { ...auth(c, job), ciStatus, head, detail }),
  /** From approve, pr, or ci: a scope gap (decision.md's marker) or a CI failure sends it back. */
  rework: (c: Ctx, job: string, reason: string) =>
    transitionJob(c.store, job, 'rework', { ...auth(c, job), reason }),
  /** The job's worktree, as `orch factory start` / `orch worktree create` makes it. */
  worktree: (c: Ctx, job: string) => createWorktree(c.store, job, auth(c, job)).job,
  /**
   * A base merge `integrateBase` recorded: its `integrations` row, started then finished
   * (`material`: files the merge commit edits; empty for a clean merge).
   */
  integrate: (c: Ctx, job: string, from: string, result: string, material: string[] = []) => {
    const row = startIntegration(c.store, job, {
      ...auth(c, job),
      fromHead: from,
      baseRef: 'origin/main',
      baseSha: 'd'.repeat(40),
      mergeBase: null,
      decisionHead: null,
      verificationRunId: null,
    });
    return finishIntegration(c.store, job, auth(c, job), row.id, {
      status: 'merged',
      resultHead: result,
      conflicts: [],
      changedFiles: ['base.txt'],
      material,
    });
  },
  recordMerge: (c: Ctx, job: string, merge: ConfirmedMerge) =>
    recordMerge(c.store, job, auth(c, job), merge),

  // A person's answer to a needs-human choice, from the dashboard.
  answer: (c: Ctx, job: string, choice: number) =>
    dashboardAction(c.store, job, { action: 'answer', choice }),
  /** Any other job button on the dashboard (Accept policy, Cancel, ...). */
  dashboard: (
    c: Ctx,
    job: string,
    action: Exclude<DashboardAction, 'answer'>,
    fields: Omit<ActionInput, 'action'> = {},
  ) => dashboardAction(c.store, job, { ...fields, action }),
  /** `orch factory resume <job> --to <stage>` from a terminal: a person's decision, released. */
  factoryResume: (c: Ctx, job: string, to: Stage, session = 'terminal') =>
    resumeFactoryJob(c.store, job, { session, source: 'cli', to, release: true }).job,

  /** One controller pass over one ticket (`orch do`), with a scripted Claude child and no waits. */
  controllerPass: (c: Ctx, ticket: number, launch: NonNullable<RunOptions['launch']>) =>
    startSession(c.store, { mode: 'ticket', ticket }, pass(c, launch)),
  /** One controller pass over the repository's queue (`orch start --repo`); `opts` replace the quick ones. */
  queuePass: (c: Ctx, launch: NonNullable<RunOptions['launch']>, opts: RunOptions = {}) =>
    startSession(c.store, { mode: 'queue', repo: c.repo }, pass(c, launch, opts)),

  /**
   * One queue pass with the user's `maxJobsInFlight` at 2 for the repository (ticket 0289): the
   * controller may admit a second ticket while its one job waits for CI. The user's file is put
   * back as it was afterwards, so every other pass runs at 1.
   */
  overlapPass: async (c: Ctx, launch: NonNullable<RunOptions['launch']>) => {
    const file = configPath(c.store);
    const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
    const raw = before === null ? {} : (JSON.parse(before) as object);
    const maxJobsInFlight = { [runnerScope(c.repo).name]: 2 };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ ...raw, maxJobsInFlight }));
    try {
      return await startSession(c.store, { mode: 'queue', repo: c.repo }, pass(c, launch));
    } finally {
      if (before === null) rmSync(file);
      else writeFileSync(file, before);
    }
  },

  /** `orch stop` (`now`) or `orch stop next` from a terminal; it never waits for the controller. */
  stop: (c: Ctx, which: 'now' | 'next') => stopSession(c.store, which, 0),
  /** `orch resume` of the interrupted session, with a scripted Claude child and no waits. */
  resumePass: (c: Ctx, launch: NonNullable<RunOptions['launch']>) =>
    resumeSession(c.store, {}, pass(c, launch)),
  /**
   * The record a killed controller of the repository's queue leaves with tickets `a` and `b` in
   * flight, each with its unfinished job if it has one (ticket 0352). A file write, not a
   * production call (`overlapPass` is the one that admits a second ticket). Refused while any session
   * is open, as a start would be.
   */
  twoEntries: (c: Ctx, a: number, b: number) => {
    if (a === b) throw new ValidationError('Two tickets in flight are two different tickets.');
    if (runnerSlots(c.store.paths).some(slotOpen)) {
      throw new ValidationError('A factory session is running or interrupted.');
    }
    const scope = runnerScope(c.repo);
    const ts = new Date().toISOString();
    const session: RunnerSession = {
      id: `two-${ts}`,
      pid: 2 ** 31 - 1,
      startedAt: ts,
      beatAt: ts,
      mode: 'queue',
      repo: c.repo,
      scope: scope.name,
      ticket: null,
      inFlight: [a, b].map((ticketId) => ({
        ticketId: getTicket(c.store.db, ticketId).id,
        pick: 'ready' as const,
        jobId:
          ticketJobs(c.store.db, ticketId).find((j) => !TERMINAL_STATUSES.includes(j.status))?.id ??
          null,
      })),
      child: null,
      results: [],
      attempts: { [String(a)]: 1, [String(b)]: 1 },
      skipped: [],
      finished: null,
    };
    writeSession(c.store.paths, session, scope.key);
  },

  /** Time passing: the lease ran out a minute ago. The one row write, as in tests/run-fixture.ts. */
  expireLease: (c: Ctx, job: string) => {
    const leaseExpiresAt = new Date(Date.now() - 60_000).toISOString();
    c.store.db.update(jobs).set({ leaseExpiresAt }).where(eq(jobs.id, job)).run();
  },
};

export type OpName = keyof typeof OPS;
export const OP_NAMES = Object.keys(OPS) as OpName[];
/** The operations ticket 0297 added: multi.test.ts uses each, sequences.test.ts none. */
export const MULTI_OPS: readonly OpName[] = [
  'rework',
  'worktree',
  'integrate',
  'dashboard',
  'factoryResume',
  'queuePass',
];
/** The operations tickets 0352 and 0289 added: two.test.ts uses each, sequences.test.ts none. */
export const TWO_OPS: readonly OpName[] = ['twoEntries', 'overlapPass'];
/** Every operation a scenario in this test file has called (Vitest loads this module per file). */
export const usedOps = new Set<string>();

type Bound<F> = F extends (c: Ctx, ...args: infer A) => infer R ? (...args: A) => R : never;
export type Scenario = { [K in OpName]: Bound<(typeof OPS)[K]> } & {
  /** The numbered operations so far, in order. */
  steps: string[];
  /** The session watch behind I11 to I13 (`watchSessions`). */
  watch: SessionWatch;
};

const show = (arg: unknown): string => (typeof arg === 'function' ? '<fn>' : JSON.stringify(arg));

/** The vocabulary bound to `store`: every call is recorded, run, and followed by the invariants. */
export function scenario(store: Store, repo: string): Scenario {
  const watch = watchSessions(store);
  const c: Ctx = { store, repo, tokens: new Map(), watch };
  const steps: string[] = [];
  const checked = <T>(result: T): T => {
    watch.look();
    assertInvariants(store, steps, watch.found);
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
  return { ...(bound as Omit<Scenario, 'steps' | 'watch'>), steps, watch };
}
