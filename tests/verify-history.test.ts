/**
 * The history of failing tests (decision 2026-12-01-verification-failure-history): a failed
 * `orch verify` records the tests its logs name, `orch verify backfill` does the same for earlier
 * runs, and `orch verify history` classes them across jobs. Labels only.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { NotFoundError } from '../src/core/errors.ts';
import {
  backfillFailures,
  failureHistory,
  showVerification,
  type TestHistory,
} from '../src/ops/verify.ts';
import { detail } from '../src/server/api.ts';
import { listEvents } from '../src/storage/events.ts';
import { getJob } from '../src/storage/jobs.ts';
import {
  jobs,
  verificationChecks,
  verificationFailures,
  verificationRuns,
} from '../src/storage/schema.ts';
import { type Ctx, start, verify } from './drive.ts';
import { commitFile, json, orch, tempDir } from './helpers.ts';
import { clone, setBaselinePolicy, store } from './verify-fixture.ts';

/**
 * A check that prints the worktree's `fail.txt` and exits 1 while that file exists and the flag
 * file outside the worktree does not; `pass()` creates the flag, so the same tree then passes.
 */
function policy(): { pass: () => void } {
  const flag = join(tempDir(), 'pass');
  const script =
    "const fs = require('node:fs');" +
    " if (fs.existsSync('fail.txt') && !fs.existsSync(process.argv[1])) {" +
    " console.error(fs.readFileSync('fail.txt', 'utf8')); process.exit(1); }";
  setBaselinePolicy([{ id: 'unit', command: 'node', args: ['-e', script, flag] }]);
  return {
    pass: () => {
      writeFileSync(flag, 'ok');
    },
  };
}

const fails = (c: Ctx, ...tests: string[]) =>
  commitFile(c.wt, 'fail.txt', tests.map((t) => ` FAIL  ${t}\n`).join('') || 'boom\n');

const rows = () =>
  store.db
    .select()
    .from(verificationFailures)
    .orderBy(verificationFailures.id)
    .all()
    .map((r) => ({ ...r, id: undefined }));

const APP = 'web/src/App.test.tsx';

