/**
 * The readiness grade: the pure rule with explicit facts, and GitHub's facts read through the
 * stateful gh shim (no network).
 */
import { tmpdir } from 'node:os';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  gradeReadiness,
  localTests,
  type ReadinessFacts,
  syncHint,
} from '../src/core/readiness.ts';
import { branchRuleFacts } from '../src/integrations/github.ts';
import { type GhShim, ghShim } from './helpers.ts';

const facts = (
  policyTest: boolean | null,
  requiredChecks: boolean | null,
  upToDate: boolean | null,
  protection: boolean | null,
): ReadinessFacts => ({ policyTest, requiredChecks, upToDate, protection });

describe('gradeReadiness', () => {
  it('grades by the number of true facts: A=4, B=3, C=2, D=1 or 0', () => {
    expect(gradeReadiness(facts(true, true, true, true))).toMatchObject({
      letter: 'A',
      met: 4,
      advice: [],
    });
    expect(gradeReadiness(facts(true, true, false, true))).toMatchObject({ letter: 'B', met: 3 });
    expect(gradeReadiness(facts(true, false, false, true))).toMatchObject({ letter: 'C', met: 2 });
    expect(gradeReadiness(facts(true, false, false, false))).toMatchObject({ letter: 'D', met: 1 });
    expect(gradeReadiness(facts(false, false, false, false))).toMatchObject({
      letter: 'D',
      met: 0,
    });
  });

  it('never counts an unknown fact as met, names it, and gives one advice line per unmet fact', () => {
    const g = gradeReadiness(facts(true, null, false, null));
    expect(g).toMatchObject({ letter: 'D', met: 1 });
    expect(g.advice).toHaveLength(3);
    expect(g.advice[0]).toMatch(/status check.*unknown/);
    expect(g.advice[1]).toMatch(/up to date before merging/);
    // orch cannot merge through a queue, so the advice never recommends one (decision
    // 2026-12-03-no-merge-queue-support).
    expect(g.advice[1]).not.toMatch(/merge queue/);
    expect(g.advice[1]).not.toMatch(/unknown/);
    expect(g.advice[2]).toMatch(/Protect the base branch.*unknown/);
    // The policy advice names the rule it applies.
    expect(gradeReadiness(facts(false, true, true, true)).advice).toEqual([
      expect.stringMatching(/named or invoking "test"/),
    ]);
  });

  it('reports each fact as its own entry with its own state', () => {
    const g = gradeReadiness(facts(null, true, false, true));
    expect(g.report).toEqual([
      { fact: 'policyTest', label: 'local tests', state: 'unknown' },
      { fact: 'requiredChecks', label: 'required checks', state: 'yes' },
      { fact: 'upToDate', label: 'up to date', state: 'no' },
      { fact: 'protection', label: 'protection', state: 'yes' },
    ]);
    expect(g).toMatchObject({ letter: 'C', met: 2 });
  });

  it('excludes every unknown fact from met, and blames GitHub only for the GitHub facts', () => {
    const g = gradeReadiness(facts(null, null, null, null));
    expect(g).toMatchObject({ letter: 'D', met: 0 });
    expect(g.report.map((f) => f.state)).toEqual(['unknown', 'unknown', 'unknown', 'unknown']);
    expect(g.advice).toHaveLength(4);
    expect(g.advice[0]).toMatch(/unknown: no required check name shows whether tests run/);
    expect(g.advice[0]).not.toMatch(/GitHub/);
    for (const line of g.advice.slice(1)) expect(line).toMatch(/unknown: GitHub did not say/);
  });

  it('caps A at B on a permission gap and adds its advice; B, C, D only gain the line', () => {
    const gap = { uncovered: ['pnpm'], repo: 'github.com/o/a', file: '/cfg/factory.json' };
    const capped = gradeReadiness(facts(true, true, true, true), gap);
    expect(capped).toMatchObject({ letter: 'B', met: 4, uncovered: ['pnpm'] });
    expect(capped.advice).toHaveLength(1);
    expect(capped.advice[0]).toContain('"Bash(pnpm *)"');
    expect(capped.advice[0]).toContain('repoAllowedTools');
    expect(capped.advice[0]).toContain('github.com/o/a');
    expect(capped.advice[0]).toContain('/cfg/factory.json');
    expect(gradeReadiness(facts(true, true, true, true), { ...gap, uncovered: [] })).toMatchObject({
      letter: 'A',
      advice: [],
      uncovered: [],
    });
    for (const [f, letter] of [
      [facts(true, true, false, true), 'B'],
      [facts(true, false, false, true), 'C'],
      [facts(false, false, false, false), 'D'],
    ] as const) {
      const plain = gradeReadiness(f);
      const g = gradeReadiness(f, gap);
      expect(g.letter).toBe(letter);
      expect(g.met).toBe(plain.met);
      expect(g.advice).toEqual([...plain.advice, capped.advice[0]]);
    }
  });

  const cmd = (id: string, args: string[] = [], required = true) => ({ id, args, required });

  it('does not credit typecheck, lint, format:check, and build as local tests (ticket 0370)', () => {
    const policyTest = localTests([
      cmd('typecheck', ['run', 'typecheck']),
      cmd('lint', ['run', 'lint']),
      cmd('format', ['run', 'format:check']),
      cmd('build', ['run', 'build']),
    ]);
    expect(policyTest).toBeNull();
    const g = gradeReadiness(facts(policyTest, true, true, true));
    expect(g).toMatchObject({ letter: 'B', met: 3 });
    expect(g.advice).toEqual([expect.stringMatching(/"test".*unknown: no required check name/)]);
  });

  it('knows local tests only from a whole "test" token in a required check', () => {
    expect(localTests([cmd('check')])).toBeNull();
    expect(localTests([cmd('test')])).toBe(true);
    expect(localTests([cmd('ci', ['run', 'test:unit'])])).toBe(true);
    expect(localTests([cmd('go', ['test', './...'])])).toBe(true);
    expect(localTests([cmd('unit', ['run', 'TESTS'])])).toBe(true);
    expect(localTests([cmd('latest', ['run', 'contest'])])).toBeNull();
    // An optional test check is no credit, and nothing required is a plain no.
    expect(localTests([cmd('lint'), cmd('test', [], false)])).toBeNull();
    expect(localTests([cmd('test', [], false)])).toBe(false);
    expect(localTests([])).toBe(false);
  });
});

