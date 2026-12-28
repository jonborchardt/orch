/**
 * Ticket 0755: one list of what waits for a person (`needsYou`), shared by Home's Needs you and
 * `orch status` (text and --json). Rows are written directly, so no job is driven.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { jobArtifactDir } from '../src/core/paths.ts';
import { acceptancePanelUrl, now, personMergeStep } from '../src/core/workflow.ts';
import { needsYou } from '../src/ops/needs.ts';
import { runnerStatus } from '../src/ops/run.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { home } from '../src/server/home.ts';
import type { NeedsItem } from '../src/server/types.ts';
import { upsertArtifact } from '../src/storage/artifacts.ts';
import { appendEvent } from '../src/storage/events.ts';
import { claimJob, createJob, transitionJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import {
  cleanupTempDirs,
  json,
  makeRepo,
  orch,
  tempDir,
  type TempStore,
  tempStore,
} from './helpers.ts';

const ALPHA = 'github.com/acme/alpha';
const alpha = makeRepo('git@github.com:acme/alpha.git');
let store: TempStore;
const ids: Record<string, string> = {};
const keys: Record<string, string> = {};

const set = (id: string, patch: Partial<typeof jobs.$inferInsert>) =>
  store.db.update(jobs).set(patch).where(eq(jobs.id, id)).run();
/** A ticket in alpha and its job; the job's PR is `pull/<n>`. */
function ticketJob(name: string, n: number, body = '') {
  const t = addTicket(store, { title: name, repo: alpha, body });
  const j = createJob(store, {
    title: `Ticket: ${name}`,
    description: name,
    repo: ALPHA,
    repoPath: alpha,
    baseBranch: 'main',
    ticketId: t.id,
  });
  keys[name] = t.key;
  ids[name] = j.id;
  set(j.id, { prUrl: `https://github.com/acme/alpha/pull/${String(n)}` });
  return j.id;
}
/** Completed with its PR ready on a passing verdict, as `orch gh ci` leaves it. */
function completed(id: string) {
  set(id, {
    stage: 'completed',
    status: 'completed',
    prState: 'ready',
    ciStatus: 'passing',
    ciHead: 'h1',
    completedAt: now(),
  });
  appendEvent(store.db, id, 'job.completed', { head: 'h1' }, null, now());
}
function stopped(id: string, code: string, reason: string) {
  const at = { stage: 'completed', status: 'completed', reason };
  appendEvent(store.db, id, 'runner.stopped', { code, ...at }, 'runner', now());
}
/** Register an acceptance file as `artifact add` leaves it. */
function put(id: string, rel: string, bytes: string) {
  const abs = join(jobArtifactDir(id, store.paths), ...rel.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
  upsertArtifact(store.db, {
    jobId: id,
    stage: 'pr',
    round: null,
    path: rel,
    bytes: Buffer.byteLength(bytes),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    marker: null,
    head: 'h1',
    specSha256: null,
    createdAt: now(),
  });
}

beforeAll(() => {
  store = tempStore();
  // (c) needs-human
  const human = ticketJob('Choose a way', 1);
  set(human, { stage: 'build' });
  const { token } = claimJob(store, human, { session: 's' });
  transitionJob(store, human, 'start', { token });
  transitionJob(store, human, 'escalate', { token, reason: 'which way' });
  // (a) person-merge, for the review check and for a workflow change
  completed(ticketJob('Guarded', 2));
  stopped(ids['Guarded'] ?? '', 'human-review-required', 'Guarded paths: infra/x');
  completed(ticketJob('Workflow', 3));
  stopped(ids['Workflow'] ?? '', 'workflow-changed', 'r');
  // (b) awaiting acceptance: one item with evidence, one with none produced yet
  completed(ticketJob('Report', 4, '## Acceptance items\n\n- artifact report.html: The report\n'));
  put(ids['Report'] ?? '', 'acceptance/a1/report.html', '<p>report</p>');
  completed(ticketJob('Missing', 5, '## Acceptance items\n\n- artifact chart.svg: The chart\n'));
  // (d) merged with unticked boxes
  set(ticketJob('Merged', 6, '- [x] built\n- [ ] run the installer\n'), {
    stage: 'completed',
    status: 'completed',
    prState: 'merged',
  });
  // (e) questions: one on the person, one on an event
  keys['Ask'] = addTicket(store, {
    title: 'Ship it?',
    type: 'question',
    repo: alpha,
    asks: 'Whether it ships, for example on Friday',
    needs: 'say yes or no',
  }).key;
  addTicket(store, {
    title: 'Adopt it?',
    type: 'question',
    repo: alpha,
    asks: 'Whether to adopt it, for example on 2.0',
    waitsFor: 'the vendor ships 2.0',
    recordedBy: 'the next session',
  });
});
afterAll(() => {
  store.cleanup();
  cleanupTempDirs();
});

const byRef = (needs: NeedsItem[], ref: string) => needs.find((n) => n.ref === ref);
const pr = (n: number) => `https://github.com/acme/alpha/pull/${String(n)}`;

describe('needsYou (AC1)', () => {
  it('lists each kind once, in order, with its repository, ticket, and PR', () => {
    const needs = needsYou(store);
    const id = (name: string) => ids[name] ?? '';
    const key = (name: string) => keys[name] ?? '';
    // Kinds in order; within a kind, jobs come in `listJobs` order (not creation order).
    const sorted = (xs: string[][]) => xs.map((x) => x.join(' ')).sort();
    expect(needs.map((n) => n.kind)).toEqual([
      'needs-human',
      ...Array<string>(2).fill('awaiting-acceptance'),
      ...Array<string>(2).fill('person-merge'),
      ...Array<string>(5).fill('ticket'),
      'question',
    ]);
    expect(sorted(needs.map((n) => [n.kind, n.ref]))).toEqual(
      sorted([
        ['needs-human', id('Choose a way')],
        ['awaiting-acceptance', id('Report')],
        ['awaiting-acceptance', id('Missing')],
        ['person-merge', id('Guarded')],
        ['person-merge', id('Workflow')],
        // Completed, unmerged jobs leave their in-progress tickets idle, as on Home before.
        ['ticket', key('Guarded')],
        ['ticket', key('Workflow')],
        ['ticket', key('Report')],
        ['ticket', key('Missing')],
        ['ticket', key('Merged')],
        ['question', key('Ask')],
      ]),
    );
    for (const n of needs) expect(n.repo).toBe(ALPHA);

    // (a) the person-merge step, as personMergeStep words it
    expect(byRef(needs, id('Guarded'))).toMatchObject({
      ticket: key('Guarded'),
      prUrl: pr(2),
      text: personMergeStep(
        'human-review-required',
        id('Guarded'),
        key('Guarded'),
        'Guarded paths: infra/x',
      ),
    });
    expect(byRef(needs, id('Workflow'))?.text).toBe(
      personMergeStep('workflow-changed', id('Workflow'), key('Workflow')),
    );

    // (b) the item, the panel, and the command; a missing item has nothing to accept
    const report = byRef(needs, id('Report'));
    expect(report).toMatchObject({ ticket: key('Report'), prUrl: pr(4) });
    expect(report?.text).toContain('a1 pending');
    expect(report?.text).toContain(acceptancePanelUrl(id('Report')));
    expect(report?.text).toContain(`orch job accept ${id('Report')} <item>`);
    expect(report?.text).toContain(`orch job reject ${id('Report')} <item> --note "<why>"`);
    const missing = byRef(needs, id('Missing'))?.text ?? '';
    expect(missing).toContain('a1 missing');
    expect(missing).not.toContain('orch job accept');
    expect(missing).not.toContain(acceptancePanelUrl(id('Missing')));

    // (c) the choices, each with its link and command
    const human = byRef(needs, id('Choose a way'));
    expect(human).toMatchObject({ ticket: key('Choose a way'), prUrl: pr(1) });
    expect(human?.choices.length).toBeGreaterThan(0);
    expect(human?.choices.find((c) => c.link !== null)?.link).toMatch(
      new RegExp(`#/jobs/${id('Choose a way')}\\?choose=\\d$`),
    );
    for (const c of human?.choices ?? []) expect(c).toHaveProperty('command');
    expect(human?.choices.map((c) => c.recommended)).toEqual(human?.choices.map((_, n) => n === 0));

    // (d) the remaining boxes and the command that closes it
    const merged = needs.find((n) => n.kind === 'ticket' && n.ref === key('Merged'));
    expect(merged).toMatchObject({
      ticket: key('Merged'),
      prUrl: pr(6),
      text: 'merged, not closed',
      remaining: ['run the installer'],
    });
    expect(merged?.finish.map((f) => f.command)).toContain(
      `orch ticket done ${key('Merged')} --tick-all`,
    );

    // (e) only the question on the person
    expect(byRef(needs, key('Ask'))).toMatchObject({
      kind: 'question',
      ticket: key('Ask'),
      prUrl: null,
      href: `#/tickets/${key('Ask')}`,
      text: 'a question is a decision to make, not executable work; waits on you: say yes or no',
    });
  });
});

describe('one read model for Home and orch status (AC2 to AC4)', () => {
  it('Home and runnerStatus carry the same list', () => {
    expect(home(store, false).needs).toEqual(runnerStatus(store).needs);
  });

  it('orch status prints Waiting on you with each item and its action', () => {
    const text = formatStatus(runnerStatus(store));
    const lines = text.split('\n');
    const at = lines.indexOf('Waiting on you (11)');
    expect(at).toBeGreaterThan(0);
    const section = lines.slice(at).join('\n');
    const id = (name: string) => ids[name] ?? '';
    const key = (name: string) => keys[name] ?? '';
    expect(section).toContain(`person-merge  ${id('Guarded')} Ticket: Guarded (${ALPHA})`);
    expect(section).toContain(`     ticket ${key('Guarded')}`);
    expect(section).toContain(`     PR ${pr(2)}`);
    expect(section).toContain('Merge on the dashboard');
    expect(section).toContain(`orch job accept ${id('Report')} <item>`);
    expect(section).toMatch(new RegExp(`#/jobs/${id('Choose a way')}\\?choose=\\d`));
    // The escalation's recommended choice keeps its marker.
    const first = byRef(runnerStatus(store).needs, id('Choose a way'))?.choices[0]?.label ?? '?';
    expect(section).toContain(`     ${first} (recommended): `);
    expect(section).toContain('     [ ] run the installer');
    expect(section).toContain(`orch ticket done ${key('Merged')} --tick-all`);
    expect(section).toContain(`     orch ticket show ${key('Ask')}`);
    // Before the question sections, which are unchanged.
    expect(lines.indexOf('Questions waiting on you (1)')).toBeGreaterThan(at);
  });

  it('orch status --json carries needs', () => {
    const out = json<{ needs: NeedsItem[] }>(orch(store.home, tempDir(), ['status', '--json']));
    expect(out.needs.map((n) => n.kind)).toEqual(needsYou(store).map((n) => n.kind));
  });

  it('with nothing waiting the section is absent', () => {
    const empty = tempStore();
    try {
      expect(runnerStatus(empty).needs).toEqual([]);
      expect(formatStatus(runnerStatus(empty))).not.toContain('Waiting on you');
    } finally {
      empty.cleanup();
    }
  });
});
