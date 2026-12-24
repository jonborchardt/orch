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
import { MAX_ATTEMPTS } from '../../src/core/retake.ts';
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
import {
  assertInvariants,
  DEFAULT_LIMITS,
  type Limits,
  type SessionWatch,
  watchSessions,
} from './invariants.ts';
import { mergeWatch } from './merge-watch.ts';

const SESSION = 'scenario-session';

interface Ctx {
  store: Store;
  /** Checkout the scenario's tickets belong to. */
  repo: string;
  /** The token of each job's newest claim, as its session would hold it. */
  tokens: Map<string, string>;
  /** Looks at the session records after every controller step, and watches launches and merges. */
  watch: SessionWatch;
  /** The limits the scenario's invariants are checked at. */
  limits: Limits;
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
    c.watch.step(s);
    opts.onStep?.(s);
  },
});

/** The user's config file, to change for one pass: `write` a patch over it, `restore` it as it was. */
const userConfig = (c: Ctx) => {
  const file = configPath(c.store);
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const raw = before === null ? {} : (JSON.parse(before) as object);
  return {
    write: (patch: object) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...raw, ...patch }));
    },
    restore: () => {
      if (before === null) rmSync(file, { force: true });
      else writeFileSync(file, before);
    },
  };
};
const queue = (c: Ctx) => ({ mode: 'queue' as const, repo: c.repo });

/**
 * The record a killed controller of the repository's queue leaves with `tickets` in flight, each
 * with its unfinished job if it has one, and a recorded child (a PID that is gone) on each of the
 * first `children` of them. A file write, not a production call. Refused while any session is
 * open, as a start would be, and when a ticket that is to have a child has no job.
 */
