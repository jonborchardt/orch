/**
 * `orch verify` reruns a run that failed on a busy machine once, in the same hold of the verify
 * lock (decision 2026-12-10-verify-reruns-once-under-load): both runs are recorded, the result is
 * the rerun's, and a quiet failure, a second failure, or a worktree the checks changed returns
 * as before. The load is forced (`VerifyOptions.load`, or a runner slot for the CLI), never the
 * machine's.
 */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { verifyQueueDir } from '../src/core/paths.ts';
import type { RunLoad } from '../src/ops/load.ts';
import { metrics } from '../src/ops/metrics.ts';
import { type RunnerSession, writeSession } from '../src/ops/runner-state.ts';
import {
  failureHistory,
  showVerification,
  verifyJob,
  type VerifyResult,
} from '../src/ops/verify.ts';
import { listEvents } from '../src/storage/events.ts';
import { jobs, regressionRuns } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { listRuns } from '../src/storage/verification.ts';
import { type Ctx, go, QUIET_LOAD, start } from './drive.ts';
import { commitFile, gitIn, json, orch, orchAsync, tempDir } from './helpers.ts';
import { clone, inBuild, policyWith, store } from './verify-fixture.ts';

const load = (busy: number): RunLoad => {
  const point = { busy, freeMem: 1, claudeChildren: 0, otherControllers: 0, otherChildRepos: [] };
  return { cpus: 8, start: point, end: point };
};
const BUSY = load(0.9);
const BUSY_REASON = 'the CPUs were 90% busy when the run started';
const APP = 'web/src/App.test.tsx';

interface Flaky {
  /** Runs that fail before the check passes. */
  fails: number;
  /** A Vitest FAIL line the failing runs print. */
  line?: string;
  /** The failing runs leave an untracked file in the worktree. */
  dirty?: boolean;
  /** The failing runs first wait until another verification is queued for the lock. */
  untilQueued?: boolean;
  regression?: Record<string, unknown>;
}

/** The baseline policy: one check that fails its first `fails` runs (counted outside the worktree). */
function flaky(f: Flaky): void {
  const counter = join(tempDir(), 'runs');
  const script =
    "const fs = require('node:fs'); const f = process.argv[1];" +
    " const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0;" +
    ' fs.writeFileSync(f, String(n + 1));' +
    ` if (n < ${String(f.fails)}) {` +
    (f.untilQueued
      ? ' const end = Date.now() + 120000; const queued = () => { try { return' +
        ` fs.readdirSync(${JSON.stringify(verifyQueueDir(store.paths))}).length > 0; }` +
        ' catch { return false; } };' +
        ' while (!queued() && Date.now() < end)' +
        ' Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);'
      : '') +
    (f.dirty ? " fs.writeFileSync('left-behind.txt', 'x');" : '') +
    (f.line ? ` console.error(${JSON.stringify(f.line)});` : '') +
    ' process.exit(1); }';
  const policy = JSON.parse(
    policyWith([{ id: 'unit', command: 'node', args: ['-e', script, counter] }]),
  ) as { verification: Record<string, unknown> };
  if (f.regression) policy.verification['regression'] = f.regression;
  commitFile(clone, 'factory.json', JSON.stringify(policy, null, 2) + '\n', 'policy');
  gitIn(clone, 'push', '-q', 'origin', 'main');
}

const run = (c: Ctx, forced: RunLoad): VerifyResult =>
  verifyJob(store, c.id, { token: c.token }, { load: forced });
const runs = (c: Ctx) => listRuns(store.db, c.id).sort((a, b) => a.id - b.id);
const events = (c: Ctx, type: string) =>
  listEvents(store.db, c.id, 10_000)
    .filter((e) => e.type === type)
    .map((e) => e.payload);
const TODAY = 'Fix, commit, and run orch verify again.';

