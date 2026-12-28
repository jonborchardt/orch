/**
 * Intervention attribution: the closed set of escalation causes, the class of each, the tables
 * that map what orch itself records (constant reasons, CI outcomes, stop codes, actions) to a
 * cause, and the pure function that turns a job's events into its interventions. Nothing is read
 * from free text; whatever the evidence does not name is `unknown` (decision
 * 2026-12-06-intervention-causes). The class of each code is a judgement kept in this one table.
 */
import { RECOVERY_EXHAUSTED_REASON } from './recovery.ts';
import { MAX_CI_REPAIRS_REASON, MAX_ROUNDS_REASON, SCOPE_GAP_REASON } from './workflow.ts';

export const INTERVENTION_CLASSES = [
  'inherently-human',
  'recoverable',
  'unnecessary',
  'system-defect',
  'external',
  'unknown',
] as const;
export type InterventionClass = (typeof INTERVENTION_CLASSES)[number];

/** Every cause code with its one class. `unnecessary` has no code yet: no rule identifies it. */
export const CAUSE_CLASSES = {
  'acceptance-item': 'inherently-human',
  'policy-authorization': 'inherently-human',
  'product-decision': 'inherently-human',
  'outward-action': 'inherently-human',
  'manual-exercise': 'inherently-human',
  'merge-authorization': 'inherently-human',
  'ticket-finish': 'inherently-human',
  'review-budget': 'recoverable',
  'ci-repair-budget': 'recoverable',
  'scope-gap': 'recoverable',
  'recovery-budget': 'recoverable',
  'spec-challenge-budget': 'recoverable',
  'ci-not-reported': 'recoverable',
  'merge-conflict': 'recoverable',
  'dependency-wait': 'recoverable',
  'orch-rebuilt': 'recoverable',
  'regression-not-deterministic': 'recoverable',
  'already-delivered': 'recoverable',
  'artifact-write-denied': 'recoverable',
  'orch-defect': 'system-defect',
  github: 'external',
  'ci-provider': 'external',
  'claude-service': 'external',
  'claude-login': 'external',
  environment: 'external',
  'outside-change': 'external',
  unknown: 'unknown',
} as const satisfies Record<string, InterventionClass>;
export type Cause = keyof typeof CAUSE_CLASSES;
export const CAUSES = Object.keys(CAUSE_CLASSES) as Cause[];

const look = (table: Record<string, Cause>, key: unknown): Cause =>
  (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined) ?? 'unknown';

export const isCause = (value: unknown): value is Cause =>
  typeof value === 'string' && Object.hasOwn(CAUSE_CLASSES, value);
export const classOf = (cause: Cause): InterventionClass => CAUSE_CLASSES[cause];

/** The reasons orch writes as constants, matched exactly. */
const REASON_CAUSES: Record<string, Cause> = {
  [MAX_ROUNDS_REASON]: 'review-budget',
  [MAX_CI_REPAIRS_REASON]: 'ci-repair-budget',
  [SCOPE_GAP_REASON]: 'scope-gap',
  [RECOVERY_EXHAUSTED_REASON]: 'recovery-budget',
};

/** A constant reason's cause; `RECOVERY_EXHAUSTED_REASON` also before `": "`. Else `unknown`. */
export function reasonCause(reason: unknown): Cause {
  if (typeof reason !== 'string') return 'unknown';
  if (reason.startsWith(`${RECOVERY_EXHAUSTED_REASON}: `)) return 'recovery-budget';
  return look(REASON_CAUSES, reason);
}

/** The `reconcileCi` outcomes that escalate; `merged` is a merge the delivery gate refused. */
const CI_OUTCOME_CAUSES: Record<string, Cause> = {
  dropped: 'ci-not-reported',
  infrastructure: 'ci-not-reported',
  none: 'ci-not-reported',
  unconfirmed: 'github',
  closed: 'outside-change',
  outdated: 'outside-change',
  merged: 'outside-change',
};
export const ciOutcomeCause = (outcome: string): Cause => look(CI_OUTCOME_CAUSES, outcome);

