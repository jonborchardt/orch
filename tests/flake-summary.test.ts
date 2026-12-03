import { describe, expect, it } from 'vitest';

import { parseTestSummary } from '../src/core/flake.ts';

// Captured Vitest 4 default-reporter tails.
const VITEST_PASSED = `
 ✓ tests/flake.test.ts (31 tests) 25ms
 ✓ tests/sensitive.test.ts (48 tests) 61ms

 Test Files  2 passed (2)
      Tests  79 passed (79)
   Start at  10:04:12
   Duration  1.42s (transform 310ms, setup 0ms, collect 520ms, tests 86ms, environment 0ms, prepare 210ms)

`;

const VITEST_FAILED = `
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯

 Test Files  1 failed | 3 passed (4)
      Tests  2 failed | 110 passed (112)
     Errors  1 error
   Start at  09:58:40
   Duration  12.03s (transform 1.1s, setup 0ms, collect 3.2s, tests 9.8s, environment 1ms, prepare 900ms)
`;

const VITEST_SKIPPED = `
 Test Files  4 passed | 1 skipped (5)
      Tests  40 passed | 3 skipped | 2 todo (45)
   Start at  11:00:00
   Duration  2.10s
`;

// The same passed tail as Vitest prints it to a terminal: colours, CRLF.
const VITEST_ANSI =
  '\x1b[2m Test Files \x1b[22m \x1b[1m\x1b[32m2 passed\x1b[39m\x1b[22m\x1b[90m (2)\x1b[39m\r\n' +
  '\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[31m1 failed\x1b[39m\x1b[22m\x1b[2m | \x1b[22m\x1b[1m\x1b[32m5 passed\x1b[39m\x1b[22m\x1b[90m (6)\x1b[39m\r\n' +
  '\x1b[2m   Start at \x1b[22m 10:04:12\r\n' +
  '\x1b[2m   Duration \x1b[22m 1.42s\x1b[2m (transform 310ms)\x1b[22m\r\n\r\n';

// Captured Playwright list-reporter tails.
const PW_PASSED = `
  ✓  1 [chromium] › e2e/board.spec.ts:5:3 › shows the board (1.2s)
  ✓  2 [chromium] › e2e/board.spec.ts:12:3 › opens a job (900ms)

  2 passed (4.1s)
`;

const PW_FAILED = `
  1) [chromium] › e2e/board.spec.ts:12:3 › opens a job ─────────────────────────

    Error: expect(locator).toBeVisible() failed

  1 failed
    [chromium] › e2e/board.spec.ts:12:3 › opens a job ──────────────────────────
  1 flaky
    [chromium] › e2e/tickets.spec.ts:8:3 › lists tickets ───────────────────────
  2 skipped
  1 did not run
  6 passed (12.4s)
`;

const HTML_HINT = `

To open last HTML report run:

  npx playwright show-report

`;

describe('parseTestSummary', () => {
  it('reads a Vitest summary ending the log (AC1)', () => {
    expect(parseTestSummary(VITEST_PASSED)).toEqual({ passed: 79, failed: 0, skipped: 0 });
    expect(parseTestSummary(VITEST_FAILED)).toEqual({ passed: 110, failed: 2, skipped: 0 });
    expect(parseTestSummary(VITEST_SKIPPED)).toEqual({ passed: 40, failed: 0, skipped: 5 });
    expect(parseTestSummary(VITEST_ANSI)).toEqual({ passed: 5, failed: 1, skipped: 0 });
  });

  it('reads a Playwright list summary, with or without the report hint (AC2)', () => {
    expect(parseTestSummary(PW_PASSED)).toEqual({ passed: 2, failed: 0, skipped: 0 });
    expect(parseTestSummary(PW_PASSED + HTML_HINT)).toEqual({ passed: 2, failed: 0, skipped: 0 });
    // flaky counts as passed; did not run as skipped.
    const failed = { passed: 7, failed: 1, skipped: 3 };
    expect(parseTestSummary(PW_FAILED)).toEqual(failed);
    expect(parseTestSummary(PW_FAILED + HTML_HINT + '\n\n')).toEqual(failed);
    expect(parseTestSummary(PW_FAILED.replace(/\n/g, '\r\n') + HTML_HINT)).toEqual(failed);
  });

  it('returns null for a log without a runner summary (AC3)', () => {
    const tsc =
      "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n\nFound 1 error in src/a.ts:3\n";
    const eslint =
      "\nE:\\repo\\src\\a.ts\n  3:7  error  'x' is assigned a value but never used  @typescript-eslint/no-unused-vars\n\n✖ 1 problem (1 error, 0 warnings)\n";
    expect(parseTestSummary(tsc)).toBeNull();
    expect(parseTestSummary(eslint)).toBeNull();
    expect(parseTestSummary('')).toBeNull();
    expect(parseTestSummary('\n\n')).toBeNull();
  });

  it('returns null when anything follows the summary (AC4)', () => {
    expect(parseTestSummary(VITEST_PASSED + '> next-step\n')).toBeNull();
    expect(parseTestSummary(VITEST_FAILED + 'npm error code 1\n')).toBeNull();
    expect(parseTestSummary(PW_PASSED + 'npm error code 1\n')).toBeNull();
    expect(parseTestSummary(PW_FAILED + HTML_HINT + '> next-step\n')).toBeNull();
  });

  it('refuses a Vitest block with a foreign line or an unknown count', () => {
    expect(parseTestSummary('      Tests  3 passed (3)\nhello\n   Duration  1s\n')).toBeNull();
    expect(parseTestSummary('      Tests  3 passed | 1 weird (4)\n   Duration  1s\n')).toBeNull();
    expect(parseTestSummary('   Duration  1s\n')).toBeNull();
  });
});
