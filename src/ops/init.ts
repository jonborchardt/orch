/**
 * `orch init`: prepare a repository for the factory by writing a reviewed `factory.json`, and
 * `orch init --check`: report whether the policy the factory will trust is in place. Neither runs
 * a verification command; the trusted baseline stays what `ops/verify.ts` reads from Git.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { UsageError, ValidationError } from '../core/errors.ts';
import { whichSync } from '../core/exec.ts';
import { findProjectRoot, runtimePaths } from '../core/paths.ts';
import {
  PROPOSAL_FILES,
  type Proposal,
  type ProposedCheck,
  proposePolicy,
} from '../core/proposal.ts';
import {
  gapAdvice,
  gradeReadiness,
  type PermissionGap,
  type ReadinessGrade,
  runsTests,
} from '../core/readiness.ts';
import { allowedToolsOf, runnerArgsFor, uncoveredExecutables } from '../core/roles.ts';
import {
  formatPolicy,
  parsePolicy,
  parsePolicyText,
  POLICY_FILE,
  policyFingerprint,
  type VerificationPolicy,
} from '../core/verification.ts';
import { baseRef, describeRepo } from '../git/repo.ts';
import { git, tryGit } from '../git/run.ts';
import { branchRuleFacts } from '../integrations/github.ts';
import { loadConfigFile } from './factory.ts';
import { jobRepository } from './repo.ts';
import { policyAt } from './verify.ts';

/** The proposal for the repository at `root`: the facts are read here, the rule is `proposePolicy`. */
function proposalFor(root: string): Proposal {
  const files = PROPOSAL_FILES.filter((name) => existsSync(join(root, name)));
  let packageJson: string | undefined;
  try {
    packageJson = readFileSync(join(root, 'package.json'), 'utf8');
  } catch {
    packageJson = undefined;
  }
  return proposePolicy(files, packageJson);
}

/** `--command "<id>=<executable> [args...]"`; validation of each part is `parsePolicy`'s. */
export function parseCommandFlag(spec: string): ProposedCheck {
  const eq = spec.indexOf('=');
  const [command = '', ...args] = spec
    .slice(eq + 1)
    .trim()
    .split(/\s+/);
  if (eq < 1 || command === '') {
    throw new UsageError(
      `--command must look like "<id>=<executable> [args...]", got ${JSON.stringify(spec)}`,
    );
  }
  return { id: spec.slice(0, eq).trim(), command, args };
}

export interface InitInput {
  cwd: string;
  repo?: string | undefined;
  /** `--command` values. */
  commands?: string[] | undefined;
  fromPackageJson?: boolean | undefined;
  force?: boolean | undefined;
}

export interface InitResult {
  repo: string;
  root: string;
  path: string;
  /** An existing file was overwritten (`--force`). */
  replaced: boolean;
  checks: string[];
  next: string[];
}

const NODE = new Set<string>(['npm', 'pnpm', 'yarn']);

export function initRepo(input: InitInput): InitResult {
  const info = describeRepo(input.repo ?? input.cwd);
  const target = join(info.root, POLICY_FILE);
  const replaced = existsSync(target);
  if (replaced && !input.force) {
    throw new ValidationError(
      `${target} already exists. Review it (orch init --check), or pass --force to replace it.`,
    );
  }
  const proposal = proposalFor(info.root);
  const fromPackageJson = proposal.ecosystem !== null && NODE.has(proposal.ecosystem);
  let raw: ProposedCheck[] = (input.commands ?? []).map(parseCommandFlag);
  if (input.fromPackageJson && fromPackageJson) raw = [...proposal.checks, ...raw];
  // Read the user's config before anything is written: a config that does not parse fails here.
  const { gap } = permissionGap(
    info.root,
    (raw.length > 0 ? raw : proposal.checks).map((c) => c.command),
  );
  const hint = gap.uncovered.length > 0 ? [gapAdvice(gap)] : [];
  if (raw.length === 0) {
    const flags = proposal.checks
      .map((c) => `--command "${c.id}=${[c.command, ...c.args].join(' ')}"`)
      .join(' ');
    const offer =
      proposal.ecosystem === null
        ? 'No verification commands could be inferred from this repository;'
        : `Proposal to review (${proposal.ecosystem}, detected from the files at the repository root): ${describe(proposal.checks).join('; ')}. ` +
          (fromPackageJson
            ? 'Accept it with --from-package-json, or'
            : `Accept it with: orch init ${flags}, or`);
    throw new UsageError(
      [
        `${offer} specify each check with --command "<id>=<executable> [args...]" ` +
          '(for example --command "test=npm run test"). Nothing was written.',
        ...hint,
      ].join(' '),
    );
  }
  const policy = parsePolicy({ verification: { commands: raw } });
  // `--force` keeps the replaced file's regression command; an absent or unparseable file contributes nothing.
  const regression = existingRegression(target);
  if (regression) policy.regression = regression;
  writeAtomically(target, formatPolicy(policy));
  const push = tryGit(info.root, 'remote', 'get-url', 'origin') ? ' && git push' : '';
  return {
    repo: info.identity,
    root: info.root,
    path: target,
    replaced,
    checks: describe(policy.commands),
    next: [
      `Review ${POLICY_FILE}: each check is an executable on PATH plus an argument array, run in order from the repository root in a clean worktree; add "cwd", "required": false, or "timeoutMs" where needed.`,
      `Commit it on the branch factory jobs will start from: git add ${POLICY_FILE} && git commit -m "Add factory verification policy"${push}`,
      ...hint,
      'Confirm readiness: orch init --check',
      'Start a job: /factory <request> in Claude Code, or orch factory start --title <t> --session <name>',
    ],
  };
}

