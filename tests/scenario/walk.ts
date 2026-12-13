/**
 * Generated operation sequences (ticket 0261): a seeded walk over the scenario vocabulary, a
 * strict replayer, and a greedy reducer. A walk is a list of symbolic steps: an operation name and
 * arguments that name tickets and jobs by their order of creation (`{ t: 0 }`, `{ j: 1 }`), since
 * job ids are random. Whether a step is legal is production's answer, never a rule here: the
 * generator offers a candidate and records it only when production accepted it. A replay skips
 * nothing: a refused step or a missing referent makes the whole sequence invalid.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { LIFECYCLE_ACTIONS } from '../../src/core/tickets.ts';
import { OrchError } from '../../src/core/errors.ts';
import {
  CI_STATUSES,
  JOB_MODES,
  REQUIRED_REVIEWERS,
  requiredArtifact,
  STAGES,
} from '../../src/core/workflow.ts';
import type { ChildExit, ClaudeChild } from '../../src/integrations/claude-session.ts';
import { currentChoices } from '../../src/ops/actions.ts';
import { requestStop, runnerSlots } from '../../src/ops/runner-state.ts';
import { allTickets } from '../../src/storage/tickets.ts';
import type { Store } from '../../src/storage/client.ts';
import { getJob, listJobs } from '../../src/storage/jobs.ts';
import { checkInvariants } from './invariants.ts';
import { OP_NAMES, type OpName, type Scenario } from './ops.ts';

/** mulberry32: a 32-bit seeded generator returning floats in [0, 1). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A ticket, a job (by creation order), or a scripted Claude child, as a step names it. */
type Ref = { t: number } | { j: number } | { child: ChildKind };
export interface Step {
  op: OpName;
  args: unknown[];
}
export interface World {
  store: Store;
  s: Scenario;
}
/** An extra check after every accepted step (a test's injected failure, or an observer): the name of what it broke, or null. */
export type Check = (w: World, step: Step, result: unknown) => string | null;

/** `allTickets` orders by id. */
const ticketIds = (store: Store) => allTickets(store.db).map((t) => t.id);
/** `listJobs` orders by creation (createdAt, then rowid). */
const jobIds = (store: Store) => listJobs(store.db).map((j) => j.id);

/**
 * The Claude child of a controller pass; none moves the job. `idle` exits cleanly, `failed` could
 * not be started, and `stopped` runs until it is killed while `orch stop --now` arrives.
 */
/**
 * The children only a walk asked for the endings gets (`ENDING_OFFERS`): each exits 1 reporting a
 * usage limit or an unreachable API, as tests/run-limit-wait.test.ts scripts them.
 */
export const LIMIT_STDERR = {
  limited: '5-hour limit reached \u2219 resets Mon\n',
  unreachable: 'API Error: 529 overloaded\n',
  signedOut:
    'Failed to authenticate. API Error: 401 authentication_error \u00b7 Please run /login\n',
};
type LimitKind = keyof typeof LIMIT_STDERR;
type ChildKind = 'idle' | 'failed' | 'stopped' | LimitKind;
/** Mostly a child that exits without moving the job. */
const CHILD_KINDS: ChildKind[] = [...Array<ChildKind>(6).fill('idle'), 'failed', 'stopped'];
const child = (store: Store, kind: ChildKind) => (): ClaudeChild => {
  const exit: ChildExit = { code: 0, signal: null, error: null };
  let kill = (): void => undefined;
  let done = Promise.resolve(kind === 'failed' ? { ...exit, error: 'spawn claude ENOENT' } : exit);
  if (kind === 'limited' || kind === 'unreachable') {
    done = Promise.resolve({ ...exit, code: 1, stderrTail: LIMIT_STDERR[kind] });
  }
  if (kind === 'stopped') {
    done = new Promise<ChildExit>((end) => {
      kill = () => {
        end({ ...exit, code: null, signal: 'SIGTERM' });
      };
    });
    for (const s of runnerSlots(store.paths)) {
      if (s.pid !== null) requestStop(store.paths, 'now', s.key);
    }
  }
  return {
    pid: 2 ** 31 - 1,
    startedAt: new Date().toISOString(),
    done,
    kill: () => {
      kill();
    },
  };
};

