import { describe, expect, it } from 'vitest';

import {
  type FlowEvent,
  flowGraph,
  NEXT_STEPS,
  type NextStep,
  readsEvent,
  stationOf,
} from '../src/core/flow.ts';
import {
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
  ev('stage.completed', { stage, ...extra });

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

/** A full job from creation to the end of review round 1 (with `review`'s payload). */
function toReview(review: Record<string, unknown>): FlowEvent[] {
  return [
    ev('job.created'),
    started('spec'),
    ev('artifact.registered', { path: 'spec.md' }),
    ev('artifact.registered', { path: 'spec-review-1.md' }),
    completed('spec', { round: 0 }),
    started('build'),
    completed('build', { round: 0 }),
    started('simplify'),
    completed('simplify', { round: 1 }),
    started('review'),
    completed('review', { round: 1, ...review }),
  ];
}
const tail = (): FlowEvent[] => [
  started('approve'),
  completed('approve', { round: 1 }),
  started('pr'),
  completed('pr', { round: 1 }),
  started('ci'),
  completed('ci', { round: 1 }),
  ev('job.completed', {}),
];
const specPassed = [art('spec-review-1.md', 'pass')];
const station = (g: ReturnType<typeof flowGraph>, s: string) => {
  const found = g.stations.find((x) => x.id === s);
  if (!found) throw new Error(`no station ${s}`);
  return found;
};

describe('flowGraph', () => {
  it('draws an empty map with no events', () => {
    const g = flowGraph('full', [], []);
    expect(g.stations.map((s) => s.id)).toEqual([
      'spec',
      'challenge',
      'build',
      'simplify',
      'review',
      'approve',
      'pr',
      'ci',
      'merge',
    ]);
    expect(g.stations.every((s) => s.state === 'not-reached')).toBe(true);
    expect(g.current).toBeNull();
    expect(g.next).toEqual([]);
  });

  it('follows a single clean pass to merge', () => {
    const g = flowGraph(
      'full',
      [...toReview({ changesRequestedBy: [], blocking: 0 }), ...tail()],
      specPassed,
    );
    expect(g.stations.every((s) => s.passes.length === 1 && s.state === 'done')).toBe(true);
    expect(station(g, 'challenge').passes[0]?.result).toBe('pass');
    expect(station(g, 'review').passes[0]).toMatchObject({ result: 'pass', findings: 0 });
    expect(station(g, 'merge').passes[0]?.result).toBe('merged');
    expect(g.loops).toEqual([]);
    expect(g.current).toBeNull();
    expect(g.next).toEqual([]);
  });

  it('folds a review CHANGES loop back to build into second passes', () => {
    const events = [
      ...toReview({ changesRequestedBy: ['correctness'], blocking: 2 }),
      started('build'),
      completed('build', { round: 1 }),
      started('simplify'),
      completed('simplify', { round: 2 }),
      started('review'),
      completed('review', { round: 2, changesRequestedBy: [], blocking: 0 }),
      ...tail(),
    ];
    const g = flowGraph('full', events, specPassed);
    for (const s of ['build', 'simplify', 'review']) {
      expect(station(g, s).passes.map((p) => p.round)).toEqual([1, 2]);
    }
    const r1 = station(g, 'review').passes[0];
    expect(r1).toMatchObject({ result: 'changes', findings: 2, label: 'CHANGES correctness' });
    expect(r1?.marks.map((m) => m.kind)).toEqual(['changes']);
    expect(g.loops).toEqual([
      expect.objectContaining({
        from: 'review',
        to: 'build',
        round: 1,
        label: 'r1 CHANGES correctness',
      }),
    ]);
  });

  it('reads an older review round from its registered consolidation, else n/a', () => {
    const consolidated = art('round-1/consolidated.md', '3');
    const plain = toReview({});
    const g = flowGraph('full', plain, [...specPassed, consolidated]);
    expect(station(g, 'review').passes[0]?.findings).toBeNull();
    const withRow = [
      ...plain.slice(0, -1),
      ev('artifact.registered', { path: 'round-1/consolidated.md' }),
      ...plain.slice(-1),
    ];
    const h = flowGraph('full', withRow, [...specPassed, consolidated]);
    expect(station(h, 'review').passes[0]).toMatchObject({ findings: 3, result: 'changes' });
    expect(h.current).toBe('build');
  });

  it('marks a CI failure that reworks to build on the CI pass', () => {
    const events = [
      ...toReview({ changesRequestedBy: [], blocking: 0 }),
      ...tail().slice(0, 5),
      ev('ci.observed', { ciStatus: 'failing' }),
      ev('job.reworked', { from: 'ci', reason: 'red' }),
      started('build'),
    ];
    const g = flowGraph('full', events, specPassed);
    const ci = station(g, 'ci').passes[0];
    expect(ci?.result).toBe('rework');
    expect(ci?.marks.map((m) => m.kind)).toEqual(['ci-failure']);
    expect(g.loops.at(-1)).toMatchObject({ from: 'ci', to: 'build', label: 'r1 CI failure' });
    expect(g.current).toBe('build');
    expect(station(g, 'build').passes).toHaveLength(2);
  });

  it('marks an escalation on the station it came from', () => {
    const events = [
      ...toReview({ changesRequestedBy: [], blocking: 0 }),
      started('approve'),
      ev('job.blocked', {
        from: 'approve',
        reason: 'unclear',
        choices: [{ kind: 'resume', to: 'approve', label: 'Resume' }],
      }),
    ];
    const g = flowGraph('full', events, specPassed);
    const approve = station(g, 'approve');
    expect(approve.passes[0]?.result).toBe('escalated');
    expect(approve.passes[0]?.marks.map((m) => m.kind)).toEqual(['blocked']);
    expect(g.current).toBe('approve');
    expect(g.status).toBe('blocked');
    expect(g.next.map((h) => [h.action, h.to])).toEqual([
      ['resume', 'approve'],
      ['cancel', 'cancelled'],
    ]);
  });

  it('marks a controller stop on the open build pass', () => {
    const events = [
      ev('job.created'),
      started('build'),
      ev('runner.stopped', { code: 'max-turns' }),
    ];
    const g = flowGraph('fast', events, []);
    expect(g.stations.map((s) => s.id)).toEqual(['build', 'pr', 'ci', 'merge']);
    const build = station(g, 'build').passes[0];
    expect(build?.result).toBe('open');
    expect(build?.marks).toEqual([expect.objectContaining({ kind: 'stopped' })]);
    expect(g.current).toBe('build');
    expect(g.next.map((h) => h.to)).toEqual(['pr', 'needs-human', 'failed', 'cancelled']);
  });

  it('gives the earlier current station for a prefix', () => {
    const events = [...toReview({ changesRequestedBy: [], blocking: 0 }), ...tail()];
    const at = events.findIndex(
      (e) => e.type === 'stage.started' && e.payload['stage'] === 'simplify',
    );
    const g = flowGraph('full', events.slice(0, at + 1), specPassed);
    expect(g.current).toBe('simplify');
    expect(station(g, 'simplify').state).toBe('current');
    expect(station(g, 'review').state).toBe('not-reached');
    expect(station(g, 'build').state).toBe('done');
    expect(g.next.map((h) => h.label)).toContain('next');
  });

  it('loops a challenge CHANGES back to spec', () => {
    const events = [
      ev('job.created'),
      started('spec'),
      ev('artifact.registered', { path: 'spec.md' }),
      ev('artifact.registered', { path: 'spec-review-1.md' }),
    ];
    const g = flowGraph('full', events, [art('spec-review-1.md', 'changes')]);
    expect(station(g, 'challenge').passes[0]?.marks.map((m) => m.kind)).toEqual(['changes']);
    expect(g.loops).toEqual([expect.objectContaining({ from: 'challenge', to: 'spec' })]);
    expect(g.current).toBe('spec');
  });

  it('reads only failing CI observations and the artifacts it marks', () => {
    expect(readsEvent({ type: 'ci.observed', payload: { ciStatus: 'passing' } })).toBe(false);
    expect(readsEvent({ type: 'ci.observed', payload: { ciStatus: 'failing' } })).toBe(true);
    expect(readsEvent({ type: 'artifact.registered', payload: { path: 'build.md' } })).toBe(false);
    expect(readsEvent({ type: 'review.recorded', payload: {} })).toBe(false);
  });
});

/** Every NEXT_STEPS row is a transition `transition` accepts. */
describe('NEXT_STEPS', () => {
  const review = (reviewer: string, verdict: Review['verdict']): Review => ({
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
    createdAt: '',
    completedAt: null,
  });
  const base = [
    art('spec.md', null, { sha256: 's1' }),
    art('spec-review-1.md', 'pass', { specSha256: 's1' }),
    art('build.md'),
    art('round-1/simplify-review.md'),
    art('round-1/simplify.md'),
    art('round-1/consolidated.md', '0'),
    art('pr.md'),
  ];
  const decision = (marker: string) => art('decision.md', marker);

  const cases = Object.entries(NEXT_STEPS).flatMap(([stage, rows]) =>
    rows.map((row) => [stage as Stage, row] as const),
  );
  it.each(cases)('%s: %o', (stage, row: NextStep) => {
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
      mode: row.mode ?? 'full',
    };
    const changes = stage === 'review' && row.to === 'build';
    const ctx: TransitionContext = {
      artifacts: [
        ...base,
        decision(
          row.to === 'build' ? 'rework-build' : row.to === 'spec' ? 'rework-spec' : 'approve',
        ),
      ],
      reviews: REQUIRED_REVIEWERS.map((r, i) => review(r, changes && i === 0 ? 'changes' : 'pass')),
      ...(row.ci ? { authority: 'ci' as const, approved: false } : {}),
      ...(row.to === 'return-stage' ? { to: 'build' } : {}),
    };
    const result = transition(job, row.action, ctx);
    const reached =
      result.patch.status === 'failed' || result.patch.status === 'cancelled'
        ? result.patch.status
        : result.patch.stage === 'needs-human'
          ? 'needs-human'
          : stationOf(result.patch.stage ?? stage);
    expect(reached).toBe(row.to === 'return-stage' ? 'build' : row.to);
  });

  it('gives a finished job no hints', () => {
    const g = flowGraph('full', [ev('job.created'), ev('job.cancelled', { stage: 'spec' })], []);
    expect(g.next).toEqual([]);
    expect(g.current).toBeNull();
  });
});
