import { describe, expect, it } from 'vitest';

import { UsageError, WorkflowError } from '../src/core/errors.ts';
import { RECOVERY_EXHAUSTED_REASON } from '../src/core/recovery.ts';
import {
  type Action,
  ACTIONS,
  baseMoveKind,
  type BaseMoveKind,
  parseChoices,
  cannotAcceptDelivery,
  challengeSlot,
  challengeSpecHash,
  ciCarriesThroughIntegration,
  completionOf,
  describeNext,
  endsRun,
  latestChallenge,
  type LivePr,
  MAX_BASE_REOPENS,
  MAX_CI_REPAIRS_REASON,
  MAX_EXPECTED_BASE_REOPENS,
  MAX_ROUNDS_REASON,
  MERGE_BLOCKS,
  mergeDecision,
  type MergeFacts,
  personMergeStep,
  reopenForBase,
  requiredArtifact,
  reviewedHeadRefusal,
  reviewSourceArtifact,
  REPO_ENDING_CODES,
  RUN_ENDING_CODES,
  type RunFacts,
  SCOPE_GAP_REASON,
  specChallengeState,
  type Stage,
  STAGES,
  type Status,
  touchesWorkflows,
  transition,
  type TransitionContext,
  TICKET_ENDING_CODES,
  transientGitHubError,
} from '../src/core/workflow.ts';
import type { Artifact, Review } from '../src/storage/schema.ts';

type JobState = Parameters<typeof transition>[0];

function job(stage: Stage, status: Status, extra: Partial<JobState> = {}): JobState {
  return {
    stage,
    status,
    round: 0,
    maxRounds: 3,
    returnStage: null,
    prUrl: null,
    prState: null,
    ciStatus: null,
    ciHead: null,
    ciRepairs: 0,
    maxCiRepairs: 2,
    scopeReworks: 0,
    startedAt: null,
    ...extra,
  };
}

