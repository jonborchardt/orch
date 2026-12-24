import { describe, expect, it } from 'vitest';

import {
  EDGES,
  type FlowEvent,
  flowGraph,
  flowShape,
  NEXT_STEPS,
  type NextStep,
  readsEvent,
  recordedAuthority,
  reviewerIds,
  stepLabel,
} from '../src/core/flow.ts';
import type { Authority } from '../src/core/verification.ts';
import {
  type JobMode,
  REQUIRED_REVIEWERS,
  type Stage,
  type Status,
  transition,
  type TransitionContext,
} from '../src/core/workflow.ts';
import type { Artifact, Review } from '../src/storage/schema.ts';

let id = 0;
const ev = (type: string, payload: Record<string, unknown> = {}): FlowEvent => {
  id += 1;
  return { id, type, payload, createdAt: new Date(Date.UTC(2026, 0, 1, 0, id)).toISOString() };
};
const started = (stage: string) => ev('stage.started', { stage });
const completed = (stage: string, extra: Record<string, unknown> = {}) =>
  ev('stage.completed', { stage, round: 1, ...extra });

function art(path: string, marker: string | null = null, extra: Partial<Artifact> = {}): Artifact {
  return {
    id: 1,
    jobId: 'j',
    stage: 'spec',
    round: null,
    path,
    bytes: 1,
    sha256: null,
    marker,
    head: null,
    specSha256: null,
    createdAt: '',
    ...extra,
  };
}
const specPassed = [art('spec-review-1.md', 'pass')];

const spec = (): FlowEvent[] => [
  ev('job.created'),
  started('spec'),
  ev('artifact.registered', { path: 'spec.md' }),
  ev('artifact.registered', { path: 'spec-review-1.md' }),
  completed('spec'),
];
const build = (): FlowEvent[] => [
  started('build'),
  ev('verification.started', { runId: 1 }),
  ev('verification.completed', { runId: 1, status: 'passed' }),
  completed('build'),
];
const simplify = (): FlowEvent[] => [
  started('simplify'),
  ev('artifact.registered', { path: 'round-1/simplify-review.md' }),
  completed('simplify'),
];
const REVIEWERS3 = ['security', 'correctness', 'code-quality'];
const review = (result: Record<string, unknown>, who = REVIEWERS3): FlowEvent[] => [
  started('review'),
  ...who.flatMap((r) => [
    ev('review.recorded', { reviewer: r, verdict: null }),
    ev('review.recorded', { reviewer: r, verdict: 'pass' }),
  ]),
  ev('artifact.registered', { path: 'round-1/consolidated.md' }),
  completed('review', result),
];
const clean = { changesRequestedBy: [], blocking: 0 };
const deliver = (head: boolean): FlowEvent[] => [
  started('pr'),
  completed('pr'),
  started('ci'),
  completed('ci', head ? { head: 'abc' } : {}),
];
const approve = (): FlowEvent[] => [started('approve'), completed('approve')];

type Graph = ReturnType<typeof flowGraph>;
const node = (g: Graph, n: string) => {
  const found = g.nodes.find((x) => x.id === n);
  if (!found) throw new Error(`no node ${n}`);
  return found;
};
const count = (g: Graph, e: string) => {
  const found = g.edges.find((x) => x.id === e);
  if (!found) throw new Error(`no edge ${e}`);
  return found.count;
};
/** Every edge taken at least once, with its count. */
const taken = (g: Graph) =>
  Object.fromEntries(g.edges.filter((e) => e.count > 0).map((e) => [e.id, e.count]));
const results = (g: Graph, n: string) => node(g, n).passes.map((p) => p.result);

