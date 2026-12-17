/**
 * `verification.authority` in factory.json: parsing, fingerprints, policy diffs, the documented
 * ORCH opt-in, a change of authority needing a human's accept-policy, and `orch verify` running
 * only the policy's commands under `ci`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { installRoot } from '../src/core/paths.ts';
import {
  canonicalPolicy,
  diffPolicy,
  formatPolicy,
  parsePolicy,
  parsePolicyText,
  policyFingerprint,
} from '../src/core/verification.ts';
import { dashboardAction } from '../src/ops/actions.ts';
import { pushBranch } from '../src/ops/github.ts';
import { worktreeOf } from '../src/ops/tree.ts';
import { effectivePolicy } from '../src/ops/verify.ts';
import { claimJob, getJob } from '../src/storage/jobs.ts';
import {
  add,
  CI_POLICY,
  go,
  passRound,
  POLICY,
  SESSION,
  start,
  toReview,
  useCiAuthority,
  verify,
} from './drive.ts';
import { commitFile } from './helpers.ts';
import { clone, store } from './verify-fixture.ts';

const check = { id: 'check', command: 'node', args: ['check.js'] };
const local = (extra: Record<string, unknown> = {}) =>
  parsePolicy({ verification: { ...extra, commands: [check] } });

describe('parsing authority', () => {
  it('absent or "local" is the old policy, byte for byte', () => {
    const before =
      '[{"args":["check.js"],"command":"node","cwd":".","id":"check","required":true,"timeoutMs":600000}]';
    for (const p of [local(), local({ authority: 'local' })]) {
      expect(p).toEqual({ commands: [expect.objectContaining({ id: 'check' })] });
      expect(canonicalPolicy(p)).toBe(before);
      expect(policyFingerprint(p)).toBe(policyFingerprint(local()));
      expect(formatPolicy(p)).not.toContain('authority');
    }
  });

  it('"ci" parses, round-trips, and changes the fingerprint; other values fail', () => {
    const ci = local({ authority: 'ci' });
    expect(ci.authority).toBe('ci');
    expect(parsePolicyText(formatPolicy(ci))).toEqual(ci);
    expect(policyFingerprint(ci)).not.toBe(policyFingerprint(local()));
    for (const bad of ['both', 'CI', 1, null]) {
      expect(() => local({ authority: bad })).toThrow(ValidationError);
    }
    expect(() => local({ authority: 'both' })).toThrow(/verification.authority must be one of/);
  });

  it('formatPolicy writes regression (defaults omitted) and round-trips it', () => {
    const vitest = { command: 'npx', args: ['vitest', 'run'] };
    for (const regression of [vitest, { ...vitest, cwd: 'pkg', timeoutMs: 1_800_000 }]) {
      for (const extra of [{}, { authority: 'ci' }]) {
        const p = local({ ...extra, regression });
        expect(p.regression).toBeDefined();
        expect(parsePolicyText(formatPolicy(p))).toEqual(p);
      }
    }
    expect(formatPolicy(local({ regression: vitest }))).not.toMatch(/cwd|timeoutMs/);
    expect(formatPolicy(local())).not.toContain('regression');
    expect(formatPolicy(local({ authority: 'ci' }))).not.toContain('regression');
  });

  it("orch's own factory.json turns on the bug-regression gate and names fast for review (tickets 0270, 0527)", () => {
    const p = parsePolicyText(readFileSync(join(installRoot(), 'factory.json'), 'utf8'));
    expect(p.regression).toEqual({
      command: 'npx',
      args: ['vitest', 'run'],
      cwd: '.',
      timeoutMs: 1_800_000,
    });
    // Ticket 0511's local authority is reverted (decision 2026-12-14, "Reverted").
    expect(p.authority).toBe('ci');
    expect(p.commands.map((c) => c.id)).toEqual(['typecheck', 'lint', 'format', 'build']);
    // Two tiers (ticket 0527, decision 2026-12-16-two-tier-github-ci): the pre-review pass waits
    // for fast.yml's `fast`, and ci.yml's full suite skips drafts until the PR is marked ready.
    expect(p.preReviewChecks).toEqual(['fast']);
    const fast = readFileSync(join(installRoot(), '.github', 'workflows', 'fast.yml'), 'utf8');
    expect(fast).toMatch(/^ {2}fast:$/m);
    const ci = readFileSync(join(installRoot(), '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('types: [opened, synchronize, reopened, ready_for_review]');
    const draftIf = "if: github.event_name == 'push' || !github.event.pull_request.draft";
    expect(ci.split(draftIf).length - 1).toBe(2);
  });

  it('preReviewChecks parses only under ci as a non-empty list of unique names', () => {
    const p = local({ authority: 'ci', preReviewChecks: ['fast', 'lint'] });
    expect(p.preReviewChecks).toEqual(['fast', 'lint']);
    expect(parsePolicyText(formatPolicy(p))).toEqual(p);
    for (const bad of [[], [''], ['a', 'a'], 'fast', [1], null, {}]) {
      expect(() => local({ authority: 'ci', preReviewChecks: bad }), JSON.stringify(bad)).toThrow(
        /verification.preReviewChecks/,
      );
    }
    for (const extra of [{}, { authority: 'local' }]) {
      expect(() => local({ ...extra, preReviewChecks: ['fast'] })).toThrow(
        /verification.preReviewChecks is allowed only with authority "ci"/,
      );
    }
  });

  it('preReviewChecks joins the fingerprint only when set; changing it is a policy change', () => {
    const ci = local({ authority: 'ci' });
    const before = '{"authority":"ci","commands":[';
    expect(canonicalPolicy(ci).startsWith(before)).toBe(true);
    expect(canonicalPolicy(ci)).not.toContain('preReviewChecks');
    const fast = local({ authority: 'ci', preReviewChecks: ['fast'] });
    const other = local({ authority: 'ci', preReviewChecks: ['fast', 'e2e'] });
    expect(new Set([ci, fast, other].map(policyFingerprint)).size).toBe(3);
    expect(diffPolicy(ci, fast).changed).toBe(true);
    expect(diffPolicy(fast, ci).changed).toBe(true);
    expect(diffPolicy(fast, other).changed).toBe(true);
    expect(diffPolicy(fast, fast).changed).toBe(false);
  });

  it('a change of authority is a policy change; local -> ci weakens', () => {
    const ci = local({ authority: 'ci' });
    expect(diffPolicy(local(), ci)).toEqual({
      changed: true,
      added: [],
      removed: [],
      modified: [],
      weakened: ['authority'],
      authority: 'local -> ci',
    });
    expect(diffPolicy(ci, local())).toMatchObject({
      changed: true,
      weakened: [],
      authority: 'ci -> local',
    });
    expect(diffPolicy(local(), local())).toEqual({
      changed: false,
      added: [],
      removed: [],
      modified: [],
      weakened: [],
    });
  });

  it('verification.regression parses with defaults; bad shapes and unknown keys fail', () => {
    const r = local({ regression: { command: 'npx', args: ['vitest', 'run'] } });
    expect(r.regression).toEqual({
      command: 'npx',
      args: ['vitest', 'run'],
      cwd: '.',
      timeoutMs: 600_000,
    });
    expect(local({ regression: { command: 'node', cwd: './web' } }).regression).toMatchObject({
      args: [],
      cwd: 'web',
    });
    const bad: unknown[] = [
      { command: 'node', id: 'x' },
      { command: 'node', required: true },
      { command: 'node', shell: true },
      { command: 1 },
      { command: './bin/test' },
      { command: 'npm run test' },
      { command: 'node', args: '--test' },
      { command: 'node', cwd: '/abs' },
      { command: 'node', cwd: 'C:/x' },
      { command: 'node', cwd: 'a/../..' },
      { command: 'node', timeoutMs: 10 },
      { command: 'node', timeoutMs: 1.5 },
      { command: 'node', timeoutMs: 2 * 60 * 60_000 },
      'node --test',
      [],
      null,
    ];
    for (const regression of bad) {
      expect(() => local({ regression }), JSON.stringify(regression)).toThrow(ValidationError);
    }
    expect(() => local({ regression: { command: 'node', shell: true } })).toThrow(
      /verification.regression: unknown key "shell"/,
    );
    expect(() => local({ regressions: {} })).toThrow(/verification: unknown key "regressions"/);
  });

  it('regression joins the fingerprint only when set, and changing it is a policy change', () => {
    const before =
      '[{"args":["check.js"],"command":"node","cwd":".","id":"check","required":true,"timeoutMs":600000}]';
    expect(canonicalPolicy(local())).toBe(before);
    const r = local({ regression: { command: 'node', args: ['--test'] } });
    expect(policyFingerprint(r)).not.toBe(policyFingerprint(local()));
    const ci = local({ authority: 'ci' });
    const ciR = local({ authority: 'ci', regression: { command: 'node', args: ['--test'] } });
    expect(policyFingerprint(ciR)).not.toBe(policyFingerprint(ci));
    expect(policyFingerprint(ciR)).not.toBe(policyFingerprint(r));
    expect(diffPolicy(local(), r)).toMatchObject({ changed: true, weakened: [] });
    expect(diffPolicy(r, r).changed).toBe(false);
  });

  it('the decision records the ORCH opt-in as a factory.json that parses', () => {
    const file = join(
      installRoot(),
      'docs',
      'decisions',
      '2026-11-22-ci-authoritative-verification.md',
    );
    const text = readFileSync(file, 'utf8');
    const pending = text.slice(text.indexOf('## ORCH opt-in, carried out'));
    const json = /```json\r?\n([\s\S]*?)```/.exec(pending)?.[1] ?? '';
    const policy = parsePolicyText(json);
    expect(policy.authority).toBe('ci');
    expect(policy.commands.map((c) => [c.command, ...c.args])).toEqual([
      ['npm', 'run', 'typecheck'],
      ['npm', 'run', 'lint'],
      ['npm', 'run', 'format:check'],
      ['npm', 'run', 'build'],
    ]);
  });
});

describe('changing authority needs a human', () => {
  it('local -> ci refuses approval, naming the change, until accept-policy; then ci applies', () => {
    const c = start(store, clone);
    toReview(store, c);
    passRound(store, c);
    go(store, c, 'start');
    commitFile(c.wt, 'factory.json', JSON.stringify(CI_POLICY, null, 2) + '\n');
    verify(store, c);
    add(store, c, 'decision.md');
    expect(() => go(store, c, 'complete')).toThrow(/authority: local -> ci.*accept-policy/);
    go(store, c, 'escalate', 'verification policy needs human acceptance');
    dashboardAction(store, c.id, { action: 'accept-policy' });
    expect(getJob(store.db, c.id).policy?.authority).toBe('ci');
    expect(getJob(store.db, c.id).stage).toBe('approve');
    const c2 = { ...c, token: claimJob(store, c.id, { session: SESSION }).token };
    go(store, c2, 'start');
    verify(store, c2);
    // The accepted authority applies: approval now needs CI to have passed for HEAD.
    expect(() => go(store, c2, 'complete')).toThrow(/GitHub CI the test gate/);
  });

  it('ci -> local refuses the pre-review push until accept-policy; then approval is needed', () => {
    useCiAuthority(clone);
    const c = start(store, clone);
    toReview(store, c);
    expect(getJob(store.db, c.id).stage).toBe('pr');
    go(store, c, 'start');
    commitFile(c.wt, 'factory.json', JSON.stringify(POLICY, null, 2) + '\n');
    verify(store, c);
    expect(() => pushBranch(store, c.id, { token: c.token })).toThrow(/authority: ci -> local/);
    go(store, c, 'escalate', 'verification policy needs human acceptance');
    dashboardAction(store, c.id, { action: 'accept-policy' });
    expect(getJob(store.db, c.id).stage).toBe('pr');
    const c2 = { ...c, token: claimJob(store, c.id, { session: SESSION }).token };
    go(store, c2, 'start');
    verify(store, c2);
    expect(() => pushBranch(store, c.id, { token: c2.token })).toThrow(/No DECISION: APPROVE/);
  });
});

describe('preReviewChecks on a job branch', () => {
  it('adding the key is a policy diff a human accepts', () => {
    useCiAuthority(clone);
    const c = start(store, clone);
    const diff = () => {
      const job = getJob(store.db, c.id);
      const tree = worktreeOf(job);
      if (!tree) throw new Error('no worktree');
      return effectivePolicy(job, tree).diff;
    };
    expect(diff()).toBeNull();
    const two = { verification: { ...CI_POLICY.verification, preReviewChecks: ['fast'] } };
    commitFile(c.wt, 'factory.json', JSON.stringify(two, null, 2) + '\n');
    expect(diff()).toMatchObject({ changed: true });
  });
});

describe('orch verify under ci', () => {
  it('runs exactly the policy commands', () => {
    useCiAuthority(clone);
    const c = start(store, clone);
    go(store, c, 'start');
    add(store, c, 'spec.md');
    add(store, c, 'spec-review-1.md');
    go(store, c, 'complete');
    go(store, c, 'start');
    commitFile(c.wt, 'src/export.ts', '// export\n');
    const r = verify(store, c);
    expect(r.status).toBe('passed');
    expect(r.policy.authority).toBe('ci');
    expect(r.checks.map((x) => x.checkId)).toEqual(['check']);
  });
});
