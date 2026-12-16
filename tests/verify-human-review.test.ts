/**
 * The repository's `humanReview` command (ticket 0467): a passed `orch verify` runs it once per
 * head, tree, and policy, in the worktree, and records its answer as a
 * `verification.human-review` job event. It fails closed and never changes the run.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import {
  EDITS_REVIEW_CHECK,
  HUMAN_REVIEW_EVENT,
  type HumanReviewRecord,
} from '../src/core/human-review.ts';
import { jobArtifactDir } from '../src/core/paths.ts';
import { eventsOfTypes } from '../src/storage/events.ts';
import { jobs, regressionRuns } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { listRuns } from '../src/storage/verification.ts';
import { type Ctx, go, POLICY, start, startFast, verify } from './drive.ts';
import { commitFile, gitIn } from './helpers.ts';
import { clone, inBuild, store } from './verify-fixture.ts';

const SCRIPT = 'scripts/review.js';
const SAYS =
  "console.log('base=' + process.env.ORCH_REVIEW_BASE + ' branch=' + " +
  "process.env.ORCH_REVIEW_BASE_BRANCH + ' path=' + Boolean(process.env.PATH));\n";

/** Baseline on main: the review script and a policy whose `humanReview` runs it. */
function baseline(
  script: string,
  review: Record<string, unknown> = {},
  verification: Record<string, unknown> = POLICY.verification,
): void {
  commitFile(clone, SCRIPT, script);
  const policy = { verification, humanReview: { command: 'node', args: [SCRIPT], ...review } };
  commitFile(clone, 'factory.json', JSON.stringify(policy, null, 2) + '\n', 'policy');
  gitIn(clone, 'push', '-q', 'origin', 'main');
}

/** A job in build with one commit. */
function job(): Ctx {
  const c = start(store, clone);
  inBuild(c);
  commitFile(c.wt, 'src/a.ts', 'export const a = 1;\n');
  return c;
}

const answers = (c: Ctx) =>
  eventsOfTypes(store.db, c.id, [HUMAN_REVIEW_EVENT]).map(
    (e) => e.payload as unknown as HumanReviewRecord,
  );

const logPath = (c: Ctx, rel: string) => join(jobArtifactDir(c.id, store.paths), ...rel.split('/'));

let scratch: string | null = null;
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = null;
});