const isRef = (a: unknown): a is Ref =>
  typeof a === 'object' && a !== null && ['t', 'j', 'child'].some((k) => k in a);

/** The step's arguments with every referent looked up in `store`; null when one does not exist. */
function resolve(store: Store, args: unknown[]): unknown[] | null {
  const missing: Ref[] = [];
  const one = (a: unknown): unknown => {
    if (Array.isArray(a)) return a.map(one);
    if (!isRef(a)) return a;
    if ('child' in a) return child(store, a.child);
    const found = 't' in a ? ticketIds(store)[a.t] : jobIds(store)[a.j];
    if (found === undefined) missing.push(a);
    return found;
  };
  const out = args.map(one);
  return missing.length > 0 ? null : out;
}

const show = (a: unknown): string =>
  Array.isArray(a)
    ? `[${a.map(show).join(', ')}]`
    : isRef(a)
      ? 'child' in a
        ? `${a.child}-child`
        : 't' in a
          ? `t${String(a.t)}`
          : `j${String(a.j)}`
      : JSON.stringify(a ?? null);
export const format = (steps: readonly Step[]): string =>
  steps.map((x, i) => `${String(i + 1)}. ${x.op}(${x.args.map(show).join(', ')})`).join('\n');

type Applied =
  | { kind: 'ok' }
  | { kind: 'missing' }
  | { kind: 'refused'; why: string }
  /** `invariant`: the broken invariants' names, a check's name, or `crash` for any other throw. */
  | { kind: 'failed'; invariant: string; message: string };

/** One step through `scenario()`, which runs the invariants after it; then `check`. */
async function apply(w: World, step: Step, check?: Check): Promise<Applied> {
  const args = resolve(w.store, step.args);
  if (args === null) return { kind: 'missing' };
  try {
    const result = await (w.s[step.op] as (...a: unknown[]) => unknown)(...args);
    const broke = check?.(w, step, result) ?? null;
    return broke === null ? { kind: 'ok' } : { kind: 'failed', invariant: broke, message: broke };
  } catch (err) {
    if (err instanceof OrchError) return { kind: 'refused', why: err.message };
    const found = [...checkInvariants(w.store, w.s.limits), ...w.s.watch.found];
    const broken = [...new Set(found.map((v) => v.invariant))].sort();
    // `scenario()` appends every call it numbered, refused ones too; the caller prints the steps.
    const [message = ''] = String(err).split(HISTORY);
    return { kind: 'failed', invariant: broken.join('+') || 'crash', message };
  }
}

interface Facts {
  rnd: () => number;
  store: Store;
  tickets: number;
  jobs: string[];
}
const int = (f: Facts, n: number) => Math.floor(f.rnd() * n);
const pick = <T>(f: Facts, from: readonly T[]): T => from[int(f, from.length)] as T;
/** A ticket or job that exists, or null: the candidate is then not offered. */
const t = (f: Facts): Ref | null => (f.tickets === 0 ? null : { t: int(f, f.tickets) });
const withT = (f: Facts, rest: (f: Facts) => unknown[] = () => []) => {
  const ref = t(f);
  return ref === null ? null : [ref, ...rest(f)];
};
const withJ = (f: Facts, rest: (f: Facts, job: string) => unknown[] = () => []) => {
  if (f.jobs.length === 0) return null;
  const at = int(f, f.jobs.length);
  return [{ j: at }, ...rest(f, f.jobs[at] ?? '')];
};

