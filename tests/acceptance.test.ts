/**
 * Acceptance items, the pure rules (ticket 0376): the ticket section's parser, the per-kind file
 * rules, the digest, each item's state for a head, and the three workflow rules that read them
 * (`pr` completion, `mergeDecision`, `reopenForRejection`).
 */
import { describe, expect, it } from 'vitest';

import {
  type AcceptanceFile,
  acceptanceOf,
  answerProblem,
  awaitingMerge,
  awaitingStep,
  awaitingText,
  digestOf,
  expectedPaths,
  fileProblem,
  parseAcceptanceItems,
  unaccepted,
  viewHead,
} from '../src/core/acceptance.ts';
import { ValidationError, WorkflowError } from '../src/core/errors.ts';
import { validateFields } from '../src/core/tickets.ts';
import {
  type LivePr,
  mergeDecision,
  type MergeFacts,
  personMergeStep,
  endsRun,
  reopenForRejection,
  transition,
} from '../src/core/workflow.ts';
import type { Artifact } from '../src/storage/schema.ts';

const BODY = [
  '## What',
  '',
  '- [ ] A box that stays a box',
  '',
  '## Acceptance items',
  '',
  "- screenshot: Accept the dashboard's empty state in light and dark",
  '- video: The export flow, start to finish',
  '- document README.md: Is this wording right for new users?',
  '- question: Should the default be opt-in: yes or no?',
  '- artifact report.pdf: The generated report',
  '',
  '## Notes',
  '',
  '- not an item',
].join('\n');

describe('the ticket section', () => {
  it('parses all five kinds in order, with targets only where a kind takes one', () => {
    expect(parseAcceptanceItems(BODY)).toEqual([
      {
        kind: 'screenshot',
        target: null,
        instruction: "Accept the dashboard's empty state in light and dark",
      },
      { kind: 'video', target: null, instruction: 'The export flow, start to finish' },
      {
        kind: 'document',
        target: 'README.md',
        instruction: 'Is this wording right for new users?',
      },
      { kind: 'question', target: null, instruction: 'Should the default be opt-in: yes or no?' },
      { kind: 'artifact', target: 'report.pdf', instruction: 'The generated report' },
    ]);
  });

  it('reads no items without the section, and ignores a heading inside a code fence', () => {
    expect(parseAcceptanceItems('## What\n\n- [ ] a box\n')).toEqual([]);
    expect(parseAcceptanceItems('```\n## Acceptance items\n- nope\n```\n')).toEqual([]);
  });

  const section = (line: string) => `intro\n\n## Acceptance items\n\n${line}\n`;
  it.each([
    ['- poem: Read it', /line 5 \("- poem: Read it"\): unknown kind "poem"/],
    ['- document: Read the README', /line 5 .*a document item names the repository file/],
    ['- artifact: The report', /line 5 .*an artifact item names its file/],
    ['- screenshot shot.png: Look', /line 5 .*a screenshot item takes no target/],
    ['- question:', /line 5 .*the instruction is empty/],
    ['- question:   ', /line 5 .*the instruction is empty/],
    ['- [ ] screenshot: Look', /line 5 .*not a task box/],
    ['- [x] screenshot: Look', /line 5 .*not a task box/],
    ['- document ../secret.md: Read', /line 5 .*not a repository-relative file path/],
    ['- document /etc/passwd: Read', /line 5 .*not a repository-relative file path/],
    ['- artifact report: Look', /line 5 .*not a file name with an extension/],
    ['- artifact a/b.pdf: Look', /line 5 .*not a file name with an extension/],
    ['some prose', /line 5 .*not an item line/],
  ])('refuses %j naming the line', (line, why) => {
    expect(() => parseAcceptanceItems(section(line))).toThrow(ValidationError);
    expect(() => parseAcceptanceItems(section(line))).toThrow(why);
  });

  it('refuses a multi-line instruction, an empty section, and a second section', () => {
    expect(() => parseAcceptanceItems(section('- question: first line\n  and a second'))).toThrow(
      /line 6 \("and a second"\): an instruction is one line/,
    );
    expect(() => parseAcceptanceItems('## Acceptance items\n\n## Notes\n')).toThrow(
      /line 1 .*the section has no item/,
    );
    expect(() =>
      parseAcceptanceItems(`${section('- question: a?')}\n## Acceptance items\n`),
    ).toThrow(/the section appears twice/);
  });

  it('is checked wherever a ticket body is written, and only when one is', () => {
    expect(() => {
      validateFields({ body: section('- poem: no') }, []);
    }).toThrow(/unknown kind/);
    validateFields({ body: BODY }, []);
    validateFields({ title: 'No body given' }, []);
  });
});