describe('branchRuleFacts through the gh shim', () => {
  let shim: GhShim;
  beforeAll(() => {
    shim = ghShim('acme/alpha');
    Object.assign(process.env, shim.env);
  });
  afterAll(() => {
    for (const k of Object.keys(shim.env)) Reflect.deleteProperty(process.env, k);
    shim.cleanup();
  });
  beforeEach(() => {
    shim.reset();
  });
  const read = () => branchRuleFacts('acme/alpha', 'main', tmpdir());

  it('reads classic protection with strict and a protected branch as all three true', () => {
    shim.write({
      protection: { strict: true, contexts: ['ci'] },
      api: { 'repos/acme/alpha/branches/main': { name: 'main', protected: true } },
    });
    expect(read()).toEqual({ requiredChecks: true, upToDate: true, protection: true });
  });

  it('counts a merge_queue ruleset alone as up to date (and the ruleset as protection)', () => {
    shim.write({ rules: [{ type: 'merge_queue', parameters: {} }] });
    expect(read()).toEqual({ requiredChecks: false, upToDate: true, protection: true });
  });

  it('reads a ruleset with required checks and the strict policy', () => {
    shim.write({
      rules: [
        {
          type: 'required_status_checks',
          parameters: {
            required_status_checks: [{ context: 'ci' }],
            strict_required_status_checks_policy: true,
          },
        },
      ],
    });
    expect(read()).toEqual({ requiredChecks: true, upToDate: true, protection: true });
  });

  it('answers false for a 404 everywhere without throwing', () => {
    expect(read()).toEqual({ requiredChecks: false, upToDate: false, protection: false });
  });

  it('answers null for every fact when gh fails, and when gh is missing', () => {
    shim.write({ fail: 'api ' });
    expect(read()).toEqual({ requiredChecks: null, upToDate: null, protection: null });
    const saved = process.env['ORCH_GH_SHIM'];
    const path = process.env['PATH'];
    try {
      delete process.env['ORCH_GH_SHIM'];
      process.env['PATH'] = '';
      expect(read()).toEqual({ requiredChecks: null, upToDate: null, protection: null });
    } finally {
      process.env['ORCH_GH_SHIM'] = saved;
      process.env['PATH'] = path;
    }
  });
});

describe('syncHint', () => {
  it('names the direction between the branch and origin', () => {
    expect(syncHint('main', { ahead: 2, behind: 0 })).toBe('git push origin main');
    const diverged = syncHint('main', { ahead: 2, behind: 3 });
    expect(diverged).toContain('diverged');
    expect(diverged).toContain('2 local');
    expect(diverged).toContain('3 on origin');
    expect(diverged).not.toContain('git push');
    expect(diverged).not.toContain('pull --ff-only');
    for (const hint of [syncHint('main', null), syncHint('main', { ahead: 0, behind: 0 })]) {
      expect(hint).toContain('git switch main');
      expect(hint).not.toContain('git push');
    }
  });

  it('throws for a branch that is only behind, which is ready and has no hint', () => {
    expect(() => syncHint('main', { ahead: 0, behind: 3 })).toThrow('only behind origin/main');
  });
});
