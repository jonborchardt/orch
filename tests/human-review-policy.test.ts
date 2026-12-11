import { describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import {
  canonicalPolicy,
  diffPolicy,
  MAX_TIMEOUT_MS,
  parsePolicy,
  policyFingerprint,
} from '../src/core/verification.ts';

const check = { id: 'check', command: 'node', args: ['check.js'] };
const hr = { command: 'node', args: ['scripts/needs-human.mjs'], timeoutMs: 600000 };

describe('humanReview in the repository policy', () => {
  it('parses the key with the regression defaults, with or without verification', () => {
    const p = parsePolicy({
      verification: { authority: 'ci', commands: [] },
      humanReview: hr,
    });
    expect(p.humanReview).toEqual({
      command: 'node',
      args: ['scripts/needs-human.mjs'],
      cwd: '.',
      timeoutMs: 600000,
    });
    expect(parsePolicy({ humanReview: { command: 'node' } })).toEqual({
      commands: [],
      humanReview: { command: 'node', args: [], cwd: '.', timeoutMs: 600000 },
    });
    expect(parsePolicy({ humanReview: { command: 'node', cwd: './x\\y' } }).humanReview?.cwd).toBe(
      'x/y',
    );
  });

  it('keeps a policy without the key at its exact canonical form', () => {
    const p = parsePolicy({ verification: { commands: [check] } });
    expect('humanReview' in p).toBe(false);
    expect(canonicalPolicy(p)).toBe(
      '[{"args":["check.js"],"command":"node","cwd":".","id":"check","required":true,"timeoutMs":600000}]',
    );
  });

  it('changes the fingerprint in every form, and with its args', () => {
    const forms = [
      { commands: [check] },
      { authority: 'ci', commands: [check] },
      { commands: [check], regression: { command: 'npx', args: ['vitest', 'run'] } },
    ];
    for (const verification of forms) {
      const without = parsePolicy({ verification });
      const withIt = parsePolicy({ verification, humanReview: hr });
      expect(policyFingerprint(withIt)).not.toBe(policyFingerprint(without));
    }
    const a = parsePolicy({ humanReview: { command: 'node', args: ['a'] } });
    const b = parsePolicy({ humanReview: { command: 'node', args: ['b'] } });
    expect(policyFingerprint(a)).not.toBe(policyFingerprint(b));
  });

  it.each<[string, unknown, RegExp?]>([
    ['unknown key shell', { command: 'node', shell: true }, /humanReview: unknown key "shell"/],
    ['unknown key id', { command: 'node', id: 'x' }, /humanReview: unknown key "id"/],
    ['unknown key required', { command: 'node', required: true }, /unknown key "required"/],
    ['shell string', { command: 'npm run x' }],
    ['path command', { command: './bin/x' }],
    ['non-array args', { command: 'node', args: 'x' }],
    ['absolute cwd', { command: 'node', cwd: '/tmp' }],
    ['parent cwd', { command: 'node', cwd: 'a/../..' }],
    ['short timeout', { command: 'node', timeoutMs: 999 }],
    ['fractional timeout', { command: 'node', timeoutMs: 1000.5 }],
    ['long timeout', { command: 'node', timeoutMs: MAX_TIMEOUT_MS + 1 }],
    ['string value', 'node'],
    ['array value', ['node']],
    ['null value', null],
  ])('refuses %s', (_name, value, message) => {
    const run = () => parsePolicy({ humanReview: value });
    expect(run).toThrow(ValidationError);
    expect(run).toThrow(message ?? /humanReview/);
  });

  it('still refuses every other top-level key and the key inside verification', () => {
    expect(() => parsePolicy({ models: {} })).toThrow(ValidationError);
    expect(() => parsePolicy({ models: {} })).toThrow(/unknown key/);
    expect(() => parsePolicy({ humanreview: {} })).toThrow(/unknown key/);
    expect(() =>
      parsePolicy({ verification: { commands: [], humanReview: { command: 'node' } } }),
    ).toThrow(ValidationError);
  });

  it('diffs adding, removing, and changing it', () => {
    const without = parsePolicy({ verification: { commands: [check] } });
    const withIt = parsePolicy({ verification: { commands: [check] }, humanReview: hr });
    const other = (h: object) =>
      parsePolicy({ verification: { commands: [check] }, humanReview: { ...hr, ...h } });

    expect(diffPolicy(without, withIt)).toMatchObject({ changed: true, weakened: [] });
    const removed = diffPolicy(withIt, without);
    expect(removed.changed).toBe(true);
    expect(removed.weakened).toContain('humanReview');
    for (const changed of [other({ command: 'npx' }), other({ args: ['x.mjs'] })]) {
      const d = diffPolicy(withIt, changed);
      expect(d.changed).toBe(true);
      expect(d.weakened).toContain('humanReview');
      expect(d).toMatchObject({ added: [], removed: [], modified: [] });
    }
    expect(diffPolicy(withIt, other({ timeoutMs: 1000 }))).toMatchObject({
      changed: true,
      weakened: [],
    });
    expect(diffPolicy(withIt, other({ cwd: 'sub' }))).toMatchObject({
      changed: true,
      weakened: [],
    });
    expect(diffPolicy(withIt, withIt).changed).toBe(false);
  });
});
