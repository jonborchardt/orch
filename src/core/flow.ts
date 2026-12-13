/**
 * The ticket page's factory map (ticket 0494): the fixed process as stations, overlaid with one
 * job's history. Pure: `flowGraph` reads a job's mode, its events in order, and its artifact rows
 * (only for markers, and only once their registration event is in the list), so calling it on a
 * prefix of the events gives the map at that moment. The next-step hints come from `NEXT_STEPS`,
 * which `tests/flow.test.ts` checks against `transition`; nothing here decides a transition.
 */
import { ROLES, type RoleKind } from './roles.ts';
import {
  type Action,
  blockingCount,
  challengeSlot,
  type JobMode,
  type Stage,
  type Status,
} from './workflow.ts';
import type { Artifact, Event } from '../storage/schema.ts';

/** The main path, in order, ending in merge. `challenge` is the spec challenge inside the spec stage. */
export const STATIONS = [
  'spec',
  'challenge',
  'build',
  'simplify',
  'review',
  'approve',
  'pr',
  'ci',
  'merge',
] as const;
export type StationId = (typeof STATIONS)[number];
/** A fast job visits only these (decision 2026-11-23-fast-mode). */
const FAST_STATIONS: readonly StationId[] = ['build', 'pr', 'ci', 'merge'];

const LABELS: Record<StationId, string> = {
  spec: 'Spec',
  challenge: 'Challenge',
  build: 'Build',
  simplify: 'Simplify',
  review: 'Review',
  approve: 'Approve',
  pr: 'PR',
  ci: 'CI',
  merge: 'Merge',
};

/** `open` until the pass ends; the rest say how it ended. */
export type PassResult =
  'open' | 'done' | 'pass' | 'changes' | 'rework' | 'escalated' | 'cancelled' | 'merged';
export type MarkKind =
  'ci-failure' | 'changes' | 'blocked' | 'failed' | 'stopped' | 'interrupted' | 'cancelled';

export interface FlowMark {
  kind: MarkKind;
  label: string;
  at: string;
  eventId: number;
}

export interface FlowPass {
  /** The pass number on its station, from 1: round N. */
  round: number;
  startedAt: string;
  endedAt: string | null;
  result: PassResult;
  /** Short text of the result, e.g. `CHANGES correctness`. */
  label: string;
  /** Review passes only: the round's blocking count; null when unknown ("n/a"). */
  findings: number | null;
  marks: FlowMark[];
}

export interface FlowStation {
  id: StationId;
  label: string;
  /** Who works the station: an agent name, the reviewers, or orch and GitHub. */
  role: string;
  state: 'done' | 'current' | 'not-reached';
  passes: FlowPass[];
  /** Marks that found no pass on the station (rare: a stop before the station was entered). */
  marks: FlowMark[];
}

/** A return to an earlier station, one per return pass. */
export interface FlowLoop {
  from: StationId;
  to: StationId;
  /** The round of the pass it returns from. */
  round: number;
  label: string;
  at: string;
}

export type FlowTarget = StationId | 'needs-human' | 'failed' | 'cancelled';
export interface FlowHint {
  action: Action;
  to: FlowTarget;
  label: string;
}

export interface FlowGraph {
  stations: FlowStation[];
  loops: FlowLoop[];
  /** Where the job is; null before its first event and once it is finished. */
  current: StationId | null;
  /** The job's status at the end of the events; null before its first event. */
  status: Status | null;
  /** Where the job may go next from `current`; empty when finished. */
  next: FlowHint[];
}

/** One scrubber stop: an event the rule reads. */
export interface FlowStep {
  id: number;
  at: string;
  label: string;
}

export type FlowEvent = Pick<Event, 'id' | 'type' | 'payload' | 'createdAt'>;

