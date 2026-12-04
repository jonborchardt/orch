/** `proposePolicy`: the policy `orch init` proposes, from explicit file names and package.json text. */
import { describe, expect, it } from 'vitest';

import { type Proposal, proposePolicy } from '../src/core/proposal.ts';

const pkg = (...scripts: string[]) =>
  JSON.stringify({ scripts: Object.fromEntries(scripts.map((s) => [s, 'x'])) });
const lines = (p: Proposal) => p.checks.map((c) => `${c.id}: ${[c.command, ...c.args].join(' ')}`);

describe('proposePolicy', () => {
  it('npm: npm run <script> and no install step, with package-lock.json or no lockfile', () => {
    for (const files of [['package.json'], ['package.json', 'package-lock.json']]) {
      const p = proposePolicy(files, pkg('test', 'lint', 'typecheck', 'check', 'build'));
      expect(p.ecosystem).toBe('npm');
      expect(lines(p)).toEqual(['check: npm run check', 'build: npm run build']);
      expect(p.executables).toEqual(['npm']);
    }
    expect(lines(proposePolicy(['package.json'], pkg('test', 'lint')))).toEqual([
      'test: npm run test',
      'lint: npm run lint',
    ]);
  });

  it('pnpm: a frozen install, then pnpm run <script>', () => {
    const p = proposePolicy(['package.json', 'pnpm-lock.yaml'], pkg('check', 'build'));
    expect(p.ecosystem).toBe('pnpm');
    expect(p.checks).toEqual([
      { id: 'install', command: 'pnpm', args: ['install', '--frozen-lockfile'] },
      { id: 'check', command: 'pnpm', args: ['run', 'check'] },
      { id: 'build', command: 'pnpm', args: ['run', 'build'] },
    ]);
    expect(p.executables).toEqual(['pnpm']);
  });

  it('yarn: --frozen-lockfile, or --immutable when .yarnrc.yml exists', () => {
    const classic = proposePolicy(['package.json', 'yarn.lock'], pkg('test', 'build'));
    expect(classic.ecosystem).toBe('yarn');
    expect(lines(classic)).toEqual([
      'install: yarn install --frozen-lockfile',
      'test: yarn run test',
      'build: yarn run build',
    ]);
    expect(classic.executables).toEqual(['yarn']);
    const berry = proposePolicy(['package.json', 'yarn.lock', '.yarnrc.yml'], pkg('test'));
    expect(lines(berry)).toEqual(['install: yarn install --immutable', 'test: yarn run test']);
  });

  it('Cargo: cargo test and cargo build', () => {
    const p = proposePolicy(['Cargo.toml']);
    expect(p.ecosystem).toBe('cargo');
    expect(lines(p)).toEqual(['test: cargo test', 'build: cargo build']);
    expect(p.executables).toEqual(['cargo']);
  });

  it('Go: go test ./... and go build ./...', () => {
    const p = proposePolicy(['go.mod']);
    expect(p.ecosystem).toBe('go');
    expect(lines(p)).toEqual(['test: go test ./...', 'build: go build ./...']);
    expect(p.executables).toEqual(['go']);
  });

  it('Python: python -m pytest', () => {
    const p = proposePolicy(['pyproject.toml']);
    expect(p.ecosystem).toBe('python');
    expect(lines(p)).toEqual(['test: python -m pytest']);
    expect(p.executables).toEqual(['python']);
  });

  it('nothing detected: an empty proposal', () => {
    const empty = { ecosystem: null, checks: [], executables: [] };
    expect(proposePolicy([])).toEqual(empty);
    expect(proposePolicy(['README.md', 'pnpm-lock.yaml'])).toEqual(empty);
    // No install step when no script is proposable.
    expect(proposePolicy(['package.json', 'pnpm-lock.yaml'], pkg('start'))).toEqual(empty);
    expect(proposePolicy(['package.json'], 'null')).toEqual(empty);
  });

  it('precedence: pnpm over yarn over npm; package.json with a script over other manifests', () => {
    const all = ['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'Cargo.toml'];
    expect(proposePolicy(all, pkg('test')).ecosystem).toBe('pnpm');
    expect(
      proposePolicy(
        all.filter((f) => f !== 'pnpm-lock.yaml'),
        pkg('test'),
      ).ecosystem,
    ).toBe('yarn');
    expect(proposePolicy(['package.json', 'Cargo.toml'], pkg('test')).ecosystem).toBe('npm');
    // Without a proposable script, or unparseable, package.json yields to the next manifest.
    expect(proposePolicy(['package.json', 'Cargo.toml'], pkg('start')).ecosystem).toBe('cargo');
    expect(proposePolicy(['package.json', 'Cargo.toml'], '{not json').ecosystem).toBe('cargo');
    expect(proposePolicy(['Cargo.toml', 'go.mod', 'pyproject.toml']).ecosystem).toBe('cargo');
    expect(proposePolicy(['go.mod', 'pyproject.toml']).ecosystem).toBe('go');
  });
});
