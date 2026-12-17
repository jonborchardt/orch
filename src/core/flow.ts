/**
 * The ticket page's factory map (tickets 0494, 0502): a fixed state diagram of steps joined by
 * edges, recoloured by one job's history. Pure: `flowGraph` reads a job's mode and authority, its
 * events in order, and its artifact rows (only for markers, and only once their registration
 * event is in the list), so calling it on a prefix of the events gives the map at that moment.
 * The shape depends only on (authority, mode); events never add or remove a step or an edge.
 * Every edge's provenance is `EDGES` below: a `NEXT_STEPS` row, which `tests/flow.test.ts` checks
 * against `transition`, or a fixed sequence inside one stage. Nothing here decides a transition.
 */
import { ROLES } from './roles.ts';
import type { Authority } from './verification.ts';
import { type Action, blockingCount, challengeSlot, type JobMode, type Stage } from './workflow.ts';
import type { Artifact, Event } from '../storage/schema.ts';

export type Actor = 'claude' | 'orch' | 'github' | 'you';

const REVIEWERS = ROLES.filter((r) => r.kind === 'review');
const REVIEW_TITLES: Record<string, string> = {
  security: 'Security',
  correctness: 'Correctness',
  'code-quality': 'Code quality',
  'ui-design': 'UI design',
  ux: 'UX',
  accessibility: 'Accessibility',
};

type BaseId =
  | 'spec'
  | 'challenge'
  | 'build'
  | 'verify'
  | 'simplify'
  | 'apply'
  | 'pr'
  | 'ci'
  | 'select'
  | 'gate'
  | 'approve'
  | 'merge'
  | 'human';
/** A step of the map; a reviewer's is `review-<name>` for each review role of `ROLES`. */
export type NodeId = BaseId | `review-${string}`;
export const reviewerIds: readonly NodeId[] = REVIEWERS.map((r) => `review-${r.name}` as const);

interface NodeInfo {
  actor: Actor;
  title: string;
  /** What the step does, one line. */
  does: string;
  /** The file or command it produces. */
  produces: string;
  /** The stage whose events light it; needs-human for the person's step, completed for merge. */
  stage: Stage;
}

const INFO: Record<BaseId, NodeInfo> = {
  spec: {
    actor: 'claude',
    title: 'Spec writer',
    does: 'Ticket → testable spec',
    produces: 'spec.md',
    stage: 'spec',
  },
  challenge: {
    actor: 'claude',
    title: 'Spec challenger',
    does: 'Spec vs request and conventions',
    produces: 'spec-review-N.md',
    stage: 'spec',
  },
  build: {
    actor: 'claude',
    title: 'Builder',
    does: 'Edit code and tests · commit',
    produces: 'Git HEAD + build.md',
    stage: 'build',
  },
  verify: {
    actor: 'orch',
    title: 'Local verification',
    does: 'The repository’s checks at HEAD',
    produces: 'orch verify · HEAD',
    stage: 'build',
  },
  simplify: {
    actor: 'claude',
    title: 'Simplifier',
    does: 'Read the diff for excess',
    produces: 'simplify-review.md',
    stage: 'simplify',
  },
  apply: {
    actor: 'claude',
    title: 'Builder · apply findings',
    does: 'Apply or explain · verify again',
    produces: 'simplify.md',
    stage: 'simplify',
  },
  pr: {
    actor: 'orch',
    title: 'Push and PR',
    does: 'Base merge · push · draft PR · with preReviewChecks, ready once approved',
    produces: 'pr.md · PR',
    stage: 'pr',
  },
  ci: {
    actor: 'github',
    title: 'GitHub CI',
    does: 'Required checks on the PR head · with preReviewChecks, fast checks only before review',
    produces: 'orch gh ci',
    stage: 'ci',
  },
  select: {
    actor: 'orch',
    title: 'Select reviewers',
    does: 'Inspect changed paths',
    produces: 'round N',
    stage: 'review',
  },
  gate: {
    actor: 'orch',
    title: 'Review gate',
    does: 'Collect verdicts · count blockers',
    produces: 'consolidated.md',
    stage: 'review',
  },
  approve: {
    actor: 'claude',
    title: 'Approver',
    does: 'Scope and verified evidence',
    produces: 'decision.md',
    stage: 'approve',
  },
  merge: {
    actor: 'orch',
    title: 'Merge',
    does: 'Verified merge · ticket done',
    produces: 'merge receipt',
    stage: 'completed',
  },
  human: {
    actor: 'you',
    title: 'Resolve escalation',
    does: 'Budget spent or ESCALATE',
    produces: 'needs-human',
    stage: 'needs-human',
  },
};