describe('verification failure history', () => {
  it('a failed run records its failing tests; a passed or unparseable one records none', () => {
    const p = policy();
    const c = start(store, clone);
    commitFile(c.wt, 'src/feature.test.ts', 'test 1\n');
    commitFile(c.wt, 'src/core/other.ts', 'export {};\n');
    fails(c, 'src/feature.test.ts > does x', 'tests/other.test.ts', 'src/feature.test.ts > does x');
    const r1 = verify(store, c);
    expect(r1.status).toBe('failed');
    const recorded = [
      { runId: r1.runId, checkId: 'unit', file: 'src/feature.test.ts', name: 'does x' },
      // Changed through its subject, src/core/other.ts.
      { runId: r1.runId, checkId: 'unit', file: 'tests/other.test.ts', name: '' },
    ].map((r) => ({ ...r, changed: true }));
    expect(rows()).toEqual(recorded);
    // Not flagged, and no event of a new kind: the rows are the only trace.
    const types = listEvents(store.db, c.id, 1000)
      .map((e) => e.type)
      .filter((t) => t.startsWith('verification.'));
    expect(types.sort()).toEqual(['verification.completed', 'verification.started']);

    fails(c);
    expect(verify(store, c).status).toBe('failed');
    p.pass();
    expect(verify(store, c).status).toBe('passed');
    expect(rows()).toEqual(recorded);

    // The job detail carries each run's failing tests with their class.
    const runs = detail(store, c.id).verificationRuns;
    expect(runs.map((r) => r.failures)).toEqual([
      [],
      [],
      [
        {
          check: 'unit',
          file: 'src/feature.test.ts',
          name: 'does x',
          class: 'regression-candidate',
        },
        { check: 'unit', file: 'tests/other.test.ts', name: '', class: 'regression-candidate' },
      ],
    ]);
  });

  it('orch verify history: counts per repository and window, classes, filters', () => {
    const p = policy();
    const a = start(store, clone);
    fails(a, `${APP} > flickers`);
    const a1 = verify(store, a);
    verify(store, a);
    const b = start(store, clone, 'Another job');
    commitFile(b.wt, 'src/feature.test.ts', 'test 1\n');
    fails(b, `${APP} > flickers`, 'src/feature.test.ts > does x');
    verify(store, b);
    // Unchanged by job a (and flagged, as before); changed is false there.
    expect(rows().map((r) => r.changed)).toEqual([false, false, false, true]);
    expect(listEvents(store.db, a.id, 1000).some((e) => e.type === 'verification.flaky')).toBe(
      true,
    );

    const test = (t: Partial<TestHistory>) => expect.objectContaining(t) as unknown;
    const app = { repo: 'github.com/acme/alpha', check: 'unit', file: APP, name: 'flickers' };
    const feature = { file: 'src/feature.test.ts', name: 'does x' };
    expect(failureHistory(store, { repo: 'alpha' })).toEqual([
      test({ ...app, failures: 3, jobs: 2, class: 'unknown' }),
      test({ ...feature, failures: 1, jobs: 1, class: 'regression-candidate' }),
    ]);
    expect(failureHistory(store, { test: 'feature.test.ts > does' })).toEqual([test(feature)]);

    // The same tree passes: the test the jobs did not change is intermittent.
    p.pass();
    expect(verify(store, a).status).toBe('passed');
    expect(failureHistory(store)[0]).toMatchObject({ ...app, class: 'intermittent' });

    // The CLI prints the same rows, as JSON and as a table.
    const cli = (...args: string[]) => orch(store.home, tmpdir(), ['verify', 'history', ...args]);
    expect(json(cli('--json', '--repo', clone))).toEqual(failureHistory(store));
    const text = cli('--repo', 'alpha').out.split('\n');
    expect(text[0]).toMatch(/^FAILS\s+JOBS\s+CLASS\s+LAST\s+REPO\s+CHECK\s+TEST$/);
    expect(text[1]).toMatch(/^3\s+2\s+intermittent\s+.*web\/src\/App\.test\.tsx > flickers$/);
    expect(text[2]).toMatch(/^1\s+1\s+regression-candidate\s+.*src\/feature\.test\.ts > does x$/);
    expect(json(cli('--json', '--test', 'no such test'))).toEqual([]);
    // An empty result names the filter that matched nothing; it never reads as a clean history.
    expect(cli('--test', 'no such test').out.trim()).toBe(
      'No recorded failing test matches --test "no such test" in the last 30 day(s).',
    );
    expect(cli('--repo', 'alpha', '--test', 'nope', '--days', '7').out.trim()).toBe(
      'No recorded failing test matches --test "nope" in the last 7 day(s) for --repo alpha.',
    );
    const unknown = cli('--repo', 'no-such-repo');
    expect(unknown.code).toBe(3);
    expect(unknown.err).toContain("No job's repository matches --repo no-such-repo");
    expect(unknown.out).not.toContain('No failing tests recorded');
    expect(() => failureHistory(store, { repo: 'no-such-repo' })).toThrow(NotFoundError);
    for (const days of ['0', 'soon']) {
      const bad = cli('--days', days);
      expect(bad.code).toBe(2);
      expect(bad.err).toContain('--days must be an integer of at least 1');
    }

    // A failure older than the window is not counted.
    const old = new Date(Date.now() - 60 * 86_400_000).toISOString();
    store.db
      .update(verificationRuns)
      .set({ completedAt: old })
      .where(eq(verificationRuns.id, a1.runId ?? 0))
      .run();
    expect(failureHistory(store)[0]).toMatchObject({ ...app, failures: 2, jobs: 2 });
    expect(json<TestHistory[]>(cli('--json', '--days', '90'))[0]).toMatchObject({ failures: 3 });

    // Another repository's failures are not listed.
    store.db.update(jobs).set({ repo: 'github.com/acme/beta' }).where(eq(jobs.id, b.id)).run();
    expect(failureHistory(store, { repo: 'alpha' })).toEqual([test({ ...app, failures: 1 })]);
    expect(failureHistory(store, { repo: 'beta' }).map((t) => [t.file, t.failures])).toEqual(
      expect.arrayContaining([
        [APP, 1],
        [feature.file, 1],
      ]),
    );

    // A run whose head is its merge base (a job with no commits) is the base's own failure.
    const run = store.db.select().from(verificationRuns).all().at(-2);
    store.db
      .update(verificationRuns)
      .set({ policyHead: run?.head ?? '' })
      .where(eq(verificationRuns.id, run?.id ?? 0))
      .run();
    expect(failureHistory(store, { repo: 'beta' }).map((t) => t.class)).toEqual([
      'baseline',
      'baseline',
    ]);
  });

  it('orch verify backfill records earlier runs from their logs and changes nothing else', () => {
    const p = policy();
    const c = start(store, clone);
    commitFile(c.wt, 'src/feature.test.ts', 'test 1\n');
    fails(c, 'src/feature.test.ts > does x', `${APP} > flickers`);
    const r1 = verify(store, c);
    fails(c, 'src/feature.test.ts > does y');
    const r2 = verify(store, c);
    p.pass();
    verify(store, c);
    const recorded = rows();
    expect(recorded.map((r) => [r.runId, r.name, r.changed])).toEqual([
      [r1.runId, 'does x', true],
      [r1.runId, 'flickers', false],
      [r2.runId, 'does y', true],
    ]);

    const snapshot = () => ({
      runs: store.db.select().from(verificationRuns).all(),
      checks: store.db.select().from(verificationChecks).all(),
      job: getJob(store.db, c.id),
      events: listEvents(store.db, c.id, 1000).length,
      show: [showVerification(store, c.id)?.valid, showVerification(store, c.id)?.reason],
    });
    const before = snapshot();
    expect(before.show).toEqual([true, null]);

    // As a store from before this table: no rows, and one run's log is gone.
    store.db.delete(verificationFailures).run();
    rmSync(join(c.dir, 'verification', String(r2.runId), 'unit.log'));
    expect(backfillFailures(store)).toEqual({ runs: 2, added: 2, skipped: 1 });
    expect(rows()).toEqual(recorded.slice(0, 2));
    const again = orch(store.home, tmpdir(), ['verify', 'backfill']);
    expect(again.code).toBe(0);
    expect(again.out.trim()).toBe(
      'Read 2 failed run(s): added 0 failing test(s), skipped 1 run(s) with no saved log.',
    );
    expect(rows()).toEqual(recorded.slice(0, 2));
    expect(snapshot()).toEqual(before);
  });

  it('no gate or rule module reads the history', () => {
    for (const file of ['src/ops/gates.ts', 'src/core/verification.ts', 'src/core/workflow.ts']) {
      const text = readFileSync(join(import.meta.dirname, '..', file), 'utf8');
      expect(text).not.toMatch(/flake-history|verificationFailures|failureHistory|runFailures/);
    }
  });
});
