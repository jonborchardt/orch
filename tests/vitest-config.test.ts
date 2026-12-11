import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { expect, test } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST')),
);
const vitest = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });

// A lowercase-drive cwd used to load a second `vitest` instance and fail every file with
// "failed to find the current suite" (docs/decisions/2026-11-24-vitest-lowercase-drive-cwd.md).
test.runIf(process.platform === 'win32')(
  'vitest runs from a cwd whose drive letter is lowercase',
  () => {
    const cwd = root.charAt(0).toLowerCase() + root.slice(1);
    const run = vitest(cwd, 'tests/fixtures/lowercase-drive.test.ts');
    const output = `${run.stdout}${run.stderr}`;
    expect(output).not.toContain('failed to find the current suite');
    expect(run.status, output).toBe(0);
  },
);

// Ticket 0474: when run-fixture's setup fails (here: the synchronous Git hook returns after a 1 ms
// budget, so the second beforeAll never sets `beta`), the file reports that failure alone.
test('a run-fixture file whose beforeAll fails reports only the hook failure', () => {
  const run = vitest(root, 'tests/run-person-merge-repo.test.ts', '--hookTimeout=1');
  const output = `${run.stdout}${run.stderr}`;
  expect(output).toContain('Hook timed out');
  expect(output).not.toContain('TypeError');
  expect(output).not.toContain("reading 'clone'");
  expect(run.status, output).not.toBe(0);
});
