/**
 * Ticket 0382: intervention attribution. The closed cause set and its classes, the tables that map
 * what orch records to a cause, and the pure linking of a job's events into interventions.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ACTION_CAUSES,
  ACTIONS,
  attributeInterventions,
  blockedCause,
  CAUSE_CLASSES,
  CAUSES,
  ciOutcomeCause,
  INTERVENTION_CLASSES,
  type InterventionEvent,
  NOT_COUNTED_STOP_CODES,
  reasonCause,
  stopCause,
  UNKNOWN_STOP_CODES,
} from '../src/core/intervention.ts';
import { installRoot } from '../src/core/paths.ts';
import { RECOVERY_EXHAUSTED_REASON } from '../src/core/recovery.ts';
import { WAITING_ON_TICKET } from '../src/core/tickets.ts';
import {
  MAX_CI_REPAIRS_REASON,
  MAX_ROUNDS_REASON,
  MERGE_BLOCKS,
  REPO_ENDING_CODES,
  RUN_ENDING_CODES,
  SCOPE_GAP_REASON,
  TICKET_ENDING_CODES,
} from '../src/core/workflow.ts';
import { STOP_CODES, type StopCode } from '../src/ops/run.ts';
import { TICKET_OUTCOMES } from '../src/ops/runner-state.ts';

const RUNNER = 'orch-runner';
const JOB = { id: 'job-1', ticketId: 7, repo: 'github.com/acme/alpha' };

/** The spec's stop-code table, restated so a drift in the module fails here. */
const STOPS: Record<string, string> = {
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
  'no-progress': 'unknown',
  ownership: 'unknown',
  'merge-blocked': 'unknown',
  'needs-human': 'unknown',
  done: 'unknown',
  blocked: 'unknown',
  refused: 'unknown',
  claimed: 'unknown',
  stopped: 'unknown',
};
/** `npm run typecheck` fails here if `StopCode` ever widens to `string` (a `string[]` spread). */
const STOP_CODE_IS_LITERAL: string extends StopCode ? never : true = true;

let nextId = 1;
const ev = (
  type: string,
  payload: Record<string, unknown> = {},
  actor: string | null = 'claude-x',
): InterventionEvent => ({ id: nextId++, type, actor, payload });
const attribute = (events: InterventionEvent[]) => attributeInterventions(JOB, events, RUNNER);