const HISTORY = 'Operations that led to it:';
const HEAD = 'a'.repeat(40);
const MAX_TICKETS = 3;
/** Controller passes of each kind per walk. */
const MAX_PASSES = 1;
/** `orch resume` passes per walk that offers them. */
const MAX_RESUMES = 2;
const BODIES = ['', '- [ ] one\n- [ ] two\n', '- [x] one\n'];
const PRIORITIES = ['P1', 'P2', 'P3'];
const CHOICES = [
  { kind: 'resume', to: 'spec', label: 'Rewrite the spec' },
  { kind: 'resume', to: 'build', label: 'Build it again' },
  { kind: 'cancel', label: 'Drop the job' },
];
/** The dashboard's job buttons that need neither Git nor GitHub. */
const BUTTONS = [
  'approve',
  'request-review',
  'request-rework',
  'accept-policy',
  'accept-delivery',
  'cancel',
  'archive',
  'unarchive',
];
/** The stage's required artifact (production's `requiredArtifact`) or one of its companions. */
const artifactFor = (f: Facts, job: string): string => {
  const { stage, round } = getJob(f.store.db, job);
  const r = `round-${String(round)}`;
  const all = [
    requiredArtifact(stage, round),
    'spec-review-1.md',
    `${r}/simplify-review.md`,
    `${r}/simplify.md`,
  ];
  return pick(
    f,
    all.filter((p) => p !== undefined),
  );
};

/**
 * What the generator can offer: per operation, its weight and its arguments drawn from the
 * current facts (null: nothing to offer it on). Absent on purpose: `recordMerge` and `integrate`
 * (evidence only GitHub and Git supply; `mergeJob` and `integrateBase` are out of a walk's
 * reach) and `worktree` (a controller pass dispatches with a real one).
 */
const OFFERS: Partial<Record<OpName, { w: number; args: (f: Facts) => unknown[] | null }>> = {
  addTicket: {
    w: 3,
    args: (f) =>
      f.tickets >= MAX_TICKETS
        ? null
        : [`T${String(f.tickets)}`, { body: pick(f, BODIES), priority: pick(f, PRIORITIES) }],
  },
  depAdd: { w: 2, args: (f) => withT(f, () => [t(f)]) },
  depRemove: { w: 1, args: (f) => withT(f, () => [t(f)]) },
  edit: {
    w: 1,
    args: (f) =>
      withT(f, () => [
        f.rnd() < 0.5 ? { body: pick(f, BODIES) } : { priority: pick(f, PRIORITIES) },
      ]),
  },
  note: { w: 1, args: (f) => withT(f, () => ['a note']) },
  split: { w: 1, args: (f) => withT(f) },
  ticketDone: { w: 1, args: (f) => withT(f, () => [{ note: 'done by hand' }]) },
  lifecycle: { w: 2, args: (f) => withT(f, () => [pick(f, LIFECYCLE_ACTIONS)]) },

  createJob: { w: 4, args: (f) => withT(f, () => [pick(f, JOB_MODES)]) },
  claim: { w: 4, args: (f) => withJ(f) },
  release: { w: 2, args: (f) => withJ(f) },
  resumeJob: { w: 2, args: (f) => withJ(f) },
  wait: { w: 3, args: (f) => withJ(f, () => [[t(f)], 'needs that ticket first']) },
  start: { w: 6, args: (f) => withJ(f) },
  complete: { w: 6, args: (f) => withJ(f) },
  fail: { w: 1, args: (f) => withJ(f, () => ['the stage broke']) },
  escalate: {
    w: 3,
    args: (f) => withJ(f, () => ['a person must decide', ...(f.rnd() < 0.7 ? [CHOICES] : [])]),
  },
  resume: { w: 1, args: (f) => withJ(f, () => [pick(f, STAGES)]) },
  cancel: { w: 1, args: (f) => withJ(f, () => ['not worth it']) },
  artifact: {
    w: 6,
    args: (f) => withJ(f, (g, job) => [artifactFor(g, job), undefined, { head: HEAD }]),
  },
  review: { w: 3, args: (f) => withJ(f, () => [pick(f, REQUIRED_REVIEWERS), HEAD]) },
  recordPr: { w: 2, args: (f) => withJ(f, () => ['https://github.com/acme/alpha/pull/1']) },
  recordCi: { w: 2, args: (f) => withJ(f, () => [pick(f, CI_STATUSES), HEAD]) },
  rework: { w: 1, args: (f) => withJ(f, () => ['less was built than asked']) },

  answer: {
    w: 4,
    args: (f) =>
      withJ(f, (g, job) => [int(g, currentChoices(g.store, getJob(g.store.db, job))?.length ?? 1)]),
  },
  dashboard: { w: 2, args: (f) => withJ(f, () => [pick(f, BUTTONS)]) },
  factoryResume: { w: 1, args: (f) => withJ(f, () => [pick(f, STAGES)]) },

  controllerPass: {
    w: 1,
    args: (f) => withT(f, () => [{ child: pick(f, CHILD_KINDS) }]),
  },
  queuePass: { w: 1, args: (f) => [{ child: pick(f, CHILD_KINDS) }] },
  // Time passes only for a lease that exists: the op writes the row whatever it holds.
  expireLease: {
    w: 1,
    args: (f) => {
      const held = f.jobs.flatMap((id, at) =>
        getJob(f.store.db, id).leaseExpiresAt === null ? [] : [{ j: at }],
      );
      return held.length === 0 ? null : [pick(f, held)];
    },
  },
};