/** A hint row; `return-stage` is the stage a needs-human job resumes to (its blocked event's). */
export interface NextStep {
  action: Action;
  to: FlowTarget | 'return-stage';
  label: string;
  /** Only for jobs of this mode. */
  mode?: JobMode;
  /** Only under `ci` authority (a hint the graph still shows: it does not know the authority). */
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

/** The station of a stage: completed is merge; needs-human and anything else is none. */
export function stationOf(stage: unknown): StationId | null {
  if (stage === 'completed') return 'merge';
  return stage !== 'challenge' && stage !== 'merge' && STATIONS.includes(stage as StationId)
    ? (stage as StationId)
    : null;
}

const CONSOLIDATED = /^round-\d+\/consolidated\.md$/;
const isFlowArtifact = (path: unknown) =>
  typeof path === 'string' &&
  (path === 'spec.md' || challengeSlot(path) > 0 || CONSOLIDATED.test(path));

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
] as const;

/** The events `flowGraph` reads, and so the scrubber's stops. */
export function readsEvent(e: Pick<Event, 'type' | 'payload'>): boolean {
  if (e.type === 'ci.observed') return e.payload['ciStatus'] === 'failing';
  if (e.type === 'artifact.registered' || e.type === 'artifact.replaced') {
    return isFlowArtifact(e.payload['path']);
  }
  return (FLOW_EVENT_TYPES as readonly string[]).includes(e.type);
}

const nameOf = (stage: unknown) => {
  const id = stationOf(stage);
  return id ? LABELS[id] : String(stage);
};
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
    default:
      return `${String(p['path'])} registered`;
  }
}

/** The stage a completion leaves for; ci's is review for a pre-review pass (job.completed ends it). */
function afterCompletion(stage: Stage, mode: JobMode, changes: boolean): Stage {
  switch (stage) {
    case 'spec':
      return 'build';
    case 'build':
      return mode === 'fast' ? 'pr' : 'simplify';
    case 'simplify':
      return 'review';
    case 'review':
      return changes ? 'build' : 'approve';
    case 'approve':
      return 'pr';
    case 'pr':
      return 'ci';
    case 'ci':
      return mode === 'fast' ? 'completed' : 'review';
    default:
      return stage;
  }
}

function roleOf(id: StationId, mode: JobMode): string {
  const agent = (kind: RoleKind) => ROLES.find((r) => r.kind === kind)?.agent ?? kind;
  switch (id) {
    case 'spec':
      return agent('spec');
    case 'challenge':
      return agent('spec-challenge');
    case 'build':
      return agent(mode === 'fast' ? 'fast-build' : 'build');
    case 'simplify':
      return agent('simplify');
    case 'review':
      return `reviewers: ${ROLES.filter((r) => r.kind === 'review')
        .map((r) => r.name)
        .join(', ')}`;
    case 'approve':
      return agent('approve');
    default:
      return 'orch and GitHub';
  }
}