describe('cause codes and classes (AC1)', () => {
  it('six classes; every code has exactly one of them, unnecessary has none yet', () => {
    expect(INTERVENTION_CLASSES).toEqual([
      'inherently-human',
      'recoverable',
      'unnecessary',
      'system-defect',
      'external',
      'unknown',
    ]);
    expect(CAUSES).toHaveLength(27);
    expect(CAUSE_CLASSES['regression-not-deterministic']).toBe('recoverable');
    expect(CAUSE_CLASSES['already-delivered']).toBe('recoverable');
    expect(CAUSE_CLASSES['artifact-write-denied']).toBe('recoverable');
    for (const c of CAUSES) expect(INTERVENTION_CLASSES).toContain(CAUSE_CLASSES[c]);
    expect(Object.values(CAUSE_CLASSES)).not.toContain('unnecessary');
    expect(CAUSE_CLASSES['product-decision']).toBe('inherently-human');
    expect(CAUSE_CLASSES['ticket-finish']).toBe('inherently-human');
    expect(CAUSE_CLASSES['review-budget']).toBe('recoverable');
    expect(CAUSE_CLASSES['orch-defect']).toBe('system-defect');
    expect(CAUSE_CLASSES.github).toBe('external');
  });

  it('imports nothing from ops, storage, git, or server', () => {
    const src = readFileSync(join(installRoot(), 'src', 'core', 'intervention.ts'), 'utf8');
    expect(src).not.toMatch(/from '\.\.\/(ops|storage|git|server)\//);
  });
});

describe('reasons (AC2)', () => {
  it('maps each constant reason exactly, and nothing else', () => {
    expect(reasonCause(MAX_ROUNDS_REASON)).toBe('review-budget');
    expect(reasonCause(MAX_CI_REPAIRS_REASON)).toBe('ci-repair-budget');
    expect(reasonCause(SCOPE_GAP_REASON)).toBe('scope-gap');
    expect(reasonCause(RECOVERY_EXHAUSTED_REASON)).toBe('recovery-budget');
    expect(reasonCause(`${RECOVERY_EXHAUSTED_REASON}: pr view failed`)).toBe('recovery-budget');
    for (const other of [
      'x',
      `we hit the ${MAX_ROUNDS_REASON} limit, please look`,
      `${MAX_ROUNDS_REASON}.`,
      'constructor',
      '',
      null,
      undefined,
    ]) {
      expect(reasonCause(other)).toBe('unknown');
    }
  });

  it('a payload cause of the set wins; a cause outside it falls back to the reason', () => {
    expect(blockedCause({ reason: 'x', cause: 'product-decision' })).toBe('product-decision');
    expect(blockedCause({ reason: MAX_ROUNDS_REASON, cause: 'nonsense' })).toBe('review-budget');
    expect(blockedCause({ reason: 'x' })).toBe('unknown');
    expect(blockedCause({ cause: 'regression-not-deterministic', reason: 'x' })).toBe(
      'regression-not-deterministic',
    );
    expect(blockedCause({ cause: 'already-delivered', reason: 'x' })).toBe('already-delivered');
    expect(blockedCause({ cause: 'artifact-write-denied', reason: 'x' })).toBe(
      'artifact-write-denied',
    );
  });

  it('CI escalation outcomes', () => {
    for (const o of ['dropped', 'infrastructure', 'none'])
      expect(ciOutcomeCause(o)).toBe('ci-not-reported');
    expect(ciOutcomeCause('unconfirmed')).toBe('github');
    for (const o of ['closed', 'outdated', 'merged'])
      expect(ciOutcomeCause(o)).toBe('outside-change');
    expect(ciOutcomeCause('failing')).toBe('unknown');
  });
});

describe('stop codes and actions (AC3, AC4)', () => {
  it('every stop code the controller can record is mapped, left unknown, or not counted', () => {
    expect(STOP_CODE_IS_LITERAL).toBe(true);
    expect(new Set(STOP_CODES).size).toBe(STOP_CODES.length);
    for (const code of STOP_CODES) {
      const places = [
        stopCause(code) !== 'unknown',
        UNKNOWN_STOP_CODES.includes(code),
        NOT_COUNTED_STOP_CODES.includes(code),
      ];
      expect(places.filter(Boolean), code).toHaveLength(1);
      if (!NOT_COUNTED_STOP_CODES.includes(code)) expect(stopCause(code), code).toBe(STOPS[code]);
    }
    for (const code of [
      ...MERGE_BLOCKS,
      ...TICKET_OUTCOMES,
      ...RUN_ENDING_CODES,
      ...REPO_ENDING_CODES,
      ...TICKET_ENDING_CODES,
      WAITING_ON_TICKET,
    ]) {
      expect(STOP_CODES, code).toContain(code);
    }
    // No list names a code the controller cannot record.
    for (const code of [...UNKNOWN_STOP_CODES, ...NOT_COUNTED_STOP_CODES, ...Object.keys(STOPS)])
      expect(STOP_CODES, code).toContain(code);
    for (const [code, cause] of Object.entries(STOPS)) expect(stopCause(code), code).toBe(cause);
    expect(stopCause('ticket-open')).toBe('ticket-finish');
    expect(stopCause('some-new-code')).toBe('unknown');
    expect(stopCause(undefined)).toBe('unknown');
  });

  it('every action has a label and a cause', () => {
    expect(Object.keys(ACTION_CAUSES).sort()).toEqual(['policy.authorized', 'pr.merged']);
    expect(ACTION_CAUSES['policy.authorized']).toBe('policy-authorization');
    expect(ACTION_CAUSES['pr.merged']).toBe('merge-authorization');
    for (const t of ['job.resumed', 'job.cancelled', 'job.reopened'])
      expect(ACTION_CAUSES[t]).toBeUndefined();
    expect(ACTIONS).toEqual({
      'job.resumed': 'resume',
      'job.cancelled': 'cancel',
      'pr.merged': 'merge',
      'policy.authorized': 'policy-acceptance',
      'job.reopened': 'reopen',
    });
  });
});

describe('linking (AC7)', () => {
  it('job.blocked -> runner.stopped needs-human -> job.resumed is one intervention', () => {
    const events = [
      ev('stage.started', { stage: 'build' }),
      ev('job.blocked', { from: 'build', reason: 'x', cause: 'product-decision' }),
      ev('runner.stopped', { code: 'needs-human', stage: 'needs-human' }, RUNNER),
      ev('job.resumed', { to: 'build' }, 'dashboard'),
    ];
    const out = attribute(events);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      jobId: 'job-1',
      ticketId: 7,
      repo: 'github.com/acme/alpha',
      cause: 'product-decision',
      class: 'inherently-human',
      stage: 'build',
      evidence: [events[1]?.id, events[2]?.id, events[3]?.id],
    });
    expect(out[0]?.resolution?.id).toBe(events[3]?.id);
  });

  it('a no-progress stop with no escalation is one unknown intervention', () => {
    const out = attribute([ev('runner.stopped', { code: 'no-progress', stage: 'build' }, RUNNER)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      cause: 'unknown',
      class: 'unknown',
      stage: 'build',
      resolution: null,
    });
  });

  it("a person's merge after a not-authorized stop resolves it", () => {
    const events = [
      ev('runner.stopped', { code: 'not-authorized', stage: 'completed' }, RUNNER),
      ev('pr.merged', { head: 'abc' }, 'dashboard'),
    ];
    const out = attribute(events);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      cause: 'merge-authorization',
      class: 'inherently-human',
      evidence: [events[0]?.id, events[1]?.id],
    });
    expect(out[0]?.resolution).toMatchObject({ id: events[1]?.id, actor: 'dashboard' });
  });

  it('a controller resume alone is none; a person action alone is one', () => {
    expect(attribute([ev('job.resumed', { stage: 'ci' }, RUNNER)])).toEqual([]);
    const out = attribute([ev('policy.authorized', {}, 'jon')]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ cause: 'policy-authorization', resolution: null });
  });

  it('without a cause the attribution is unknown, whatever the free text', () => {
    const out = attribute([ev('job.blocked', { from: 'spec', reason: 'needs a product call' })]);
    expect(out[0]).toMatchObject({ cause: 'unknown', class: 'unknown' });
  });

  it.each(['regression-not-deterministic', 'already-delivered', 'artifact-write-denied'] as const)(
    'a stop recorded with --cause %s is attributed to it, not unknown',
    (cause) => {
      const out = attribute([
        ev('job.blocked', { from: 'build', reason: 'x', cause }),
        ev('job.resumed', { to: 'build' }, 'jon'),
      ]);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ cause, class: 'recoverable' });
    },
  );
});