/**
 * What a walk offers besides, when asked to (`WalkOptions.two`, ticket 0352): a session record
 * with two tickets in flight, and `orch resume`, `orch stop`, and `orch stop next` on whatever
 * session is open. Apart from `OFFERS`, so the walks of the seeds on record stay what they were.
 */
const TWO_OFFERS: Partial<Record<OpName, { w: number; args: (f: Facts) => unknown[] | null }>> = {
  twoEntries: { w: 6, args: (f) => withT(f, () => [t(f)]) },
  resumePass: { w: 6, args: (f) => [{ child: pick(f, CHILD_KINDS) }] },
  stop: { w: 3, args: (f) => [pick(f, ['now', 'next'])] },
};

/**
 * What a walk offers besides `TWO_OFFERS`, when asked to (`WalkOptions.n`, ticket 0482): a session
 * record with three tickets in flight and two recorded children. Only for a world whose scenario
 * checks at limits that allow it (`scenario(store, repo, { inFlight: 3, children: 2 })`).
 */
const three = (f: Facts): unknown[] | null => {
  if (f.tickets < 3) return null;
  // Which two get the children turns with the draw.
  const first = int(f, 3);
  return [0, 1, 2].map((n) => ({ t: (first + n) % 3 }));
};
const N_OFFERS: Partial<Record<OpName, { w: number; args: (f: Facts) => unknown[] | null }>> = {
  nEntries: { w: 6, args: three },
};

/**
 * What a walk offers besides `N_OFFERS`, when asked to (`WalkOptions.children`, ticket 0483): a
 * resume by a controller that runs as many Claude children at once as the world's limits allow.
 * Apart, so the seeds on record keep their walks.
 */
const CHILDREN_OFFERS: Partial<
  Record<OpName, { w: number; args: (f: Facts) => unknown[] | null }>
> = {
  childrenPass: { w: 6, args: (f) => [{ child: pick(f, CHILD_KINDS) }] },
};

/**
 * What a walk offers besides `N_OFFERS`, when asked to (`WalkOptions.setting`, ticket 0485): a
 * queue pass with the user's `maxJobsInFlight` and `maxChildren` at the world's limits, which may
 * admit further tickets and run several children at once. Apart, so the seeds on record keep
 * their walks.
 */
const SETTING_OFFERS: Partial<Record<OpName, { w: number; args: (f: Facts) => unknown[] | null }>> =
  {
    settingPass: { w: 6, args: (f) => [{ child: pick(f, CHILD_KINDS) }] },
  };

/**
 * What a walk offers besides, when asked to (`WalkOptions.admit`, ticket 0289): a queue pass with
 * `maxJobsInFlight` at 2, which may admit a second ticket. Apart, so the seeds on record keep
 * their walks.
 */
const ADMIT_OFFERS: Partial<Record<OpName, { w: number; args: (f: Facts) => unknown[] | null }>> = {
  overlapPass: { w: 2, args: (f) => [{ child: pick(f, CHILD_KINDS) }] },
};