function nodeInfo(id: NodeId): NodeInfo {
  if (id in INFO) return INFO[id as BaseId];
  const name = id.slice('review-'.length);
  const ui = REVIEWERS.find((r) => r.name === name)?.ui === true;
  return {
    actor: 'claude',
    title: REVIEW_TITLES[name] ?? name,
    does: ui ? 'UI paths only' : 'Always',
    produces: `review-${name}.md`,
    stage: 'review',
  };
}

/** A NEXT_STEPS row's target: a stage, merge for completed, or an outcome. */
export type FlowTarget =
  | 'spec'
  | 'build'
  | 'simplify'
  | 'review'
  | 'approve'
  | 'pr'
  | 'ci'
  | 'merge'
  | 'needs-human'
  | 'failed'
  | 'cancelled';

/** A row of what `transition` can do; `return-stage` is the stage a needs-human job resumes to. */
export interface NextStep {
  action: Action;
  to: FlowTarget | 'return-stage';
  label: string;
  /** Only for jobs of this mode. */
  mode?: JobMode;
  /** Only under `ci` authority. */
  ci?: true;
}

const ESCALATE: NextStep = { action: 'escalate', to: 'needs-human', label: 'may escalate' };
const FAIL: NextStep = { action: 'fail', to: 'failed', label: 'may fail' };
const CANCEL: NextStep = { action: 'cancel', to: 'cancelled', label: 'may be cancelled' };
const COMMON = [ESCALATE, FAIL, CANCEL];

/**
 * What `transition` can do from each non-terminal stage. A test runs `transition` for every row;
 * change both together.
 */
export const NEXT_STEPS: Readonly<Record<Exclude<Stage, 'completed'>, readonly NextStep[]>> = {
  spec: [{ action: 'complete', to: 'build', label: 'next' }, ...COMMON],
  build: [
    { action: 'complete', to: 'simplify', label: 'next', mode: 'full' },
    { action: 'complete', to: 'pr', label: 'next', mode: 'fast' },
    ...COMMON,
  ],
  simplify: [
    { action: 'complete', to: 'review', label: 'next' },
    { action: 'complete', to: 'pr', label: 'may go to PR first', ci: true },
    ...COMMON,
  ],
  review: [
    { action: 'complete', to: 'approve', label: 'next' },
    { action: 'complete', to: 'build', label: 'may rework' },
    ...COMMON,
  ],
  approve: [
    { action: 'complete', to: 'pr', label: 'next' },
    { action: 'rework', to: 'build', label: 'may rework' },
    { action: 'rework', to: 'spec', label: 'may rework the spec' },
    ...COMMON,
  ],
  pr: [
    { action: 'complete', to: 'ci', label: 'next' },
    { action: 'rework', to: 'build', label: 'may rework' },
    ...COMMON,
  ],
  ci: [
    { action: 'complete', to: 'merge', label: 'may merge' },
    { action: 'complete', to: 'review', label: 'may go to review', ci: true },
    { action: 'rework', to: 'build', label: 'may rework' },
    ...COMMON,
  ],
  'needs-human': [{ action: 'resume', to: 'return-stage', label: 'may resume' }, CANCEL],
};

/** Where an edge comes from: one `NEXT_STEPS` row, or a fixed sequence inside one stage. */
export type EdgeSource =
  | { kind: 'transition'; stage: Exclude<Stage, 'completed'>; action: Action; to: FlowTarget }
  | { kind: 'sequence'; stage: Stage };