describe('resolution (AC8, AC9)', () => {
  const blocked = (head?: string) => [
    ev('artifact.registered', head === undefined ? {} : { head }),
    ev('job.blocked', { from: 'approve', reason: MAX_ROUNDS_REASON }),
  ];
  const same = (a: ReturnType<typeof attribute>, b: ReturnType<typeof attribute>) => {
    expect(a[0]?.cause).toBe(b[0]?.cause);
    expect(a[0]?.class).toBe(b[0]?.class);
  };

  it('a dashboard answer returns its choice, actor, source and target', () => {
    const root = blocked('aaa');
    const resumed = ev(
      'job.resumed',
      { to: 'build', source: 'dashboard', choice: { kind: 'resume', label: 'Rebuild' } },
      'dashboard-jon',
    );
    const out = attribute([...root, resumed]);
    expect(out[0]?.resolution).toEqual({
      id: resumed.id,
      choice: { kind: 'resume', label: 'Rebuild' },
      actor: 'dashboard-jon',
      source: 'dashboard',
      resumedTo: 'build',
      headChanged: null,
    });
    same(out, attribute(root));
    expect(out[0]).toMatchObject({ cause: 'review-budget', class: 'recoverable' });
  });

  it('a disposition cancel returns its choice kind and no target', () => {
    const root = blocked();
    const out = attribute([
      ...root,
      ev(
        'job.cancelled',
        { stage: 'needs-human', choice: { kind: 'close', label: 'Close' }, source: 'dashboard' },
        'p',
      ),
    ]);
    expect(out[0]?.resolution).toMatchObject({
      choice: { kind: 'close', label: 'Close' },
      resumedTo: null,
    });
    same(out, attribute(root));
  });

  it('headChanged compares the heads at the root and at the next completed stage', () => {
    const run = (root: string | undefined, after: string | undefined) => {
      const events = [
        ...blocked(root),
        ev('job.resumed', { to: 'build' }, 'p'),
        ev(
          'stage.completed',
          after === undefined ? { stage: 'build' } : { stage: 'ci', head: after },
        ),
      ];
      const out = attribute(events);
      same(out, attribute(events.slice(0, 2)));
      return out[0]?.resolution?.headChanged;
    };
    expect(run('aaa', 'aaa')).toBe(false);
    expect(run('aaa', 'bbb')).toBe(true);
    expect(run(undefined, undefined)).toBeNull();
    // No stage completed after the resume.
    expect(
      attribute([...blocked('aaa'), ev('job.resumed', { to: 'build' }, 'p')])[0]?.resolution
        ?.headChanged,
    ).toBeNull();
  });

  it('an unanswered escalation has no resolution; same input, same output', () => {
    const events = blocked('aaa');
    expect(attribute(events)[0]?.resolution).toBeNull();
    expect(attribute(events)).toEqual(attribute(events));
  });
});