/**
 * What a walk offers besides, when asked to (`WalkOptions.endings`, ticket 0317): the queue
 * passes that meet a condition the controller ends on. Apart, so the seeds on record keep their
 * walks; a session one of them halted is continued by `TWO_OFFERS`' `resumePass` and `stop`.
 */
const ENDING_OFFERS: Partial<Record<OpName, { w: number; args: (f: Facts) => unknown[] | null }>> =
  {
    limitPass: {
      w: 4,
      args: (f) => [{ child: pick(f, Object.keys(LIMIT_STDERR) as LimitKind[]) }],
    },
    rebuiltPass: { w: 4, args: (f) => [{ child: pick(f, CHILD_KINDS) }] },
    badConfigPass: { w: 4, args: (f) => [{ child: pick(f, CHILD_KINDS) }] },
    refusedMergePass: { w: 4, args: (f) => [{ child: pick(f, CHILD_KINDS) }] },
  };

/** The operations a walk can offer; the contract test holds every declared operation to it. */
export const POOL = [
  ...Object.keys(OFFERS),
  ...Object.keys(TWO_OFFERS),
  ...Object.keys(N_OFFERS),
  ...Object.keys(CHILDREN_OFFERS),
  ...Object.keys(SETTING_OFFERS),
  ...Object.keys(ADMIT_OFFERS),
  ...Object.keys(ENDING_OFFERS),
] as OpName[];
/**
 * What is done to a session with two tickets in flight (ticket 0352, docs/ci-overlap.md), and
 * how a second ticket gets there (`admit`, ticket 0289).
 */
export const TWO_IN_FLIGHT = ['resume', 'stop', 'stop-next', 'admit'] as const;

/**
 * What is done to a session with three tickets in flight and two recorded children, on a record
 * a test writes (ticket 0482, docs/parallel-children.md "Invariants and tests first"), and its
 * resume by a controller that runs several children at once (`children`, ticket 0483); and how
 * a session gets several tickets in flight with a child each by itself (`admit`, ticket 0485).
 */
export const N_IN_FLIGHT = ['resume', 'stop', 'children', 'admit'] as const;

/**
 * An entry's harness operations; or why it has none yet and the ticket that adds them; or why it
 * stays outside the harness and the test file (from the repository root) that covers it instead.
 */
export type Covered =
  | { ops: readonly OpName[] }
  | { exempt: string; ticket: string }
  | { outside: string; test: string };
const PASSES = { ops: ['controllerPass', 'queuePass'] } as const;
const CORRECTIVE_OUTSIDE = {
  outside:
    'three controller-run jobs of one repository must stop for the same cause within a week, ' +
    "and a walk's few passes never build that history: only seeded jobs do",
  test: 'tests/corrective-tickets-ops.test.ts',
} as const;
/**
 * Where each stage action and controller outcome is in the vocabulary. A change that adds an
 * entry to one of the three lists adds its operation here and to `OFFERS`
 * (tests/scenario/contract.test.ts fails until it does).
 */