export interface EdgeDef {
  id: string;
  from: NodeId;
  to: NodeId;
  /** The handover the line carries. */
  label: string;
  /** A send-back: drawn red. */
  back: boolean;
  source: EdgeSource;
  /** Drawn only under this authority, or only for jobs of this mode. */
  authority?: Authority;
  mode?: JobMode;
}

const seq = (stage: Stage, from: NodeId, to: NodeId, label: string, back = false): EdgeDef => ({
  id: `${from}>${to}`,
  from,
  to,
  label,
  back,
  source: { kind: 'sequence', stage },
});
const row = (
  stage: Exclude<Stage, 'completed'>,
  action: Action,
  target: FlowTarget,
  from: NodeId,
  to: NodeId,
  label: string,
  extra: Partial<Pick<EdgeDef, 'back' | 'authority' | 'mode'>> = {},
): EdgeDef => ({
  ...seq(stage, from, to, label),
  source: { kind: 'transition', stage, action, to: target },
  ...extra,
});

/** Every edge the map can draw: the closed provenance list. */
export const EDGES: readonly EdgeDef[] = [
  seq('spec', 'spec', 'challenge', 'spec.md'),
  seq('spec', 'challenge', 'spec', 'CHANGES', true),
  row('spec', 'complete', 'build', 'challenge', 'build', 'PASS'),
  seq('build', 'build', 'verify', 'commit'),
  seq('build', 'verify', 'build', 'fix', true),
  row('build', 'complete', 'simplify', 'verify', 'simplify', 'verified diff', { mode: 'full' }),
  row('build', 'complete', 'pr', 'verify', 'pr', 'verified diff', { mode: 'fast' }),
  seq('simplify', 'simplify', 'apply', 'findings'),
  row('simplify', 'complete', 'pr', 'apply', 'pr', 'clean HEAD', { authority: 'ci' }),
  row('simplify', 'complete', 'review', 'apply', 'select', 'clean HEAD', { authority: 'local' }),
  row('pr', 'complete', 'ci', 'pr', 'ci', 'push'),
  row('ci', 'rework', 'build', 'ci', 'build', 'CI repair', { back: true }),
  row('ci', 'complete', 'review', 'ci', 'select', 'green, not approved', { authority: 'ci' }),
  row('ci', 'complete', 'merge', 'ci', 'merge', 'green + approved'),
  ...reviewerIds.map((id) => seq('review', 'select', id, '')),
  ...reviewerIds.map((id) => seq('review', id, 'gate', `${id}.md`)),
  row('review', 'complete', 'approve', 'gate', 'approve', '0 blockers'),
  row('review', 'complete', 'build', 'gate', 'build', 'REWORK-BUILD', { back: true }),
  row('review', 'escalate', 'needs-human', 'gate', 'human', 'escalate', { back: true }),
  row('approve', 'complete', 'pr', 'approve', 'pr', 'approved → final PR'),
];

const FAST_NODES: readonly NodeId[] = ['build', 'verify', 'pr', 'ci', 'merge', 'human'];
const FULL_NODES: readonly NodeId[] = [
  'spec',
  'challenge',
  'build',
  'verify',
  'simplify',
  'apply',
  'pr',
  'ci',
  'select',
  ...reviewerIds,
  'gate',
  'approve',
  'merge',
  'human',
];

/** The fixed steps and edges of a job of `mode` under `authority`. */
export function flowShape(
  authority: Authority,
  mode: JobMode,
): { nodes: readonly NodeId[]; edges: readonly EdgeDef[] } {
  const nodes = mode === 'fast' ? FAST_NODES : FULL_NODES;
  const edges = EDGES.filter(
    (e) =>
      nodes.includes(e.from) &&
      nodes.includes(e.to) &&
      (e.authority === undefined || e.authority === authority) &&
      (e.mode === undefined || e.mode === mode),
  );
  return { nodes, edges };
}

export interface FlowPass {
  /** The pass number on its step, from 1: `rN`. */
  round: number;
  /** How it ended, or what it is doing while open: `committed`, `CHANGES`, `running`. */
  result: string;
  startedAt: string;
  endedAt: string | null;
}

export interface FlowNode extends NodeInfo {
  id: NodeId;
  state: 'reached' | 'current' | 'not-reached';
  passes: FlowPass[];
}