function art(path: string, marker: string | null = null, extra: Partial<Artifact> = {}): Artifact {
  if (path === 'decision.md' && marker === null) marker = 'approve';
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

/** spec.md registered with hash `s1`, challenged by `spec-review-1.md` saying PASS. */
const passedSpec = (): Artifact[] => [
  art('spec.md', null, { sha256: 's1' }),
  art('spec-review-1.md', 'pass', { specSha256: 's1' }),
];

function simplified(round: number): Artifact[] {
  return [
    art(`round-${String(round)}/simplify-review.md`),
    art(`round-${String(round)}/simplify.md`),
  ];
}

function review(round: number, reviewer: string, verdict: Review['verdict']): Review {
  return {
    id: 1,
    jobId: 'j',
    round,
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
  };
}

/** The three always-on reviewers for `round`; the names in `changes` request changes. */
function trio(round: number, ...changes: string[]): Review[] {
  return ['security', 'correctness', 'code-quality'].map((r) =>
    review(round, r, changes.includes(r) ? 'changes' : 'pass'),
  );
}

const none: TransitionContext = { artifacts: [], reviews: [] };
const run = (j: JobState, action: Action, ctx = none) => transition(j, action, ctx);
const step = (j: JobState, action: Action, ctx = none): JobState => ({
  ...j,
  ...run(j, action, ctx).patch,
});

describe('transition: startedAt', () => {
  it('stamps the first start once; a restart or the next stage keeps it', () => {
    let j = step(job('spec', 'pending'), 'start');
    const first = j.startedAt;
    expect(first).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    j = step(j, 'fail');
    expect(run(j, 'start').patch).not.toHaveProperty('startedAt');
    j = step(step(j, 'start'), 'complete', { artifacts: passedSpec(), reviews: [] });
    expect(run(j, 'start').patch).not.toHaveProperty('startedAt');
    expect(step(j, 'start').startedAt).toBe(first);
  });
});

describe('transition: happy path', () => {
  it('walks spec -> build -> simplify -> review -> approve -> pr -> ci -> completed', () => {
    let j = job('spec', 'pending');
    j = step(j, 'start');
    expect(j.status).toBe('running');
    j = step(j, 'complete', { artifacts: passedSpec(), reviews: [] });
    expect([j.stage, j.status]).toEqual(['build', 'pending']);
    j = step(j, 'start');
    j = step(j, 'complete', { artifacts: [art('build.md')], reviews: [] });
    expect([j.stage, j.status, j.round]).toEqual(['simplify', 'pending', 1]);
    j = step(j, 'start');
    j = step(j, 'complete', { artifacts: simplified(1), reviews: [] });
    expect([j.stage, j.status, j.round]).toEqual(['review', 'pending', 1]);
    j = step(j, 'start');
    const r = run(j, 'complete', {
      artifacts: [art('round-1/consolidated.md')],
      reviews: trio(1),
    });
    expect(r.events[0]?.payload['changesRequestedBy']).toEqual([]);
    j = { ...j, ...r.patch };
    expect([j.stage, j.status]).toEqual(['approve', 'pending']);
    j = step(j, 'start');
    j = step(j, 'complete', { artifacts: [art('decision.md')], reviews: [] });
    expect(j.stage).toBe('pr');
    j = step(j, 'start');
    const delivered = [art('pr.md'), art('decision.md')];
    expect(() => run(j, 'complete', { artifacts: delivered, reviews: [] })).toThrow(
      /record the PR/,
    );
    j = { ...j, prUrl: 'https://x/pr/1', prState: 'draft' };
    // A PR alone is not completion: the approval must be on record too.
    expect(() => run(j, 'complete', { artifacts: [art('pr.md')], reviews: [] })).toThrow(
      /no DECISION: APPROVE/,
    );
    j = step(j, 'complete', { artifacts: delivered, reviews: [] });
    expect([j.stage, j.status]).toEqual(['ci', 'pending']);
    j = step(j, 'start');
    // A recorded PR is not a delivery: GitHub's verdict for the PR head is.
    expect(() => run(j, 'complete')).toThrow(/no CI verdict has been read/);
    j = { ...j, ciStatus: 'pending', ciHead: 'abc' };
    expect(() => run(j, 'complete')).toThrow(/required checks are pending/);
    j = { ...j, ciStatus: 'failing' };
    expect(() => run(j, 'complete')).toThrow(/required checks are failing/);
    j = { ...j, ciStatus: 'none' };
    expect(() => run(j, 'complete')).toThrow(/required checks are none/);
    j = { ...j, ciStatus: 'passing', ciHead: null };
    expect(() => run(j, 'complete')).toThrow(/run orch gh ci/);
    // A PR closed without merging cannot be completed, even with a passing head recorded.
    expect(() => run({ ...j, ciHead: 'abc', prState: 'closed' }, 'complete')).toThrow(
      /closed without merging/,
    );
    j = { ...j, ciHead: 'abc' };
    const done = run(j, 'complete');
    expect(done.patch.stage).toBe('completed');
    expect(done.patch.status).toBe('completed');
    expect(done.patch.completedAt).toBeTruthy();
    expect(done.events.map((e) => e.type)).toEqual(['stage.completed', 'job.completed']);
    expect(done.events[1]?.payload).toEqual({ prUrl: 'https://x/pr/1', head: 'abc' });
  });
});

describe('transition: a PR merged by a human completes ci', () => {
  const ci = (extra: Partial<JobState>) =>
    job('ci', 'running', { prUrl: 'https://x/pr/1', ciHead: 'abc', ...extra });
  const merged: TransitionContext = { ...none, mergedByHuman: true };

  it('completes with the flag on a merged PR whatever the checks say', () => {
    for (const ciStatus of ['pending', 'failing', 'none', 'passing'] as const) {
      const r = run(ci({ prState: 'merged', ciStatus }), 'complete', merged);
      expect(r.patch).toMatchObject({ stage: 'completed', status: 'completed' });
      expect(r.events[1]?.payload).toEqual({
        prUrl: 'https://x/pr/1',
        head: 'abc',
        ciStatus,
        mergedByHuman: true,
        reason: 'merged by a human before CI finished',
      });
      expect(completionOf('completed', r.events[1]?.payload)).toBe('merged');
    }
  });

  it('never completes on a stored merge alone, nor with the flag on an unmerged PR or no head', () => {
    for (const ciStatus of ['pending', 'failing'] as const) {
      expect(() => run(ci({ prState: 'merged', ciStatus }), 'complete')).toThrow(
        new RegExp(`required checks are ${ciStatus}`),
      );
    }
    expect(() => run(ci({ prState: 'ready', ciStatus: 'pending' }), 'complete', merged)).toThrow(
      /not recorded as merged/,
    );
    expect(() =>
      run(ci({ prState: 'merged', ciStatus: 'pending', ciHead: null }), 'complete', merged),
    ).toThrow(/no CI verdict has been read/);
    // A passing completion without the flag keeps its plain payload and completion.
    const plain = run(ci({ prState: 'merged', ciStatus: 'passing' }), 'complete');
    expect(completionOf('completed', plain.events[1]?.payload)).toBe('ci');
  });
});

describe('transition: CI repair cycle', () => {
  const ci = (extra: Partial<JobState> = {}) =>
    job('ci', 'running', {
      prUrl: 'https://x/pr/1',
      prState: 'draft',
      ciStatus: 'failing',
      ciHead: 'abc',
      ...extra,
    });

  it('rework from ci counts a repair and returns to build; pr rework does not count', () => {
    // Neither is review-driven: both raise maxRounds for the round they open.
    const r = run(ci(), 'rework', { ...none, reason: 'CI failed: test' });
    expect(r.patch).toEqual({ stage: 'build', status: 'pending', ciRepairs: 1, maxRounds: 4 });
    expect(r.events).toEqual([
      {
        type: 'job.reworked',
        payload: { from: 'ci', reason: 'CI failed: test', ciRepairs: 1, maxRounds: 4 },
      },
    ]);
    const pr = run(job('pr', 'running', { ciRepairs: 1 }), 'rework');
    expect(pr.patch).toEqual({ stage: 'build', status: 'pending', maxRounds: 4 });
    expect(pr.events[0]?.payload).toMatchObject({ from: 'pr', maxRounds: 4 });
    expect(() => run(job('build', 'running'), 'rework')).toThrow(/approve, pr and ci stages/);
    expect(() => run(job('review', 'running'), 'rework')).toThrow(/approve, pr and ci stages/);
  });

  it('base-integration rework from approve returns to build without counting a repair, from any status', () => {
    for (const status of ['running', 'pending', 'failed'] as const) {
      const r = run(job('approve', status, { ciRepairs: 1, scopeReworks: 1 }), 'rework', {
        ...none,
        reason: 'base conflicts',
        integration: true,
      });
      expect(r.patch).toEqual({ stage: 'build', status: 'pending', maxRounds: 4 });
      expect(r.events).toEqual([
        {
          type: 'job.reworked',
          payload: {
            from: 'approve',
            reason: 'base conflicts',
            ciRepairs: 1,
            maxRounds: 4,
            integration: true,
          },
        },
      ]);
    }
  });

  it('escalates instead of a third repair when the budget is spent; the reason is recorded', () => {
    const r = run(ci({ ciRepairs: 2, maxCiRepairs: 2 }), 'rework', { ...none, reason: 'again' });
    expect(r.patch).toEqual({ stage: 'needs-human', status: 'blocked', returnStage: 'build' });
    expect(r.events).toEqual([
      {
        type: 'job.blocked',
        payload: {
          from: 'ci',
          reason: 'max CI repair cycles reached',
          detail: 'again',
          choices: [
            { kind: 'resume', to: 'build', label: 'Send back to build' },
            { kind: 'cancel', label: 'Cancel' },
          ],
        },
      },
    ]);
    // maxCiRepairs 0 means the first failure already needs a human.
    expect(run(ci({ maxCiRepairs: 0 }), 'rework').patch.stage).toBe('needs-human');
  });

  it('base-integration rework from ci spends no repair and never escalates for the budget', () => {
    for (const extra of [{}, { ciRepairs: 2, maxCiRepairs: 2 }, { maxCiRepairs: 0 }]) {
      const before = ci(extra);
      const r = run(before, 'rework', { ...none, reason: 'base conflicts', integration: true });
      expect(r.patch).toEqual({ stage: 'build', status: 'pending', maxRounds: 4 });
      expect(r.events).toEqual([
        {
          type: 'job.reworked',
          payload: {
            from: 'ci',
            reason: 'base conflicts',
            ciRepairs: before.ciRepairs,
            maxRounds: 4,
            integration: true,
          },
        },
      ]);
    }
  });

  it('a human may close out only a no-checks or merged delivery escalated from ci', () => {
    const blocked = (extra: Partial<JobState>) =>
      job('needs-human', 'blocked', {
        returnStage: 'ci',
        prUrl: 'https://x/pr/1',
        prState: 'draft',
        ciHead: 'abc',
        ...extra,
      });
    const to = (j: JobState) =>
      run(j, 'resume', { ...none, to: 'completed', reason: 'no CI here' });
    expect(() => to(blocked({ ciStatus: 'failing' }))).toThrow(/required checks are failing/);
    expect(() => to(blocked({ ciStatus: 'pending' }))).toThrow(/required checks are pending/);
    expect(() => to(blocked({ ciStatus: 'none', ciHead: null }))).toThrow(/no PR head/);
    expect(() => to(blocked({ ciStatus: 'none', returnStage: 'build' }))).toThrow(
      /escalated from the ci stage/,
    );
    expect(() =>
      run(blocked({ ciStatus: 'none', returnStage: 'pr' }), 'resume', none),
    ).not.toThrow();
    const ok = to(blocked({ ciStatus: 'none' }));
    expect([ok.patch.stage, ok.patch.status, ok.patch.returnStage]).toEqual([
      'completed',
      'completed',
      null,
    ]);
    expect(ok.events.map((e) => e.type)).toEqual(['job.resumed', 'job.completed']);
    expect(ok.events[1]?.payload).toMatchObject({ acceptedByHuman: true, reason: 'no CI here' });
    expect(to(blocked({ ciStatus: 'failing', prState: 'merged' })).patch.stage).toBe('completed');
    // The ordinary resume keeps working and never completes anything.
    expect(run(blocked({ ciStatus: 'none' }), 'resume', none).patch.stage).toBe('ci');
  });
});

describe('transition: simplify', () => {
  it('lists simplify between build and review and requires its round-N record', () => {
    expect(STAGES.slice(1, 4)).toEqual(['build', 'simplify', 'review']);
    expect(requiredArtifact('simplify', 2)).toBe('round-2/simplify.md');
    expect(describeNext(job('simplify', 'pending', { round: 2 })).requiredArtifacts).toEqual([
      'round-2/simplify-review.md',
      'round-2/simplify.md',
    ]);
  });

  it('build completes to simplify with the next round; simplify keeps it and enters review', () => {
    const built = run(job('build', 'running', { round: 1 }), 'complete', {
      artifacts: [art('build.md')],
      reviews: [],
    });
    expect(built.patch).toEqual({ stage: 'simplify', status: 'pending', round: 2 });
    const done = run(job('simplify', 'running', { round: 2 }), 'complete', {
      artifacts: simplified(2),
      reviews: [],
    });
    expect(done.patch).toEqual({ stage: 'review', status: 'pending' });
  });

  it('refuses completion without the findings or without the record of this round', () => {
    const j = job('simplify', 'running', { round: 2 });
    const findings = simplified(2).slice(0, 1);
    const record = simplified(2).slice(1);
    expect(() => run(j, 'complete', { artifacts: record, reviews: [] })).toThrow(
      /missing required artifact round-2\/simplify-review.md/,
    );
    expect(() => run(j, 'complete', { artifacts: findings, reviews: [] })).toThrow(
      /missing required artifact round-2\/simplify.md/,
    );
    expect(() => run(j, 'complete', { artifacts: simplified(1), reviews: [] })).toThrow(
      WorkflowError,
    );
  });
});

describe('transition: illegal moves', () => {
  it('rejects completing a stage that is not running', () => {
    expect(() => run(job('spec', 'pending'), 'complete')).toThrow(WorkflowError);
  });

  it('rejects duplicate start (already running)', () => {
    expect(() => run(job('build', 'running'), 'start')).toThrow(/not startable/);
  });

  it('rejects completing without the required artifact', () => {
    expect(() => run(job('spec', 'running'), 'complete')).toThrow(
      /missing required artifact spec.md/,
    );
    expect(() =>
      run(job('review', 'running', { round: 2 }), 'complete', {
        artifacts: [art('round-1/consolidated.md')],
        reviews: trio(2),
      }),
    ).toThrow(/round-2\/consolidated.md/);
  });

  it('rejects everything on a finished job', () => {
    for (const a of ['start', 'complete', 'fail', 'escalate', 'resume'] as const) {
      expect(() => run(job('completed', 'completed'), a)).toThrow(/finished/);
    }
    expect(() => run(job('completed', 'completed'), 'cancel')).toThrow(/finished/);
    expect(() => run(job('build', 'cancelled'), 'cancel')).toThrow(/already cancelled/);
  });

  it('approve completes only on DECISION: APPROVE', () => {
    expect(() =>
      run(job('approve', 'running'), 'complete', {
        artifacts: [art('decision.md', 'escalate')],
        reviews: [],
      }),
    ).toThrow(/says ESCALATE; use escalate/);
    expect(() =>
      run(job('approve', 'running'), 'complete', { artifacts: [art('decision.md')], reviews: [] }),
    ).not.toThrow();
  });

  it('cannot start needs-human directly', () => {
    expect(() => run(job('needs-human', 'pending'), 'start')).toThrow(/--to/);
  });

  it('fail only applies to a running stage', () => {
    expect(() => run(job('build', 'pending'), 'fail')).toThrow(WorkflowError);
    const r = run(job('build', 'running'), 'fail', { ...none, reason: 'tests red' });
    expect(r.patch.status).toBe('failed');
    expect(r.events[0]?.payload['reason']).toBe('tests red');
  });
});

describe('transition: review loop', () => {
  const inReview = (round: number, maxRounds = 3) => job('review', 'running', { round, maxRounds });
  const consolidated = (round: number, blocking: string | null = null) =>
    art(`round-${String(round)}/consolidated.md`, blocking);

  it('requires at least one reviewer and no pending verdicts', () => {
    expect(() =>
      run(inReview(1), 'complete', { artifacts: [consolidated(1)], reviews: [] }),
    ).toThrow(/No reviewers/);
    expect(() =>
      run(inReview(1), 'complete', {
        artifacts: [consolidated(1)],
        reviews: [review(1, 'code-quality', 'pass'), review(1, 'security', null)],
      }),
    ).toThrow(/pending: security/);
  });

  it('ignores reviews from earlier rounds', () => {
    expect(() =>
      run(inReview(2), 'complete', {
        artifacts: [consolidated(2)],
        reviews: trio(1),
      }),
    ).toThrow(/No reviewers/);
  });

  it('requires every always-on reviewer: one PASS is not a review', () => {
    expect(() =>
      run(inReview(1), 'complete', {
        artifacts: [consolidated(1)],
        reviews: [review(1, 'code-quality', 'pass')],
      }),
    ).toThrow(/Required reviewers not recorded this round: security, correctness/);
    // UI reviewers are extra, never a substitute.
    expect(() =>
      run(inReview(1), 'complete', {
        artifacts: [consolidated(1)],
        reviews: [review(1, 'ux', 'pass'), review(1, 'security', 'pass')],
      }),
    ).toThrow(/correctness, code-quality/);
    const all = run(inReview(1), 'complete', {
      artifacts: [consolidated(1)],
      reviews: [...trio(1), review(1, 'ux', 'pass')],
    });
    expect(all.patch.stage).toBe('approve');
  });

  it('sends the job back to build on CHANGES; the next build bumps the round', () => {
    const r = run(inReview(1), 'complete', {
      artifacts: [consolidated(1)],
      reviews: trio(1, 'correctness'),
    });
    expect(r.patch).toEqual({ stage: 'build', status: 'pending' });
    expect(r.events[0]?.payload['changesRequestedBy']).toEqual(['correctness']);
    const next = run(job('build', 'running', { round: 1 }), 'complete', {
      artifacts: [art('build.md')],
      reviews: [],
    });
    expect(next.patch.round).toBe(2);
  });

  it('escalates to needs-human when the maxRounds-th review rejects', () => {
    const r = run(inReview(3), 'complete', {
      artifacts: [consolidated(1), consolidated(2), consolidated(3, '1')],
      reviews: [...trio(1, 'security'), ...trio(2, 'correctness'), ...trio(3, 'code-quality')],
    });
    expect(r.patch).toEqual({ stage: 'needs-human', status: 'blocked', returnStage: 'build' });
    expect(r.events.map((e) => e.type)).toEqual(['stage.completed', 'job.blocked']);
    expect(r.events[1]?.payload['reason']).toBe(MAX_ROUNDS_REASON);
    expect(r.events[0]?.payload).not.toHaveProperty('proceededAtLimit');
    // A consolidation counting blocking findings is a rejection too, even when every verdict passed.
    const blocked = run(inReview(3), 'complete', {
      artifacts: [consolidated(1), consolidated(2), consolidated(3, '2')],
      reviews: [...trio(1, 'security'), ...trio(2, 'security'), ...trio(3)],
    });
    expect(blocked.patch).toEqual({
      stage: 'needs-human',
      status: 'blocked',
      returnStage: 'build',
    });
    expect(blocked.events.map((e) => e.type)).toEqual(['stage.completed', 'job.blocked']);
    expect(blocked.events[1]?.payload['reason']).toBe(MAX_ROUNDS_REASON);
  });

  it('at the round limit a CHANGES round with no blocking finding proceeds to approve (ticket 0409)', () => {
    const r = run(inReview(3), 'complete', {
      artifacts: [consolidated(1), consolidated(2), consolidated(3, '0')],
      reviews: [...trio(1, 'security'), ...trio(2, 'correctness'), ...trio(3, 'code-quality')],
    });
    expect(r.patch).toEqual({ stage: 'approve', status: 'pending' });
    expect(r.events.map((e) => e.type)).toEqual(['stage.completed']);
    expect(r.events[0]?.payload).toMatchObject({
      changesRequestedBy: ['code-quality'],
      blocking: 0,
      proceededAtLimit: true,
    });
    // Below the limit the same round still goes back to build, without the limit fact.
    const below = run(inReview(1), 'complete', {
      artifacts: [consolidated(1, '0')],
      reviews: trio(1, 'code-quality'),
    });
    expect(below.patch).toEqual({ stage: 'build', status: 'pending' });
    expect(below.events[0]?.payload).toMatchObject({
      changesRequestedBy: ['code-quality'],
      blocking: 0,
    });
    expect(below.events[0]?.payload).not.toHaveProperty('proceededAtLimit');
  });

  it('a rejection escalates exactly when round >= maxRounds, whatever earlier rounds said', () => {
    const reject = (round: number, maxRounds: number) =>
      run(inReview(round, maxRounds), 'complete', {
        artifacts: [consolidated(round, '1')],
        reviews: trio(round, 'security'),
      });
    // A CI repair or base rework raised maxRounds to 4: round 3 still goes back to build.
    expect(reject(3, 4).patch).toEqual({ stage: 'build', status: 'pending' });
    expect(reject(2, 3).patch.stage).toBe('build');
    const last = reject(4, 4);
    expect(last.patch.stage).toBe('needs-human');
    expect(last.events[1]?.payload['reason']).toBe(MAX_ROUNDS_REASON);
    // Ticket 0132: the block offers build, then review.
    expect(last.events[1]?.payload['choices']).toEqual([
      { kind: 'resume', to: 'build', label: 'Send back to build' },
      { kind: 'resume', to: 'review', label: 'Retry review' },
      { kind: 'cancel', label: 'Cancel' },
    ]);
    // Rounds already past the maximum (jobs from before raises were recorded) escalate too.
    expect(reject(5, 3).patch.stage).toBe('needs-human');
    // A passing review never escalates, even past the maximum.
    const passed = run(inReview(5, 3), 'complete', {
      artifacts: [consolidated(5)],
      reviews: trio(5),
    });
    expect(passed.patch.stage).toBe('approve');
  });

  it('maxRounds 1 escalates on the first rejection', () => {
    const r = run(inReview(1, 1), 'complete', {
      artifacts: [consolidated(1, '1')],
      reviews: trio(1, 'security'),
    });
    expect(r.patch.stage).toBe('needs-human');
  });
});

describe('specChallengeState: the challenge as the progress display shows it', () => {
  const spec = (sha = 's1') => art('spec.md', null, { sha256: sha });
  const challenge = (n: number, marker: string, specSha256 = 's1') =>
    art(`spec-review-${String(n)}.md`, marker, { specSha256 });
  const at = (stage: Stage, artifacts: Artifact[], mode: 'full' | 'fast' = 'full') =>
    specChallengeState(artifacts, { stage, mode });

  it('is null before spec.md is registered', () => {
    expect(at('spec', [])).toBeNull();
    expect(at('spec', [art('spec.md')])).toBeNull();
  });

  it('is pending at spec while no challenge is of the current spec.md', () => {
    expect(at('spec', [spec()])).toEqual({ verdict: 'pending', revised: false });
    // Revised after a CHANGES, not yet re-challenged: pending, and revised.
    expect(at('spec', [spec('s2'), challenge(1, 'changes')])).toEqual({
      verdict: 'pending',
      revised: true,
    });
  });

  it('shows CHANGES on the current spec as changes, not revised', () => {
    expect(at('spec', [spec(), challenge(1, 'changes')])).toEqual({
      verdict: 'changes',
      revised: false,
    });
  });

  it('shows CHANGES, a revision, then PASS as passed after a revision', () => {
    const artifacts = [spec('s2'), challenge(1, 'changes'), challenge(2, 'pass', 's2')];
    expect(at('spec', artifacts)).toEqual({ verdict: 'pass', revised: true });
    expect(at('build', artifacts)).toEqual({ verdict: 'pass', revised: true });
  });

  it('shows a first-time PASS as passed, not revised, at spec and after', () => {
    expect(at('spec', passedSpec())).toEqual({ verdict: 'pass', revised: false });
    expect(at('completed', passedSpec())).toEqual({ verdict: 'pass', revised: false });
  });

  it('is null for a legacy job past spec with no challenge, and for a fast job', () => {
    expect(at('build', [spec()])).toBeNull();
    expect(at('completed', [spec()])).toBeNull();
    expect(at('build', passedSpec(), 'fast')).toBeNull();
    expect(at('spec', [spec()], 'fast')).toBeNull();
  });

  it('shows a slot-3 CHANGES escalated to a human as changes', () => {
    const artifacts = [
      spec('s3'),
      challenge(1, 'changes'),
      challenge(2, 'changes', 's2'),
      challenge(3, 'changes', 's3'),
    ];
    expect(at('needs-human', artifacts)).toEqual({ verdict: 'changes', revised: true });
  });
});

describe('transition: the spec challenge gate', () => {
  const spec = (sha = 's1') => art('spec.md', null, { sha256: sha });
  const challenge = (n: number, marker: string, specSha256 = 's1') =>
    art(`spec-review-${String(n)}.md`, marker, { specSha256 });
  const complete = (artifacts: Artifact[]) =>
    run(job('spec', 'running'), 'complete', { artifacts, reviews: [] });

  it('refuses spec completion without a PASS bound to the current spec.md', () => {
    expect(() => complete([spec()])).toThrow(/no spec challenge.*factory-spec-challenger/);
    expect(() => complete([spec(), challenge(1, 'changes')])).toThrow(
      /spec-review-1.md from factory-spec-challenger says CHANGES/,
    );
    // The latest challenge decides: a PASS in review-1 does not outlive a CHANGES in review-2.
    expect(() => complete([spec(), challenge(1, 'pass'), challenge(2, 'changes')])).toThrow(
      /spec-review-2.md .* says CHANGES/,
    );
    // spec.md replaced (--replace) after the PASS: the PASS reviewed an earlier spec.
    expect(() => complete([spec('s2'), challenge(1, 'pass')])).toThrow(
      /factory-spec-challenger passed an earlier spec.md/,
    );
    expect(complete([spec(), challenge(1, 'pass')]).patch.stage).toBe('build');
    expect(
      complete([spec('s2'), challenge(1, 'changes'), challenge(2, 'pass', 's2')]).patch,
    ).toEqual({ stage: 'build', status: 'pending' });
  });

  it('applies to leaving a spec escalation for a later stage, and only to that', () => {
    const blocked = job('needs-human', 'blocked', { returnStage: 'spec' });
    const failing = { ...none, artifacts: [spec(), challenge(2, 'changes')] };
    for (const to of ['build', 'review', 'approve', 'pr'] as const) {
      expect(() => run(blocked, 'resume', { ...failing, to })).toThrow(/says CHANGES/);
      // The job is already escalated: the advice is to re-challenge and resume, not escalate.
      expect(() => run(blocked, 'resume', { ...failing, to })).toThrow(
        /revise spec.md and re-challenge it, then resume/,
      );
    }
    expect(run(blocked, 'resume', failing).patch.stage).toBe('spec');
    expect(run(blocked, 'resume', { ...failing, to: 'spec' }).patch.stage).toBe('spec');
    const passing = { ...none, artifacts: [spec(), challenge(1, 'pass')], to: 'build' as const };
    expect(run(blocked, 'resume', passing).patch.stage).toBe('build');
    // Escalations from later stages never look at the challenge.
    const fromBuild = job('needs-human', 'blocked', { returnStage: 'build' });
    expect(run(fromBuild, 'resume', { ...none, to: 'review' }).patch.stage).toBe('review');
  });

  it('counts only spec-review-1.md to spec-review-3.md as challenges', () => {
    // A stray spec-review-4.md row can neither satisfy nor wedge the gate.
    expect(() => complete([spec(), challenge(4, 'pass')])).toThrow(/no spec challenge/);
    expect(complete([spec(), challenge(1, 'pass'), challenge(4, 'changes')]).patch.stage).toBe(
      'build',
    );
    expect(latestChallenge([challenge(1, 'pass'), challenge(4, 'changes')])?.path).toBe(
      'spec-review-1.md',
    );
    expect([1, 2, 3, 4, 10].map((n) => challengeSlot(`spec-review-${String(n)}.md`))).toEqual([
      1, 2, 3, 0, 0,
    ]);
    expect(() => challengeSpecHash('spec-review-4.md', [spec()])).toThrow(
      /not a spec challenge slot/,
    );
    expect(() => challengeSpecHash('spec-review-2.md', [spec(), challenge(1, 'pass')])).toThrow(
      /register spec-review-1.md instead/,
    );
    expect(() => challengeSpecHash('spec-review-3.md', [spec(), challenge(1, 'changes')])).toThrow(
      /register spec-review-2.md instead/,
    );
    expect(
      challengeSpecHash('spec-review-3.md', [
        spec(),
        challenge(1, 'changes'),
        challenge(2, 'changes'),
      ]),
    ).toBe('s1');
    // The highest slot decides, now including slot 3.
    const three = [spec(), challenge(1, 'changes'), challenge(2, 'changes')];
    expect(() => complete([...three, challenge(3, 'changes')])).toThrow(
      /spec-review-3.md .* says CHANGES/,
    );
    expect(() => complete([spec('s2'), ...three.slice(1), challenge(3, 'pass')])).toThrow(
      /passed an earlier spec.md/,
    );
    expect(complete([...three, challenge(3, 'pass')]).patch.stage).toBe('build');
  });
});

describe('transition: escalation, resume, cancel', () => {
  it('escalate records the return stage; resume goes back there by default', () => {
    const e = run(job('build', 'running'), 'escalate', { ...none, reason: 'unclear spec' });
    expect(e.patch).toEqual({ stage: 'needs-human', status: 'blocked', returnStage: 'build' });
    const blocked = job('needs-human', 'blocked', { returnStage: 'build' });
    // The human's resume to build grants the round it leads to.
    expect(run(blocked, 'resume').patch).toEqual({
      stage: 'build',
      status: 'pending',
      returnStage: null,
      maxRounds: 4,
    });
    expect(run(blocked, 'resume', { ...none, to: 'spec' }).patch).toEqual({
      stage: 'spec',
      status: 'pending',
      returnStage: null,
    });
    // Closing out is reserved for CI escalations with nothing to verify (see the CI tests).
    expect(() => run(blocked, 'resume', { ...none, to: 'completed' })).toThrow(
      /escalated from the ci stage/,
    );
    expect(() => run(job('needs-human', 'blocked'), 'escalate')).toThrow(/already escalated/);
  });

  it('resume on an interrupted or failed stage returns it to pending', () => {
    expect(run(job('build', 'interrupted'), 'resume').patch).toEqual({ status: 'pending' });
    expect(run(job('build', 'failed'), 'resume').patch).toEqual({ status: 'pending' });
    expect(() => run(job('build', 'running'), 'resume')).toThrow(/nothing to resume/);
    expect(() => run(job('build', 'pending'), 'resume')).toThrow(/nothing to resume/);
  });

  it('resume from needs-human into review opens a new round; resuming a review stage keeps it', () => {
    const blocked = job('needs-human', 'blocked', { round: 2, returnStage: 'approve' });
    const toReview = run(blocked, 'resume', { ...none, to: 'review' });
    expect(toReview.patch).toEqual({
      stage: 'review',
      status: 'pending',
      returnStage: null,
      round: 3,
      maxRounds: 4,
    });
    expect(toReview.events).toEqual([
      { type: 'job.resumed', payload: { to: 'review', maxRounds: 4 } },
    ]);
    // Escalated mid-review: the default return to review is a fresh round too.
    const midReview = job('needs-human', 'blocked', { round: 2, returnStage: 'review' });
    expect(run(midReview, 'resume').patch.round).toBe(3);
    // A simplify requested from needs-human opens a new round too: its files belong to that round.
    expect(run(blocked, 'resume', { ...none, to: 'simplify' }).patch).toEqual({
      stage: 'simplify',
      status: 'pending',
      returnStage: null,
      round: 3,
      maxRounds: 4,
    });
    // Any other target keeps the round.
    expect(run(blocked, 'resume', { ...none, to: 'build' }).patch.round).toBeUndefined();
    // An interrupted or failed review resumes in its own round.
    for (const s of ['interrupted', 'failed'] as const) {
      expect(run(job('review', s, { round: 2 }), 'resume').patch).toEqual({ status: 'pending' });
    }
  });

  it('only a resume to build, simplify, or review raises maxRounds', () => {
    const blocked = job('needs-human', 'blocked', { round: 2, returnStage: 'build' });
    for (const to of ['build', 'simplify', 'review'] as const) {
      expect(run(blocked, 'resume', { ...none, to }).patch.maxRounds).toBe(4);
    }
    for (const to of ['spec', 'approve', 'pr', 'ci'] as const) {
      const r = run(blocked, 'resume', { ...none, to });
      expect(r.patch.maxRounds).toBeUndefined();
      expect(r.events[0]?.payload).toEqual({ to });
    }
    const closeOut = job('needs-human', 'blocked', {
      returnStage: 'ci',
      prUrl: 'https://x/pr/1',
      ciHead: 'abc',
      ciStatus: 'none',
    });
    expect(run(closeOut, 'resume', { ...none, to: 'completed' }).patch.maxRounds).toBeUndefined();
    for (const s of ['interrupted', 'failed'] as const) {
      expect(run(job('build', s), 'resume').patch.maxRounds).toBeUndefined();
    }
    // An exhausted CI repair escalates and raises nothing.
    const spent = job('ci', 'running', { prUrl: 'https://x/pr/1', ciRepairs: 2 });
    expect(run(spent, 'rework').patch.maxRounds).toBeUndefined();
  });

  it('cancel works from any live state and stamps completedAt', () => {
    for (const s of ['pending', 'running', 'blocked', 'interrupted', 'failed'] as const) {
      const r = run(job('review', s), 'cancel');
      expect(r.patch.status).toBe('cancelled');
      expect(r.patch.completedAt).toBeTruthy();
    }
  });
});

describe('cannotAcceptDelivery', () => {
  const base = {
    stage: 'needs-human' as const,
    returnStage: 'ci' as const,
    prUrl: 'https://github.com/o/r/pull/1',
    ciHead: 'abc',
    ciStatus: 'none' as const,
    prState: 'draft' as const,
  };
  it('allows a ci escalation with no checks, or a PR merged by hand; refuses everything else', () => {
    expect(cannotAcceptDelivery(base)).toBeNull();
    expect(cannotAcceptDelivery({ ...base, ciStatus: 'failing', prState: 'merged' })).toBeNull();
    expect(cannotAcceptDelivery({ ...base, ciStatus: 'pending' })).toMatch(/pending/);
    expect(cannotAcceptDelivery({ ...base, ciStatus: 'failing' })).toMatch(/failing/);
    expect(cannotAcceptDelivery({ ...base, ciStatus: null })).toMatch(/not observed/);
    expect(cannotAcceptDelivery({ ...base, ciHead: null })).toMatch(/no PR head/);
    expect(cannotAcceptDelivery({ ...base, prUrl: null })).toMatch(/no PR head/);
    expect(cannotAcceptDelivery({ ...base, returnStage: 'approve' })).toMatch(
      /escalated from the ci/,
    );
    expect(cannotAcceptDelivery({ ...base, stage: 'ci' })).toMatch(/escalated from the ci/);
  });
});

describe('transition: scope-gap rework from approve', () => {
  const decided = (marker: string, extra: Partial<Artifact> = {}): TransitionContext => ({
    ...none,
    artifacts: [art('decision.md', marker, extra)],
    reason: 'two requested cases missing',
  });

  it('REWORK-BUILD goes back to build and REWORK-SPEC to spec, counting one scope rework', () => {
    for (const [marker, to] of [
      ['rework-build', 'build'],
      ['rework-spec', 'spec'],
    ] as const) {
      const r = run(job('approve', 'running', { round: 2 }), 'rework', decided(marker));
      expect(r.patch).toEqual({ stage: to, status: 'pending', scopeReworks: 1, maxRounds: 4 });
      expect(r.events).toEqual([
        {
          type: 'job.reworked',
          payload: {
            from: 'approve',
            reason: 'two requested cases missing',
            ciRepairs: 0,
            maxRounds: 4,
            scopeGap: to,
          },
        },
      ]);
    }
  });

  it('is refused without a REWORK decision; integration rework ignores the decision', () => {
    const j = job('approve', 'running');
    expect(() => run(j, 'rework')).toThrow(/says NOTHING; rework from approve needs DECISION/);
    for (const marker of ['approve', 'escalate']) {
      expect(() => run(j, 'rework', decided(marker))).toThrow(
        new RegExp(`says ${marker.toUpperCase()}; rework from approve needs`),
      );
    }
    const base = run(j, 'rework', { ...decided('approve'), integration: true });
    expect(base.patch).toEqual({ stage: 'build', status: 'pending', maxRounds: 4 });
  });

  it('a second scope gap escalates to a human, returning to the requested stage', () => {
    for (const [marker, to] of [
      ['rework-build', 'build'],
      ['rework-spec', 'spec'],
    ] as const) {
      const r = run(job('approve', 'running', { scopeReworks: 1 }), 'rework', decided(marker));
      expect(r.patch).toEqual({ stage: 'needs-human', status: 'blocked', returnStage: to });
      expect(r.events).toEqual([
        {
          type: 'job.blocked',
          payload: {
            from: 'approve',
            reason: SCOPE_GAP_REASON,
            detail: 'two requested cases missing',
            choices: [
              { kind: 'resume', to, label: `Send back to ${to}` },
              { kind: 'cancel', label: 'Cancel' },
            ],
          },
        },
      ]);
    }
  });

  it('complete from approve on a REWORK decision names rework; APPROVE and ESCALATE unchanged', () => {
    const j = job('approve', 'running');
    for (const marker of ['rework-build', 'rework-spec']) {
      expect(() => run(j, 'complete', decided(marker))).toThrow(
        new RegExp(`${marker.toUpperCase()}; use rework`),
      );
    }
    expect(() => run(j, 'complete', decided('escalate'))).toThrow(/ESCALATE; use escalate/);
    expect(run(j, 'complete', decided('approve')).patch.stage).toBe('pr');
  });

  it('after REWORK-SPEC, spec completes only once spec.md changed and was re-challenged', () => {
    const j = job('spec', 'running');
    const decision = art('decision.md', 'rework-spec', { specSha256: 's1' });
    expect(() => run(j, 'complete', { ...none, artifacts: [...passedSpec(), decision] })).toThrow(
      /REWORK-SPEC for this spec\.md/,
    );
    // Revised but not yet challenged: the challenge gate applies as usual.
    const revised = art('spec.md', null, { sha256: 's2' });
    const stale = [revised, art('spec-review-1.md', 'pass', { specSha256: 's1' }), decision];
    expect(() => run(j, 'complete', { ...none, artifacts: stale })).toThrow(/earlier spec\.md/);
    const fresh = [revised, art('spec-review-1.md', 'pass', { specSha256: 's2' }), decision];
    expect(run(j, 'complete', { ...none, artifacts: fresh }).patch.stage).toBe('build');
    // A REWORK-BUILD decision never holds spec back.
    const build = art('decision.md', 'rework-build', { specSha256: 's1' });
    expect(run(j, 'complete', { ...none, artifacts: [...passedSpec(), build] }).patch.stage).toBe(
      'build',
    );
  });

  it('after REWORK-SPEC, resume out of a spec escalation skips spec only once spec.md changed', () => {
    const blocked = job('needs-human', 'blocked', { returnStage: 'spec' });
    const decision = art('decision.md', 'rework-spec', { specSha256: 's1' });
    const unchanged = { ...none, artifacts: [...passedSpec(), decision] };
    for (const to of ['build', 'review', 'approve', 'pr'] as const) {
      expect(() => run(blocked, 'resume', { ...unchanged, to })).toThrow(
        /REWORK-SPEC for this spec\.md/,
      );
    }
    // Back to spec, explicitly or by default, is how the human answers it.
    expect(run(blocked, 'resume', unchanged).patch.stage).toBe('spec');
    expect(run(blocked, 'resume', { ...unchanged, to: 'spec' }).patch.stage).toBe('spec');
    // Revised and re-challenged: the resume to build goes through.
    const fresh = [
      art('spec.md', null, { sha256: 's2' }),
      art('spec-review-1.md', 'pass', { specSha256: 's2' }),
      decision,
    ];
    expect(run(blocked, 'resume', { ...none, artifacts: fresh, to: 'build' }).patch.stage).toBe(
      'build',
    );
    // REWORK-BUILD, or a REWORK-SPEC that judged another spec.md, never holds the resume back.
    for (const other of [
      art('decision.md', 'rework-build', { specSha256: 's1' }),
      art('decision.md', 'rework-spec', { specSha256: 's0' }),
    ]) {
      const artifacts = [...passedSpec(), other];
      expect(run(blocked, 'resume', { ...none, artifacts, to: 'build' }).patch.stage).toBe('build');
    }
  });
});

describe('describeNext / requiredArtifact', () => {
  it('names the artifact the current stage needs', () => {
    expect(requiredArtifact('review', 2)).toBe('round-2/consolidated.md');
    expect(requiredArtifact('needs-human', 0)).toBeUndefined();
    expect(describeNext({ stage: 'review', status: 'pending', round: 2 })).toEqual({
      stage: 'review',
      status: 'pending',
      requiredArtifacts: ['round-2/consolidated.md'],
      round: 2,
    });
    const done = describeNext({ stage: 'completed', status: 'completed', round: 1 });
    expect(done.requiredArtifacts).toEqual([]);
  });
});

describe('reviewSourceArtifact: the head a review round is checked against', () => {
  const at = (path: string, createdAt: string) => art(path, null, { createdAt });
  const T1 = '2026-12-01T00:00:01.000Z';
  const T2 = '2026-12-01T00:00:02.000Z';
  const T3 = '2026-12-01T00:00:03.000Z';
  const path = (rows: Artifact[], round: number) => reviewSourceArtifact(rows, round)?.path;

  it("(a) the round's own simplify.md wins", () => {
    const rows = [at('round-2/simplify.md', T1), at('build.md', T2), at('round-1/simplify.md', T3)];
    expect(path(rows, 2)).toBe('round-2/simplify.md');
  });

  it("(b) without one, an earlier round's simplify.md registered after build.md wins", () => {
    expect(path([at('build.md', T1), at('round-1/simplify.md', T2)], 2)).toBe(
      'round-1/simplify.md',
    );
  });

  it("(c) a build.md registered after an earlier round's simplify.md wins", () => {
    expect(path([at('round-1/simplify.md', T1), at('build.md', T2)], 3)).toBe('build.md');
  });

  it('(d) only build.md returns build.md; nothing registered returns undefined', () => {
    expect(path([at('spec.md', T3), at('build.md', T1)], 2)).toBe('build.md');
    expect(reviewSourceArtifact([], 2)).toBeUndefined();
  });

  it('ignores later rounds; a tie goes to simplify.md, then the higher round', () => {
    expect(path([at('build.md', T1), at('round-3/simplify.md', T2)], 2)).toBe('build.md');
    const tied = [at('build.md', T1), at('round-1/simplify.md', T1), at('round-2/simplify.md', T1)];
    expect(path(tied, 3)).toBe('round-2/simplify.md');
  });
});

describe('reviewedHeadRefusal: a reviewed head may follow the built head by clean merges only', () => {
  const built = 'b'.repeat(40);
  const reviewed = 'r'.repeat(40);
  const clean = { ownCommits: [], editedMerges: [] };
  const refuse = (facts?: Parameters<typeof reviewedHeadRefusal>[4]) =>
    reviewedHeadRefusal(1, 'round-1/simplify.md', built, reviewed, facts);
  const changed = /simplify.md describes bbbbbbb; the code changed after the build/;

  it('allows the same head without facts, and a contained head with only clean merges', () => {
    expect(reviewedHeadRefusal(1, 'round-1/simplify.md', built, built)).toBeNull();
    expect(refuse(clean)).toBeNull();
  });

  it('refuses no built head, missing facts (not contained), or own commits', () => {
    expect(reviewedHeadRefusal(1, 'build.md', null, reviewed, clean)).toMatch(/no commit/);
    expect(refuse()).toMatch(changed);
    expect(refuse({ ...clean, ownCommits: ['c'.repeat(40)] })).toMatch(changed);
    // Git could not answer: fail closed.
    expect(refuse({ ...clean, ownCommits: undefined })).toMatch(changed);
  });

  it('refuses an edited merge, naming its short sha and files as new code', () => {
    const r = refuse({
      ...clean,
      editedMerges: [{ sha: 'm'.repeat(40), files: ['src/app.ts', 'src/b.ts'] }],
    });
    expect(r).toContain('mmmmmmm: src/app.ts, src/b.ts');
    expect(r).toContain('new code');
    expect(r).not.toContain('m'.repeat(8));
  });
});

describe('transition: authority ci runs CI before review', () => {
  const ciCtx: TransitionContext = { ...none, authority: 'ci' };
  const atCi = (extra: Partial<JobState> = {}) =>
    job('ci', 'running', {
      round: 1,
      prUrl: 'https://x/pr/1',
      prState: 'draft',
      ciStatus: 'passing',
      ciHead: 'abc',
      ...extra,
    });

  it('walks simplify -> pr -> ci -> review -> approve -> pr -> ci -> completed', () => {
    let j = job('simplify', 'running', { round: 1 });
    j = step(j, 'complete', { ...ciCtx, artifacts: simplified(1) });
    expect([j.stage, j.status, j.round]).toEqual(['pr', 'pending', 1]);
    j = step({ ...j, prUrl: 'https://x/pr/1', prState: 'draft' }, 'start');
    // The pre-review pr pass has no decision.md yet.
    j = step(j, 'complete', { ...ciCtx, artifacts: [art('pr.md')] });
    expect([j.stage, j.status]).toEqual(['ci', 'pending']);
    j = step({ ...j, ciStatus: 'passing', ciHead: 'abc' }, 'start');
    const pre = run(j, 'complete', { ...ciCtx, approved: false });
    expect(pre.patch).toEqual({ stage: 'review', status: 'pending' });
    expect(pre.events).toEqual([
      { type: 'stage.completed', payload: { stage: 'ci', round: 1, head: 'abc' } },
    ]);
    j = step({ ...j, ...pre.patch }, 'start');
    j = step(j, 'complete', {
      ...ciCtx,
      artifacts: [art('round-1/consolidated.md')],
      reviews: trio(1),
    });
    expect(j.stage).toBe('approve');
    j = step(step(j, 'start'), 'complete', { ...ciCtx, artifacts: [art('decision.md')] });
    expect(j.stage).toBe('pr');
    j = step(step(j, 'start'), 'complete', {
      ...ciCtx,
      artifacts: [art('pr.md'), art('decision.md')],
    });
    expect(j.stage).toBe('ci');
    const done = run(step(j, 'start'), 'complete', { ...ciCtx, approved: true });
    expect(done.patch).toMatchObject({ stage: 'completed', status: 'completed' });
    expect(done.events[1]?.payload).toEqual({ prUrl: 'https://x/pr/1', head: 'abc' });
    expect(completionOf('completed', done.events[1]?.payload)).toBe('ci');
  });

  it('a pre-review ci pass never completes: no approval defaults to review, a merge is refused', () => {
    expect(run(atCi(), 'complete', ciCtx).patch).toEqual({ stage: 'review', status: 'pending' });
    expect(() =>
      run(atCi({ prState: 'merged' }), 'complete', { ...ciCtx, mergedByHuman: true }),
    ).toThrow(/merged before review/);
    for (const ciStatus of ['pending', 'failing', 'none'] as const) {
      expect(() => run(atCi({ ciStatus }), 'complete', ciCtx)).toThrow(
        new RegExp(`required checks are ${ciStatus}`),
      );
    }
  });

  it('failing CI in the pre-review pass reworks with a repair, and blocks after maxCiRepairs', () => {
    const r = run(atCi({ ciStatus: 'failing' }), 'rework', { ...ciCtx, reason: 'test failed' });
    expect(r.patch).toMatchObject({ stage: 'build', ciRepairs: 1 });
    const exhausted = run(atCi({ ciStatus: 'failing', ciRepairs: 2 }), 'rework', ciCtx);
    expect(exhausted.patch).toMatchObject({ stage: 'needs-human', status: 'blocked' });
    expect(exhausted.events[0]?.payload['reason']).toBe(MAX_CI_REPAIRS_REASON);
  });

  it('local (or no authority) keeps every branch as it was', () => {
    for (const ctx of [none, { ...none, authority: 'local' as const }]) {
      expect(
        run(job('simplify', 'running', { round: 1 }), 'complete', {
          ...ctx,
          artifacts: simplified(1),
        }).patch.stage,
      ).toBe('review');
      expect(() =>
        run(job('pr', 'running', { prUrl: 'https://x/pr/1' }), 'complete', {
          ...ctx,
          artifacts: [art('pr.md')],
        }),
      ).toThrow(/no DECISION: APPROVE/);
      // `approved` means nothing without `ci`.
      expect(run(atCi(), 'complete', { ...ctx, approved: false }).patch.stage).toBe('completed');
    }
  });
});

describe('mergeDecision: workflow changes need a human', () => {
  const ok: LivePr = {
    url: 'https://github.com/acme/alpha/pull/1',
    state: 'OPEN',
    isDraft: false,
    repo: 'github.com/acme/alpha',
    isCrossRepository: false,
    baseRefName: 'main',
    headRefName: 'factory/j',
    headSha: 'abc',
    mergeable: 'MERGEABLE',
  };
  const done = {
    stage: 'completed' as const,
    repo: 'github.com/acme/alpha',
    baseBranch: 'main',
    branch: 'factory/j',
    ciStatus: 'passing' as const,
    ciHead: 'abc',
    supersededBy: null,
  };
  const facts = {
    completion: 'ci' as const,
    authorized: true,
    isReland: false,
    baseContained: true,
    baseReopens: { expected: 0, external: 0 },
    baseMove: 'external' as const,
    unaccepted: [],
    humanReview: null,
  };

  it('blocks changesWorkflows without byHuman, after head-changed and before not-authorized', () => {
    const wf = { ...facts, changesWorkflows: true, byHuman: false };
    expect(mergeDecision(done, ok, wf)).toMatchObject({
      step: 'blocked',
      code: 'workflow-changed',
    });
    expect(mergeDecision(done, ok, { ...wf, authorized: false })).toMatchObject({
      code: 'workflow-changed',
    });
    expect(mergeDecision(done, { ...ok, headSha: 'def' }, wf)).toMatchObject({
      code: 'head-changed',
    });
    // A PR GitHub already merged is only recorded, as before.
    expect(mergeDecision(done, { ...ok, state: 'MERGED' }, wf)).toMatchObject({ step: 'record' });
  });

  it('proceeds for a human, and for a diff that leaves workflows alone', () => {
    expect(mergeDecision(done, ok, { ...facts, changesWorkflows: true, byHuman: true })).toEqual({
      step: 'merge',
      head: 'abc',
    });
    expect(mergeDecision(done, ok, { ...facts, changesWorkflows: false, byHuman: false })).toEqual({
      step: 'merge',
      head: 'abc',
    });
  });

  it('touchesWorkflows matches the prefix case-insensitively and nothing else', () => {
    expect(touchesWorkflows(['.github/workflows/ci.yml'])).toBe(true);
    expect(touchesWorkflows(['src/a.ts', '.GitHub/Workflows/CI.yml'])).toBe(true);
    expect(touchesWorkflows(['.github\\workflows\\ci.yml'])).toBe(true);
    expect(
      touchesWorkflows(['.github/CODEOWNERS', 'workflows/ci.yml', 'a/.github/workflows/x']),
    ).toBe(false);
    expect(touchesWorkflows([])).toBe(false);
  });

  it('touchesWorkflows matches a link named exactly .github/workflows or .github', () => {
    for (const p of [
      '.github/workflows',
      '.github',
      '.GitHub',
      './.github/workflows',
      '.github\\workflows',
    ]) {
      expect(touchesWorkflows([p]), p).toBe(true);
    }
    for (const p of ['.github/CODEOWNERS', '.githubx', 'a/.github']) {
      expect(touchesWorkflows([p]), p).toBe(false);
    }
  });
});

describe('mergeDecision: the repository review check asks for a person', () => {
  const ok: LivePr = {
    url: 'https://github.com/acme/alpha/pull/1',
    state: 'OPEN',
    isDraft: false,
    repo: 'github.com/acme/alpha',
    isCrossRepository: false,
    baseRefName: 'main',
    headRefName: 'factory/j',
    headSha: 'abc',
    mergeable: 'MERGEABLE',
  };
  const done = {
    stage: 'completed' as const,
    repo: 'github.com/acme/alpha',
    baseBranch: 'main',
    branch: 'factory/j',
    ciStatus: 'passing' as const,
    ciHead: 'abc',
    supersededBy: null,
  };
  const facts: MergeFacts = {
    completion: 'ci',
    authorized: false,
    isReland: false,
    changesWorkflows: false,
    byHuman: false,
    baseContained: true,
    baseReopens: { expected: 0, external: 0 },
    baseMove: 'external',
    unaccepted: [],
    humanReview: null,
  };
  const asked = { required: true, reason: 'Guarded paths: infra/x' };
  const merge = { step: 'merge', head: 'abc' };

  it('null (no command declared) proceeds', () => {
    expect(mergeDecision(done, ok, { ...facts, authorized: true })).toEqual(merge);
  });

  it('an answer that no person is required proceeds', () => {
    const humanReview = { required: false, reason: 'ok' };
    expect(mergeDecision(done, ok, { ...facts, authorized: true, humanReview })).toEqual(merge);
  });

  it('required and not by a human is human-review-required, with the reason', () => {
    expect(mergeDecision(done, ok, { ...facts, humanReview: asked })).toEqual({
      step: 'blocked',
      code: 'human-review-required',
      reason: "github.com/acme/alpha asks for a person's review: Guarded paths: infra/x",
    });
  });

  it('required and by a human goes on to the next rule', () => {
    const human = { ...facts, authorized: true, byHuman: true, humanReview: asked };
    expect(mergeDecision(done, ok, human)).toEqual(merge);
    expect(mergeDecision(done, { ...ok, mergeable: 'CONFLICTING' }, human)).toMatchObject({
      step: 'reland',
    });
  });

  it('the mergeRepos opt-in does not lift it', () => {
    expect(
      mergeDecision(done, ok, { ...facts, authorized: true, humanReview: asked }),
    ).toMatchObject({ step: 'blocked', code: 'human-review-required' });
  });

  it('a missing answer is blocked with its own reason', () => {
    const humanReview = { required: true, reason: 'the review check has not run for this head' };
    expect(mergeDecision(done, ok, { ...facts, authorized: true, humanReview })).toMatchObject({
      code: 'human-review-required',
      reason: expect.stringContaining('the review check has not run for this head') as string,
    });
  });

  it('earlier gates still win, for a human click too', () => {
    for (const byHuman of [false, true]) {
      const f = { ...facts, authorized: true, byHuman, humanReview: asked };
      expect(mergeDecision(done, { ...ok, headSha: 'def' }, f)).toMatchObject({
        code: 'head-changed',
      });
      expect(
        mergeDecision(done, ok, { ...f, unaccepted: [{ id: 'shot', state: 'pending' }] }),
      ).toMatchObject({
        code: 'awaiting-acceptance',
      });
      expect(mergeDecision({ ...done, ciHead: null }, ok, f)).toMatchObject({
        code: 'no-ci-evidence',
      });
    }
    // After workflow-changed, before not-authorized.
    expect(
      mergeDecision(done, ok, { ...facts, changesWorkflows: true, humanReview: asked }),
    ).toMatchObject({ code: 'workflow-changed' });
    const at = (code: (typeof MERGE_BLOCKS)[number]) => MERGE_BLOCKS.indexOf(code);
    expect(at('human-review-required')).toBe(at('workflow-changed') + 1);
    expect(at('not-authorized')).toBe(at('human-review-required') + 1);
  });
});

describe('mergeDecision: the verified head must contain the current base', () => {
  const ok: LivePr = {
    url: 'https://github.com/acme/alpha/pull/1',
    state: 'OPEN',
    isDraft: false,
    repo: 'github.com/acme/alpha',
    isCrossRepository: false,
    baseRefName: 'main',
    headRefName: 'factory/j',
    headSha: 'abc',
    mergeable: 'MERGEABLE',
  };
  const done = {
    stage: 'completed' as const,
    repo: 'github.com/acme/alpha',
    baseBranch: 'main',
    branch: 'factory/j',
    ciStatus: 'passing' as const,
    ciHead: 'abc',
    supersededBy: null,
  };
  const facts = {
    completion: 'ci' as const,
    authorized: true,
    isReland: false,
    changesWorkflows: false,
    byHuman: false,
    baseContained: true as boolean | null,
    baseReopens: { expected: 0, external: 0 },
    baseMove: 'external' as BaseMoveKind,
    unaccepted: [],
    humanReview: null,
  };
  const moved = { ...facts, baseContained: false };

  it('merges a contained base, reopens a moved one, and waits on no answer', () => {
    expect(mergeDecision(done, ok, facts)).toEqual({ step: 'merge', head: 'abc' });
    expect(mergeDecision(done, ok, moved)).toMatchObject({ step: 'base-moved' });
    expect(mergeDecision(done, ok, { ...facts, baseContained: null })).toMatchObject({
      step: 'wait',
    });
  });

  it('lets every earlier refusal, a conflict, and a recorded merge win over a moved base', () => {
    expect(mergeDecision(done, { ...ok, mergeable: 'CONFLICTING' }, moved)).toMatchObject({
      step: 'reland',
    });
    expect(
      mergeDecision(done, { ...ok, mergeable: 'CONFLICTING' }, { ...moved, isReland: true }),
    ).toMatchObject({ code: 'second-conflict' });
    expect(mergeDecision(done, { ...ok, mergeable: 'UNKNOWN' }, moved)).toMatchObject({
      step: 'wait',
    });
    expect(mergeDecision(done, { ...ok, headSha: 'def' }, moved)).toMatchObject({
      code: 'head-changed',
    });
    expect(mergeDecision(done, ok, { ...moved, changesWorkflows: true })).toMatchObject({
      code: 'workflow-changed',
    });
    expect(mergeDecision(done, ok, { ...moved, authorized: false })).toMatchObject({
      code: 'not-authorized',
    });
    expect(mergeDecision({ ...done, supersededBy: 'job-2' }, ok, moved)).toMatchObject({
      code: 'superseded',
    });
    expect(mergeDecision(done, { ...ok, repo: 'github.com/acme/beta' }, moved)).toMatchObject({
      code: 'wrong-repository',
    });
    expect(mergeDecision(done, { ...ok, baseRefName: 'dev' }, moved)).toMatchObject({
      code: 'wrong-base',
    });
    expect(mergeDecision(done, { ...ok, headRefName: 'x' }, moved)).toMatchObject({
      code: 'wrong-head-branch',
    });
    expect(mergeDecision(done, { ...ok, state: 'MERGED' }, moved)).toMatchObject({
      step: 'record',
    });
  });

  it('blocks base-moving at the reopen bound, a step only a person takes', () => {
    expect(MAX_BASE_REOPENS).toBe(2);
    expect(MAX_EXPECTED_BASE_REOPENS).toBeGreaterThan(MAX_BASE_REOPENS);
    expect(Number.isFinite(MAX_EXPECTED_BASE_REOPENS)).toBe(true);
    expect(personMergeStep('base-moving', 'job-1', '0001')).toContain('job-1');
    expect(personMergeStep('reopen-refused', 'job-1', '0001')).toBeNull();
  });

  const after = (expected: number, external: number, baseMove: BaseMoveKind) =>
    mergeDecision(done, ok, { ...moved, baseReopens: { expected, external }, baseMove });

  it('two external moves reopen; the third is base-moving, named external', () => {
    expect(after(0, 0, 'external')).toEqual({
      step: 'base-moved',
      kind: 'external',
      reason: 'main moved after CI passed on abc',
    });
    expect(after(0, 1, 'external')).toMatchObject({ step: 'base-moved', kind: 'external' });
    const third = after(0, 2, 'external');
    expect(third).toMatchObject({ step: 'blocked', code: 'base-moving' });
    expect(third.step === 'blocked' && third.reason).toBe(
      'main moved after CI passed on abc, and the job was already reopened 2 times for base moves orch did not make (external)',
    );
  });

  it("expected moves reopen up to the larger bound, then base-moving, named orch's own merges", () => {
    for (let n = 0; n < MAX_EXPECTED_BASE_REOPENS; n++) {
      expect(after(n, 0, 'expected'), String(n)).toMatchObject({
        step: 'base-moved',
        kind: 'expected',
      });
    }
    const last = after(MAX_EXPECTED_BASE_REOPENS, 0, 'expected');
    expect(last).toMatchObject({ step: 'blocked', code: 'base-moving' });
    expect(last.step === 'blocked' && last.reason).toBe(
      `main moved after CI passed on abc, and the job was already reopened ${String(MAX_EXPECTED_BASE_REOPENS)} times for orch's own merges (expected)`,
    );
  });

  it('each kind spends only its own budget', () => {
    // Expected reopens leave the external budget alone, and the other way round.
    expect(after(MAX_EXPECTED_BASE_REOPENS - 1, 0, 'external')).toMatchObject({
      step: 'base-moved',
      kind: 'external',
    });
    expect(after(MAX_EXPECTED_BASE_REOPENS - 1, MAX_BASE_REOPENS - 1, 'external')).toMatchObject({
      step: 'base-moved',
    });
    expect(after(0, MAX_BASE_REOPENS, 'expected')).toMatchObject({
      step: 'base-moved',
      kind: 'expected',
    });
    expect(after(MAX_EXPECTED_BASE_REOPENS - 1, MAX_BASE_REOPENS, 'expected')).toMatchObject({
      step: 'base-moved',
    });
    expect(after(MAX_EXPECTED_BASE_REOPENS - 1, MAX_BASE_REOPENS, 'external')).toMatchObject({
      code: 'base-moving',
    });
  });
});

describe('reopenForBase: completed back to pr for a moved base', () => {
  const job = {
    stage: 'completed' as Stage,
    status: 'completed' as Status,
    prState: 'ready' as 'ready' | 'draft' | 'merged' | 'closed' | null,
    supersededBy: null as string | null,
    ciHead: 'abc',
  };
  const ctx = { reason: 'main moved', mergeHead: 'def', baseSha: '123', kind: 'external' as const };

  it('moves a CI-completed job with an open PR to pr/pending with one job.reopened', () => {
    const r = reopenForBase(job, 'ci', ctx);
    expect(r.patch).toEqual({ stage: 'pr', status: 'pending', completedAt: null });
    expect(r.events).toEqual([
      {
        type: 'job.reopened',
        payload: {
          reason: 'main moved',
          fromHead: 'abc',
          mergeHead: 'def',
          baseSha: '123',
          kind: 'external',
        },
      },
    ]);
    expect(reopenForBase(job, 'ci', { ...ctx, kind: 'expected' }).events[0]?.payload).toMatchObject(
      { kind: 'expected' },
    );
  });

  it('refuses a job not completed, closed out by a human, superseded, or without an open PR', () => {
    expect(() => reopenForBase({ ...job, stage: 'ci', status: 'pending' }, null, ctx)).toThrow(
      WorkflowError,
    );
    expect(() => reopenForBase(job, 'human', ctx)).toThrow(WorkflowError);
    expect(() => reopenForBase({ ...job, supersededBy: 'job-2' }, 'ci', ctx)).toThrow(
      WorkflowError,
    );
    for (const prState of ['merged', 'closed', null] as const) {
      expect(() => reopenForBase({ ...job, prState }, 'ci', ctx), String(prState)).toThrow(
        WorkflowError,
      );
    }
  });

  it('is not an action orch job transition can reach', () => {
    expect(ACTIONS as readonly string[]).not.toContain('reopen');
    expect(ACTIONS.some((a) => a.includes('reopen'))).toBe(false);
  });
});

describe('baseMoveKind: whether every first-parent commit the base gained is a verified orch merge', () => {
  // The base gained two orch merges M1 and M2 (first parents), each bringing a PR commit (P1, P2)
  // as its second parent; `old` is the base ciHead already contains.
  const commits = [
    { sha: 'P1', parents: ['old'] },
    { sha: 'M1', parents: ['old', 'P1'] },
    { sha: 'P2', parents: ['old'] },
    { sha: 'M2', parents: ['M1', 'P2'] },
  ];
  const gain = { commits, aheadBy: 4 };

  it('is expected when every first-parent commit is verified, whatever the second parents are', () => {
    expect(baseMoveKind(gain, new Set(['M1', 'M2']))).toBe('expected');
  });

  it('is external for an unmatched first-parent commit, an unread list, or a truncated one', () => {
    expect(baseMoveKind(gain, new Set(['M2']))).toBe('external');
    expect(baseMoveKind(gain, new Set())).toBe('external');
    expect(baseMoveKind(null, new Set(['M1', 'M2']))).toBe('external');
    expect(baseMoveKind({ commits, aheadBy: 300 }, new Set(['M1', 'M2']))).toBe('external');
    expect(baseMoveKind({ commits: [], aheadBy: 0 }, new Set())).toBe('external');
    // A person pushed H on top of an orch merge.
    const pushed = { commits: [...commits, { sha: 'H', parents: ['M2'] }], aheadBy: 5 };
    expect(baseMoveKind(pushed, new Set(['M1', 'M2']))).toBe('external');
  });
});

describe('personMergeStep: merge refusals only a person can lift', () => {
  it('maps exactly the person-liftable codes to a step, each a merge block', () => {
    const person = MERGE_BLOCKS.filter((code) => personMergeStep(code, 'job-1', '0001') !== null);
    expect([...person].sort()).toEqual(
      [
        'awaiting-acceptance',
        'head-changed',
        'human-review-required',
        'not-authorized',
        'pr-closed',
        'pr-draft',
        'second-conflict',
        'base-moving',
        'workflow-changed',
      ].sort(),
    );
    for (const code of person) {
      const step = personMergeStep(code, 'job-1', '0001');
      expect(step, code).toContain('job-1');
      expect(step, code).not.toContain('tries again');
    }
  });

  it('names Merge on the dashboard for workflow-changed', () => {
    expect(personMergeStep('workflow-changed', 'job-1', '0001')).toContain(
      'Merge on the dashboard (orch ui)',
    );
  });

  it('names Merge on the dashboard, the job address, and the reason for human-review-required', () => {
    const step = personMergeStep(
      'human-review-required',
      'job-1',
      '0001',
      'Guarded paths: infra/x',
    );
    expect(step).toContain('Merge on the dashboard');
    expect(step).toContain('#/jobs/job-1');
    expect(step).toContain("the repository's review check");
    expect(step?.endsWith('Guarded paths: infra/x')).toBe(true);
  });

  it('a reason changes no other step', () => {
    for (const code of MERGE_BLOCKS.filter((c) => c !== 'human-review-required')) {
      expect(personMergeStep(code, 'job-1', '0001', 'some reason'), code).toBe(
        personMergeStep(code, 'job-1', '0001'),
      );
    }
  });

  it('gives no step for any other code', () => {
    for (const code of [
      'github-refused',
      'merge-no-answer',
      'conflict',
      'toString',
      'needs-human',
    ]) {
      expect(personMergeStep(code, 'job-1', '0001'), code).toBeNull();
    }
  });
});

describe('endsRun: only run-wide outcomes end the queue', () => {
  const NO: RunFacts = { wholeQueue: false, transient: false, afterClaudeFailure: false };
  /** The answer in a single-repository session and in a whole-queue one. */
  const both = (code: string | undefined, f: Partial<RunFacts> = {}): [boolean, boolean] => [
    endsRun(code, { ...NO, ...f, wholeQueue: false }),
    endsRun(code, { ...NO, ...f, wholeQueue: true }),
  ];

  it('names the always run-wide codes and the conditional ones', () => {
    expect(RUN_ENDING_CODES).toEqual([
      'usage-limit',
      'api-unreachable',
      'orch-rebuilt',
      'database-newer',
      'bad-config',
      'claude-signed-out',
    ]);
    expect(REPO_ENDING_CODES).toEqual(['github-unreadable', 'checkout-timeout']);
    expect(TICKET_ENDING_CODES).toEqual(['github-refused', 'merge-no-answer', 'claude-failed']);
  });

  it.each([
    // code, facts, [single repository, whole queue]
    ['usage-limit', {}, [true, true]],
    ['api-unreachable', {}, [true, true]],
    ['orch-rebuilt', {}, [true, true]],
    ['database-newer', {}, [true, true]],
    ['bad-config', {}, [true, true]],
    ['claude-signed-out', {}, [true, true]],
    ['claude-signed-out', { transient: true, afterClaudeFailure: true }, [true, true]],
    ['merge-no-answer', {}, [false, false]],
    ['merge-no-answer', { transient: true, afterClaudeFailure: true }, [false, false]],
    ['github-refused', {}, [false, false]],
    ['github-refused', { afterClaudeFailure: true }, [false, false]],
    ['github-refused', { transient: true }, [true, true]],
    ['github-unreadable', {}, [true, false]],
    ['github-unreadable', { transient: true, afterClaudeFailure: true }, [true, false]],
    ['checkout-timeout', {}, [true, false]],
    ['checkout-timeout', { transient: true, afterClaudeFailure: true }, [true, false]],
    ['claude-failed', {}, [false, false]],
    ['claude-failed', { transient: true }, [false, false]],
    ['claude-failed', { afterClaudeFailure: true }, [true, true]],
  ] as [string, Partial<RunFacts>, [boolean, boolean]][])('%s with %o', (code, f, ends) => {
    expect(both(code, f)).toEqual(ends);
  });

  it('the always run-wide codes end the run whatever the facts', () => {
    for (const code of RUN_ENDING_CODES) {
      expect(both(code, { transient: true, afterClaudeFailure: true })).toEqual([true, true]);
    }
  });

  it('every other code, or none, continues whatever the facts', () => {
    for (const code of [
      'ticket-open',
      'unverified-merge',
      'no-progress',
      'conflict',
      'workflow-changed',
      'some-code-added-later',
      undefined,
    ]) {
      expect(both(code), String(code)).toEqual([false, false]);
      expect(both(code, { transient: true, afterClaudeFailure: true })).toEqual([false, false]);
    }
  });
});

describe('transientGitHubError: a failure that passes, biased toward refusal', () => {
  it.each([
    ['HTTP 500', 'gh pr merge failed: HTTP 500: Internal Server Error'],
    ['HTTP 502', 'gh: HTTP 502: Bad Gateway (https://api.github.com/graphql)'],
    ['HTTP 503', 'gh pr view failed: HTTP 503: Service Unavailable'],
    ['HTTP 504', 'HTTP 504: Gateway Timeout'],
    ['GraphQL (ticket 0157)', 'GraphQL: Something went wrong while executing your query'],
    ['timed out', 'shim: timed out'],
    ['timeout', 'context deadline exceeded (Client.Timeout exceeded while awaiting headers)'],
    [
      'connection reset',
      'read tcp 10.0.0.2:5123->140.82.112.6:443: read: connection reset by peer',
    ],
    ['connection refused', 'dial: connection refused'],
    ['dial tcp', 'Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: connect'],
    ['no such host', 'lookup api.github.com: no such host'],
    ['i/o timeout', 'read udp 10.0.0.2:53: i/o timeout'],
    ['TLS handshake timeout', 'net/http: TLS handshake timeout'],
    ['error connecting to', 'error connecting to api.github.com'],
  ])('transient: %s', (_name, message) => {
    expect(transientGitHubError(message)).toBe(true);
  });

  it.each([
    ['merge rule', 'GraphQL: Repository rule violations found (mergePullRequest)'],
    ['branch protection', 'GraphQL: Base branch policy prohibits the merge. (mergePullRequest)'],
    ['protected branch', 'Protected branch update failed for refs/heads/main.'],
    ['required status', 'Required status check "test" is expected.'],
    [
      'permission',
      'GraphQL: jon does not have the correct permissions to execute `MergePullRequest`',
    ],
    ['head mismatch', 'GraphQL: Head branch was modified. Review and try the merge again.'],
    ['match-head-commit', 'gh: --match-head-commit refused: the head moved'],
    [
      'not mergeable',
      'Pull request #12 is not mergeable: the merge commit cannot be cleanly created.',
    ],
    ['HTTP 401', 'HTTP 401: Bad credentials'],
    ['HTTP 403', 'HTTP 403: Resource not accessible by integration'],
    ['HTTP 404', 'gh: Not Found (HTTP 404)'],
    ['HTTP 422', 'HTTP 422: Validation Failed'],
    ['API rate limit', 'HTTP 403: API rate limit exceeded for user ID 1.'],
    [
      'secondary rate limit',
      'You have exceeded a secondary rate limit. Please wait a few minutes.',
    ],
    ['unknown', 'shim: simulated failure'],
    ['empty', ''],
  ])('refusal: %s', (_name, message) => {
    expect(transientGitHubError(message)).toBe(false);
  });

  it('a refusal pattern wins over a transient one in the same message', () => {
    expect(transientGitHubError('HTTP 502 Bad Gateway, then: Head branch was modified')).toBe(
      false,
    );
    expect(
      transientGitHubError('Something went wrong: API rate limit exceeded (request timed out)'),
    ).toBe(false);
    expect(transientGitHubError('HTTP 403: timeout while checking permissions')).toBe(false);
  });
});

describe('needs-human choices (escalate --choice)', () => {
  it('parses kinds, the resume stage, and trimmed labels in order', () => {
    expect(parseChoices(undefined)).toBeUndefined();
    expect(parseChoices([])).toBeUndefined();
    expect(
      parseChoices([
        'resume:approve=Approve as is',
        'cancel= Drop it ',
        'rework=Build again',
        'review=Review again',
        'accept-delivery=Close it out',
      ]),
    ).toEqual([
      { kind: 'resume', to: 'approve', label: 'Approve as is' },
      { kind: 'cancel', label: 'Drop it' },
      { kind: 'rework', label: 'Build again' },
      { kind: 'review', label: 'Review again' },
      { kind: 'accept-delivery', label: 'Close it out' },
    ]);
    // A label may itself contain = and :.
    expect(parseChoices(['resume:ci=Retry: a=b'])).toEqual([
      { kind: 'resume', to: 'ci', label: 'Retry: a=b' },
    ]);
    expect(parseChoices(['retrigger-ci=Re-trigger CI'])).toEqual([
      { kind: 'retrigger-ci', label: 'Re-trigger CI' },
    ]);
    // Ticket 0365: duplicate names the ticket that already did the work.
    expect(parseChoices(['duplicate:0208=Close it'])).toEqual([
      { kind: 'duplicate', of: 208, label: 'Close it' },
    ]);
  });

  it.each([
    ['an unknown kind', ['merge=Ship it']],
    ['no =', ['cancel']],
    ['resume with no stage', ['resume=Go on']],
    ['resume:needs-human', ['resume:needs-human=Wait']],
    ['resume:completed', ['resume:completed=Done']],
    ['resume to an unknown stage', ['resume:deploy=Deploy']],
    ['a stage on another kind', ['cancel:build=Drop']],
    ['a stage on retrigger-ci', ['retrigger-ci:ci=Again']],
    ['duplicate with no ticket', ['duplicate=Close it']],
    ['duplicate of a non-number', ['duplicate:abc=x']],
    ['duplicate of ticket 0', ['duplicate:0=x']],
    ['a ticket on another kind', ['cancel:0208=x']],
    ['a blank label', ['cancel=   ']],
    ['a duplicate label', ['cancel=Same', 'rework=Same']],
    ['an over-long label', [`cancel=${'x'.repeat(121)}`]],
    ['a control character', ['cancel=Drop\u001b[31m it']],
    ['more than five', ['rework=a', 'rework=b', 'rework=c', 'rework=d', 'rework=e', 'rework=f']],
  ])('refuses %s with a UsageError', (_name, values) => {
    expect(() => parseChoices(values)).toThrow(UsageError);
  });

  it('accepts a 120-character label', () => {
    expect(parseChoices([`cancel=${'x'.repeat(120)}`])?.[0]?.label).toHaveLength(120);
  });

  const ctx = (choices: string[]): TransitionContext => ({
    artifacts: [],
    reviews: [],
    reason: 'r',
    choices: parseChoices(choices),
  });

  it('records the choices on job.blocked, and the default ones without them', () => {
    const r = transition(
      job('approve', 'running'),
      'escalate',
      ctx(['resume:approve=Approve as is']),
    );
    expect(r.events[0]?.payload).toEqual({
      from: 'approve',
      reason: 'r',
      choices: [{ kind: 'resume', to: 'approve', label: 'Approve as is' }],
    });
    const plain = transition(job('approve', 'running'), 'escalate', { artifacts: [], reviews: [] });
    expect(plain.events[0]?.payload['choices']).toEqual([
      { kind: 'resume', to: 'approve', label: 'Retry approve' },
      { kind: 'cancel', label: 'Cancel' },
    ]);
  });

  it.each(['approve', 'spec', 'review', 'simplify'])(
    'refuses a fast job escalating with resume:%s, naming the fast resume targets',
    (stage) => {
      const fast = job('build', 'running', { mode: 'fast' });
      expect(() => transition(fast, 'escalate', ctx([`resume:${stage}=Go`]))).toThrow(
        /fast job resumes only to build, pr, ci, completed/,
      );
      expect(() => transition(fast, 'escalate', ctx([`resume:${stage}=Go`]))).toThrow(
        WorkflowError,
      );
    },
  );

  it.each(['build', 'ci'])('lets a fast job offer resume:%s', (stage) => {
    const fast = job('build', 'running', { mode: 'fast' });
    const r = transition(fast, 'escalate', ctx([`resume:${stage}=Go`, 'cancel=Drop']));
    expect(r.events[0]?.payload['choices']).toEqual([
      { kind: 'resume', to: stage, label: 'Go' },
      { kind: 'cancel', label: 'Drop' },
    ]);
  });

  it('lets a full job offer resume:approve', () => {
    const r = transition(
      job('approve', 'running', { mode: 'full' }),
      'escalate',
      ctx(['resume:approve=Go']),
    );
    expect(r.patch).toMatchObject({ stage: 'needs-human', status: 'blocked' });
  });
});

describe('escalations record the default choices (ticket 0132)', () => {
  const labels = (reason: string) =>
    (
      run(job('ci', 'running'), 'escalate', { ...none, reason }).events[0]?.payload['choices'] as {
        label: string;
      }[]
    ).map((c) => c.label);

  it.each([
    [
      'a gate escalate from orch gh ci naming resume --to ci',
      'CI is broken. Not a code defect: a human re-runs the workflow or fixes CI, then resumes --to ci.',
      ['Retry ci', 'Cancel'],
    ],
    ['recovery exhausted', `${RECOVERY_EXHAUSTED_REASON}: gh failed`, ['Retry ci', 'Cancel']],
    [
      'a reason naming the verification policy',
      'verification policy needs human acceptance',
      ['Retry ci', 'Accept policy', 'Cancel'],
    ],
    [
      'a gate escalate naming another stage first',
      'the branch changed outside the job (resume --to pr re-pushes; resume --to ci re-reads checks)',
      ['Retry pr', 'Retry ci', 'Cancel'],
    ],
  ])('%s', (_what, reason, expected) => {
    expect(labels(reason)).toEqual(expected);
  });
});

describe('ciCarriesThroughIntegration: one clean base merge carries the CI pass (ticket 0173)', () => {
  const passing = { ciStatus: 'passing', ciHead: 'aaa' } as const;
  const row = (
    id: number,
    extra: Partial<Parameters<typeof ciCarriesThroughIntegration>[2][0]>,
  ) => ({
    id,
    status: 'merged' as const,
    fromHead: 'aaa',
    resultHead: 'bbb',
    material: [] as string[],
    ...extra,
  });

  it('one merged, material-free row from ciHead to HEAD carries', () => {
    expect(ciCarriesThroughIntegration(passing, 'bbb', [row(1, {})])).toBe(true);
  });

  it('up-to-date rows after it do not break the carry', () => {
    const later = row(2, { status: 'up-to-date', fromHead: 'bbb' });
    expect(ciCarriesThroughIntegration(passing, 'bbb', [later, row(1, {})])).toBe(true);
  });

  it.each([
    ['CI is not passing', { ciStatus: 'failing', ciHead: 'aaa' } as const, 'bbb', [row(1, {})]],
    ['CI was never observed', { ciStatus: null, ciHead: null }, 'bbb', [row(1, {})]],
    ['no integration is recorded', passing, 'bbb', []],
    ['the merge has edits inside it', passing, 'bbb', [row(1, { material: ['src/app.ts'] })]],
    ['fromHead is not ciHead', passing, 'bbb', [row(1, { fromHead: 'zzz' })]],
    ['resultHead is not HEAD', passing, 'ccc', [row(1, {})]],
    ['the row is not merged', passing, 'bbb', [row(1, { status: 'interrupted' })]],
    [
      'two merged rows follow ciHead',
      passing,
      'ccc',
      [row(2, { fromHead: 'bbb', resultHead: 'ccc' }), row(1, {})],
    ],
    [
      'a conflict followed the merge',
      passing,
      'bbb',
      [row(2, { status: 'conflict', fromHead: 'bbb', resultHead: null }), row(1, {})],
    ],
  ])('does not carry when %s', (_what, j, head, rows) => {
    expect(ciCarriesThroughIntegration(j, head, rows)).toBe(false);
  });
});