export const COVERAGE = {
  /** `ACTIONS` in core/workflow.ts. */
  actions: {
    start: { ops: ['start'] },
    complete: { ops: ['complete'] },
    fail: { ops: ['fail'] },
    escalate: { ops: ['escalate'] },
    resume: { ops: ['resume', 'factoryResume', 'answer'] },
    rework: { ops: ['rework'] },
    cancel: { ops: ['cancel', 'dashboard'] },
  },
  /** `TICKET_OUTCOMES` in ops/runner-state.ts. */
  ticketOutcomes: {
    done: PASSES,
    'needs-human': PASSES,
    blocked: PASSES,
    refused: PASSES,
    claimed: {
      outside:
        "another process must create the job between the controller's read of the ticket's jobs " +
        'and its dispatch, and no operation or option runs in between: only a mocked dispatch does',
      test: 'tests/run.test.ts',
    },
    stopped: PASSES,
  },
  /** `RUN_ENDING_CODES` in core/workflow.ts. */
  runEndingCodes: {
    'usage-limit': { ops: ['limitPass'] },
    'api-unreachable': { ops: ['limitPass'] },
    'orch-rebuilt': { ops: ['rebuiltPass'] },
    'database-newer': {
      outside:
        'a migration this build does not ship must be recorded in __drizzle_migrations, which ' +
        'only a newer orch or a raw write does: no operation or option of a pass writes it',
      test: 'tests/run-environment.test.ts',
    },
    'bad-config': { ops: ['badConfigPass'] },
    'claude-signed-out': { ops: ['limitPass'] },
  },
  /** `REPO_ENDING_CODES` in core/workflow.ts. */
  repoEndingCodes: {
    'github-unreadable': PASSES,
    'checkout-timeout': {
      outside:
        "Git must not answer within the dispatch's 30-second budget, and the lookup is not an " +
        'option of a pass: only a mocked git/repo.ts times out without the real wait',
      test: 'tests/run-checkout-wait.test.ts',
    },
  },
  /** `TICKET_ENDING_CODES` in core/workflow.ts. */
  ticketEndingCodes: {
    'claude-failed': PASSES,
    'merge-no-answer': PASSES,
    'github-refused': { ops: ['refusedMergePass'] },
  },
  /** `TWO_IN_FLIGHT` above: each on a record `twoEntries` wrote. */
  twoInFlight: {
    resume: { ops: ['twoEntries', 'resumePass'] },
    stop: { ops: ['twoEntries', 'stop'] },
    'stop-next': { ops: ['twoEntries', 'stop', 'resumePass'] },
    // I10 to I13 hold after every step of it: at most two entries, one child at a time, no
    // ticket in flight taken again, no entry lost. admit-prereview.test.ts admits beside a
    // ci-authority job in its pre-review ci pass (ticket 0353).
    admit: { ops: ['overlapPass'] },
  },
  /**
   * `N_IN_FLIGHT` above: each on a record `nEntries` wrote, with I10 to I15 at limits of 3 in
   * flight and 2 children after every step (n.test.ts).
   */
  nInFlight: {
    resume: { ops: ['nEntries', 'resumePass'] },
    stop: { ops: ['nEntries', 'stop'] },
    // I10 to I15 hold after it at child limits 2 and 3 (children.test.ts).
    children: { ops: ['nEntries', 'childrenPass'] },
    // I10 to I15 hold after it at limits of 3 in flight and 3 children, reached through the
    // user's setting (setting.test.ts).
    admit: { ops: ['settingPass'] },
  },
  /** `CORRECTIVE_OUTCOMES` in core/corrective-tickets.ts: the decision each stop records. */
  correctiveOutcomes: {
    // A pass that stops a job records one decision per unresolved cause; one job is below the threshold.
    none: PASSES,
    file: CORRECTIVE_OUTSIDE,
    note: CORRECTIVE_OUTSIDE,
    'not-filed': CORRECTIVE_OUTSIDE,
  },
} satisfies Record<string, Record<string, Covered>>;

/** What the declaration gets wrong for `entries`, one line each; empty when it holds. */
export function coverageProblems(
  entries: readonly string[],
  declared: Record<string, Covered>,
): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    const d = declared[entry];
    if (d === undefined) out.push(`${entry}: no operation and no exemption`);
    else if ('ops' in d && 'exempt' in d) out.push(`${entry}: both declared and exempt`);
    else if ('ops' in d) {
      if (d.ops.length === 0) out.push(`${entry}: no operation named`);
      for (const op of d.ops) {
        if (!OP_NAMES.includes(op)) out.push(`${entry}: ${op} is not an operation`);
        else if (!POOL.includes(op)) out.push(`${entry}: ${op} is never offered by a walk`);
      }
    } else if ('outside' in d) {
      const file = join(import.meta.dirname, '..', '..', d.test);
      if (!d.outside.trim()) out.push(`${entry}: staying outside the harness needs a reason`);
      if (!existsSync(file)) out.push(`${entry}: ${d.test} does not exist`);
      else if (!readFileSync(file, 'utf8').includes(entry)) {
        out.push(`${entry}: ${d.test} does not mention it`);
      }
    } else if (!d.exempt.trim() || !/^\d{4}$/.test(d.ticket)) {
      out.push(`${entry}: an exemption needs a reason and a ticket key`);
    }
  }
  return out;
}
const weighted = (offers: typeof OFFERS) =>
  (Object.keys(offers) as OpName[]).flatMap((op) => Array<OpName>(offers[op]?.w ?? 0).fill(op));
