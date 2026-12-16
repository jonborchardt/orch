/**
 * Ticket 0040: a check's `successPattern` (an exit 0 without a matching line is
 * `pattern-missing`) and `skipPattern` (matching lines are the skipped count when no summary was
 * parsed): parsing, fingerprints, and real `node` subprocess checks.
 */
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { jobArtifactDir } from '../src/core/paths.ts';
import {
  canonicalPolicy,
  diffPolicy,
  formatPolicy,
  parsePolicy,
  parsePolicyText,
  policyFingerprint,
} from '../src/core/verification.ts';
import { worktreeOf } from '../src/ops/tree.ts';
import { latestValidRun, testCountItems } from '../src/ops/verify.ts';
import { getJob } from '../src/storage/jobs.ts';
import { type Ctx, go, makePolicyRepo, passSpec, start, verify } from './drive.ts';
import { commitFile, gitIn, json, orch, type TempStore, tempStore } from './helpers.ts';

const check = { id: 'check', command: 'node', args: ['check.js'] };
const policy = (extra: Record<string, unknown> = {}) =>
  parsePolicy({ verification: { commands: [{ ...check, ...extra }] } });

describe('parsing successPattern and skipPattern', () => {
  it('leaves a policy without them byte-identical (AC1)', () => {
    const p = policy();
    expect(canonicalPolicy(p)).toBe(
      '[{"args":["check.js"],"command":"node","cwd":".","id":"check","required":true,"timeoutMs":600000}]',
    );
    expect(policyFingerprint(p)).toBe('724360f0064ec9b6');
    expect(formatPolicy(p)).not.toMatch(/Pattern/);
    // A real pattern-free policy (orch's own factory.json as of ticket 0040, inlined so a later
    // edit to the repository's file cannot move the pin): its fingerprint predates patterns.
    const own = JSON.stringify({
      verification: {
        authority: 'ci',
        commands: [
          { id: 'typecheck', command: 'npm', args: ['run', 'typecheck'], required: true },
          { id: 'lint', command: 'npm', args: ['run', 'lint'], required: true },
          { id: 'format', command: 'npm', args: ['run', 'format:check'], required: true },
          { id: 'build', command: 'npm', args: ['run', 'build'], required: true },
        ],
        regression: { command: 'npx', args: ['vitest', 'run'], timeoutMs: 1800000 },
      },
    });
    expect(policyFingerprint(parsePolicyText(own))).toBe('c1478dbcf091e055');
  });

  it('fingerprints, diffs, and round-trips either key (AC2)', () => {
    for (const extra of [
      { successPattern: '^ok$' },
      { skipPattern: '^SKIP ' },
      { successPattern: '^ok$', skipPattern: '^SKIP ' },
    ]) {
      const p = policy(extra);
      expect(p.commands[0]).toMatchObject(extra);
      expect(policyFingerprint(p)).not.toBe(policyFingerprint(policy()));
      expect(diffPolicy(policy(), p)).toMatchObject({ changed: true, modified: ['check'] });
      expect(parsePolicyText(formatPolicy(p))).toEqual(p);
    }
  });

  it('refuses a malformed pattern with a ValidationError naming the key (AC3)', () => {
    for (const bad of ['(', 1, null, '', 'a\nb', 'x'.repeat(201)]) {
      for (const key of ['successPattern', 'skipPattern']) {
        expect(() => policy({ [key]: bad })).toThrow(ValidationError);
        expect(() => policy({ [key]: bad })).toThrow(`verification.commands[0].${key}`);
      }
    }
    expect(() => policy({ successPattern: '(' })).toThrow(/not a valid regular expression/);
    expect(policy({ successPattern: 'x'.repeat(200) }).commands[0]?.successPattern).toHaveLength(
      200,
    );
    // Not accepted on the regression command (out of scope).
    expect(() =>
      parsePolicy({
        verification: { commands: [check], regression: { command: 'npx', skipPattern: 'x' } },
      }),
    ).toThrow(/unknown key "skipPattern"/);
  });

  it('a malformed pattern is an INVALID policy and exit 1 from the CLI, no stack trace (AC3)', () => {
    const { clone, bare } = makePolicyRepo(undefined, {
      verification: { commands: [{ ...check, successPattern: '(' }] },
    });
    const store = tempStore();
    try {
      const r = orch(store.home, tmpdir(), ['init', '--check', '--repo', clone]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('INVALID  factory.json: verification.commands[0].successPattern');
      expect(r.out + r.err).not.toMatch(/\n\s+at /);
    } finally {
      store.cleanup();
      for (const d of [clone, bare]) rmSync(d, { recursive: true, force: true });
    }
  });
});

const POLICY = {
  verification: {
    commands: [
      {
        id: 'unit',
        command: 'node',
        args: ['out.js'],
        successPattern: '^all good$',
        skipPattern: '^SKIP ',
      },
    ],
  },
};

/** A script printing these stdout and stderr lines, then exiting with `code`. */
const script = (stdout: string[], stderr: string[] = [], code = 0) =>
  `process.stdout.write(${JSON.stringify(stdout.map((l) => l + '\n').join(''))});\n` +
  `process.stderr.write(${JSON.stringify(stderr.map((l) => l + '\n').join(''))});\n` +
  `process.exitCode = ${String(code)};\n`;

const VITEST = [
  ' Test Files  1 passed (1)',
  '      Tests  4 passed | 1 skipped (5)',
  '   Start at  10:00:00',
  '   Duration  1.00s (transform 10ms)',
];

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makePolicyRepo(undefined, POLICY));
  commitFile(clone, 'out.js', script(['all good', 'SKIP a']));
  gitIn(clone, 'push', '-q', 'origin', 'main');
});
afterEach(() => {
  store.cleanup();
  for (const d of [clone, bare]) rmSync(d, { recursive: true, force: true });
});