function interruptedRecord(c: Ctx, tickets: number[], children = 0): void {
  if (new Set(tickets).size < tickets.length) {
    throw new ValidationError('Tickets in flight are different tickets.');
  }
  if (runnerSlots(c.store.paths).some(slotOpen)) {
    throw new ValidationError('A factory session is running or interrupted.');
  }
  const scope = runnerScope(c.repo);
  const ts = new Date().toISOString();
  const inFlight = tickets.map((ticketId) => ({
    ticketId: getTicket(c.store.db, ticketId).id,
    pick: 'ready' as const,
    jobId:
      ticketJobs(c.store.db, ticketId).find((j) => !TERMINAL_STATUSES.includes(j.status))?.id ??
      null,
  }));
  const session: RunnerSession = {
    id: `entries-${ts}`,
    pid: 2 ** 31 - 1,
    startedAt: ts,
    beatAt: ts,
    mode: 'queue',
    repo: c.repo,
    scope: scope.name,
    ticket: null,
    inFlight,
    children: inFlight.slice(0, children).map((e) => {
      if (e.jobId === null) throw new ValidationError('A recorded child is of a job.');
      return { pid: 2 ** 31 - 1, startedAt: ts, jobId: e.jobId };
    }),
    results: [],
    attempts: Object.fromEntries(tickets.map((t) => [String(t), 1])),
    skipped: [],
    finished: null,
  };
  writeSession(c.store.paths, session, scope.key);
}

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
    startSession(c.store, queue(c), pass(c, launch, opts)),

  /**
   * One queue pass with the user's `maxJobsInFlight` at 2 for the repository (ticket 0289): the
   * controller may admit a second ticket while its one job waits for CI. The user's file is put
   * back as it was afterwards, so every other pass runs at 1.
   */
  overlapPass: async (c: Ctx, launch: NonNullable<RunOptions['launch']>) => {
    const config = userConfig(c);
    config.write({ maxJobsInFlight: { [runnerScope(c.repo).name]: 2 } });
    try {
      return await startSession(c.store, queue(c), pass(c, launch));
    } finally {
      config.restore();
    }
  },

  /**
   * One queue pass with the user's `maxJobsInFlight` and `maxChildren` for the repository at the
   * scenario's limits (ticket 0485, docs/parallel-children.md "The setting"): the controller may
   * admit further tickets while children run, and run that many children at once. Reached
   * through the setting, never `RunOptions.childLimit`. The user's file is put back as it was
   * afterwards, so every other pass runs at 1 and 1. `opts` replace the quick ones.
   */
  settingPass: async (c: Ctx, launch: NonNullable<RunOptions['launch']>, opts: RunOptions = {}) => {
    const config = userConfig(c);
    const id = runnerScope(c.repo).name;
    config.write({
      maxJobsInFlight: { [id]: c.limits.inFlight },
      maxChildren: { [id]: c.limits.children },
    });
    try {
      return await startSession(c.store, queue(c), pass(c, launch, opts));
    } finally {
      config.restore();
    }
  },

  // Queue passes that meet a condition the controller ends on (ticket 0317). Each is an ordinary
  // pass when the condition never bites: no child reports a limit, nothing is launched or merged.
  /**
   * A queue pass that waits for no limit (`limitWaits` bound 0): a child whose exit reports a
   * usage limit or an unreachable API ends it `usage-limit` / `api-unreachable` at once, and one
   * whose exit reports a signed-out Claude ends it `claude-signed-out` (no wait to bound).
   */
  limitPass: (c: Ctx, launch: NonNullable<RunOptions['launch']>) =>
    startSession(c.store, queue(c), pass(c, launch, { limitWaits: { boundSeconds: 0 } })),
  /**
   * A queue pass during which `orch` is rebuilt: the build identity changes after the start and
   * the queue's first look at it, so the check before the first launch ends it `orch-rebuilt`.
   * A stand-in for `buildStamp`, as in tests/run-environment.test.ts.
   */
  rebuiltPass: (c: Ctx, launch: NonNullable<RunOptions['launch']>) => {
    let reads = 0;
    const build = () => (++reads > 2 ? 'v2' : 'v1');
    return startSession(c.store, queue(c), pass(c, launch, { build }));
  },
  /**
   * A queue pass during which the user's config stops validating: it is broken when the first
   * child is launched (a start with a bad file halts before any ticket), which ends the pass
   * `bad-config`. The file is put back as it was afterwards.
   */
  badConfigPass: async (c: Ctx, launch: NonNullable<RunOptions['launch']>) => {
    const config = userConfig(c);
    const breaking: typeof launch = (input) => {
      config.write({ models: { 'spec-writer': 'gpt-9' } });
      return launch(input);
    };
    try {
      return await startSession(c.store, queue(c), pass(c, breaking));
    } finally {
      config.restore();
    }
  },
  /**
   * A queue pass while GitHub refuses every merge with a rule violation (the `gh` shim's `fail`
   * and `failMessage`, in the state file `ORCH_GH_SHIM_STATE` names): a job that reaches its merge
   * ends `github-refused`. Both fields are put back as they were afterwards.
   */
  refusedMergePass: async (c: Ctx, launch: NonNullable<RunOptions['launch']>) => {
    const file = process.env['ORCH_GH_SHIM_STATE'] ?? '';
    const read = () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const write = (patch: Record<string, unknown>) => {
      writeFileSync(file, JSON.stringify({ ...read(), ...patch }));
    };
    const { fail, failMessage } = read();
    write({
      fail: 'pr merge',
      failMessage: 'GraphQL: Repository rule violations found (mergePullRequest)',
    });
    try {
      return await startSession(c.store, queue(c), pass(c, launch));
    } finally {
      write({ fail, failMessage });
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
    interruptedRecord(c, [a, b]);
  },
  /**
   * The record a killed controller leaves with three tickets in flight and a recorded child, gone
   * by now, on each of the first two's jobs (ticket 0482, docs/parallel-children.md): more than
   * production writes today, so only a scenario at limits of 3 in flight and 2 children holds
   * I10 after it. A file write, like `twoEntries`.
   */
  nEntries: (c: Ctx, a: number, b: number, d: number) => {
    interruptedRecord(c, [a, b, d], 2);
  },
  /**
   * `orch resume` of the interrupted session by a controller that may run as many Claude
   * children at once as the scenario's limits allow (ticket 0483): the test-only
   * `RunOptions.childLimit`, which no command passes. `opts` replace the quick ones.
   */
  childrenPass: (c: Ctx, launch: NonNullable<RunOptions['launch']>, opts: RunOptions = {}) =>
    resumeSession(c.store, {}, pass(c, launch, { childLimit: c.limits.children, ...opts })),
  /**
   * The record a killed controller of the repository's queue leaves after `ticket` stopped at
   * needs-human on its newest job for the third time (ticket 0620): nothing in flight, its
   * attempts at `MAX_ATTEMPTS`, and one `needs-human` result with `endedAt` a second ago. A file
   * write, like `twoEntries`; refused while any session is open.
   */
  spentEntry: (c: Ctx, ticket: number) => {
    if (runnerSlots(c.store.paths).some(slotOpen)) {
      throw new ValidationError('A factory session is running or interrupted.');
    }
    const t = getTicket(c.store.db, ticket);
    const job = ticketJobs(c.store.db, ticket).at(-1);
    if (job === undefined) throw new ValidationError('A stopped ticket has a job.');
    const scope = runnerScope(c.repo);
    const ts = new Date().toISOString();
    writeSession(
      c.store.paths,
      {
        id: `spent-${ts}`,
        pid: 2 ** 31 - 1,
        startedAt: ts,
        beatAt: ts,
        mode: 'queue',
        repo: c.repo,
        scope: scope.name,
        ticket: null,
        inFlight: [],
        children: [],
        results: [
          {
            ticketId: t.id,
            title: t.title,
            repo: t.repo,
            jobId: job.id,
            outcome: 'needs-human',
            code: 'needs-human',
            reason: 'stopped for the third time',
            relands: 0,
            next: null,
            endedAt: new Date(Date.now() - 1000).toISOString(),
            prState: job.prState,
            ciHead: job.ciHead,
          },
        ],
        attempts: { [String(t.id)]: MAX_ATTEMPTS },
        skipped: [],
        finished: null,
      },
      scope.key,
    );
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
/** The operation ticket 0482 added: n.test.ts uses it, sequences.test.ts does not. */
export const N_OPS: readonly OpName[] = ['nEntries'];
/** The operation ticket 0483 added: children.test.ts uses it. */
export const CHILDREN_OPS: readonly OpName[] = ['childrenPass'];
/** The operation ticket 0485 added: setting.test.ts uses it. */
export const SETTING_OPS: readonly OpName[] = ['settingPass'];
/** The operation ticket 0620 added: retake.test.ts uses it. */
export const RETAKE_OPS: readonly OpName[] = ['spentEntry'];
/** The operations ticket 0317 added: endings.test.ts uses each, sequences.test.ts none. */
export const ENDING_OPS: readonly OpName[] = [
  'limitPass',
  'rebuiltPass',
  'badConfigPass',
  'refusedMergePass',
];
/** Every operation a scenario in this test file has called (Vitest loads this module per file). */
export const usedOps = new Set<string>();

type Bound<F> = F extends (c: Ctx, ...args: infer A) => infer R ? (...args: A) => R : never;
export type Scenario = { [K in OpName]: Bound<(typeof OPS)[K]> } & {
  /** The numbered operations so far, in order. */
  steps: string[];
  /** The session watch behind I11 to I15 (`watchSessions`). */
  watch: SessionWatch;
  /** The limits its invariants are checked at. */
  limits: Limits;
};

const show = (arg: unknown): string => (typeof arg === 'function' ? '<fn>' : JSON.stringify(arg));

/**
 * The vocabulary bound to `store`: every call is recorded, run, and followed by the invariants,
 * checked at `limits` (today's by default).
 */
export function scenario(store: Store, repo: string, limits: Limits = DEFAULT_LIMITS): Scenario {
  const watch = watchSessions(store, limits);
  // Where a test file mocks src/ops/merge.ts, production's merges go through this watch.
  mergeWatch.wrap = watch.merge as typeof mergeWatch.wrap;
  const c: Ctx = { store, repo, tokens: new Map(), watch, limits };
  const steps: string[] = [];
  const checked = <T>(result: T): T => {
    watch.look();
    assertInvariants(store, steps, watch.found, limits);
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
  return { ...(bound as Omit<Scenario, 'steps' | 'watch' | 'limits'>), steps, watch, limits };
}