const item = (kind: string, target: string | null = null) =>
  ({ id: 'a1', kind, target }) as Parameters<typeof fileProblem>[0];

describe('files per kind', () => {
  it('names where each kind is written', () => {
    expect(expectedPaths(item('question'))).toEqual([
      'acceptance/a1/answer.md (## Proposed answer, ## Evidence)',
    ]);
    expect(expectedPaths(item('document', 'docs/guide.md'))[0]).toContain('acceptance/a1/guide.md');
    expect(expectedPaths(item('video'))).toHaveLength(2);
  });

  it('allows only the names a kind takes', () => {
    expect(fileProblem(item('screenshot'), 'light.png')).toBeNull();
    expect(fileProblem(item('screenshot'), 'dark.WEBP')).toBeNull();
    expect(fileProblem(item('screenshot'), 'shot.gif')).toMatch(/a screenshot is a \.png/);
    expect(fileProblem(item('screenshot'), '../x.png')).toMatch(/not a plain file name/);
    expect(fileProblem(item('video'), 'run.mp4')).toBeNull();
    expect(fileProblem(item('video'), 'transcript.md')).toBeNull();
    expect(fileProblem(item('video'), 'run.mov')).toMatch(/a video is a \.mp4 or \.webm/);
    expect(fileProblem(item('video'), 'again.webm', ['run.mp4', 'transcript.md'])).toMatch(
      /already has the recording run\.mp4/,
    );
    expect(fileProblem(item('document', 'docs/guide.md'), 'guide.md')).toBeNull();
    expect(fileProblem(item('document', 'docs/guide.md'), 'other.md')).toMatch(/keeps its name/);
    expect(fileProblem(item('question'), 'answer.md')).toBeNull();
    expect(fileProblem(item('question'), 'reply.md')).toMatch(/answered in answer\.md/);
    expect(fileProblem(item('artifact', 'report.pdf'), 'report.pdf')).toBeNull();
    expect(fileProblem(item('artifact', 'report.pdf'), 'report.html')).toMatch(/named by the item/);
  });

  it('a question answer needs both headings', () => {
    expect(answerProblem('## Proposed answer\n\nyes\n\n## Evidence\n\nlogs\n')).toBeNull();
    expect(answerProblem('## Proposed answer\n\nyes\n')).toMatch(/"Evidence"/);
    expect(answerProblem('yes')).toMatch(/"Proposed answer", "Evidence"/);
  });
});

const declared = (items: Record<string, unknown>[]) => ({
  id: 1,
  type: 'acceptance.declared',
  payload: { items },
  actor: null,
  createdAt: 't0',
});
const proposed = (id: number, it: Record<string, unknown>) => ({
  id,
  type: 'acceptance.proposed',
  payload: { item: it },
  actor: 's',
  createdAt: 't1',
});
const decided = (id: number, decision: string, digest: string, over = {}) => ({
  id,
  type: 'acceptance.decided',
  payload: { item: 'a1', decision, digest, head: 'H1', note: null, source: 'dashboard', ...over },
  actor: 'dashboard',
  createdAt: `t${String(id)}`,
});
const file = (path: string, sha256: string, head: string): AcceptanceFile => ({
  path,
  sha256,
  bytes: 3,
  head,
});
const SHOT = declared([{ id: 'a1', kind: 'screenshot', target: null, instruction: 'Look' }]);