const WEIGHTED = weighted(OFFERS);
const WEIGHTED_TWO = [...WEIGHTED, ...weighted(TWO_OFFERS)];
const WEIGHTED_N = [...WEIGHTED_TWO, ...weighted(N_OFFERS)];
const WEIGHTED_CHILDREN = [...WEIGHTED_N, ...weighted(CHILDREN_OFFERS)];
const WEIGHTED_SETTING = [...WEIGHTED_N, ...weighted(SETTING_OFFERS)];
const WEIGHTED_ADMIT = [...WEIGHTED_TWO, ...weighted(ADMIT_OFFERS)];
const WEIGHTED_ENDINGS = weighted(ENDING_OFFERS);

/**
 * Defects already filed, by ticket key: the candidates a walk withholds so that it finds the next
 * one instead (`steer: false` offers them again; walk.test.ts keeps one such seed per ticket).
 */
export const KNOWN_DEFECTS: Record<string, (step: Step, f: Facts) => boolean> = {};

export interface WalkOptions {
  /** Accepted steps to walk; 40 by default. */
  steps?: number;
  check?: Check;
  /** false: offer the candidates `KNOWN_DEFECTS` withholds. */
  steer?: boolean;
  /** true: offer the two-in-flight operations as well (`TWO_OFFERS`). */
  two?: boolean;
  /** true: offer the two-in-flight operations and the three-entry record (`N_OFFERS`). */
  n?: boolean;
  /** true: offer what `n` offers and the resume with several children (`CHILDREN_OFFERS`). */
  children?: boolean;
  /** true: offer what `n` offers and the queue pass at the user's limits (`SETTING_OFFERS`). */
  setting?: boolean;
  /** true: offer the CI-overlap queue pass as well (`ADMIT_OFFERS`). */
  admit?: boolean;
  /** true: offer the passes that meet a run-ending condition as well (`ENDING_OFFERS`). */
  endings?: boolean;
}

export interface Walk {
  seed: number;
  /** Every step production accepted, in order; the last one is the failing step when `failure` is set. */
  steps: Step[];
  failure: { invariant: string; message: string } | null;
}

/**
 * Walk up to `steps` accepted operations from `seed`. The next candidate depends only on the
 * generator and on creation-ordered facts, never on an id or a clock.
 */
export async function walk(seed: number, w: World, o: WalkOptions = {}): Promise<Walk> {
  const rnd = prng(seed);
  const max = o.steps ?? 40;
  const known = o.steer === false ? [] : Object.values(KNOWN_DEFECTS);
  const steps: Step[] = [];
  for (let tries = 0; steps.length < max && tries < max * 10; tries++) {
    const f: Facts = {
      rnd,
      store: w.store,
      tickets: ticketIds(w.store).length,
      jobs: jobIds(w.store),
    };
    const base = o.admit
      ? WEIGHTED_ADMIT
      : o.children
        ? WEIGHTED_CHILDREN
        : o.setting
          ? WEIGHTED_SETTING
          : o.n
            ? WEIGHTED_N
            : o.two
              ? WEIGHTED_TWO
              : WEIGHTED;
    const op = pick(f, o.endings ? [...base, ...WEIGHTED_ENDINGS] : base);
    const offer =
      OFFERS[op] ??
      TWO_OFFERS[op] ??
      N_OFFERS[op] ??
      CHILDREN_OFFERS[op] ??
      SETTING_OFFERS[op] ??
      ADMIT_OFFERS[op] ??
      ENDING_OFFERS[op];
    const args = offer?.args(f) ?? null;
    if (args === null || args.some((a) => a === null || (Array.isArray(a) && a.includes(null))))
      continue;
    const step = { op, args };
    // A pass dispatches into a real worktree, seconds each: the walk's budget allows a few.
    const pass =
      op === 'controllerPass' ||
      op === 'queuePass' ||
      op === 'overlapPass' ||
      op === 'settingPass' ||
      op in ENDING_OFFERS;
    if (pass && steps.filter((x) => x.op === op).length >= MAX_PASSES) continue;
    if (op === 'resumePass' && steps.filter((x) => x.op === op).length >= MAX_RESUMES) continue;
    if (op === 'childrenPass' && steps.filter((x) => x.op === op).length >= MAX_RESUMES) continue;
    if (known.some((withheld) => withheld(step, f))) continue;
    const r = await apply(w, step, o.check);
    if (r.kind === 'ok' || r.kind === 'failed') steps.push(step);
    if (r.kind === 'failed') return { seed, steps, failure: r };
  }
  return { seed, steps, failure: null };
}

