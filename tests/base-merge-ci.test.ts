/**
 * The pure base-merge rule (ticket 0457, decision 2026-12-10-ci-proves-clean-disjoint-base-merge):
 * one case where every condition holds, then each condition broken alone.
 */
import { describe, expect, it } from 'vitest';

import {
  type BaseMergeFacts,
  baseMergeSkip,
  type IntegrationFact,
  latestCleanMerge,
} from '../src/core/verification.ts';
import { parseConfig } from '../src/core/roles.ts';

const FROM = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const BASE = 'c'.repeat(40);

const merged: IntegrationFact = {
  id: 2,
  status: 'merged',
  fromHead: FROM,
  baseSha: BASE,
  mergeBase: FROM,
  resultHead: HEAD,
  material: [],
  verificationRunId: 7,
};

const holds: BaseMergeFacts = {
  enabled: true,
  authority: 'ci',
  head: HEAD,
  integrations: [merged, { ...merged, id: 3, status: 'up-to-date', fromHead: HEAD }],
  move: 'expected',
  shared: [],
  run: {
    id: 7,
    status: 'passed',
    head: FROM,
    tree: 'tree-from',
    configFingerprint: 'fp',
    completedAt: '2026-12-10T00:00:00.000Z',
  },
  fromTree: 'tree-from',
  fingerprint: 'fp',
  requiredChecks: () => ['test'],
};

const refused = (over: Partial<BaseMergeFacts>) => {
  const d = baseMergeSkip({ ...holds, ...over });
  return d.skip === null ? d.condition : 'skip';
};

describe('baseMergeSkip', () => {
  it('skips when every condition holds, naming the integration, the run, and both heads', () => {
    expect(baseMergeSkip(holds)).toEqual({
      skip: { integration: 2, run: 7, fromHead: FROM, head: HEAD, baseSha: BASE },
    });
  });

  it('never skips with the setting off, and that is the default', () => {
    expect(refused({ enabled: false })).toBe('setting');
    expect(parseConfig(undefined).baseMergeCiRepos).toEqual([]);
    expect(parseConfig({ baseMergeCiRepos: ['github.com/a/b'] }).baseMergeCiRepos).toEqual([
      'github.com/a/b',
    ]);
    expect(() => parseConfig({ baseMergeCiRepos: 'github.com/a/b' })).toThrow(/baseMergeCiRepos/);
  });

  it('needs authority ci', () => {
    expect(refused({ authority: 'local' })).toBe('authority');
  });

  it('needs required checks GitHub could be read for, asked only when all else holds', () => {
    expect(refused({ requiredChecks: () => [] })).toBe('required-checks');
    expect(refused({ requiredChecks: () => null })).toBe('required-checks');
    let asked = 0;
    const requiredChecks = () => {
      asked += 1;
      return ['test'];
    };
    for (const over of [{ enabled: false }, { move: 'external' as const }, { shared: ['a.ts'] }]) {
      baseMergeSkip({ ...holds, ...over, requiredChecks });
    }
    expect(asked).toBe(0);
  });

  it('needs HEAD to be the latest integration, merged with nothing edited inside it', () => {
    const one = (over: Partial<IntegrationFact>) =>
      refused({ integrations: [{ ...merged, ...over }] });
    expect(one({ material: ['src/a.ts'] })).toBe('integration');
    expect(one({ material: null })).toBe('integration');
    expect(one({ resultHead: FROM })).toBe('integration');
    expect(refused({ integrations: [] })).toBe('integration');
    // A conflict, an interrupted attempt, or a later merge after it.
    for (const status of ['conflict', 'interrupted', 'started', 'merged'] as const) {
      const later = { ...merged, id: 3, status, fromHead: HEAD, resultHead: null };
      expect([status, refused({ integrations: [merged, later] })]).toEqual([status, 'integration']);
    }
    expect(latestCleanMerge([merged], HEAD)).toBe(merged);
  });

  it('needs every commit the base gained to be a verified orch merge', () => {
    expect(refused({ move: 'external' })).toBe('base-move');
  });

  it('needs the files of the base and of the job to be disjoint, and readable', () => {
    expect(refused({ shared: ['src/a.ts'] })).toBe('files');
    expect(refused({ shared: null })).toBe('files');
  });

  it('needs the tree of the head before the integration to be readable, and says so', () => {
    const d = baseMergeSkip({ ...holds, fromTree: null });
    expect(d).toMatchObject({ skip: null, condition: 'run' });
    expect(d.skip === null && d.reason).toMatch(/the tree of aaaaaaa.* could not be read$/);
  });

  it('needs the run recorded before the integration to be valid for fromHead under the policy now', () => {
    const run = (over: Partial<NonNullable<BaseMergeFacts['run']>>) =>
      refused({ run: holds.run && { ...holds.run, ...over } });
    expect(refused({ run: null })).toBe('run');
    expect(run({ status: 'failed' })).toBe('run');
    expect(run({ head: HEAD })).toBe('run');
    expect(run({ tree: 'other' })).toBe('run');
    // The base changed the policy.
    expect(refused({ fingerprint: 'fp2' })).toBe('run');
    const d = baseMergeSkip({ ...holds, fingerprint: 'fp2' });
    expect(d.skip === null && d.reason).toContain('the verification policy changed');
    const none = baseMergeSkip({ ...holds, run: null });
    expect(none.skip === null && none.reason).toContain('no verification run was recorded for ');
  });
});
