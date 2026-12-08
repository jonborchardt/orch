import { describe, expect, it } from 'vitest';

import {
  countMatchingLines,
  type Flake,
  flakeLabel,
  flakeReason,
  flakeView,
  integrateFirst,
  normalisePath,
  parseFailures,
  passedOnRerun,
  shareFlakes,
  unchangedFile,
} from '../src/core/flake.ts';
import type { Event } from '../src/storage/schema.ts';

const REFRESHING =
  'Loading and refresh progress > shows Refreshing under the app bar only while a board poll is in flight';

describe('parseFailures', () => {
  it('reads Vitest FAIL lines, test and whole-file, through ANSI escapes', () => {
    const log = [
      ' RUN  v5.1.0 C:/w',
      ' ❯ web/src/App.test.tsx (50 tests | 1 failed) 75287ms',
      '⎯⎯⎯ Failed Tests 1 ⎯⎯⎯',
      '',
      ` FAIL  web/src/App.test.tsx > ${REFRESHING}`,
      'TestingLibraryElementError: Unable to find role="alert"',
      '\u001b[31m FAIL \u001b[39m tests/cli.test.ts > cli > \u001b[1mprints\u001b[22m\r',
      ' FAIL  tests/broken.test.ts [ tests/broken.test.ts ]',
      ' FAIL  tests/bare.test.ts',
      ` FAIL  web/src/App.test.tsx > ${REFRESHING}`,
    ].join('\n');
    expect(parseFailures(log)).toEqual([
      { file: 'web/src/App.test.tsx', name: REFRESHING },
      { file: 'tests/cli.test.ts', name: 'cli > prints' },
      { file: 'tests/broken.test.ts', name: null },
      { file: 'tests/bare.test.ts', name: null },
    ]);
  });

  it('strips OSC sequences and other control characters from test names', () => {
    const log =
      ' FAIL  a.test.ts > \u001b]0;title\u0007x\u001b]8;;http://e\u001b\\y\u0000\u0008\u009bz';
    expect(parseFailures(log)).toEqual([{ file: 'a.test.ts', name: 'xyz' }]);
  });

  it('reads a long run of spaces in linear time', () => {
    const spaces = ' '.repeat(200_000);
    const started = Date.now();
    expect(parseFailures(`FAIL${spaces}a.test.ts${spaces}x\n${spaces}`)).toEqual([
      { file: `a.test.ts${spaces}x`, name: null },
    ]);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('returns [] without FAIL lines', () => {
    expect(parseFailures('Test Files  1 passed (1)\n')).toEqual([]);
    expect(parseFailures('')).toEqual([]);
  });
});

describe('parseFailures, Playwright list reporter', () => {
  const AUDIO = 'audio lab is linked from navigation and loads directly';

  it('names a failure once from the numbered header and its summary duplicate', () => {
    const log = [
      'Running 5 tests using 2 workers',
      '',
      '  ok  1 [game] › e2e\\game.spec.ts:7:1 › loads the game (4.2s)',
      `  x   5 [studio] › e2e\\studio-audio.spec.ts:21:1 › ${AUDIO} (17.5s)`,
      '',
      `  1) [studio] › e2e\\studio-audio.spec.ts:21:1 › ${AUDIO} `,
      '',
      '    Error: expect(locator).toBeVisible() failed',
      '        at e2e\\studio-audio.spec.ts:25:40',
      '',
      '  1 failed',
      `    [studio] › e2e\\studio-audio.spec.ts:21:1 › ${AUDIO} `,
      '  4 passed (30.1s)',
    ].join('\r\n');
    expect(parseFailures(log)).toEqual([
      { file: 'e2e/studio-audio.spec.ts', line: 21, name: AUDIO },
    ]);
  });

  it('reads a header and a summary entry without [project], and a nested title', () => {
    expect(parseFailures('  1) e2e/a.spec.ts:3:5 › first\n')).toEqual([
      { file: 'e2e/a.spec.ts', line: 3, name: 'first' },
    ]);
    expect(parseFailures('  1 failed\n    e2e\\b.spec.ts:12:3 › suite › test \n')).toEqual([
      { file: 'e2e/b.spec.ts', line: 12, name: 'suite › test' },
    ]);
  });

  it('reads a header through ANSI escapes and a trailing CR', () => {
    const log = '\u001b[31m  1) [p] › e2e\\a.spec.ts:9:1 › \u001b[1mbreaks\u001b[22m \u001b[39m\r';
    expect(parseFailures(log)).toEqual([{ file: 'e2e/a.spec.ts', line: 9, name: 'breaks' }]);
  });

  it('returns Vitest and Playwright entries together, in log order', () => {
    const log = [
      ' FAIL  tests/a.test.ts > one',
      '  1) [p] › e2e\\b.spec.ts:4:1 › two',
      ' FAIL  tests/c.test.ts',
    ].join('\n');
    expect(parseFailures(log)).toEqual([
      { file: 'tests/a.test.ts', name: 'one' },
      { file: 'e2e/b.spec.ts', line: 4, name: 'two' },
      { file: 'tests/c.test.ts', name: null },
    ]);
  });

  it('never reads a progress line, whatever its status mark', () => {
    const log = [
      '  ok  1 [p] › e2e\\a.spec.ts:1:1 › t (1.0s)',
      '  x   5 [p] › a.spec.ts:1:1 › t (1.0s)',
      '  ✓  1 [p] › a.spec.ts:1:1 › t (1.0s)',
      '  ✘  2 [p] › a.spec.ts:1:1 › t (1.0s)',
      '  -   3 [p] › a.spec.ts:1:1 › t',
      '  ok  4 a.spec.ts:1:1 › t (1.0s)',
      '  x   6 a.spec.ts:1:1 › t (1.0s)',
    ].join('\n');
    expect(parseFailures(log)).toEqual([]);
  });

  it('reads a long run of spaces in linear time', () => {
    const spaces = ' '.repeat(200_000);
    const started = Date.now();
    const log = `${spaces}1) [p] › a.spec.ts:1:1 › a${spaces}b${spaces}\n${spaces}ok${spaces}1 [p] › a.spec.ts:1:1 › t\n`;
    expect(parseFailures(log)).toEqual([{ file: 'a.spec.ts', line: 1, name: `a${spaces}b` }]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('normalisePath', () => {
  it('joins the cwd, converts backslashes, and collapses ./ and . segments', () => {
    expect(normalisePath('.', 'web/src/App.test.tsx')).toBe('web/src/App.test.tsx');
    expect(normalisePath('web', 'src/App.test.tsx')).toBe('web/src/App.test.tsx');
    expect(normalisePath('.', 'web\\src\\App.test.tsx')).toBe('web/src/App.test.tsx');
    expect(normalisePath('./web/.', './src/./App.test.tsx')).toBe('web/src/App.test.tsx');
  });

  it('refuses absolute paths and paths that leave the worktree', () => {
    expect(normalisePath('.', '../x.test.ts')).toBeNull();
    expect(normalisePath('web', 'src/../../x.test.ts')).toBeNull();
    expect(normalisePath('.', '/abs/x.test.ts')).toBeNull();
    expect(normalisePath('.', 'C:\\w\\x.test.ts')).toBeNull();
  });
});

describe('unchangedFile (rule b)', () => {
  const app = [{ file: 'web/src/App.test.tsx', name: REFRESHING }];
  it('fires only when every test file is outside the changed list', () => {
    expect(unchangedFile(app, '.', ['src/ops/verify.ts'])).toBe(true);
    expect(unchangedFile(app, '.', ['web/src/App.test.tsx'])).toBe(false);
    const two = [...app, { file: 'tests/verify.test.ts', name: null }];
    expect(unchangedFile(two, '.', ['tests/verify.test.ts'])).toBe(false);
  });

  it('does not fire without parsed tests', () => {
    expect(unchangedFile([], '.', [])).toBe(false);
  });

  it('compares worktree-relative paths', () => {
    const rel = [{ file: 'src/App.test.tsx', name: 'x' }];
    expect(unchangedFile(rel, 'web', ['web/src/App.test.tsx'])).toBe(false);
    const back = [{ file: 'web\\src\\App.test.tsx', name: 'x' }];
    expect(unchangedFile(back, '.', ['web/src/App.test.tsx'])).toBe(false);
    const dot = [{ file: './web/src/App.test.tsx', name: 'x' }];
    expect(unchangedFile(dot, '.', ['web/src/App.test.tsx'])).toBe(false);
    expect(unchangedFile(dot, '.', ['src/other.ts'])).toBe(true);
  });

  it('treats an escaping or absolute path as changed', () => {
    expect(unchangedFile([{ file: '../x.test.ts', name: 'x' }], '.', [])).toBe(false);
    expect(unchangedFile([{ file: '/abs/x.test.ts', name: 'x' }], '.', [])).toBe(false);
  });
});

describe('passedOnRerun (rule a)', () => {
  const failed = { id: 1, tree: 't1', status: 'failed', configFingerprint: 'p' };
  const pass = { id: 2, tree: 't1', status: 'passed', configFingerprint: 'p' };
  it('fires for a failed run followed by a pass at the same tree', () => {
    expect(passedOnRerun(failed, pass)).toBe(true);
  });
  it('does not fire for another tree or policy, an earlier pass, or a run that did not fail', () => {
    expect(passedOnRerun(failed, { ...pass, tree: 't2' })).toBe(false);
    expect(passedOnRerun(failed, { ...pass, configFingerprint: 'q' })).toBe(false);
    expect(passedOnRerun({ ...failed, id: 3 }, pass)).toBe(false);
    expect(passedOnRerun({ ...failed, status: 'interrupted' }, pass)).toBe(false);
  });
});

describe('flakeReason and flakeView', () => {
  it('names the first test, the run, and the short head; or the check', () => {
    const run = { id: 12, head: 'abc1234def567' };
    expect(
      flakeReason(run, 'check', [{ file: 'web/src/App.test.tsx', name: REFRESHING }], 'why'),
    ).toBe(`web/src/App.test.tsx > ${REFRESHING} failed in run 12 at abc1234; why`);
    expect(flakeReason(run, 'check', [], 'why')).toBe(
      'check check failed in run 12 at abc1234; why',
    );
  });

  it('shows the newest event for a live job only', () => {
    const e = {
      id: 1,
      jobId: 'job-1',
      type: 'verification.flaky',
      payload: {
        runId: 3,
        head: 'h',
        tree: 't',
        check: 'check',
        tests: [],
        rule: 'passed-on-rerun',
        reason: 'r',
      },
      actor: null,
      createdAt: '2026-11-18T00:00:00.000Z',
    } satisfies Event;
    expect(flakeView({ status: 'running' }, e)).toEqual({
      runId: 3,
      head: 'h',
      check: 'check',
      tests: [],
      rule: 'passed-on-rerun',
      reason: 'r',
      at: '2026-11-18T00:00:00.000Z',
      sharedWith: [],
    });
    // Dismissed once a newer run passed; an older pass does not dismiss it.
    expect(flakeView({ status: 'running' }, e, 4)).toBeNull();
    expect(flakeView({ status: 'running' }, e, 3)?.runId).toBe(3);
    expect(flakeView({ status: 'running' }, e, 2)?.runId).toBe(3);
    expect(flakeView({ status: 'running' }, undefined)).toBeNull();
    expect(flakeView({ status: 'completed' }, e)).toBeNull();
    expect(flakeView({ status: 'cancelled' }, e)).toBeNull();
    const many = Array.from({ length: 40 }, (_, i) => ({
      file: `t${String(i)}.test.ts`,
      name: null,
    }));
    const view = flakeView({ status: 'running' }, { ...e, payload: { ...e.payload, tests: many } });
    expect(view?.tests).toEqual(many.slice(0, 5));
  });
});

const flag = (over: Partial<Flake> = {}): Flake => ({
  runId: 7,
  head: 'h1',
  check: 'check',
  tests: [{ file: 'web/src/App.test.tsx', name: REFRESHING }],
  rule: 'unchanged-file',
  reason: 'r',
  at: '2026-11-19T00:00:00.000Z',
  sharedWith: [],
  ...over,
});

describe('integrateFirst', () => {
  const latest = { id: 7, status: 'failed', head: 'h1' };
  it('fires for an unchanged-file flag on the latest failed run at HEAD with a moved base', () => {
    expect(integrateFirst(flag(), latest, 'h1', 2)).toBe(true);
  });
  it('does not fire otherwise', () => {
    expect(integrateFirst(flag(), latest, 'h1', 0)).toBe(false);
    expect(integrateFirst(flag(), latest, 'h1', null)).toBe(false);
    expect(integrateFirst(null, latest, 'h1', 2)).toBe(false);
    expect(integrateFirst(flag({ rule: 'passed-on-rerun' }), latest, 'h1', 2)).toBe(false);
    expect(integrateFirst(flag(), { ...latest, id: 8 }, 'h1', 2)).toBe(false);
    expect(integrateFirst(flag(), { ...latest, status: 'passed' }, 'h1', 2)).toBe(false);
    expect(integrateFirst(flag(), latest, 'h2', 2)).toBe(false);
    expect(integrateFirst(flag(), undefined, 'h1', 2)).toBe(false);
  });
});

describe('shareFlakes and flakeLabel', () => {
  it('names the other jobs whose flag names the same first test', () => {
    const out = shareFlakes(
      new Map([
        ['job-a', flag()],
        ['job-b', flag({ reason: 'b' })],
        ['job-c', flag({ tests: [{ file: 'web/src/App.test.tsx', name: 'other' }] })],
        ['job-d', flag({ tests: [] })],
      ]),
    );
    expect([...out].map(([id, f]) => [id, f.sharedWith])).toEqual([
      ['job-a', ['job-b']],
      ['job-b', ['job-a']],
      ['job-c', []],
      ['job-d', []],
    ]);
    expect(flakeLabel(out.get('job-a') ?? flag())).toBe(
      'likely machine-wide flaky test (also failing in job-b): r',
    );
    expect(flakeLabel(out.get('job-c') ?? flag({ sharedWith: ['x'] }))).toBe(
      'likely flaky test: r',
    );
  });
});

describe('countMatchingLines', () => {
  it('counts lines matching the pattern after cleaning CRLF and escape sequences', () => {
    const log = 'SKIP a\r\n\u001b[33mSKIP b\u001b[0m\nok SKIP c\n\nSKIP';
    expect(countMatchingLines(log, '^SKIP ')).toBe(2);
    expect(countMatchingLines(log, 'SKIP')).toBe(4);
    expect(countMatchingLines(log, '^skip')).toBe(0);
    expect(countMatchingLines('', '^$')).toBe(1);
  });
});