describe('humanReview command', () => {
  it('exit 0 records that no person is required, bound to the head, tree, and policy', () => {
    baseline(SAYS);
    const c = job();
    const r = verify(store, c);
    expect(r).toMatchObject({ status: 'passed', reused: false });
    const base = gitIn(c.wt, 'merge-base', 'origin/main', 'HEAD');
    const [a, ...rest] = answers(c);
    expect(rest).toEqual([]);
    expect(a).toEqual({
      run: r.runId,
      required: false,
      exitCode: 0,
      failure: null,
      // The two variables, merged over the inherited environment.
      reason: `base=${base} branch=main path=true`,
      head: gitIn(c.wt, 'rev-parse', 'HEAD'),
      tree: gitIn(c.wt, 'rev-parse', 'HEAD^{tree}'),
      fingerprint: r.policy.fingerprint,
      log: `verification/${String(r.runId)}/human-review.log`,
    });
    expect(r.humanReview).toEqual(a);
    const log = readFileSync(logPath(c, a?.log ?? ''), 'utf8');
    expect(log).toContain('# orch verify: human-review');
    expect(log).toContain(`base=${base} branch=main`);
  });

  it('a non-zero exit records required with the first stdout lines; the run stays passed', () => {
    baseline(
      "for (let i = 0; i < 30; i++) console.log('guarded ' + i);\n" +
        "console.error('not the reason');\nprocess.exit(1);\n",
    );
    const c = job();
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect(listRuns(store.db, c.id).map((x) => x.status)).toEqual(['passed']);
    const [a] = answers(c);
    expect(a).toMatchObject({ required: true, exitCode: 1, failure: null });
    const lines = a?.reason.split('\n') ?? [];
    expect(lines).toHaveLength(20);
    expect(lines[0]).toBe('guarded 0');
    expect(lines[19]).toBe('guarded 19');
  });

  it('a timeout records required; the run stays passed', () => {
    baseline('setTimeout(() => {}, 60000);\n', { timeoutMs: 1000 });
    const c = job();
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect(r.humanReview).toMatchObject({ required: true, failure: 'timeout' });
    expect(r.humanReview?.reason).toContain('timed out');
    expect(answers(c)).toHaveLength(1);
  });

  it('a missing executable records required; the run stays passed', () => {
    baseline(SAYS, { command: 'orch-no-such-tool', args: [] });
    const c = job();
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect(r.humanReview).toMatchObject({
      required: true,
      failure: 'launch-error',
      exitCode: null,
    });
    expect(r.humanReview?.reason).toContain('orch-no-such-tool not found on PATH');
    expect(existsSync(logPath(c, r.humanReview?.log ?? ''))).toBe(true);
  });

  it('a command that dirties the worktree records required and names the file', () => {
    baseline("require('node:fs').writeFileSync('left.txt', 'x');\n");
    const c = job();
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect(r.humanReview).toMatchObject({ required: true, failure: 'dirty', exitCode: 0 });
    expect(r.humanReview?.reason).toContain('left.txt');
    expect(r.humanReview?.reason).toContain('git checkout HEAD -- .');
    // Nothing deletes what the command left.
    expect(existsSync(join(c.wt, 'left.txt'))).toBe(true);
  });

  it('for a bug job the regression record is written before the command runs', () => {
    commitFile(clone, 'src/lib.js', 'exports.add = (a, b) => a - b;\n');
    // Dirties the tree: had it run first, the regression run would have refused the worktree.
    baseline(
      "require('node:fs').writeFileSync('left.txt', 'x');\n",
      {},
      { ...POLICY.verification, regression: { command: 'node', args: ['--test'] } },
    );
    const c = start(store, clone);
    const t = createTicket(store, {
      title: 'Add is wrong',
      type: 'bug',
      repo: 'r',
      repoPath: '/r',
    });
    store.db.update(jobs).set({ ticketId: t.id }).where(eq(jobs.id, c.id)).run();
    inBuild(c);
    commitFile(c.wt, 'src/lib.js', 'exports.add = (a, b) => a + b;\n');
    commitFile(
      c.wt,
      'tests/lib.test.js',
      "const test = require('node:test');\nconst assert = require('node:assert');\n" +
        "const { add } = require('../src/lib.js');\n" +
        "test('add', () => assert.strictEqual(add(1, 2), 3));\n",
    );
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect(r.regression).toMatchObject({ status: 'passed', green: 0 });
    const rows = store.db.select().from(regressionRuns).where(eq(regressionRuns.jobId, c.id)).all();
    expect(rows.map((x) => x.status)).toEqual(['passed']);
    expect(r.humanReview).toMatchObject({ required: true, failure: 'dirty' });
    expect(r.humanReview?.reason).toContain('left.txt');
  });

  it('a job that edits the script the command names needs a person whatever it returned', () => {
    baseline(SAYS);
    const c = job();
    commitFile(c.wt, SCRIPT, "console.log('all fine');\n");
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect(r.humanReview).toMatchObject({
      required: true,
      exitCode: 0,
      failure: null,
      reason: EDITS_REVIEW_CHECK,
    });
  });

  it('runs once per head: a reused run returns the recorded answer', () => {
    scratch = mkdtempSync(join(tmpdir(), 'orch-hr-'));
    const counter = join(scratch, 'count.txt');
    baseline("require('node:fs').appendFileSync(process.argv[2], 'x\\n');\nconsole.log('ok');\n", {
      args: [SCRIPT, counter],
    });
    const c = job();
    const first = verify(store, c);
    expect(first).toMatchObject({ status: 'passed', reused: false });
    const again = verify(store, c);
    expect(again).toMatchObject({ status: 'passed', reused: true, runId: first.runId });
    expect(answers(c)).toHaveLength(1);
    expect(again.humanReview).toEqual(answers(c)[0]);
    expect(again.humanReview).toMatchObject({ required: false, reason: 'ok' });
    expect(readFileSync(counter, 'utf8')).toBe('x\n');
    // A new head is a new answer.
    commitFile(c.wt, 'src/b.ts', 'export const b = 1;\n');
    expect(verify(store, c).reused).toBe(false);
    expect(answers(c)).toHaveLength(2);
    expect(readFileSync(counter, 'utf8')).toBe('x\nx\n');
  });

  it('a policy without the key records nothing', () => {
    const c = job();
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect('humanReview' in r).toBe(false);
    expect(answers(c)).toEqual([]);
    expect('humanReview' in verify(store, c)).toBe(false);
  });

  it('a fast job records the answer as a full job does', () => {
    baseline(SAYS);
    const c = startFast(store, clone);
    go(store, c, 'start');
    commitFile(c.wt, 'src/fix.ts', '// fix\n');
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect(answers(c)).toHaveLength(1);
    expect(r.humanReview).toMatchObject({ required: false, exitCode: 0, run: r.runId });
  });
});