describe('state of an item for a head', () => {
  const light = file('acceptance/a1/light.png', 'aa', 'H1');
  const d1 = digestOf([light]);

  it('is missing until its file set is complete and registered at that head', () => {
    const state = (files: AcceptanceFile[], head: string | null) =>
      acceptanceOf([SHOT], files, head)[0]?.state;
    expect(state([], 'H1')).toBe('missing');
    expect(state([light], 'H1')).toBe('pending');
    expect(state([light], 'H2')).toBe('missing');
    expect(state([light], null)).toBe('missing');
    // One file of the item left at the old head: the item is not produced for the new one.
    const dark = file('acceptance/a1/dark.png', 'bb', 'H2');
    expect(state([light, dark], 'H2')).toBe('missing');
    // A video needs exactly one recording and its transcript.
    const video = declared([{ id: 'a1', kind: 'video', target: null, instruction: 'Watch' }]);
    const run = file('acceptance/a1/run.mp4', 'cc', 'H1');
    expect(acceptanceOf([video], [run], 'H1')[0]?.state).toBe('missing');
    expect(
      acceptanceOf([video], [run, file('acceptance/a1/transcript.md', 'dd', 'H1')], 'H1')[0]?.state,
    ).toBe('pending');
  });

  it('is accepted or rejected only by the newest decision, for the same digest', () => {
    const state = (events: Parameters<typeof acceptanceOf>[0], files = [light], head = 'H1') =>
      acceptanceOf(events, files, head)[0]?.state;
    expect(state([SHOT, decided(2, 'accept', d1)])).toBe('accepted');
    expect(state([SHOT, decided(2, 'reject', d1)])).toBe('rejected');
    expect(state([SHOT, decided(2, 'accept', d1), decided(3, 'reject', d1)])).toBe('rejected');
    expect(state([SHOT, decided(2, 'reject', d1), decided(3, 'accept', d1)])).toBe('accepted');
  });

  it('a new head keeps an acceptance for the same bytes, and asks again for other bytes', () => {
    const accepted = [SHOT, decided(2, 'accept', d1)];
    const same = file('acceptance/a1/light.png', 'aa', 'H2');
    const other = file('acceptance/a1/light.png', 'ee', 'H2');
    expect(acceptanceOf(accepted, [same], 'H2')[0]?.state).toBe('accepted');
    expect(acceptanceOf(accepted, [other], 'H2')[0]?.state).toBe('stale');
    // Not registered again for the new head.
    expect(acceptanceOf(accepted, [light], 'H2')[0]?.state).toBe('missing');
    // New evidence after a rejection waits for a first look, it is not stale.
    expect(acceptanceOf([SHOT, decided(2, 'reject', d1)], [other], 'H2')[0]?.state).toBe('pending');
  });

  it('the digest covers every file of the item, whatever their order', () => {
    const a = file('acceptance/a1/light.png', 'aa', 'H1');
    const b = file('acceptance/a1/dark.png', 'bb', 'H1');
    expect(digestOf([a, b])).toBe(digestOf([b, a]));
    expect(digestOf([a, b])).not.toBe(digestOf([a]));
    expect(digestOf([a])).toMatch(/^[0-9a-f]{64}$/);
  });

  it('proposed items follow the declared ones, as source agent', () => {
    const events = [
      proposed(5, { id: 'a2', kind: 'question', target: null, instruction: 'Why?' }),
      SHOT,
    ];
    expect(acceptanceOf(events, [], 'H1').map((e) => [e.id, e.source, e.state])).toEqual([
      ['a1', 'ticket', 'missing'],
      ['a2', 'agent', 'missing'],
    ]);
  });

  it('a view shows the verified head once completed, the newest registration before', () => {
    const rows = [
      { ...light, createdAt: '2026-01-01' },
      { ...file('acceptance/a1/dark.png', 'bb', 'H2'), createdAt: '2026-01-02' },
      { ...file('build.md', 'zz', 'H9'), createdAt: '2026-01-03' },
    ];
    expect(viewHead({ stage: 'ci', ciHead: 'H0' }, rows)).toBe('H2');
    expect(viewHead({ stage: 'completed', ciHead: 'H0' }, rows)).toBe('H0');
    expect(viewHead({ stage: 'build', ciHead: null }, [])).toBeNull();
  });

  it('awaitingMerge counts only a completed job with an open PR', () => {
    const done = {
      stage: 'completed',
      status: 'completed',
      prState: 'ready',
      supersededBy: null,
      ciHead: 'H1',
    };
    expect(awaitingMerge(done, [SHOT], [light])).toHaveLength(1);
    expect(awaitingMerge(done, [SHOT, decided(2, 'accept', d1)], [light])).toEqual([]);
    expect(awaitingMerge({ ...done, prState: 'merged' }, [SHOT], [light])).toEqual([]);
    expect(awaitingMerge({ ...done, stage: 'ci', status: 'running' }, [SHOT], [light])).toEqual([]);
    expect(awaitingMerge(done, [], [light])).toEqual([]);
  });
});