/** One time the job took an edge. */
export interface FlowEdgePass {
  /** The round of the source step's pass the line leaves. */
  round: number;
  /** The event that took the line: its time, id, and scrubber label. */
  at: string;
  eventId: number;
  event: string;
  /** For a send-back, the source pass's result (`CHANGES`, `failed`, `red`, ...); else null. */
  why: string | null;
}

export interface FlowEdge extends EdgeDef {
  /** How many times the job took it: `passes.length`. */
  count: number;
  /** Every time the job took it, oldest first. */
  passes: FlowEdgePass[];
  /** It is the edge the job took last. */
  last: boolean;
}

export interface FlowGraph {
  authority: Authority;
  mode: JobMode;
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Where the job is; null before its first event and once it is finished. */
  current: NodeId | null;
}

/** One scrubber stop: an event the rule reads. */
export interface FlowStep {
  id: number;
  at: string;
  label: string;
}

export type FlowEvent = Pick<Event, 'id' | 'type' | 'payload' | 'createdAt'>;

const CONSOLIDATED = /^round-\d+\/consolidated\.md$/;
const SIMPLIFY_REVIEW = /^round-\d+\/simplify-review\.md$/;
const isFlowArtifact = (path: unknown) =>
  typeof path === 'string' &&
  (path === 'spec.md' ||
    challengeSlot(path) > 0 ||
    CONSOLIDATED.test(path) ||
    SIMPLIFY_REVIEW.test(path));

/** Every event type the rule may read; `readsEvent` narrows further. */
export const FLOW_EVENT_TYPES = [
  'job.created',
  'stage.started',
  'stage.completed',
  'stage.failed',
  'job.blocked',
  'job.resumed',
  'job.reworked',
  'job.interrupted',
  'job.cancelled',
  'job.completed',
  'ci.observed',
  'runner.stopped',
  'artifact.registered',
  'artifact.replaced',
  'verification.started',
  'verification.completed',
  'review.recorded',
] as const;

/** The events `flowGraph` reads, and so the scrubber's stops. */
export function readsEvent(e: Pick<Event, 'type' | 'payload'>): boolean {
  if (e.type === 'ci.observed') return e.payload['ciStatus'] === 'failing';
  if (e.type === 'artifact.registered' || e.type === 'artifact.replaced') {
    return isFlowArtifact(e.payload['path']);
  }
  return (FLOW_EVENT_TYPES as readonly string[]).includes(e.type);
}

const STAGE_NAMES: Partial<Record<string, string>> = {
  spec: 'Spec',
  build: 'Build',
  simplify: 'Simplify',
  review: 'Review',
  approve: 'Approve',
  pr: 'PR',
  ci: 'CI',
  completed: 'Merge',
  'needs-human': 'Needs human',
};
const nameOf = (stage: unknown) => STAGE_NAMES[String(stage)] ?? String(stage);
const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);

/** A scrubber stop's short label. */
export function stepLabel(e: FlowEvent): string {
  const p = e.payload;
  switch (e.type) {
    case 'job.created':
      return 'Created';
    case 'stage.started':
      return `${nameOf(p['stage'])} started`;
    case 'stage.completed':
      return `${nameOf(p['stage'])} completed`;
    case 'stage.failed':
      return `${nameOf(p['stage'])} failed`;
    case 'job.blocked':
      return `Escalated from ${nameOf(p['from'])}`;
    case 'job.resumed':
      return `Resumed at ${nameOf(p['to'] ?? p['stage'])}`;
    case 'job.reworked':
      return `Rework from ${nameOf(p['from'])}`;
    case 'job.interrupted':
      return 'Interrupted';
    case 'job.cancelled':
      return 'Cancelled';
    case 'job.completed':
      return 'Completed';
    case 'ci.observed':
      return 'CI failing';
    case 'runner.stopped':
      return `Controller stopped${str(p['code']) ? ` (${String(p['code'])})` : ''}`;
    case 'verification.started':
      return 'Verification started';
    case 'verification.completed':
      return `Verification ${str(p['status']) ?? 'completed'}`;
    case 'review.recorded':
      return `${String(p['reviewer'])} review ${str(p['verdict'])?.toUpperCase() ?? 'started'}`;
    case 'artifact.replaced':
      return `${String(p['path'])} replaced`;
    default:
      return `${String(p['path'])} registered`;
  }
}