describe('a rebuild stop handed to the new build (ticket 0415)', () => {
  const rebuilt = () => ev('runner.stopped', { code: 'orch-rebuilt', stage: 'build' }, RUNNER);
  const handoff = (stopped: number, actor = RUNNER) => ev('runner.handoff', { stopped }, actor);
  const resumed = () => ev('job.resumed', { to: 'build' }, 'dashboard');

  it('is no intervention once the controller recorded the hand-off (AC1)', () => {
    const stop = rebuilt();
    expect(attribute([stop, handoff(stop.id)])).toEqual([]);
  });

  it('counts with no hand-off, one naming another id, or one by another actor (AC2)', () => {
    const stop = rebuilt();
    const one = [{ cause: 'orch-rebuilt', evidence: [stop.id], resolution: null }];
    expect(attribute([stop])).toMatchObject(one);
    expect(attribute([stop, handoff(stop.id + 1000)])).toMatchObject(one);
    expect(attribute([stop, handoff(stop.id, 'claude-x')])).toMatchObject(one);
    // Recorded before the stop it names: not a later event.
    expect(attribute([handoff(stop.id), stop])).toMatchObject(one);
    expect(attribute([stop, handoff(stop.id)])).toHaveLength(0);

    const other = ev('runner.stopped', { code: 'bad-config', stage: 'build' }, RUNNER);
    const out = attribute([other, handoff(other.id)]);
    expect(out).toMatchObject([{ cause: 'environment', evidence: [other.id] }]);
  });

  it('ends the link of an earlier stop; a later action is its own intervention (AC3)', () => {
    const conflict = ev('runner.stopped', { code: 'conflict', stage: 'ci' }, RUNNER);
    const stop = rebuilt();
    const tail = [stop, handoff(stop.id), resumed()];
    const r = tail[2]?.id;
    const out = attribute([conflict, ...tail]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      cause: 'merge-conflict',
      evidence: [conflict.id],
      resolution: null,
    });
    expect(out[1]).toMatchObject({ cause: 'unknown', evidence: [r] });
    expect(out.map((iv) => iv.cause)).not.toContain('orch-rebuilt');

    const alone = attribute(tail);
    expect(alone).toHaveLength(1);
    expect(alone[0]).toMatchObject({ cause: 'unknown', evidence: [r] });
  });

  it('inside an escalation is evidence like any stop (AC4)', () => {
    const block = ev('job.blocked', { from: 'build', reason: 'x', cause: 'product-decision' });
    const stop = rebuilt();
    const mark = handoff(stop.id);
    const r = resumed();
    const out = attribute([block, stop, mark, r]);
    expect(out).toHaveLength(1);
    expect(out[0]?.evidence).toEqual([block.id, stop.id, r.id]);
    expect(out[0]?.resolution?.id).toBe(r.id);
    expect(out).toEqual(attribute([block, stop, r]));
  });
});

describe('ticket-open, base-failing, and waiting-on-ticket stops (tickets 0417, 0754)', () => {
  const stop = (code: string, stage = 'ci') => ev('runner.stopped', { code, stage }, RUNNER);
  const resumed = () => ev('job.resumed', { to: 'build' }, 'dashboard');

  it('a lone ticket-open stop is one ticket-finish intervention', () => {
    const s = stop('ticket-open', 'completed');
    expect(attribute([s])).toMatchObject([
      { cause: 'ticket-finish', class: 'inherently-human', evidence: [s.id], resolution: null },
    ]);
  });

  // A job parked on another ticket continues by itself, like a red base (ticket 0754).
  for (const code of ['base-failing', WAITING_ON_TICKET]) {
    it(`a lone ${code} stop is no intervention`, () => {
      expect(attribute([stop(code)])).toEqual([]);
    });

    it(`outside an escalation a ${code} stop changes nothing`, () => {
      const conflict = stop('conflict');
      const base = stop(code);
      const r = resumed();
      const out = attribute([conflict, base, r]);
      expect(out).toEqual(attribute([conflict, r]));
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ cause: 'merge-conflict', evidence: [conflict.id, r.id] });
      expect(out[0]?.resolution?.id).toBe(r.id);
      // With no earlier stop, the person's action is its own intervention, as without it.
      expect(attribute([base, r])).toEqual(attribute([r]));
    });

    it(`inside an escalation a ${code} stop is not linked as evidence`, () => {
      const block = ev('job.blocked', { from: 'ci', reason: 'x', cause: 'product-decision' });
      const base = stop(code);
      const r = resumed();
      const out = attribute([block, base, r]);
      expect(out).toEqual(attribute([block, r]));
      expect(out[0]?.evidence).toEqual([block.id, r.id]);
    });
  }

  it('a parked job is not counted, a dependency-wait escalation still is', () => {
    expect(NOT_COUNTED_STOP_CODES).toContain(WAITING_ON_TICKET);
    expect(stopCause(WAITING_ON_TICKET)).not.toBe('dependency-wait');
    expect(blockedCause({ reason: 'x', cause: 'dependency-wait' })).toBe('dependency-wait');
  });
});
