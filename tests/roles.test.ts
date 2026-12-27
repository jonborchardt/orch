import { describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import {
  allowedToolsOf,
  DEFAULT_RUNNER_CLAUDE_ARGS,
  DEFAULT_UI_PATTERNS,
  detectUi,
  drawModel,
  type DrawnModels,
  drawModels,
  exhaustedModels,
  fallbackModel,
  fallbacksOf,
  judgeAt,
  type Model,
  modelAt,
  MODELS,
  parseConfig,
  planFallbacks,
  resolveRoles,
  ROLES,
  runnerArgsFor,
  uncoveredExecutables,
} from '../src/core/roles.ts';

describe('detectUi', () => {
  const ui = (files: string[], patterns: readonly string[] = DEFAULT_UI_PATTERNS) =>
    detectUi(files, patterns);

  it('ignores test files, whatever pattern matches them', () => {
    for (const f of [
      'web/src/App.test.tsx',
      'web/src/api.test.tsx',
      'src/Header.spec.tsx',
      'e2e/dashboard.spec.ts',
      'web/src/__tests__/X.tsx',
      'tests/fixtures/page.html',
      'web\\src\\App.test.tsx',
    ]) {
      expect(ui([f]), f).toBe(false);
    }
    expect(ui(['src/a.test.ts'], ['\\.ts$'])).toBe(false);
  });

  it('still counts rendered UI, alone or mixed with tests', () => {
    for (const f of [
      'web/src/App.tsx',
      'src/header.css',
      'web/index.html',
      'public/logo.svg',
      'web\\src\\App.tsx',
    ]) {
      expect(ui([f]), f).toBe(true);
    }
    expect(ui(['web/src/App.test.tsx', 'web/src/App.tsx'])).toBe(true);
    expect(ui(['src/a.ts'], ['\\.ts$'])).toBe(true);
  });

  it('is false for non-UI changes', () => {
    expect(ui(['src/export.ts'])).toBe(false);
  });
});

describe('model pools (ticket 0168)', () => {
  it('accepts a model or a pool per role and refuses bad pools (AC1)', () => {
    expect(parseConfig({ models: { builder: 'opus' } }).models).toEqual({ builder: 'opus' });
    expect(parseConfig({ models: { builder: ['opus', 'fable'] } }).models).toEqual({
      builder: ['opus', 'fable'],
    });
    for (const bad of [[], ['opus', 'opus'], ['opus', 1], ['opus', 'gpt'], 'gpt']) {
      expect(() => parseConfig({ models: { builder: bad } }), JSON.stringify(bad)).toThrow(
        ValidationError,
      );
    }
    expect(() => parseConfig({ models: { nobody: ['opus'] } })).toThrow(/unknown role "nobody"/);
  });

  it("knows fable; a string-only config is a one-element pool with today's model (AC2)", () => {
    expect(MODELS).toContain('fable');
    const config = parseConfig({ models: { security: 'sonnet' } });
    const roles = resolveRoles(config, 'job-00000001');
    expect(roles.find((r) => r.name === 'security')?.model).toBe('sonnet');
    for (const r of ROLES.filter((x) => x.name !== 'security')) {
      expect(roles.find((x) => x.name === r.name)?.model).toBe(r.model);
    }
  });

  it('draws deterministically and uniformly from the pool (AC3)', () => {
    expect(drawModel.length).toBe(3);
    const pool = ['opus', 'fable'] as const;
    expect(drawModel('job-0000abcd', 'builder', pool)).toBe(
      drawModel('job-0000abcd', 'builder', pool),
    );
    let opus = 0;
    for (let i = 0; i < 1000; i++) {
      const id = `job-${i.toString(16).padStart(8, '0')}`;
      if (drawModel(id, 'builder', pool) === 'opus') opus += 1;
      expect(drawModel(id, 'security', ['haiku'])).toBe('haiku');
    }
    expect(opus).toBeGreaterThanOrEqual(400);
    expect(opus).toBeLessThanOrEqual(600);
  });

  it('lists every role and flags same-as-author where a role has an author (AC4)', () => {
    const id = 'job-1234abcd';
    const drawn = drawModels(id, { builder: ['opus', 'fable'], security: ['opus', 'fable'] });
    expect(Object.keys(drawn)).toEqual(ROLES.map((r) => r.name));
    for (const r of ROLES) {
      const pool: Model[] =
        r.name === 'builder' || r.name === 'security' ? ['opus', 'fable'] : [r.model];
      expect(drawn[r.name]?.model).toBe(drawModel(id, r.name, pool));
    }
    const author = (role: string) => (role === 'spec-challenger' ? 'spec-writer' : 'builder');
    for (const r of ROLES) {
      if (['spec-writer', 'builder', 'fast-builder'].includes(r.name)) {
        expect(drawn[r.name]).not.toHaveProperty('sameAsAuthor');
      } else {
        expect(drawn[r.name]?.sameAsAuthor).toBe(
          drawn[r.name]?.model === drawn[author(r.name)]?.model,
        );
      }
    }
    // inherit against inherit counts as the same: orch only sees the strings.
    const inherit = drawModels(id, { builder: 'inherit', approver: 'inherit' });
    expect(inherit['approver']?.sameAsAuthor).toBe(true);
  });
});

describe('per-model limit fallback (ticket 0179)', () => {
  const ex = (...m: Model[]) => new Set<Model>(m);

  it('picks the next pool model that is not exhausted, wrapping; null when there is none', () => {
    expect(fallbackModel(['fable', 'opus'], 'fable', ex('fable'))).toBe('opus');
    expect(fallbackModel(['opus', 'sonnet', 'fable'], 'fable', ex('fable'))).toBe('opus');
    expect(fallbackModel(['fable', 'opus', 'sonnet'], 'fable', ex('fable', 'opus'))).toBe('sonnet');
    expect(fallbackModel(['fable', 'opus'], 'fable', ex('fable', 'opus'))).toBeNull();
    expect(fallbackModel(['fable'], 'fable', ex('fable'))).toBeNull();
    expect(fallbackModel(['fable', 'opus'], 'opus', ex('fable'))).toBe('opus');
    expect(fallbackModel(['fable', 'opus'], 'fable', ex())).toBe('fable');
  });

  it('exhausted: a future until, never a past one or another model; plus the session set', () => {
    const now = '2026-11-26T12:00:00.000Z';
    const records = [
      { model: 'fable', until: '2026-11-26T11:00:00.000Z' },
      { model: 'fable', until: null },
      { model: 'opus', until: '2026-11-27T00:00:00.000Z' },
    ];
    expect([...exhaustedModels(records, now)]).toEqual([]);
    expect([
      ...exhaustedModels([...records, { model: 'fable', until: '2026-11-26T13:00:00.000Z' }], now),
    ]).toEqual(['fable']);
    expect([...exhaustedModels(records, now, ['fable'])]).toEqual(['fable']);
  });

  const drawn: DrawnModels = {
    'spec-writer': { model: 'fable' },
    builder: { model: 'fable' },
    security: { model: 'opus', sameAsAuthor: false },
  };
  const fb = (role: string, from: Model, to: Model, at: string) => ({ role, from, to, at });
  const fallbacks = [fb('builder', 'fable', 'opus', 't2'), fb('builder', 'opus', 'sonnet', 't4')];

  it('modelAt: the draw before a fallback, then the latest fallback at that time', () => {
    expect(modelAt(drawn, fallbacks, 'builder', 't1')).toBe('fable');
    expect(modelAt(drawn, fallbacks, 'builder', 't3')).toBe('opus');
    expect(modelAt(drawn, fallbacks, 'builder', 't5')).toBe('sonnet');
    expect(modelAt(drawn, fallbacks, 'builder')).toBe('sonnet');
    expect(modelAt(drawn, fallbacks, 'spec-writer')).toBe('fable');
    expect(modelAt(null, [], 'builder')).toBeNull();
  });

  it('judgeAt compares with the author model of that time once a job fell back', () => {
    expect(judgeAt(drawn, [], 'security')).toEqual({ model: 'opus', sameAsAuthor: false });
    expect(judgeAt(drawn, fallbacks, 'security', 't3')).toEqual({
      model: 'opus',
      sameAsAuthor: true,
    });
    expect(judgeAt(drawn, fallbacks, 'security')).toEqual({ model: 'opus', sameAsAuthor: false });
  });

  it('fallbacksOf reads models.fallback events oldest first', () => {
    const e = (id: number, type: string, payload: Record<string, unknown>) => ({
      id,
      type,
      payload,
      createdAt: `t${String(id)}`,
    });
    expect(
      fallbacksOf([
        e(4, 'models.fallback', { role: 'builder', from: 'opus', to: 'sonnet' }),
        e(3, 'models.limit', { model: 'opus' }),
        e(2, 'models.fallback', { role: 'builder', from: 'fable', to: 'opus' }),
      ]),
    ).toEqual(fallbacks);
  });

  it('resolveRoles applies fallbacks after the draw, the latest per role winning', () => {
    const roles = resolveRoles(parseConfig({}), 'job-00000001', drawn, fallbacks);
    const of = (name: string) => roles.find((r) => r.name === name)?.model;
    expect(of('builder')).toBe('sonnet');
    expect(of('spec-writer')).toBe('fable');
    expect(of('security')).toBe('opus');
  });

  it('planFallbacks is all or nothing over the roles', () => {
    const roles = resolveRoles(parseConfig({}), 'job-00000001', {
      ...drawn,
      approver: { model: 'fable' },
    }).filter((r) => r.kind !== 'fast-build');
    const pools: Record<string, Model[]> = {
      builder: ['fable', 'opus'],
      'spec-writer': ['opus', 'fable'],
    };
    expect(planFallbacks(roles, { ...pools, approver: ['fable', 'sonnet'] }, ex('fable'))).toEqual([
      { role: 'spec-writer', from: 'fable', to: 'opus' },
      { role: 'builder', from: 'fable', to: 'opus' },
      { role: 'approver', from: 'fable', to: 'sonnet' },
    ]);
    expect(planFallbacks(roles, { ...pools, approver: ['fable'] }, ex('fable'))).toBeNull();
    expect(planFallbacks(roles, pools, ex())).toEqual([]);
  });
});

describe('runner permissions (ticket 0200)', () => {
  const D = [...DEFAULT_RUNNER_CLAUDE_ARGS];
  const cfg = (raw: unknown) => parseConfig(raw);

  it('adds extraAllowedTools after the last default rule, keeping every default in order', () => {
    const args = runnerArgsFor(cfg({ extraAllowedTools: ['Bash(pnpm *)'] }), 'github.com/o/x');
    expect(args).toEqual([...D, 'Bash(pnpm *)']);
    expect(args[args.indexOf('Bash(cd *)') + 1]).toBe('Bash(pnpm *)');
  });

  it('is exactly the defaults with no config or neither new key', () => {
    expect(runnerArgsFor(cfg(undefined), 'github.com/o/a')).toEqual(D);
    expect(runnerArgsFor(cfg({ maxRounds: 2 }), 'github.com/o/b')).toEqual(D);
    expect(runnerArgsFor(cfg({ extraAllowedTools: [], repoAllowedTools: {} }), 'x')).toEqual(D);
  });

  it('uses runnerClaudeArgs exactly when it is the only setting', () => {
    const override = ['--permission-mode', 'auto', '--allowedTools', 'Bash(git *)'];
    expect(runnerArgsFor(cfg({ runnerClaudeArgs: override }), 'github.com/o/a')).toEqual(override);
  });

  it('puts additions in the override group, user before repository, duplicates dropped', () => {
    const override = ['--allowedTools', 'Bash(git *)', 'Read', '--permission-mode', 'auto'];
    const c = cfg({
      runnerClaudeArgs: override,
      extraAllowedTools: ['Bash(pnpm *)', 'Bash(git *)'],
      repoAllowedTools: { 'github.com/o/a': ['Bash(cargo *)', 'Bash(pnpm *)'] },
    });
    expect(runnerArgsFor(c, 'github.com/o/a')).toEqual([
      '--allowedTools',
      'Bash(git *)',
      'Read',
      'Bash(pnpm *)',
      'Bash(cargo *)',
      '--permission-mode',
      'auto',
    ]);
    // An override without the flag gets one appended.
    const bare = cfg({ runnerClaudeArgs: ['--permission-mode', 'auto'], extraAllowedTools: ['X'] });
    expect(runnerArgsFor(bare, 'r')).toEqual(['--permission-mode', 'auto', '--allowedTools', 'X']);
    // --allowed-tools is understood as the same flag.
    const dashed = cfg({ runnerClaudeArgs: ['--allowed-tools', 'A'], extraAllowedTools: ['B'] });
    expect(runnerArgsFor(dashed, 'r')).toEqual(['--allowed-tools', 'A', 'B']);
  });

  it('scopes repoAllowedTools to its identity, deterministically', () => {
    const c = cfg({ repoAllowedTools: { 'github.com/o/a': ['Bash(cargo *)'] } });
    expect(runnerArgsFor(c, 'github.com/o/a')).toContain('Bash(cargo *)');
    expect(runnerArgsFor(c, 'github.com/o/b')).toEqual(D);
    expect(runnerArgsFor(c, 'github.com/o/a')).toEqual(runnerArgsFor(c, 'github.com/o/a'));
  });

  it('rejects malformed rules, naming the key; a rule may never start with "-"', () => {
    for (const [raw, key] of [
      [{ extraAllowedTools: 'Bash' }, 'extraAllowedTools'],
      [{ extraAllowedTools: [''] }, 'extraAllowedTools'],
      [{ extraAllowedTools: [1] }, 'extraAllowedTools'],
      [{ extraAllowedTools: ['--dangerously-skip-permissions'] }, 'extraAllowedTools'],
      [{ repoAllowedTools: ['Bash'] }, 'repoAllowedTools'],
      [{ repoAllowedTools: { 'github.com/o/a': 'Bash' } }, 'repoAllowedTools'],
      [{ repoAllowedTools: { 'github.com/o/a': ['-x'] } }, 'repoAllowedTools'],
    ] as const) {
      expect(() => parseConfig(raw)).toThrow(ValidationError);
      expect(() => parseConfig(raw)).toThrow(key);
    }
  });

  it('reads the allow-list and finds check executables it does not cover', () => {
    expect(allowedToolsOf(D)).toEqual(D.slice(3));
    expect(uncoveredExecutables(D, ['npm', 'node', 'pnpm', 'pnpm'])).toEqual(['pnpm']);
    const allow = (...rules: string[]) => ['--allowedTools', ...rules];
    expect(uncoveredExecutables(allow('Bash'), ['pnpm'])).toEqual([]);
    expect(uncoveredExecutables(allow('Bash(*)'), ['pnpm'])).toEqual([]);
    expect(uncoveredExecutables(allow('Bash(pnpm *)'), ['pnpm'])).toEqual([]);
    expect(uncoveredExecutables(allow('Bash(pnpm:*)'), ['pnpm'])).toEqual([]);
    expect(uncoveredExecutables(allow('Bash(pnpmx *)'), ['pnpm'])).toEqual(['pnpm']);
    expect(uncoveredExecutables(['--dangerously-skip-permissions'], ['pnpm'])).toEqual([]);
    expect(uncoveredExecutables(['--permission-mode', 'bypassPermissions'], ['pnpm'])).toEqual([]);
    expect(uncoveredExecutables(['--permission-mode', 'auto'], ['pnpm'])).toEqual(['pnpm']);
  });
});

describe('maxJobsInFlight (ticket 0289)', () => {
  it('accepts an empty map and 1 or 2 per identity; absent is an empty map', () => {
    expect(parseConfig(undefined).maxJobsInFlight).toEqual({});
    expect(parseConfig({}).maxJobsInFlight).toEqual({});
    expect(parseConfig({ maxJobsInFlight: {} }).maxJobsInFlight).toEqual({});
    expect(parseConfig({ maxJobsInFlight: { 'github.com/o/a': 1 } }).maxJobsInFlight).toEqual({
      'github.com/o/a': 1,
    });
    expect(parseConfig({ maxJobsInFlight: { 'github.com/o/a': 2 } }).maxJobsInFlight).toEqual({
      'github.com/o/a': 2,
    });
  });

  it('accepts 3 and 4 per identity (ticket 0485)', () => {
    const value = { 'github.com/o/a': 3, 'github.com/o/b': 4 };
    expect(parseConfig({ maxJobsInFlight: value }).maxJobsInFlight).toEqual(value);
  });

  it('rejects 0, 5, 1.5, "2", a non-object, and an empty identity', () => {
    for (const value of [
      { 'github.com/o/a': 0 },
      { 'github.com/o/a': 5 },
      { 'github.com/o/a': 1.5 },
      { 'github.com/o/a': '2' },
      2,
      [2],
      null,
      { '': 2 },
    ]) {
      expect(() => parseConfig({ maxJobsInFlight: value })).toThrow(ValidationError);
      expect(() => parseConfig({ maxJobsInFlight: value })).toThrow(
        'factory.json: "maxJobsInFlight" must be',
      );
    }
  });
});

describe('jobCheckouts (ticket 0731)', () => {
  // An absolute path on the platform the test runs on.
  const path = process.cwd();

  it('accepts identity -> absolute path; absent is an empty map', () => {
    expect(parseConfig(undefined).jobCheckouts).toEqual({});
    expect(parseConfig({}).jobCheckouts).toEqual({});
    const value = { 'github.com/acme/alpha': path };
    expect(parseConfig({ jobCheckouts: value }).jobCheckouts).toEqual(value);
  });

  it('rejects a non-object, an empty identity, and a value that is not an absolute path', () => {
    for (const value of [
      path,
      [path],
      null,
      { '': path },
      { 'github.com/acme/alpha': '' },
      { 'github.com/acme/alpha': 'relative/clone' },
      { 'github.com/acme/alpha': 3 },
    ]) {
      expect(() => parseConfig({ jobCheckouts: value })).toThrow(ValidationError);
      expect(() => parseConfig({ jobCheckouts: value })).toThrow(
        'factory.json: "jobCheckouts" must be',
      );
    }
  });
});

describe('maxChildren (ticket 0485)', () => {
  const at = (n: number) => ({ 'github.com/o/a': n });

  it('accepts an empty map and 1 to 4 per identity, not above its maxJobsInFlight; absent is an empty map', () => {
    expect(parseConfig(undefined).maxChildren).toEqual({});
    expect(parseConfig({ maxChildren: {} }).maxChildren).toEqual({});
    // Absent maxJobsInFlight is 1, so only 1 fits beside it.
    expect(parseConfig({ maxChildren: at(1) }).maxChildren).toEqual(at(1));
    for (const n of [1, 2, 3, 4]) {
      const config = parseConfig({ maxChildren: at(n), maxJobsInFlight: at(4) });
      expect(config.maxChildren).toEqual(at(n));
      expect(config.maxJobsInFlight).toEqual(at(4));
    }
    // Whatever the order of the keys in the file.
    expect(parseConfig({ maxJobsInFlight: at(2), maxChildren: at(2) }).maxChildren).toEqual(at(2));
  });

  it('rejects 0, 5, 1.5, "2", a non-object, and an empty identity', () => {
    for (const value of [
      at(0),
      at(5),
      at(1.5),
      { 'github.com/o/a': '2' },
      2,
      [2],
      null,
      { '': 1 },
    ]) {
      const raw = { maxJobsInFlight: at(4), maxChildren: value };
      expect(() => parseConfig(raw)).toThrow(ValidationError);
      expect(() => parseConfig(raw)).toThrow('factory.json: "maxChildren" must be');
    }
  });

  it("rejects a value above the identity's maxJobsInFlight, absent being 1, naming the key", () => {
    for (const raw of [
      { maxChildren: at(2) },
      { maxChildren: at(3), maxJobsInFlight: at(2) },
      { maxJobsInFlight: at(1), maxChildren: at(2) },
      // Another repository's limit is not this one's.
      { maxChildren: at(2), maxJobsInFlight: { 'github.com/o/b': 4 } },
    ]) {
      expect(() => parseConfig(raw)).toThrow(ValidationError);
      expect(() => parseConfig(raw)).toThrow(
        /"maxChildren" for github\.com\/o\/a is \d, above its "maxJobsInFlight" \(\d\)/,
      );
    }
  });
});