/** `runner.stopped` codes; `UNKNOWN_STOP_CODES` and any code not named here are `unknown`. */
const STOP_CAUSES: Record<string, Cause> = {
  'awaiting-acceptance': 'acceptance-item',
  'not-authorized': 'merge-authorization',
  'workflow-changed': 'merge-authorization',
  'human-review-required': 'merge-authorization',
  conflict: 'merge-conflict',
  'second-conflict': 'merge-conflict',
  'base-moving': 'merge-conflict',
  'reland-refused': 'merge-conflict',
  'reopen-refused': 'merge-conflict',
  'ticket-open': 'ticket-finish',
  'orch-rebuilt': 'orch-rebuilt',
  'no-pr': 'orch-defect',
  'not-completed': 'orch-defect',
  'wrong-completion': 'orch-defect',
  'no-ci-evidence': 'orch-defect',
  superseded: 'orch-defect',
  'wrong-repository': 'orch-defect',
  'wrong-base': 'orch-defect',
  'wrong-head-branch': 'orch-defect',
  error: 'orch-defect',
  'github-unreadable': 'github',
  'github-refused': 'github',
  'merge-no-answer': 'github',
  'ci-pending': 'ci-provider',
  'claude-failed': 'claude-service',
  'usage-limit': 'claude-service',
  'api-unreachable': 'claude-service',
  'claude-signed-out': 'claude-login',
  'checkout-timeout': 'environment',
  'database-newer': 'environment',
  'bad-config': 'environment',
  'head-changed': 'outside-change',
  'pr-closed': 'outside-change',
  'pr-draft': 'outside-change',
  'unverified-merge': 'outside-change',
};
export const stopCause = (code: unknown): Cause => look(STOP_CAUSES, code);

/**
 * Stop codes deliberately left `unknown`: the evidence names no cause (`needs-human` is an
 * escalation, attributed from its `job.blocked`), or the code is a bare ticket outcome.
 */
export const UNKNOWN_STOP_CODES: readonly string[] = [
  'needs-human',
  'no-progress',
  'ownership',
  'merge-blocked',
  'done',
  'blocked',
  'refused',
  'claimed',
  'stopped',
];

/**
 * Stop codes that hand nothing to a person: `attributeInterventions` reads a `runner.stopped`
 * with one as if it were absent (decisions 2026-12-08-ticket-open-and-base-failing-causes and
 * 2026-12-27-parked-jobs-need-no-person: a job parked on another ticket continues by itself).
 */
export const NOT_COUNTED_STOP_CODES: readonly string[] = ['base-failing', 'waiting-on-ticket'];
const notCounted = (code: unknown): boolean =>
  typeof code === 'string' && NOT_COUNTED_STOP_CODES.includes(code);

/** Non-controller actions that count as an intervention, by event type, with their labels. */
export const ACTIONS: Record<string, string> = {
  'job.resumed': 'resume',
  'job.cancelled': 'cancel',
  'pr.merged': 'merge',
  'policy.authorized': 'policy-acceptance',
  'job.reopened': 'reopen',
};
/** The cause of an action that is an intervention on its own, for actions whose cause is known. */
export const ACTION_CAUSES: Record<string, Cause> = {
  'pr.merged': 'merge-authorization',
  'policy.authorized': 'policy-authorization',
};

/** A `job.blocked` payload's cause: its `cause` when one of the set, else its constant reason. */
export function blockedCause(payload: Record<string, unknown>): Cause {
  return isCause(payload['cause']) ? payload['cause'] : reasonCause(payload['reason']);
}

export interface InterventionEvent {
  id: number;
  type: string;
  actor: string | null;
  payload: Record<string, unknown>;
}

export interface Resolution {
  /** The event that resolved the intervention. */
  id: number;
  choice: { kind: string; label: string } | null;
  actor: string | null;
  source: string | null;
  /** The stage the job resumed to; null for a cancel or an action that names none. */
  resumedTo: string | null;
  /** Whether the head moved between the root and the first stage completed after the resolution. */
  headChanged: boolean | null;
}

