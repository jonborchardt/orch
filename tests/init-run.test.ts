/**
 * `orch init --check --run` (ticket 0292): the one-off baseline run of the trusted policy, and the
 * three assurance lines every `--check` prints.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { mergeAssurance, mergedTreeVerdict } from '../src/core/workflow.ts';
import {
  commitFile,
  ghShim,
  gitIn,
  json,
  makeRepo,
  makeRepoWithOrigin,
  orch,
  tempDir,
} from './helpers.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const track = (d: string) => {
  dirs.push(d);
  return d;
};

const check = (id: string, script: string, extra: Record<string, unknown> = {}) => ({
  id,
  command: 'node',
  args: ['-e', script],
  ...extra,
});
const policy = (commands: unknown[], more: Record<string, unknown> = {}) =>
  JSON.stringify({ verification: { commands, ...more } }) + '\n';

/** Writes a marker in its cwd and prints a line, so the log and the write can be checked. */
const WRITES = "require('fs').writeFileSync('marker.txt','x');console.log('baseline-ok')";

interface Baseline {
  id: string;
  required: boolean;
  status: string;
  durationMs: number;
  log: string;
}
interface Run {
  status: string;
  ready: boolean;
  regression: string | null;
  assurance: string | null;
  ciOnly: string | null;
  baseline: Baseline[] | null;
}

/** The repository's observable state: what `--run` must leave exactly as it was. */
function snapshot(dir: string) {
  return {
    status: gitIn(dir, 'status', '--porcelain', '--ignored'),
    head: gitIn(dir, 'rev-parse', 'HEAD'),
    branches: gitIn(dir, 'branch', '--list', '--all'),
    worktrees: gitIn(dir, 'worktree', 'list', '--porcelain'),
    files: readdirSync(dir).sort(),
  };
}

describe('orch init --check --run: baseline', () => {
  it('runs each check once at the base ref in a removed temporary worktree, and writes nothing to the repository', () => {
    const dir = track(makeRepo());
    commitFile(
      dir,
      'factory.json',
      policy([check('writes', WRITES), check('soft', 'process.exit(3)', { required: false })]),
    );
    const home = track(tempDir('orch-init-run-home-'));
    const before = snapshot(dir);

    const r = orch(home, dir, ['--json', 'init', '--check', '--run']);
    expect(r.code, r.err).toBe(0);
    const out = json<Run>(r);
    expect(out).toMatchObject({ status: 'ready', ready: true });
    expect(out.baseline?.map((c) => [c.id, c.required, c.status])).toEqual([
      ['writes', true, 'passed'],
      ['soft', false, 'failed'], // optional: reported, not a failed baseline
    ]);
    for (const c of out.baseline ?? []) {
      expect(c.durationMs).toBeGreaterThanOrEqual(0);
      expect(c.log.startsWith(join(home, 'logs'))).toBe(true);
      expect(existsSync(c.log)).toBe(true);
    }
    expect(readFileSync(out.baseline?.[0]?.log ?? '', 'utf8')).toContain('baseline-ok');

    expect(snapshot(dir)).toEqual(before);
    expect(existsSync(join(dir, 'marker.txt'))).toBe(false);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);

    const text = orch(home, dir, ['init', '--check', '--run']);
    expect(text.code, text.err).toBe(0);
    expect(text.out).toMatch(/^READY/);
    expect(text.out).toMatch(/^run {7}writes passed \d+ms {2}\S/m);
    expect(text.out).toMatch(/^run {7}soft \(optional\) failed \d+ms/m);
    expect(snapshot(dir)).toEqual(before);
  });

  it('a failing required check exits 1, names the check and its log, and still removes the worktree', () => {
    const dir = track(makeRepo());
    commitFile(
      dir,
      'factory.json',
      policy([check('broken', "console.log('boom-output');process.exit(2)")]),
    );
    const home = track(tempDir('orch-init-run-home-'));
    const before = snapshot(dir);

    const r = orch(home, dir, ['init', '--check', '--run']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^BASELINE-FAILED/);
    const log = /broken failed, log (\S+?)\.?$/m.exec(r.out)?.[1] ?? '';
    expect(log).toMatch(/broken\.log$/);
    expect(readFileSync(log, 'utf8')).toContain('boom-output');
    expect(snapshot(dir)).toEqual(before);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);

    const j = json<Run>(orch(home, dir, ['--json', 'init', '--check', '--run']));
    expect(j).toMatchObject({ status: 'baseline-failed', ready: false });
  });

  it('without --run executes nothing; on a not-ready repository --run executes nothing either', () => {
    const dir = track(makeRepo());
    commitFile(dir, 'factory.json', policy([check('writes', WRITES)]));
    const home = track(tempDir('orch-init-run-home-'));
    const plain = orch(home, dir, ['--json', 'init', '--check']);
    expect(plain.code, plain.err).toBe(0);
    expect(json<Run>(plain).baseline).toBeNull();
    expect(existsSync(join(home, 'logs'))).toBe(false);

    // Uncommitted edit: not ready, so nothing runs and the status and exit code are as today.
    commitFile(dir, 'other.txt', 'x');
    writeFileSync(join(dir, 'factory.json'), policy([check('writes', WRITES)]) + '\n');
    const r = orch(home, dir, ['--json', 'init', '--check', '--run']);
    expect(r.code).toBe(1);
    expect(json<Run>(r)).toMatchObject({ status: 'uncommitted', baseline: null });
    expect(existsSync(join(home, 'logs'))).toBe(false);
    expect(gitIn(dir, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  });

  it('--run without --check is a usage error', () => {
    const dir = track(makeRepo());
    const home = track(tempDir('orch-init-run-home-'));
    expect(orch(home, dir, ['init', '--run']).code).toBe(2);
  });
});