async function until(cond: () => boolean, ms = 120_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('verify reruns once under load', () => {
  it('records a failed-then-passed pair as two runs, the first flagged and counted', () => {
    flaky({ fails: 1, line: ` FAIL  ${APP} > flickers` });
    const c = start(store, clone);
    inBuild(c);
    // The job has a commit of its own, and it is not the failing test's file.
    commitFile(c.wt, 'src/a.ts', 'export const a = 1;\n');
    const r = run(c, BUSY);
    const [first, second, ...rest] = runs(c);
    expect(rest).toEqual([]);
    expect([first?.status, second?.status]).toEqual(['failed', 'passed']);
    expect(r).toMatchObject({
      status: 'passed',
      runId: second?.id,
      hint: null,
      reused: false,
      rerun: { runId: first?.id, reason: BUSY_REASON },
    });
    // The first run keeps its failure, its load, and its flag; the rerun says what it reran.
    expect(events(c, 'verification.flaky')).toMatchObject([{ runId: first?.id }]);
    expect(events(c, 'verification.completed')).toMatchObject([
      { runId: first?.id, status: 'failed', load: BUSY },
      { runId: second?.id, status: 'passed', load: BUSY },
    ]);
    const started = events(c, 'verification.started');
    expect(started[0]).not.toHaveProperty('rerunOf');
    expect(started[1]).toMatchObject({
      runId: second?.id,
      rerunOf: first?.id,
      rerunReason: BUSY_REASON,
      waitedMs: 0,
    });
    expect(failureHistory(store)).toMatchObject([
      { file: APP, name: 'flickers', failures: 1, class: 'intermittent' },
    ]);
    // The passed rerun is the evidence: valid for the gates, and reused by the next call.
    expect(showVerification(store, c.id)?.valid).toBe(true);
    expect(run(c, BUSY)).toMatchObject({ reused: true, runId: second?.id, rerun: null });
    expect(runs(c)).toHaveLength(2);

    go(store, c, 'cancel', 'done here');
    const m = metrics(store);
    expect(m.verification).toMatchObject({
      runs: 2,
      failed: 1,
      rerunUnderLoad: { runs: 1, passed: 1 },
    });
    expect(m.costs.failedRuns).toEqual({ failed: 1, flaky: 1, of: 2 });
    // The rerun waited for nothing, so it is not a sample of the lock wait.
    expect(m.verificationWait).toMatchObject({ n: 1, of: 1 });
    const text = orch(store.home, tmpdir(), ['metrics']);
    expect(text.out).toContain('rerun under load: 1, 1 passed on the rerun');
    expect(
      json<typeof m>(orch(store.home, tmpdir(), ['--json', 'metrics'])).verification.rerunUnderLoad,
    ).toEqual({ runs: 1, passed: 1 });
  });

  it('does not rerun a failure on a quiet machine', () => {
    flaky({ fails: 1 });
    const c = start(store, clone);
    const r = run(c, QUIET_LOAD);
    expect(runs(c).map((x) => x.status)).toEqual(['failed']);
    expect(r).toMatchObject({ status: 'failed', runId: runs(c)[0]?.id, rerun: null });
    expect(r.hint).toContain('Required check unit failed (exit 1)');
    expect(r.hint).toContain(TODAY);
  });

  it('returns a second failure as the failure of the rerun, with no third run', () => {
    flaky({ fails: 99 });
    const c = start(store, clone);
    const r = run(c, BUSY);
    const [first, second, ...rest] = runs(c);
    expect(rest).toEqual([]);
    expect([first?.status, second?.status]).toEqual(['failed', 'failed']);
    expect(r).toMatchObject({
      status: 'failed',
      runId: second?.id,
      rerun: { runId: first?.id, reason: BUSY_REASON },
    });
    expect(r.hint).toContain(
      `Required check unit failed (exit 1); see verification/${String(second?.id)}/unit.log`,
    );
    expect(r.hint).toContain(TODAY);
    go(store, c, 'cancel', 'done here');
    const m = metrics(store);
    expect(m.verification.rerunUnderLoad).toEqual({ runs: 1, passed: 0 });
  });

  it('skips the rerun, without throwing, when a check left a file in the worktree', () => {
    flaky({ fails: 99, dirty: true });
    const c = start(store, clone);
    const r = run(c, BUSY);
    expect(existsSync(join(c.wt, 'left-behind.txt'))).toBe(true);
    const [first, ...rest] = runs(c);
    expect(rest).toEqual([]);
    expect(r).toMatchObject({ status: 'failed', runId: first?.id, rerun: null });
    expect(r.hint).toContain(`see verification/${String(first?.id)}/unit.log`);
    expect(r.hint).toContain(TODAY);
  });

  it("makes a bug job's regression record once, for the passed rerun", () => {
    commitFile(clone, 'src/lib.js', 'exports.add = (a, b) => a - b;\n');
    flaky({ fails: 1, regression: { command: 'node', args: ['--test'] } });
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
      "const assert = require('node:assert');\n" +
        "require('node:test')('add', () => assert.strictEqual(require('../src/lib.js').add(1, 2), 3));\n",
    );
    const r = run(c, BUSY);
    const [first, second] = runs(c);
    expect(r).toMatchObject({
      status: 'passed',
      runId: second?.id,
      rerun: { runId: first?.id },
      regression: { status: 'passed' },
    });
    const rows = store.db.select().from(regressionRuns).where(eq(regressionRuns.jobId, c.id)).all();
    expect(rows).toMatchObject([{ runId: second?.id, status: 'passed' }]);
    expect(run(c, BUSY)).toMatchObject({ status: 'passed', reused: true, runId: second?.id });
  });

  it('reruns inside one lock hold: a job queued meanwhile waits for both runs', async () => {
    flaky({ fails: 1, untilQueued: true });
    const a = start(store, clone);
    const b = start(store, clone, 'Second job');
    // Busy by company: a live Claude child of another job, in a runner slot.
    const at = new Date().toISOString();
    const session: RunnerSession = {
      pid: process.pid,
      startedAt: at,
      beatAt: at,
      mode: 'ticket',
      repo: null,
      ticket: null,
      inFlight: [{ ticketId: 1, pick: null, jobId: 'job-elsewhere' }],
      children: [{ pid: process.pid, startedAt: at, jobId: 'job-elsewhere' }],
      results: [],
      skipped: [],
      finished: null,
    };
    writeSession(store.paths, session, 'elsewhere');
    const cli = (c: Ctx) => orchAsync(store.home, tmpdir(), ['verify', c.id, '--token', c.token]);
    const first = cli(a);
    // The first run of `a` holds the lock until `b` is queued behind it.
    await until(() => showVerification(store, a.id)?.queue?.state === 'running');
    const second = cli(b);
    const [ra, rb] = await Promise.all([first, second]);
    expect(ra.code).toBe(0);
    expect(rb.code).toBe(0);
    const [a1, a2, ...rest] = runs(a);
    expect(rest).toEqual([]);
    expect([a1?.status, a2?.status]).toEqual(['failed', 'passed']);
    // The CLI reads the machine's CPUs: busy by the other session here, or by the CPUs when the
    // test machine itself is loaded. Either way one rerun, with the reason on both records.
    const rerun = events(a, 'verification.started')[1] ?? {};
    const reason = String(rerun['rerunReason']);
    expect(reason).toMatch(
      /^(1 other Claude session\(s\) ran beside the run|the CPUs were \d+% busy when the run started)$/,
    );
    // The text output is the rerun's result and names the first run and the reason.
    expect(ra.out).toMatch(/^status\s+passed\r?$/m);
    expect(ra.out).toMatch(new RegExp(`^runId\\s+${String(a2?.id)}\\r?$`, 'm'));
    const named = ra.out.slice(ra.out.lastIndexOf('rerun:'));
    expect(named).toMatch(new RegExp(`^rerun:\\r?\\n\\s+runId\\s+${String(a1?.id)}\\r?\\n`));
    expect(named).toContain(`reason  ${reason}`);
    // The rerun's own time is in its row; it waited for nothing.
    const ms = (iso: string | null | undefined) => Date.parse(iso ?? '');
    expect(rerun).toMatchObject({ rerunOf: a1?.id, waitedMs: 0 });
    expect(ms(a2?.startedAt)).toBeGreaterThanOrEqual(ms(a1?.completedAt));
    expect(ms(a2?.completedAt)).toBeGreaterThanOrEqual(ms(a2?.startedAt));
    expect(ms(String(rerun['requestedAt']))).toBeGreaterThanOrEqual(ms(a1?.completedAt));
    // `b` asked during the first run and got the lock only after the rerun: its wait covers both.
    const waited = events(b, 'verification.started')[0] ?? {};
    const requested = ms(String(waited['requestedAt']));
    expect(requested).toBeLessThanOrEqual(ms(a1?.completedAt));
    expect(requested + Number(waited['waitedMs'])).toBeGreaterThanOrEqual(ms(a2?.completedAt) - 5);
    expect(waited).not.toHaveProperty('rerunOf');
    expect(runs(b).map((x) => x.status)).toEqual(['passed']);
    expect(ms(runs(b)[0]?.startedAt)).toBeGreaterThanOrEqual(ms(a2?.completedAt));
  });
});