function inBuild(title = 'Patterns'): Ctx {
  const c = start(store, clone, title);
  passSpec(store, c);
  go(store, c, 'start');
  return c;
}

/** Commit `out.js` and run the policy; the one check's result. */
function runWith(c: Ctx, body: string) {
  commitFile(c.wt, 'out.js', body);
  const r = verify(store, c);
  return { r, unit: r.checks[0] };
}

describe('successPattern and skipPattern on real checks', () => {
  it('fails an exit 0 without the success line as pattern-missing (AC4)', () => {
    const c = inBuild();
    commitFile(c.wt, 'out.js', script(['done']));
    const cli = orch(store.home, tmpdir(), ['--json', 'verify', c.id, '--token', c.token]);
    expect(cli.code).toBe(1);
    const r = json<{
      status: string;
      hint: string;
      checks: { status: string; outputPath: string }[];
    }>(cli);
    expect(r.status).toBe('failed');
    expect(r.checks[0]?.status).toBe('pattern-missing');
    expect(r.hint).toContain('Required check unit pattern-missing');
    const log = readFileSync(
      join(jobArtifactDir(c.id, store.paths), ...(r.checks[0]?.outputPath ?? '').split('/')),
      'utf8',
    );
    expect(log).toContain('status: pattern-missing');
    expect(log).toContain('pattern-missing: no output line matched successPattern "^all good$"');
  });

  it('passes with the line on either stream, and a non-zero exit stays failed (AC5)', () => {
    const c = inBuild();
    expect(runWith(c, script(['all good'])).unit?.status).toBe('passed');
    expect(runWith(c, script(['x'], ['all good'])).unit?.status).toBe('passed');
    const bad = runWith(c, script(['all good'], [], 1));
    expect(bad.unit?.status).toBe('failed');
    expect(bad.r.status).toBe('failed');
  });

  it('counts skipPattern lines when no summary was parsed, never over one (AC6)', () => {
    const c = inBuild();
    const counted = runWith(c, script(['SKIP a', 'all good', 'SKIP b'], ['SKIP c']));
    expect(counted.unit).toMatchObject({
      status: 'passed',
      testsSkipped: 3,
      testsPassed: null,
      testsFailed: null,
    });
    const summary = runWith(c, script(['SKIP a', 'SKIP b', ...VITEST], ['all good']));
    expect(summary.unit).toMatchObject({
      status: 'passed',
      testsPassed: 4,
      testsFailed: 0,
      testsSkipped: 1,
    });
  });

  it('feeds the base comparison: skipped tests rose (AC7)', () => {
    const base = inBuild('Base');
    expect(verify(store, base).checks[0]?.testsSkipped).toBe(1);
    const c = inBuild();
    commitFile(c.wt, 'out.js', script(['all good', 'SKIP a', 'SKIP b', 'SKIP c']));
    expect(verify(store, c).status).toBe('passed');
    const job = getJob(store.db, c.id);
    const wt = worktreeOf(job);
    if (!wt) throw new Error('no worktree');
    const mergeBase = gitIn(wt.path, 'merge-base', 'origin/main', 'HEAD');
    expect(testCountItems(store, job, latestValidRun(store, job, wt), mergeBase, wt.path)).toEqual([
      'unit: skipped tests rose from 1 to 3',
    ]);
  });
});