/**
 * The check executables a factory session at `root` may not run. Permissions come only from the
 * user's config, keyed by the identity a job here records.
 */
function permissionGap(
  root: string,
  executables: readonly string[],
): { args: string[]; gap: PermissionGap } {
  const file = join(runtimePaths().config, 'factory.json');
  const repo = jobRepository(root).repo.identity;
  const args = runnerArgsFor(loadConfigFile(file), repo);
  return { args, gap: { uncovered: uncoveredExecutables(args, executables), repo, file } };
}

function existingRegression(file: string): VerificationPolicy['regression'] {
  try {
    return parsePolicyText(readFileSync(file, 'utf8')).regression;
  } catch {
    return undefined;
  }
}

function describe(checks: readonly ProposedCheck[]): string[] {
  return checks.map((c) => `${c.id}: ${[c.command, ...c.args].join(' ')}`);
}

/** Write via a sibling temp file and rename, so a failure never leaves a partial factory.json. */
function writeAtomically(target: string, text: string): void {
  const tmp = `${target}.${String(process.pid)}.tmp`;
  try {
    writeFileSync(tmp, text, { flag: 'wx' });
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new ValidationError(`Could not write ${target}: ${(err as Error).message}`);
  }
}

export type ReadinessStatus =
  | 'no-git-repository'
  | 'missing'
  | 'invalid'
  | 'ignored'
  | 'uncommitted'
  | 'no-base-branch'
  | 'unpushed'
  | 'unconfigured'
  | 'missing-tools'
  | 'ready';

export interface Readiness {
  status: ReadinessStatus;
  ready: boolean;
  root: string | null;
  path: string | null;
  /** Ref a job started here would read its baseline policy from (`origin/<branch>` or `<branch>`). */
  baseRef: string | null;
  checks: string[];
  missingTools: string[];
  detail: string;
  next: string | null;
}

/**
 * Read-only: is the policy the factory would trust committed, valid, and runnable here? `branch`
 * names the branch a job would start from; it defaults to the checked-out branch.
 */