describe('the merge gate', () => {
  const job = {
    stage: 'completed' as const,
    repo: 'github.com/acme/alpha',
    baseBranch: 'main',
    branch: 'factory/j',
    ciStatus: 'passing' as const,
    ciHead: 'abc',
    supersededBy: null,
  };
  const pr: LivePr = {
    url: 'https://github.com/acme/alpha/pull/1',
    repo: 'github.com/acme/alpha',
    state: 'OPEN',
    isDraft: false,
    headSha: 'abc',
    mergeable: 'MERGEABLE',
    baseRefName: 'main',
    headRefName: 'factory/j',
    isCrossRepository: false,
  };
  const facts: MergeFacts = {
    completion: 'ci',
    authorized: true,
    isReland: false,
    changesWorkflows: false,
    byHuman: false,
    humanReview: null,
    baseContained: true,
    baseReopens: { expected: 0, external: 0 },
    baseMove: 'external',
    unaccepted: [],
  };

  it('merges with no item, or with every item accepted', () => {
    expect(mergeDecision(job, pr, facts)).toEqual({ step: 'merge', head: 'abc' });
  });

  it.each(['missing', 'pending', 'rejected', 'stale'] as const)(
    'blocks while an item is %s, naming it',
    (state) => {
      const blocked = mergeDecision(job, pr, { ...facts, unaccepted: [{ id: 'a2', state }] });
      expect(blocked).toEqual({
        step: 'blocked',
        code: 'awaiting-acceptance',
        reason: `1 item awaits acceptance (a2 ${state})`,
      });
    },
  );

  it('lists every unaccepted item, for a human click as for the controller', () => {
    const left = [
      { id: 'a1', state: 'pending' as const },
      { id: 'a3', state: 'stale' as const },
    ];
    expect(awaitingText(left)).toBe('2 items await acceptance (a1 pending, a3 stale)');
    // The step never tells a person to accept an item that has no evidence yet.
    const accept = 'look at each in the panel and accept or reject it';
    expect(awaitingStep(left)).toBe(accept);
    expect(awaitingStep([{ id: 'a6', state: 'missing' }])).toBe(
      'a6 is not produced for this head yet: the job must produce it, and there is nothing to accept until then',
    );
    expect(
      awaitingStep([...left, { id: 'a6', state: 'missing' }, { id: 'a7', state: 'missing' }]),
    ).toBe(
      `${accept}; a6, a7 are not produced for this head yet: the job must produce them, and there is nothing to accept until then`,
    );
    for (const byHuman of [true, false]) {
      expect(mergeDecision(job, pr, { ...facts, byHuman, unaccepted: left })).toMatchObject({
        code: 'awaiting-acceptance',
        reason: '2 items await acceptance (a1 pending, a3 stale)',
      });
    }
  });

  it('is checked after head-changed and before workflow-changed and not-authorized', () => {
    const waiting = { ...facts, unaccepted: [{ id: 'a1', state: 'pending' as const }] };
    expect(mergeDecision(job, { ...pr, headSha: 'zzz' }, waiting)).toMatchObject({
      code: 'head-changed',
    });
    expect(mergeDecision(job, pr, { ...waiting, changesWorkflows: true })).toMatchObject({
      code: 'awaiting-acceptance',
    });
    expect(mergeDecision(job, pr, { ...waiting, authorized: false })).toMatchObject({
      code: 'awaiting-acceptance',
    });
    // A PR GitHub already merged is only recorded, as before.
    expect(mergeDecision(job, { ...pr, state: 'MERGED' }, waiting)).toMatchObject({
      step: 'record',
    });
  });

  it('is a step for a person, and never ends the run', () => {
    const step = personMergeStep('awaiting-acceptance', 'job-0000000a', '0007');
    expect(step).toContain('http://127.0.0.1:');
    expect(step).toContain('/#/jobs/job-0000000a?panel=acceptance');
    expect(step).toContain('orch job accept job-0000000a <item>');
    expect(step).toContain('orch do 0007');
    for (const wholeQueue of [true, false]) {
      expect(
        endsRun('awaiting-acceptance', { wholeQueue, transient: false, afterClaudeFailure: false }),
      ).toBe(false);
    }
  });

  it('unaccepted keeps everything but accepted', () => {
    expect(
      unaccepted([{ state: 'accepted' as const }, { state: 'stale' as const }]).map((e) => e.state),
    ).toEqual(['stale']);
  });
});