describe('flowShape', () => {
  const fans = (f: (r: string) => string) => reviewerIds.map(f);
  const CI_FULL = [
    'spec>challenge',
    'challenge>spec',
    'challenge>build',
    'build>verify',
    'verify>build',
    'verify>simplify',
    'simplify>apply',
    'apply>pr',
    'pr>ci',
    'ci>build',
    'ci>select',
    'ci>merge',
    ...fans((r) => `select>${r}`),
    ...fans((r) => `${r}>gate`),
    'gate>approve',
    'gate>build',
    'gate>human',
    'approve>pr',
  ];
  const LOCAL_FULL = CI_FULL.filter((e) => e !== 'apply>pr' && e !== 'ci>select').concat(
    'apply>select',
  );
  const FAST = ['build>verify', 'verify>build', 'verify>pr', 'pr>ci', 'ci>build', 'ci>merge'];
  const shapes: [Authority, JobMode, string[]][] = [
    ['ci', 'full', CI_FULL],
    ['local', 'full', LOCAL_FULL],
    ['ci', 'fast', FAST],
    ['local', 'fast', FAST],
  ];

  it.each(shapes)(
    '%s %s draws exactly the edges its provenance allows',
    (authority, mode, want) => {
      const { nodes, edges } = flowShape(authority, mode);
      // Both directions: every drawn edge is listed, and every listed edge is drawn.
      expect(edges.map((e) => e.id).sort()).toEqual([...want].sort());
      for (const e of edges) {
        expect(EDGES).toContain(e);
        expect(nodes).toContain(e.from);
        expect(nodes).toContain(e.to);
      }
    },
  );

  it('draws a fast job as a subset: build, verify, PR, CI, merge, and you', () => {
    expect(flowShape('ci', 'fast').nodes).toEqual([
      'build',
      'verify',
      'pr',
      'ci',
      'merge',
      'human',
    ]);
    expect(flowShape('local', 'full').nodes).toEqual(flowShape('ci', 'full').nodes);
    expect(reviewerIds).toEqual(
      REQUIRED_REVIEWERS.map((r) => `review-${r}`).concat(
        'review-ui-design',
        'review-ux',
        'review-accessibility',
      ),
    );
  });

  it('never draws the approver back to spec or build, nor any edge outside EDGES', () => {
    const ids = EDGES.map((e) => e.id);
    expect(ids).not.toContain('approve>spec');
    expect(ids).not.toContain('approve>build');
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/** The job and context under which `transition` runs a NEXT_STEPS row. */
function runRow(
  stage: Stage,
  row: Pick<NextStep, 'action' | 'to'>,
  mode: JobMode,
  extra: Partial<TransitionContext> = {},
) {
  const reviewOf = (reviewer: string, verdict: Review['verdict']): Review => ({
    id: 1,
    jobId: 'j',
    round: 1,
    reviewer,
    verdict,
    artifactId: null,
    head: null,
    summary: null,
    model: null,
    sameAsAuthor: null,
    carriedFromRound: null,
    createdAt: '',
    completedAt: null,
  });
  const blocked = stage === 'needs-human';
  const status: Status = blocked ? 'blocked' : 'running';
  const job = {
    stage,
    status,
    round: 1,
    maxRounds: 3,
    returnStage: blocked ? ('build' as Stage) : null,
    prUrl: 'https://example.test/pr/1',
    prState: 'ready' as const,
    ciStatus: 'passing' as const,
    ciHead: 'abc',
    ciRepairs: 0,
    maxCiRepairs: 2,
    scopeReworks: 0,
    startedAt: null,
    mode,
  };
  const changes = stage === 'review' && row.to === 'build';
  const ctx: TransitionContext = {
    artifacts: [
      art('spec.md', null, { sha256: 's1' }),
      art('spec-review-1.md', 'pass', { specSha256: 's1' }),
      art('build.md'),
      art('round-1/simplify-review.md'),
      art('round-1/simplify.md'),
      art('round-1/consolidated.md', '0'),
      art('pr.md'),
      art(
        'decision.md',
        row.to === 'build' ? 'rework-build' : row.to === 'spec' ? 'rework-spec' : 'approve',
      ),
    ],
    reviews: REQUIRED_REVIEWERS.map((r, i) => reviewOf(r, changes && i === 0 ? 'changes' : 'pass')),
    ...(row.to === 'return-stage' ? { to: 'build' } : {}),
    ...extra,
  };
  const result = transition(job, row.action, ctx);
  if (result.patch.status === 'failed' || result.patch.status === 'cancelled') {
    return result.patch.status;
  }
  const reached = result.patch.stage ?? stage;
  return reached === 'completed' ? 'merge' : reached;
}

describe('edges from transitions', () => {
  const cases = (['ci', 'local'] as const).flatMap((authority) =>
    (['full', 'fast'] as const).flatMap((mode) =>
      flowShape(authority, mode).edges.flatMap((e) =>
        e.source.kind === 'transition' ? [[authority, mode, e.id, e.source] as const] : [],
      ),
    ),
  );
  it.each(cases)('%s %s %s is a NEXT_STEPS row transition takes', (authority, mode, _, source) => {
    const rows = NEXT_STEPS[source.stage].filter(
      (r) =>
        r.action === source.action &&
        r.to === source.to &&
        (r.mode === undefined || r.mode === mode),
    );
    expect(rows.length).toBeGreaterThan(0);
    // The ci pass before review is the one no approval holds for yet.
    const approved = !(source.stage === 'ci' && source.to === 'review');
    expect(runRow(source.stage, source, mode, { authority, approved })).toBe(source.to);
  });
});

describe('flowGraph', () => {
  it('draws the empty map with no events', () => {
    const g = flowGraph('full', 'ci', [], []);
    expect(g.nodes.every((n) => n.state === 'not-reached')).toBe(true);
    expect(g.edges.every((e) => e.count === 0 && !e.last)).toBe(true);
    expect(g.current).toBeNull();
  });

  it('follows one straight ci pass to merge, CI before and after review', () => {
    const events = [
      ...spec(),
      ...build(),
      ...simplify(),
      ...deliver(true),
      ...review(clean),
      ...approve(),
      ...deliver(false),
      ev('job.completed'),
    ];
    const g = flowGraph('full', 'ci', events, specPassed);
    expect(taken(g)).toEqual({
      'spec>challenge': 1,
      'challenge>build': 1,
      'build>verify': 1,
      'verify>simplify': 1,
      'simplify>apply': 1,
      'apply>pr': 1,
      'pr>ci': 2,
      'ci>select': 1,
      'ci>merge': 1,
      ...Object.fromEntries(REVIEWERS3.map((r) => [`select>review-${r}`, 1])),
      ...Object.fromEntries(REVIEWERS3.map((r) => [`review-${r}>gate`, 1])),
      'gate>approve': 1,
      'approve>pr': 1,
    });
    expect(g.edges.filter((e) => e.last).map((e) => e.id)).toEqual(['ci>merge']);
    expect(results(g, 'ci')).toEqual(['green', 'green']);
    expect(results(g, 'verify')).toEqual(['passed']);
    expect(results(g, 'select')).toEqual(['3 of 6']);
    expect(results(g, 'gate')).toEqual(['0 blockers']);
    expect(results(g, 'merge')).toEqual(['merged']);
    expect(node(g, 'review-ux').state).toBe('not-reached');
    expect(node(g, 'human').state).toBe('not-reached');
    expect(g.current).toBeNull();
  });

  it('counts a review rework loop twice on REWORK-BUILD', () => {
    const rejected = { changesRequestedBy: ['correctness'], blocking: 2 };
    const events = [
      ...spec(),
      ...build(),
      ...simplify(),
      ...review(rejected),
      ...build(),
      ...simplify(),
      ...review(rejected),
      ...build(),
      ...simplify(),
      ...review(clean),
    ];
    const g = flowGraph('full', 'local', events, specPassed);
    expect(count(g, 'gate>build')).toBe(2);
    expect(count(g, 'apply>select')).toBe(3);
    expect(count(g, 'gate>approve')).toBe(1);
    expect(results(g, 'gate')).toEqual(['REWORK', 'REWORK', '0 blockers']);
    expect(node(g, 'build').passes).toHaveLength(3);
    expect(g.current).toBe('approve');
    expect(node(g, 'approve').state).toBe('current');
  });

  it('gives the builder a pass on an approver rework and counts it on no edge', () => {
    const before = [...spec(), ...build(), ...simplify(), ...review(clean), started('approve')];
    const after = [
      ...before,
      ev('job.reworked', { from: 'approve', scopeGap: 'build' }),
      started('build'),
    ];
    const g0 = flowGraph('full', 'local', before, specPassed);
    const g = flowGraph('full', 'local', after, specPassed);
    expect(taken(g)).toEqual(taken(g0));
    expect(results(g, 'approve')).toEqual(['REWORK-BUILD']);
    expect(node(g, 'build').passes).toHaveLength(2);
    expect(g.current).toBe('build');
  });

  it('sends a CI failure back to the builder on CI repair, but not a base rework', () => {
    const upToCi = [...spec(), ...build(), ...simplify(), started('pr'), completed('pr')];
    const events = [
      ...upToCi,
      started('ci'),
      ev('ci.observed', { ciStatus: 'failing' }),
      ev('job.reworked', { from: 'ci', reason: 'red' }),
      ...build(),
      ...simplify(),
      started('pr'),
      completed('pr'),
      started('ci'),
      ev('job.reworked', { from: 'ci', integration: true }),
      started('build'),
    ];
    const g = flowGraph('full', 'ci', events, specPassed);
    expect(count(g, 'ci>build')).toBe(1);
    expect(results(g, 'ci')).toEqual(['red', 'base rework']);
    expect(node(g, 'build').passes).toHaveLength(3);
    expect(g.edges.find((e) => e.last)?.id).toBe('pr>ci');
    expect(g.current).toBe('build');
  });

  it('counts an escalation from review on the escalate edge, then resumes', () => {
    const atLimit = { changesRequestedBy: ['security'], blocking: 1 };
    const events = [
      ...spec(),
      ...build(),
      ...simplify(),
      ...review(atLimit),
      ev('job.blocked', { from: 'review', reason: 'max rounds' }),
    ];
    const g = flowGraph('full', 'local', events, specPassed);
    expect(count(g, 'gate>human')).toBe(1);
    expect(count(g, 'gate>build')).toBe(0);
    expect(results(g, 'gate')).toEqual(['ESCALATE']);
    expect(node(g, 'human').state).toBe('current');
    const resumed = flowGraph(
      'full',
      'local',
      [...events, ev('job.resumed', { to: 'build' }), started('build')],
      specPassed,
    );
    expect(results(resumed, 'human')).toEqual(['resumed → Build']);
    expect(count(resumed, 'gate>human')).toBe(1);
    expect(resumed.current).toBe('build');
  });

  it.each(['build', 'ci'])('reaches you from %s without the escalate edge', (from) => {
    const head =
      from === 'build'
        ? [...spec(), started('build')]
        : [...spec(), ...build(), ...simplify(), started('pr'), completed('pr'), started('ci')];
    const events = [
      ...head,
      ev('job.blocked', { from, reason: 'stuck' }),
      ev('job.resumed', { to: from }),
      started(from),
    ];
    const g = flowGraph('full', 'ci', events, specPassed);
    expect(node(g, 'human').passes).toHaveLength(1);
    expect(count(g, 'gate>human')).toBe(0);
    expect(results(g, from).at(0)).toBe('escalated');
    expect(node(g, from).passes).toHaveLength(2);
    expect(g.current).toBe(from);
  });

  it('lights every reviewer of a UI job and only the chosen ones otherwise', () => {
    const all = REVIEWERS3.concat('ui-design', 'ux', 'accessibility');
    const ui = flowGraph(
      'full',
      'local',
      [...spec(), ...build(), ...simplify(), ...review(clean, all)],
      specPassed,
    );
    expect(reviewerIds.map((r) => node(ui, r).state)).toEqual(Array(6).fill('reached'));
    expect(reviewerIds.map((r) => count(ui, `${r}>gate`))).toEqual(Array(6).fill(1));
    expect(results(ui, 'select')).toEqual(['6 of 6']);
    expect(results(ui, 'review-ux')).toEqual(['PASS']);
  });

  it('draws a fast job on its subset', () => {
    const events = [ev('job.created'), ...build(), ...deliver(false), ev('job.completed')];
    const g = flowGraph('fast', 'ci', events, []);
    expect(g.nodes.map((n) => n.id)).toEqual(['build', 'verify', 'pr', 'ci', 'merge', 'human']);
    expect(taken(g)).toEqual({ 'build>verify': 1, 'verify>pr': 1, 'pr>ci': 1, 'ci>merge': 1 });
  });

  it('sends a failed verification back to the builder', () => {
    const events = [
      ev('job.created'),
      started('build'),
      ev('verification.started', { runId: 1 }),
      ev('verification.completed', { runId: 1, status: 'failed' }),
      ev('verification.started', { runId: 2 }),
    ];
    const g = flowGraph('fast', 'local', events, []);
    expect(taken(g)).toEqual({ 'build>verify': 2, 'verify>build': 1 });
    expect(results(g, 'verify')).toEqual(['failed', 'running']);
    expect(results(g, 'build')).toEqual(['committed', 'committed']);
    expect(g.current).toBe('verify');
  });

  it('treats a stage restarted after an interruption or a failure as the same visit', () => {
    const events = [
      ev('job.created'),
      started('build'),
      ev('verification.started', { runId: 1 }),
      ev('verification.completed', { runId: 1, status: 'passed' }),
      ev('job.interrupted'),
      started('build'),
      completed('build'),
      started('simplify'),
      ev('stage.failed', { stage: 'simplify' }),
      started('simplify'),
      ev('artifact.registered', { path: 'round-1/simplify-review.md' }),
      ev('job.interrupted'),
      started('simplify'),
      completed('simplify'),
    ];
    const g = flowGraph('full', 'local', events, []);
    expect(taken(g)).toEqual({
      'build>verify': 1,
      'verify>simplify': 1,
      'simplify>apply': 1,
      'apply>select': 1,
    });
    expect(results(g, 'build')).toEqual(['committed']);
    expect(results(g, 'verify')).toEqual(['passed']);
    expect(results(g, 'simplify')).toEqual(['findings']);
    expect(results(g, 'apply')).toEqual(['applied']);
    expect(results(g, 'select')).toEqual([]);
  });

  it('keeps a failed verification in the history when the build restarts', () => {
    const head = [
      ev('job.created'),
      started('build'),
      ev('verification.started', { runId: 1 }),
      ev('verification.completed', { runId: 1, status: 'failed' }),
      ev('job.interrupted'),
      started('build'),
    ];
    const restarted = flowGraph('full', 'local', head, []);
    expect(restarted.current).toBe('build');
    expect(results(restarted, 'verify')).toEqual(['failed']);
    const events = [
      ...head,
      ev('verification.started', { runId: 2 }),
      ev('verification.completed', { runId: 2, status: 'passed' }),
      completed('build'),
    ];
    const g = flowGraph('full', 'local', events, []);
    expect(results(g, 'verify')).toEqual(['failed', 'passed']);
    expect(count(g, 'build>verify')).toBe(2);
  });

  it('records each time a line was taken: its round, event, and why for a send-back', () => {
    const failed = ev('verification.completed', { runId: 1, status: 'failed' });
    const red = ev('job.reworked', { from: 'ci', reason: 'red' });
    const events = [
      ...spec(),
      started('build'),
      ev('verification.started', { runId: 1 }),
      failed,
      ev('verification.started', { runId: 2 }),
      ev('verification.completed', { runId: 2, status: 'passed' }),
      completed('build'),
      ...simplify(),
      started('pr'),
      completed('pr'),
      started('ci'),
      ev('ci.observed', { ciStatus: 'failing' }),
      red,
    ];
    const g = flowGraph('full', 'ci', events, specPassed);
    const edge = (x: string) => {
      const found = g.edges.find((e) => e.id === x);
      if (!found) throw new Error(`no edge ${x}`);
      return found;
    };
    expect(edge('verify>build').passes).toEqual([
      {
        round: 1,
        at: failed.createdAt,
        eventId: failed.id,
        event: 'Verification failed',
        why: 'failed',
      },
    ]);
    expect(edge('ci>build').passes).toEqual([
      { round: 1, at: red.createdAt, eventId: red.id, event: 'Rework from CI', why: 'red' },
    ]);
    // The second verification is round 2 of its step; the line it leaves on is the forward one.
    expect(edge('verify>simplify').passes.map((p) => [p.round, p.why])).toEqual([[2, null]]);
    for (const e of g.edges) {
      expect([e.id, e.passes.length]).toEqual([e.id, e.count]);
      if (!e.back) expect(e.passes.every((p) => p.why === null)).toBe(true);
    }
  });

  it('labels a replaced artifact', () => {
    expect(stepLabel(ev('artifact.replaced', { path: 'build.md' }))).toBe('build.md replaced');
  });

  it('loops a challenge CHANGES back to the spec writer', () => {
    const events = [
      ev('job.created'),
      started('spec'),
      ev('artifact.registered', { path: 'spec.md' }),
      ev('artifact.registered', { path: 'spec-review-1.md' }),
    ];
    const g = flowGraph('full', 'ci', events, [art('spec-review-1.md', 'changes')]);
    expect(taken(g)).toEqual({ 'spec>challenge': 1, 'challenge>spec': 1 });
    expect(results(g, 'challenge')).toEqual(['CHANGES']);
    expect(g.current).toBe('spec');
  });

  it('keeps the same steps and edges at every prefix, recoloured only', () => {
    const events = [...spec(), ...build(), ...simplify(), ...review(clean)];
    const shape = (g: Graph) => [g.nodes.map((n) => n.id), g.edges.map((e) => e.id)];
    const full = flowGraph('full', 'local', events, specPassed);
    const at = events.findIndex(
      (e) => e.type === 'stage.started' && e.payload['stage'] === 'simplify',
    );
    const g = flowGraph('full', 'local', events.slice(0, at + 1), specPassed);
    expect(shape(g)).toEqual(shape(full));
    expect(g.current).toBe('simplify');
    expect(node(g, 'select').state).toBe('not-reached');
    expect(node(g, 'verify').state).toBe('reached');
    expect(g.edges.find((e) => e.last)?.id).toBe('verify>simplify');
  });

  it('lights a step with no event of its own with its stage', () => {
    const events = [
      ev('job.created'),
      started('build'),
      completed('build'),
      started('simplify'),
      completed('simplify'),
    ];
    const g = flowGraph('full', 'local', events, []);
    expect(results(g, 'verify')).toEqual(['passed']);
    expect(results(g, 'apply')).toEqual(['applied']);
    expect(taken(g)).toEqual({
      'build>verify': 1,
      'verify>simplify': 1,
      'simplify>apply': 1,
      'apply>select': 1,
    });
  });

  it('reads stage, verification, review, and flow artifact events only', () => {
    expect(readsEvent({ type: 'ci.observed', payload: { ciStatus: 'passing' } })).toBe(false);
    expect(readsEvent({ type: 'ci.observed', payload: { ciStatus: 'failing' } })).toBe(true);
    expect(readsEvent({ type: 'artifact.registered', payload: { path: 'build.md' } })).toBe(false);
    expect(
      readsEvent({ type: 'artifact.registered', payload: { path: 'round-2/simplify-review.md' } }),
    ).toBe(true);
    expect(readsEvent({ type: 'review.recorded', payload: {} })).toBe(true);
    expect(readsEvent({ type: 'verification.completed', payload: {} })).toBe(true);
    expect(readsEvent({ type: 'job.claimed', payload: {} })).toBe(false);
  });

  it('reads the authority from what followed simplify', () => {
    const head = [...spec(), ...build(), ...simplify()];
    expect(recordedAuthority(head)).toBeNull();
    expect(recordedAuthority([...head, started('pr')])).toBe('ci');
    expect(recordedAuthority([...head, started('review')])).toBe('local');
  });
});

/** Every NEXT_STEPS row is a transition `transition` accepts. */
describe('NEXT_STEPS', () => {
  const cases = Object.entries(NEXT_STEPS).flatMap(([stage, rows]) =>
    rows.map((row) => [stage as Stage, row] as const),
  );
  it.each(cases)('%s: %o', (stage, row: NextStep) => {
    const extra = row.ci ? { authority: 'ci' as const, approved: false } : {};
    expect(runRow(stage, row, row.mode ?? 'full', extra)).toBe(
      row.to === 'return-stage' ? 'build' : row.to,
    );
  });
});