/** The graph of a job of `mode` after `events` (oldest first); no events gives the empty map. */
export function flowGraph(
  mode: JobMode,
  events: readonly FlowEvent[],
  artifacts: readonly Artifact[],
): FlowGraph {
  const ids = mode === 'fast' ? FAST_STATIONS : STATIONS;
  const stations = new Map<StationId, FlowStation>(
    ids.map((id) => [
      id,
      {
        id,
        label: LABELS[id],
        role: roleOf(id, mode),
        state: 'not-reached',
        passes: [],
        marks: [],
      },
    ]),
  );
  const loops: FlowLoop[] = [];
  const registered = new Set<string>();
  const first: Stage = mode === 'fast' ? 'build' : 'spec';
  let stage: Stage | null = events.length > 0 ? first : null;
  let current: StationId | null = stationOf(stage);
  let status: Status | null = events.length > 0 ? 'pending' : null;
  // The station of the last stage.started: where a stop or an interrupt lands.
  let entered: StationId | null = null;
  // The station of the newest pass opened or closed, for loop edges.
  let last: StationId | null = null;
  let resumeTo: StationId | null = null;
  let finished = false;

  const openPass = (id: StationId | null) =>
    id === null ? undefined : stations.get(id)?.passes.findLast((p) => p.result === 'open');
  const open = (id: StationId | null, e: FlowEvent): void => {
    const s = id === null ? undefined : stations.get(id);
    if (!s || openPass(s.id)) return;
    const from = last === null ? undefined : stations.get(last)?.passes.at(-1);
    // A return pass: an earlier station opened after a pass that did not simply move on.
    if (
      last !== null &&
      from &&
      STATIONS.indexOf(s.id) < STATIONS.indexOf(last) &&
      from.result !== 'done' &&
      from.result !== 'pass'
    ) {
      const label = `r${String(from.round)} ${from.label}`;
      loops.push({ from: last, to: s.id, round: from.round, label, at: e.createdAt });
    }
    s.passes.push({
      round: s.passes.length + 1,
      startedAt: e.createdAt,
      endedAt: null,
      result: 'open',
      label: 'in progress',
      findings: null,
      marks: [],
    });
    last = s.id;
  };
  const close = (id: StationId | null, e: FlowEvent, result: PassResult, label: string) => {
    const p = openPass(id);
    if (!p || id === null) return;
    p.endedAt = e.createdAt;
    p.result = result;
    p.label = label;
    last = id;
  };
  const mark = (id: StationId | null, e: FlowEvent, kind: MarkKind, label: string) => {
    const s = id === null ? undefined : stations.get(id);
    if (!s) return;
    const target = openPass(s.id) ?? s.passes.at(-1);
    if (kind === 'ci-failure' && target?.marks.some((m) => m.kind === kind)) return;
    (target?.marks ?? s.marks).push({ kind, label, at: e.createdAt, eventId: e.id });
  };
  // During the spec stage the open challenge, if any, is where the job is.
  const specAt = (id: StationId | null) =>
    id === 'spec' && openPass('challenge') ? 'challenge' : id;
  const moveTo = (to: Stage) => {
    stage = to;
    status = 'pending';
    current = stationOf(to);
  };

  for (const e of events) {
    const p = e.payload;
    switch (e.type) {
      case 'stage.started': {
        const id = stationOf(p['stage']);
        if (typeof p['stage'] === 'string') stage = p['stage'] as Stage;
        status = 'running';
        entered = id;
        current = specAt(id);
        if (current === id) open(id, e);
        break;
      }
      case 'stage.completed': {
        const id = stationOf(p['stage']);
        let changes = false;
        if (id === 'review') {
          const n = typeof p['round'] === 'number' ? p['round'] : openPass(id)?.round;
          const path = `round-${String(n)}/consolidated.md`;
          const findings =
            typeof p['blocking'] === 'number'
              ? p['blocking']
              : registered.has(path) && n !== undefined
                ? blockingCount([...artifacts], n)
                : null;
          const by = Array.isArray(p['changesRequestedBy'])
            ? p['changesRequestedBy'].map(String)
            : [];
          changes = by.length > 0 || (findings ?? 0) > 0;
          const pass = openPass(id);
          if (pass) pass.findings = findings;
          const label = by.length > 0 ? `CHANGES ${by.join(', ')}` : 'CHANGES';
          if (changes) mark(id, e, 'changes', label);
          close(id, e, changes ? 'changes' : 'pass', changes ? label : 'PASS');
        } else {
          if (id === 'spec') close('challenge', e, 'done', 'done');
          close(id, e, 'done', 'done');
        }
        if (stage !== null) moveTo(afterCompletion(stage, mode, changes));
        break;
      }
      case 'stage.failed':
        mark(
          specAt(stationOf(p['stage'])),
          e,
          'failed',
          `Failed: ${str(p['reason']) ?? 'no reason'}`,
        );
        status = 'failed';
        break;
      case 'job.blocked': {
        const id = specAt(stationOf(p['from']));
        mark(id, e, 'blocked', `Escalated: ${str(p['reason']) ?? 'no reason'}`);
        close(id, e, 'escalated', 'escalated');
        const choices = Array.isArray(p['choices']) ? (p['choices'] as unknown[]) : [];
        const back = choices.find(
          (c): c is { to: unknown } =>
            typeof c === 'object' && c !== null && (c as { kind?: unknown }).kind === 'resume',
        );
        resumeTo = stationOf(back?.to) ?? id;
        stage = 'needs-human';
        status = 'blocked';
        current = id;
        break;
      }
      case 'job.resumed': {
        const to = p['to'];
        if (to === 'completed') {
          open('merge', e);
          close('merge', e, 'merged', 'delivery accepted');
          status = 'completed';
          finished = true;
        } else if (typeof to === 'string') moveTo(to as Stage);
        else status = 'pending';
        break;
      }
      case 'job.reworked': {
        const id = stationOf(p['from']);
        const integration = p['integration'] === true;
        if (id === 'ci' && !integration) mark(id, e, 'ci-failure', 'CI failure');
        const label = integration
          ? 'base rework'
          : id === 'ci'
            ? 'CI failure'
            : id === 'approve'
              ? `REWORK-${p['scopeGap'] === 'spec' ? 'SPEC' : 'BUILD'}`
              : 'rework';
        close(id, e, 'rework', label);
        moveTo(p['scopeGap'] === 'spec' ? 'spec' : 'build');
        break;
      }
      case 'ci.observed':
        if (p['ciStatus'] === 'failing') mark('ci', e, 'ci-failure', 'CI failure');
        break;
      case 'runner.stopped':
        mark(specAt(entered), e, 'stopped', `Stopped: ${str(p['code']) ?? 'controller stopped'}`);
        break;
      case 'job.interrupted':
        mark(specAt(entered), e, 'interrupted', 'Interrupted');
        status = 'interrupted';
        break;
      case 'job.cancelled': {
        const id = specAt(stationOf(p['stage']) ?? entered);
        mark(id, e, 'cancelled', `Cancelled${str(p['reason']) ? `: ${String(p['reason'])}` : ''}`);
        for (const s of stations.values()) close(s.id, e, 'cancelled', 'cancelled');
        status = 'cancelled';
        finished = true;
        break;
      }
      case 'job.completed':
        open('merge', e);
        close('merge', e, 'merged', 'merged');
        status = 'completed';
        finished = true;
        break;
      case 'artifact.registered':
      case 'artifact.replaced': {
        const path = p['path'];
        if (typeof path !== 'string') break;
        registered.add(path);
        if (path === 'spec.md' && stage === 'spec') {
          // The spec goes to its challenger.
          close('spec', e, 'done', 'done');
          open('challenge', e);
          current = 'challenge';
        } else if (challengeSlot(path) > 0) {
          const verdict = artifacts.find((a) => a.path === path)?.marker === 'pass';
          open('challenge', e);
          if (!verdict) mark('challenge', e, 'changes', 'CHANGES');
          close('challenge', e, verdict ? 'pass' : 'changes', verdict ? 'PASS' : 'CHANGES');
          if (!verdict) {
            // The spec writer revises it.
            open('spec', e);
            current = 'spec';
          }
        }
        break;
      }
      default:
        break;
    }
  }

  if (finished) current = null;
  const hints =
    finished || stage === null || stage === 'completed'
      ? []
      : NEXT_STEPS[stage].filter((r) => r.mode === undefined || r.mode === mode);
  const next = hints.flatMap((r): FlowHint[] => {
    const to = r.to === 'return-stage' ? resumeTo : r.to;
    if (to === null) return [];
    if (STATIONS.includes(to as StationId) && !stations.has(to as StationId)) return [];
    return [{ action: r.action, to, label: r.label }];
  });
  const list = [...stations.values()].map((s): FlowStation => ({
    ...s,
    state: s.id === current ? 'current' : s.passes.length > 0 ? 'done' : 'not-reached',
  }));
  return { stations: list, loops, current, status, next };
}