export function checkReadiness(cwd: string, repo?: string, branch?: string): Readiness {
  const where = repo ?? cwd;
  const root = findProjectRoot(where);
  const base: Readiness = {
    status: 'no-git-repository',
    ready: false,
    root: root ?? null,
    path: root ? join(root, POLICY_FILE) : null,
    baseRef: null,
    checks: [],
    missingTools: [],
    detail: `${where} is not inside a Git repository.`,
    next: 'Run orch init inside a Git repository, or pass --repo <path>.',
  };
  if (!root) return base;
  const file = join(root, POLICY_FILE);
  const at = (status: ReadinessStatus, detail: string, next: string | null): Readiness => ({
    ...base,
    status,
    detail,
    next,
  });
  if (!existsSync(file)) {
    return at('missing', `${file} does not exist.`, 'Run orch init --command ... to create it.');
  }
  let policy: VerificationPolicy;
  try {
    policy = parsePolicyText(readFileSync(file, 'utf8'));
  } catch (err) {
    return at('invalid', (err as Error).message, `Fix ${POLICY_FILE} and commit the correction.`);
  }
  base.checks = policy.commands.map((c) => `${c.id}${c.required ? '' : ' (optional)'}`);
  if (tryGit(root, 'check-ignore', '-q', POLICY_FILE) !== undefined) {
    return at(
      'ignored',
      `${POLICY_FILE} is ignored by Git, so it can never become the trusted policy.`,
      `Remove the ignore rule and commit ${POLICY_FILE}.`,
    );
  }
  const commit = `git add ${POLICY_FILE} && git commit -m "Add factory verification policy"`;
  if (tryGit(root, 'status', '--porcelain', '--', POLICY_FILE) !== '') {
    return at('uncommitted', `${POLICY_FILE} has uncommitted changes.`, commit);
  }
  // Exactly what a job created from this checkout does: its base branch is the current branch,
  // its worktree starts at baseRef (origin/<branch> as last fetched, else the local branch), and
  // `effectivePolicy` reads factory.json at the merge base, which for a new job is that commit.
  const currentBranch = branch ?? describeRepo(root).currentBranch;
  const ref = baseRef(root, currentBranch);
  if (!ref) {
    const why =
      currentBranch === 'HEAD'
        ? 'HEAD is detached'
        : `branch ${currentBranch} has no commits (locally or on origin)`;
    return at(
      'no-base-branch',
      `${why}; a job started here has no base branch to read its policy from.`,
      'Check out a branch with commits (or push it to origin) and run the check again.',
    );
  }
  base.baseRef = ref;
  const sha = git(root, 'rev-parse', `${ref}^{commit}`);
  let trusted: VerificationPolicy;
  try {
    trusted = policyAt(root, sha);
  } catch (err) {
    return at('invalid', (err as Error).message, `Fix ${POLICY_FILE}, commit, and push.`);
  }
  if (policyFingerprint(trusted) !== policyFingerprint(policy)) {
    return ref.startsWith('origin/')
      ? at(
          'unpushed',
          `${POLICY_FILE} differs from ${ref}, which is where a job started from ${currentBranch} reads its policy.`,
          `git push origin ${currentBranch}`,
        )
      : at('uncommitted', `${POLICY_FILE} is not committed on ${currentBranch}.`, commit);
  }
  if (policy.commands.length === 0) {
    return at(
      'unconfigured',
      `${POLICY_FILE} at ${ref} declares no verification commands; jobs would stop at configuration-required.`,
      'Add at least one check (orch init --force --command ...), commit, and push.',
    );
  }
  base.missingTools = [...new Set(policy.commands.map((c) => c.command))].filter(
    (c) => whichSync(c) === undefined,
  );
  if (base.missingTools.length > 0) {
    return at(
      'missing-tools',
      `Not on PATH: ${base.missingTools.join(', ')}. Checks would fail to start on this machine.`,
      'Install the missing tools or change the commands.',
    );
  }
  return {
    ...base,
    status: 'ready',
    ready: true,
    detail: `${String(policy.commands.length)} check(s) committed at ${ref} (${sha.slice(0, 7)}): ${base.checks.join(', ')}.`,
    next: null,
  };
}

export interface GradedReadiness extends Readiness {
  /** Readiness grade: advice, never a gate. Null outside a Git repository. */
  grade: ReadinessGrade | null;
  /** The `--allowedTools` a factory session here gets (`runnerArgsFor`). Null outside Git. */
  allowedTools: string[] | null;
}

/**
 * `checkReadiness` plus the readiness grade (decision 2026-11-25-readiness-grade-is-advice).
 * GitHub is asked, read-only, only when origin is github.com/<owner>/<name>; otherwise its facts
 * stay null and `gh` never runs. Nothing gates on the result.
 */
export function gradedReadiness(cwd: string, repo?: string, branch?: string): GradedReadiness {
  const r = checkReadiness(cwd, repo, branch);
  if (!r.root) return { ...r, grade: null, allowedTools: null };
  const info = describeRepo(r.root);
  const base = branch ?? info.currentBranch;
  // Ready means the working copy is the trusted policy, so reading it here reads the trusted one.
  const commands =
    r.ready && r.path !== null ? parsePolicyText(readFileSync(r.path, 'utf8')).commands : [];
  const policyTest = commands.some((c) => c.required && runsTests(c));
  const { args, gap } = permissionGap(
    r.root,
    commands.map((c) => c.command),
  );
  const nameWithOwner = /^github\.com\/([^/]+\/[^/]+)$/.exec(info.remote ?? '')?.[1];
  const github =
    nameWithOwner && base !== 'HEAD'
      ? branchRuleFacts(nameWithOwner, base, r.root)
      : { requiredChecks: null, upToDate: null, protection: null };
  return {
    ...r,
    grade: gradeReadiness({ policyTest, ...github }, gap),
    allowedTools: allowedToolsOf(args),
  };
}