/**
 * The authority a job's events show: after a simplify completion, a start of pr means `ci` and
 * one of review means `local`; null before that evidence exists.
 */
export function recordedAuthority(events: readonly FlowEvent[]): Authority | null {
  const i = events.findIndex(
    (e) => e.type === 'stage.completed' && e.payload['stage'] === 'simplify',
  );
  if (i < 0) return null;
  const next = events.slice(i + 1).find((e) => e.type === 'stage.started');
  if (next?.payload['stage'] === 'pr') return 'ci';
  if (next?.payload['stage'] === 'review') return 'local';
  return null;
}

/** The main path of steps inside a stage, in order; the reviewers fan out between select and gate. */
const CHAIN: Partial<Record<Stage, readonly NodeId[]>> = {
  spec: ['spec', 'challenge'],
  build: ['build', 'verify'],
  simplify: ['simplify', 'apply'],
  review: ['select', 'gate'],
  approve: ['approve'],
  pr: ['pr'],
  ci: ['ci'],
};
/** What a step's pass says when its stage ends without an event of the step's own. */
const DONE: Partial<Record<NodeId, string>> = {
  spec: 'spec.md',
  challenge: 'PASS',
  build: 'committed',
  verify: 'passed',
  simplify: 'findings',
  apply: 'applied',
  approve: 'APPROVE',
  pr: 'pushed',
  ci: 'green',
};