export interface Intervention {
  jobId: string;
  ticketId: number | null;
  repo: string;
  cause: Cause;
  class: InterventionClass;
  stage: string | null;
  /** The root event first, then every event linked to it, in order. */
  evidence: number[];
  resolution: Resolution | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function lastHead(events: readonly InterventionEvent[], upTo: number): string | null {
  for (let i = upTo; i >= 0; i--) {
    const head = str(events[i]?.payload['head']);
    if (head !== null) return head;
  }
  return null;
}

function resolve(
  events: readonly InterventionEvent[],
  root: number,
  at: number,
  e: InterventionEvent,
): Resolution {
  const p = e.payload;
  const c = p['choice'] as Record<string, unknown> | undefined;
  const kind = str(c?.['kind']);
  const label = str(c?.['label']);
  const done = events.findIndex((x, i) => i > at && x.type === 'stage.completed');
  const before = lastHead(events, root);
  const after = done === -1 ? null : lastHead(events, done);
  return {
    id: e.id,
    choice: kind !== null && label !== null ? { kind, label } : null,
    actor: e.actor,
    source: str(p['source']),
    resumedTo: e.type === 'job.cancelled' ? null : (str(p['to']) ?? str(p['stage'])),
    headChanged: before === null || after === null ? null : before !== after,
  };
}

/**
 * Recorded by the new build's `orch resume` when a rebuilt controller's hand-off reached it and it
 * went on to drive; `stopped` in its payload is the id of the `orch-rebuilt` `runner.stopped` it
 * continues (decision 2026-12-08-handed-off-rebuild-stops-are-not-interventions).
 */
export const HANDOFF_EVENT = 'runner.handoff';
const REBUILT_CODE = 'orch-rebuilt';

/**
 * The ids of the job's handed-off stops: each `runner.stopped` with code `orch-rebuilt` that a
 * later `runner.handoff` by the controller names in `stopped`. No person was handed these.
 */
export function handedOffStops(
  events: readonly InterventionEvent[],
  controller: string,
): Set<number> {
  const rebuilt = new Set<number>();
  const handed = new Set<number>();
  for (const e of events) {
    if (e.type === 'runner.stopped' && e.payload['code'] === REBUILT_CODE) rebuilt.add(e.id);
    else if (e.type === HANDOFF_EVENT && e.actor === controller) {
      const stopped = e.payload['stopped'];
      if (typeof stopped === 'number' && rebuilt.has(stopped)) handed.add(stopped);
    }
  }
  return handed;
}

/**
 * Whether `iv` is the stop whose hand-off is not decided yet: rooted at the job's newest
 * `runner.stopped`, with cause `orch-rebuilt`. Asked at the stop itself, before any hand-off ran.
 */
export function pendingHandoff(events: readonly InterventionEvent[], iv: Intervention): boolean {
  const newest = events.findLast((e) => e.type === 'runner.stopped');
  return iv.cause === REBUILT_CODE && newest !== undefined && iv.evidence[0] === newest.id;
}

/**
 * A job's interventions from its events in order. A `job.blocked` opens one, and links every
 * `runner.stopped` and `ACTIONS` event until the `job.resumed` or `job.cancelled` that resolves
 * it. A `runner.stopped` outside an escalation is one of its own, linking the non-controller
 * actions up to the next block or stop, the first as its resolution. A non-controller action
 * linked to nothing is one of its own. A handed-off stop (`handedOffStops`) outside an escalation
 * opens none and ends the current link at its place; inside one it is evidence like any stop.
 * A `runner.stopped` with a `NOT_COUNTED_STOP_CODES` code is skipped wherever it is.
 * `controller` is the factory controller's actor name.
 */
export function attributeInterventions(
  job: { id: string; ticketId: number | null; repo: string },
  events: readonly InterventionEvent[],
  controller: string,
): Intervention[] {
  const out: Intervention[] = [];
  const handed = handedOffStops(events, controller);
  const open = (e: InterventionEvent, cause: Cause, stage: unknown): Intervention => {
    const iv: Intervention = {
      jobId: job.id,
      ticketId: job.ticketId,
      repo: job.repo,
      cause,
      class: classOf(cause),
      stage: str(stage),
      evidence: [e.id],
      resolution: null,
    };
    out.push(iv);
    return iv;
  };
  // The intervention later events link to, its root's index, and whether a job.blocked opened it.
  let cur: { iv: Intervention; root: number; blocked: boolean } | null = null;
  for (const [i, e] of events.entries()) {
    if (e.type === 'runner.stopped' && notCounted(e.payload['code'])) continue;
    const action = Object.hasOwn(ACTIONS, e.type);
    if (e.type === 'job.blocked') {
      cur = { iv: open(e, blockedCause(e.payload), e.payload['from']), root: i, blocked: true };
    } else if (cur?.blocked) {
      if (!action && e.type !== 'runner.stopped') continue;
      cur.iv.evidence.push(e.id);
      if (e.type === 'job.resumed' || e.type === 'job.cancelled') {
        cur.iv.resolution = resolve(events, cur.root, i, e);
        cur = null;
      }
    } else if (e.type === 'runner.stopped') {
      cur = handed.has(e.id)
        ? null
        : {
            iv: open(e, stopCause(e.payload['code']), e.payload['stage']),
            root: i,
            blocked: false,
          };
    } else if (action && e.actor !== controller) {
      if (cur === null) {
        open(e, look(ACTION_CAUSES, e.type), e.payload['stage'] ?? e.payload['from']);
        continue;
      }
      cur.iv.evidence.push(e.id);
      cur.iv.resolution ??= resolve(events, cur.root, i, e);
    }
  }
  return out;
}

/** How a cause's incidents ended, as `orch metrics` and a corrective ticket's body both read it. */
export interface ResolutionTally {
  /** Resolutions per choice label. */
  choices: Record<string, number>;
  /** Resolved by a `job.resumed` whose head did not change. */
  unchanged: number;
  unresolved: number;
}

/** Count `iv` into `tally`; `events` are its job's, to read the type of the resolving event. */
export function tallyResolution(
  tally: ResolutionTally,
  iv: Intervention,
  events: readonly { id: number; type: string }[],
): void {
  const r = iv.resolution;
  if (r === null) {
    tally.unresolved += 1;
    return;
  }
  if (r.choice !== null) tally.choices[r.choice.label] = (tally.choices[r.choice.label] ?? 0) + 1;
  const type = events.find((e) => e.id === r.id)?.type;
  if (type === 'job.resumed' && r.headChanged === false) tally.unchanged += 1;
}