export type Replay =
  | { kind: 'passed' }
  /** A step was refused or had no referent: the sequence is not one production performs. */
  | { kind: 'invalid'; at: number; why: string }
  | { kind: 'failed'; at: number; invariant: string; message: string };

/** Run `steps` on a fresh world, skipping nothing; stops at the first step that is not accepted. */
export async function replay(steps: readonly Step[], w: World, check?: Check): Promise<Replay> {
  for (const [at, step] of steps.entries()) {
    const r = await apply(w, step, check);
    if (r.kind === 'missing') return { kind: 'invalid', at, why: 'missing referent' };
    if (r.kind === 'refused') return { kind: 'invalid', at, why: `refused: ${r.why}` };
    if (r.kind === 'failed') return { ...r, at };
  }
  return { kind: 'passed' };
}

export interface Reduced {
  steps: Step[];
  /** Every candidate that was not kept: the step it dropped and why it did not count. */
  discarded: { dropped: string; why: string }[];
}

/**
 * Greedy reduction: drop one step at a time, last first, and keep the shorter sequence only when
 * its replay on a fresh world is valid and breaks `invariant` again; repeat until no single
 * removal does. A fixed point, not a global minimum.
 */
export async function reduce(
  failing: readonly Step[],
  invariant: string,
  fresh: () => World,
  check?: Check,
): Promise<Reduced> {
  let steps = [...failing];
  const discarded: Reduced['discarded'] = [];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = steps.length - 1; i >= 0; i--) {
      const candidate = steps.filter((_, at) => at !== i);
      const r = await replay(candidate, fresh(), check);
      if (r.kind === 'failed' && r.invariant === invariant) {
        steps = candidate.slice(0, r.at + 1);
        changed = true;
        i = Math.min(i, steps.length);
      } else {
        discarded.push({
          dropped: format(steps.slice(i, i + 1)),
          why: r.kind === 'invalid' ? `step ${String(r.at + 1)} ${r.why}` : `ended ${r.kind}`,
        });
      }
    }
  }
  return { steps, discarded };
}

/** Walk `seed`; a failure throws with the seed, the broken invariant, and the reduced sequence. */
export async function checkSeed(
  seed: number,
  fresh: () => World,
  o: WalkOptions = {},
): Promise<Walk> {
  const walked = await walk(seed, fresh(), o);
  if (walked.failure === null) return walked;
  const { invariant, message } = walked.failure;
  const reduced = await reduce(walked.steps, invariant, fresh, o.check);
  // A walk no single removal shortened was never replayed whole: say so when it does not repeat.
  const again = await replay(reduced.steps, fresh(), o.check);
  const repeats = again.kind === 'failed' && again.invariant === invariant;
  const error = new Error(
    `Seed ${String(seed)} breaks ${invariant} after ${String(walked.steps.length)} steps. ` +
      `Reduced sequence (${String(reduced.steps.length)} steps):\n${format(reduced.steps)}\n\n${message}` +
      (repeats ? '' : `\nReplayed on a fresh store, the sequence ended ${again.kind} instead.`),
  );
  throw Object.assign(error, { walked, reduced });
}