/** The map of a job of `mode` under `authority` after `events` (oldest first). */
export function flowGraph(
  mode: JobMode,
  authority: Authority,
  events: readonly FlowEvent[],
  artifacts: readonly Artifact[],
): FlowGraph {
  const shape = flowShape(authority, mode);
  const passes = new Map<NodeId, FlowPass[]>(shape.nodes.map((id) => [id, []]));
  const taken = new Map<string, FlowEdgePass[]>();
  let lastEdge: string | null = null;
  const registered = new Set<string>();
  let stage: Stage | null = null;
  let current: NodeId | null = null;
  let finished = false;
  // Steps that opened a pass since this stage visit began; a restart of an unfinished visit keeps them.
  const seen = new Set<NodeId>();
  // Passes a `stage.failed` closed during the current visit; a restart reopens exactly these.
  const failed = new Map<NodeId, FlowPass>();
  // True while a stage visit is unfinished: a restart of that stage (after an interruption or a
  // failure) continues the same visit instead of opening a new one.
  let visiting = false;

  const openOf = (id: NodeId) => passes.get(id)?.findLast((p) => p.endedAt === null);
  const open = (id: NodeId, e: FlowEvent, result = 'in progress') => {
    const list = passes.get(id);
    if (!list) return;
    seen.add(id);
    current = id;
    if (openOf(id)) return;
    list.push({ round: list.length + 1, result, startedAt: e.createdAt, endedAt: null });
  };
  const close = (id: NodeId, e: FlowEvent, result: string) => {
    const p = openOf(id);
    if (!p) return;
    p.endedAt = e.createdAt;
    p.result = result;
  };
  // A step with no event of its own lights with its stage: a pass that opens and closes at once.
  const touch = (id: NodeId, e: FlowEvent, result: string) => {
    open(id, e);
    close(id, e, result);
  };
  // Called once the source step's pass has closed with its result.
  const take = (id: string, e: FlowEvent) => {
    const edge = shape.edges.find((x) => x.id === id);
    if (!edge) return;
    const source = passes.get(edge.from)?.at(-1);
    const list = taken.get(id) ?? [];
    list.push({
      round: source?.round ?? 0,
      at: e.createdAt,
      eventId: e.id,
      event: stepLabel(e),
      why: edge.back ? (source?.result ?? null) : null,
    });
    taken.set(id, list);
    lastEdge = id;
  };
  const go = (to: NodeId | null) => {
    if (to !== null && passes.has(to)) current = to;
  };
  const closeStage = (s: unknown, e: FlowEvent, result: string) => {
    for (const id of shape.nodes) if (nodeInfo(id).stage === s) close(id, e, result);
  };

  for (const [i, e] of events.entries()) {
    const p = e.payload;
    if (stage === null) {
      const first = mode === 'fast' ? 'build' : 'spec';
      stage = first;
      go(first);
    }
    switch (e.type) {
      case 'stage.started': {
        const s = p['stage'] as Stage;
        const again = visiting && s === stage;
        stage = s;
        visiting = true;
        if (again) {
          // A failure closed the step that was running; the restart carries on with that pass.
          for (const [id, pass] of failed) {
            pass.result = 'in progress';
            pass.endedAt = null;
            current = id;
          }
          failed.clear();
          break;
        }
        seen.clear();
        failed.clear();
        const chain = CHAIN[s] ?? [];
        const live = shape.nodes.find((id) => nodeInfo(id).stage === s && openOf(id));
        if (live) go(live);
        else if (chain[0]) open(chain[0], e, s === 'ci' ? 'running' : 'in progress');
        break;
      }
      case 'stage.completed': {
        const s = p['stage'] as Stage;
        visiting = false;
        const chain = CHAIN[s] ?? [];
        let exit: string | null = null;
        if (s === 'review') {
          const n = typeof p['round'] === 'number' ? p['round'] : null;
          const blocking =
            typeof p['blocking'] === 'number'
              ? p['blocking']
              : n !== null && registered.has(`round-${String(n)}/consolidated.md`)
                ? blockingCount([...artifacts], n)
                : 0;
          const by = Array.isArray(p['changesRequestedBy']) ? p['changesRequestedBy'] : [];
          const rejected = blocking > 0 || (by.length > 0 && p['proceededAtLimit'] !== true);
          close('select', e, 'selected');
          open('gate', e);
          close('gate', e, rejected ? 'REWORK' : `${String(blocking)} blockers`);
          // At the round limit a rejection escalates in the same step instead of building again.
          const next = events[i + 1];
          const escalates = next?.type === 'job.blocked' && next.payload['from'] === 'review';
          exit = !rejected ? 'gate>approve' : escalates ? null : 'gate>build';
        } else {
          // Steps the stage never opened light with it, each reached through the step before.
          chain.forEach((id, k) => {
            const before = chain[k - 1];
            if (before !== undefined && !seen.has(id)) {
              take(`${before}>${id}`, e);
              open(id, e);
            }
            close(id, e, DONE[id] ?? 'done');
          });
          if (s === 'spec') exit = 'challenge>build';
          if (s === 'build') exit = mode === 'fast' ? 'verify>pr' : 'verify>simplify';
          if (s === 'simplify') exit = authority === 'ci' ? 'apply>pr' : 'apply>select';
          if (s === 'approve') exit = 'approve>pr';
          if (s === 'pr') exit = 'pr>ci';
          // The pre-review pass under `ci` records the head it passed; the final one does not.
          if (s === 'ci')
            exit = mode === 'full' && p['head'] !== undefined ? 'ci>select' : 'ci>merge';
        }
        if (exit !== null) {
          take(exit, e);
          go(shape.edges.find((x) => x.id === exit)?.to ?? null);
        }
        break;
      }
      case 'verification.started':
        if (stage !== 'build') break;
        if (openOf('build')) {
          close('build', e, 'committed');
          take('build>verify', e);
        }
        open('verify', e, 'running');
        break;
      case 'verification.completed': {
        if (stage !== 'build' || !openOf('verify')) break;
        const status = str(p['status']) ?? 'done';
        close('verify', e, status);
        if (status !== 'passed') {
          take('verify>build', e);
          open('build', e);
        }
        break;
      }
      case 'review.recorded': {
        const id: NodeId = `review-${String(p['reviewer'])}`;
        if (!passes.has(id)) break;
        const sel = passes.get('select')?.at(-1);
        close('select', e, 'selected');
        if (!openOf(id)) {
          take(`select>${id}`, e);
          open(id, e, 'reviewing');
        }
        const verdict = str(p['verdict']);
        if (verdict !== null) {
          close(id, e, verdict.toUpperCase());
          take(`${id}>gate`, e);
        }
        if (sel) {
          const picked = reviewerIds.filter((r) => {
            const last = passes.get(r)?.at(-1);
            return last !== undefined && last.startedAt >= sel.startedAt;
          });
          sel.result = `${String(picked.length)} of ${String(reviewerIds.length)}`;
        }
        break;
      }
      case 'artifact.registered':
      case 'artifact.replaced': {
        const path = p['path'];
        if (typeof path !== 'string') break;
        registered.add(path);
        if (path === 'spec.md' && stage === 'spec' && !openOf('challenge')) {
          close('spec', e, 'spec.md');
          take('spec>challenge', e);
          open('challenge', e);
        } else if (challengeSlot(path) > 0) {
          const pass = artifacts.find((a) => a.path === path)?.marker === 'pass';
          open('challenge', e);
          close('challenge', e, pass ? 'PASS' : 'CHANGES');
          if (!pass) {
            take('challenge>spec', e);
            open('spec', e);
          }
        } else if (SIMPLIFY_REVIEW.test(path) && stage === 'simplify' && openOf('simplify')) {
          close('simplify', e, 'findings');
          take('simplify>apply', e);
          open('apply', e);
        } else if (CONSOLIDATED.test(path) && stage === 'review') {
          close('select', e, 'selected');
          open('gate', e, 'counting');
        }
        break;
      }
      case 'ci.observed': {
        const ci = openOf('ci');
        if (ci) ci.result = 'red';
        break;
      }
      case 'job.reworked': {
        const from = p['from'];
        const integration = p['integration'] === true;
        visiting = false;
        const result =
          from === 'ci'
            ? integration
              ? 'base rework'
              : 'red'
            : from === 'approve'
              ? `REWORK-${p['scopeGap'] === 'spec' ? 'SPEC' : 'BUILD'}`
              : 'rework';
        closeStage(from, e, result);
        if (from === 'ci' && !integration) take('ci>build', e);
        go(p['scopeGap'] === 'spec' ? 'spec' : 'build');
        break;
      }
      case 'job.blocked': {
        const from = p['from'];
        visiting = false;
        closeStage(from, e, 'escalated');
        if (from === 'review') {
          // The gate's verdict this step: relabel the pass its completion closed, else light it.
          const gate = passes.get('gate')?.at(-1);
          if (events[i - 1]?.type === 'stage.completed' && gate) gate.result = 'ESCALATE';
          else touch('gate', e, 'ESCALATE');
          take('gate>human', e);
        }
        stage = 'needs-human';
        open('human', e, 'needs-human');
        break;
      }
      case 'job.resumed': {
        const to = p['to'];
        close('human', e, typeof to === 'string' ? `resumed → ${nameOf(to)}` : 'resumed');
        if (to === 'completed') {
          touch('merge', e, 'delivery accepted');
          finished = true;
        } else if (typeof to === 'string') {
          stage = to as Stage;
          go(CHAIN[to as Stage]?.[0] ?? null);
        }
        break;
      }
      case 'stage.failed':
        for (const id of shape.nodes) {
          const pass = nodeInfo(id).stage === p['stage'] ? openOf(id) : undefined;
          if (pass) failed.set(id, pass);
        }
        closeStage(p['stage'], e, 'failed');
        break;
      case 'job.cancelled':
        for (const id of shape.nodes) close(id, e, 'cancelled');
        finished = true;
        break;
      case 'job.completed':
        if (passes.get('merge')?.length === 0) touch('merge', e, 'merged');
        finished = true;
        break;
      default:
        break;
    }
  }

  if (finished) current = null;
  return {
    authority,
    mode,
    nodes: shape.nodes.map((id) => {
      const list = passes.get(id) ?? [];
      return {
        id,
        ...nodeInfo(id),
        state: id === current ? 'current' : list.length > 0 ? 'reached' : 'not-reached',
        passes: list,
      };
    }),
    edges: shape.edges.map((x) => {
      const ps = taken.get(x.id) ?? [];
      return { ...x, count: ps.length, passes: ps, last: x.id === lastEdge };
    }),
    current,
  };
}