describe('orch init --check: assurance limits', () => {
  it('reports regression, assurance, and CI-only from the trusted policy and the branch rule', () => {
    const { clone, bare } = makeRepoWithOrigin();
    track(clone);
    track(bare);
    commitFile(
      clone,
      'factory.json',
      policy([check('noop', '0')], {
        authority: 'ci',
        regression: { command: 'node', args: ['-e', '0'] },
      }),
    );
    gitIn(clone, 'push', '-q', 'origin', 'main');
    const shim = ghShim('acme/alpha');
    track(shim.dir);
    shim.write({ protection: { strict: true, contexts: ['ci'] } });
    const home = track(tempDir('orch-init-run-home-'));

    const j = json<Run>(orch(home, clone, ['--json', 'init', '--check'], shim.env));
    expect(j).toMatchObject({
      ready: true,
      regression: 'on',
      assurance: 'prevented',
      baseline: null,
    });
    expect(j.ciOnly).toMatch(/full test suite/);
    const text = orch(home, clone, ['init', '--check'], shim.env).out;
    expect(text).toMatch(/^regression on$/m);
    expect(text).toMatch(/^assurance prevented$/m);
    expect(text).toMatch(/^ci-only {3}the full test suite/m);

    shim.write({ protection: { strict: false, contexts: ['ci'] } });
    expect(json<Run>(orch(home, clone, ['--json', 'init', '--check'], shim.env)).assurance).toBe(
      'detected',
    );

    // A local-authority policy without regression, on a non-GitHub origin.
    const dir = track(makeRepo('https://git.example.com/acme/alpha.git'));
    commitFile(dir, 'factory.json', policy([check('noop', '0')]));
    const local = orch(home, dir, ['init', '--check']).out;
    expect(local).toMatch(/^regression off$/m);
    expect(local).toMatch(/^assurance detected$/m);
    expect(local).toMatch(/^ci-only {3}none$/m);

    // Outside Git all three are unknown.
    const plain = track(tempDir('orch-init-plain-'));
    expect(
      json<Run>(orch(home, tmpdir(), ['--json', 'init', '--check', '--repo', plain])),
    ).toMatchObject({
      regression: null,
      assurance: null,
      ciOnly: null,
    });
  });

  it('mergedTreeVerdict and init share one assurance rule', () => {
    expect([true, false, null].map(mergeAssurance)).toEqual(['prevented', 'detected', 'detected']);
    const head = { verified: true, reason: null };
    expect(mergedTreeVerdict('m', head, null, null, true).assurance).toBe('prevented');
    expect(mergedTreeVerdict('m', head, null, null, null).assurance).toBe('detected');
  });
});
