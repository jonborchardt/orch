/**
 * The verification policy `orch init` proposes for a repository, from the manifest and lockfile
 * names at its root. Pure: the caller reads the file names and the package.json text. A proposal
 * is only printed or, for package.json, written by `--from-package-json`; it is never trusted
 * until a person commits it (decision 2026-12-03-orch-init-proposes-from-lockfiles-and-manifests).
 */

export interface ProposedCheck {
  id: string;
  command: string;
  args: string[];
}

export type Ecosystem = 'npm' | 'pnpm' | 'yarn' | 'cargo' | 'go' | 'python';

export interface Proposal {
  /** Null when nothing was detected; `checks` is then empty. */
  ecosystem: Ecosystem | null;
  checks: ProposedCheck[];
  /** Distinct executables the checks run, in first-use order. */
  executables: string[];
}

/** Root file names `proposePolicy` looks at; the caller reports which of them exist. */
export const PROPOSAL_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  '.yarnrc.yml',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
];

/** package.json scripts worth proposing, in order. `check` stands in for the three it usually runs. */
const SCRIPTS = ['check', 'test', 'lint', 'typecheck', 'build'];
const COVERED_BY_CHECK = new Set(['test', 'lint', 'typecheck']);

function proposableScripts(packageJson: string | undefined): string[] {
  let scripts: Record<string, unknown>;
  try {
    const pkg = JSON.parse(packageJson ?? '') as { scripts?: Record<string, unknown> } | null;
    scripts = pkg?.scripts ?? {};
  } catch {
    return [];
  }
  const present = SCRIPTS.filter((s) => typeof scripts[s] === 'string');
  return present.includes('check') ? present.filter((s) => !COVERED_BY_CHECK.has(s)) : present;
}

/**
 * One ecosystem per proposal, first match: package.json with a proposable script (package manager
 * by lockfile: pnpm, then yarn, else npm), then Cargo.toml, go.mod, pyproject.toml.
 */
export function proposePolicy(files: readonly string[], packageJson?: string): Proposal {
  const has = (name: string) => files.includes(name);
  const check = (id: string, command: string, ...args: string[]): ProposedCheck => ({
    id,
    command,
    args,
  });
  let ecosystem: Ecosystem | null = null;
  let checks: ProposedCheck[] = [];
  const scripts = has('package.json') ? proposableScripts(packageJson) : [];
  if (scripts.length > 0) {
    ecosystem = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
    const pm = ecosystem;
    // Yarn Berry (it has .yarnrc.yml) renamed --frozen-lockfile to --immutable.
    const frozen = pm === 'yarn' && has('.yarnrc.yml') ? '--immutable' : '--frozen-lockfile';
    checks = [
      ...(pm === 'npm' ? [] : [check('install', pm, 'install', frozen)]),
      ...scripts.map((s) => check(s, pm, 'run', s)),
    ];
  } else if (has('Cargo.toml')) {
    ecosystem = 'cargo';
    checks = [check('test', 'cargo', 'test'), check('build', 'cargo', 'build')];
  } else if (has('go.mod')) {
    ecosystem = 'go';
    checks = [check('test', 'go', 'test', './...'), check('build', 'go', 'build', './...')];
  } else if (has('pyproject.toml')) {
    ecosystem = 'python';
    checks = [check('test', 'python', '-m', 'pytest')];
  }
  return { ecosystem, checks, executables: [...new Set(checks.map((c) => c.command))] };
}
