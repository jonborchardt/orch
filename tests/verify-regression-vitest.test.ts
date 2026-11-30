/**
 * Ticket 0270: orch's own `verification.regression` (read from its committed factory.json, never
 * retyped) proves a fixture bug red at the merge base and green at HEAD with that exact command
 * line. Vitest resolves offline through a gitignored `node_modules` link to this checkout's.
 */
import { readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { installRoot, jobArtifactDir } from '../src/core/paths.ts';
import { parsePolicyText } from '../src/core/verification.ts';
import { jobs, regressionRuns } from '../src/storage/schema.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { head, POLICY, start, verify } from './drive.ts';
import { commitFile, gitIn } from './helpers.ts';
import { clone, inBuild, store } from './verify-fixture.ts';

const TEST =
  "import { expect, test } from 'vitest';\n" +
  "import { add } from '../src/lib.mjs';\n" +
  "test('add adds', () => { expect(add(1, 2)).toBe(3); });\n";

describe("orch's regression command on a fixture bug", () => {
  it('records passed: the assertion fails at the base and passes at HEAD', () => {
    const orchPolicy = readFileSync(join(installRoot(), 'factory.json'), 'utf8');
    const regression = parsePolicyText(orchPolicy).regression;
    expect(regression).toBeDefined();
    commitFile(clone, '.gitignore', 'node_modules\n');
    commitFile(clone, 'src/lib.mjs', 'export const add = (a, b) => a - b;\n');
    const policy = { verification: { ...POLICY.verification, regression } };
    commitFile(clone, 'factory.json', JSON.stringify(policy, null, 2) + '\n', 'policy');
    gitIn(clone, 'push', '-q', 'origin', 'main');

    const c = start(store, clone);
    const t = createTicket(store, {
      title: 'Add is wrong',
      type: 'bug',
      repo: 'r',
      repoPath: '/r',
    });
    store.db.update(jobs).set({ ticketId: t.id }).where(eq(jobs.id, c.id)).run();
    inBuild(c);
    // A directory link: a junction on Windows (no privilege needed), a symlink elsewhere.
    symlinkSync(join(installRoot(), 'node_modules'), join(c.wt, 'node_modules'), 'junction');
    commitFile(c.wt, 'src/lib.mjs', 'export const add = (a, b) => a + b;\n');
    const sha = commitFile(c.wt, 'tests/lib.test.mjs', TEST);

    const r = verify(store, c);
    expect(r.regression).toMatchObject({ status: 'passed', green: 0 });
    expect(r.status).toBe('passed');
    const rows = store.db.select().from(regressionRuns).where(eq(regressionRuns.jobId, c.id)).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'passed',
      greenExit: 0,
      testFiles: ['tests/lib.test.mjs'],
    });
    expect(rows[0]?.redExit).not.toBe(0);
    expect(rows[0]?.redExit).not.toBeNull();
    const log = (side: string) =>
      readFileSync(
        join(
          jobArtifactDir(c.id, store.paths),
          'verification',
          String(r.runId),
          `regression-${side}.log`,
        ),
        'utf8',
      );
    // The red side ran the test and failed its assertion; it did not fail to load the module.
    expect(log('red')).toContain('expected -1 to be 3');
    expect(log('red')).toMatch(/1 failed/);
    expect(log('green')).toMatch(/1 passed/);
    expect(gitIn(c.wt, 'status', '--porcelain')).toBe('');
    expect(head(c.wt)).toBe(sha);
  });
});