describe('pr completion and the rejection reopen', () => {
  const inPr = {
    stage: 'pr' as const,
    status: 'running' as const,
    round: 1,
    maxRounds: 3,
    returnStage: null,
    prUrl: 'https://github.com/acme/alpha/pull/1',
    prState: 'draft' as const,
    ciStatus: null,
    ciHead: null,
    ciRepairs: 0,
    maxCiRepairs: 2,
    scopeReworks: 0,
    startedAt: 't',
    mode: 'fast' as const,
  };
  const build = [
    { path: 'build.md', marker: null },
    { path: 'pr.md', marker: null },
  ] as Artifact[];

  it('pr completes with every item produced, and refuses naming the ones that are not', () => {
    expect(transition(inPr, 'complete', { artifacts: build, reviews: [] }).patch).toEqual({
      stage: 'ci',
      status: 'pending',
    });
    expect(() =>
      transition(inPr, 'complete', {
        artifacts: build,
        reviews: [],
        unproduced: [
          { id: 'a1', kind: 'screenshot' },
          { id: 'a3', kind: 'question' },
        ],
      }),
    ).toThrow(
      /acceptance item\(s\) a1 \(screenshot\), a3 \(question\) are not produced for HEAD.*escalate --cause acceptance-item --reason/,
    );
  });

  const done = {
    stage: 'completed' as const,
    status: 'completed' as const,
    prState: 'ready' as const,
    supersededBy: null,
    ciHead: 'abc',
    maxRounds: 3,
  };
  const ctx = { reason: 'acceptance item a1 rejected by a person; note: too dark', item: 'a1' };

  it('reopens a job completed on CI to build, as a rejection and with a granted round', () => {
    expect(reopenForRejection(done, 'ci', ctx)).toEqual({
      patch: { stage: 'build', status: 'pending', completedAt: null, maxRounds: 4 },
      events: [
        {
          type: 'job.reopened',
          payload: {
            reason: ctx.reason,
            fromHead: 'abc',
            kind: 'rejected',
            item: 'a1',
            maxRounds: 4,
          },
        },
      ],
    });
  });

  it('refuses a merged, superseded, human-closed, or unfinished job', () => {
    const refused = (job: typeof done | object, completion: 'ci' | 'human' = 'ci') => {
      expect(() => reopenForRejection({ ...done, ...job }, completion, ctx)).toThrow(WorkflowError);
    };
    refused({ prState: 'merged' });
    refused({ prState: 'closed' });
    refused({ supersededBy: 'job-0000000b' });
    refused({}, 'human');
    refused({ stage: 'ci', status: 'running' });
  });
});
