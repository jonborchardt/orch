/**
 * `orch init`: prepare a repository for the factory by writing a reviewed `factory.json`, and
 * `orch init --check`: report whether the policy the factory will trust is in place. Writing and
 * `--check` execute nothing; the one exception is `--check --run`, which runs the trusted policy
 * once at the base ref in a temporary worktree (decision 2026-12-03-init-check-run-baseline). It
 * is never verification evidence; that stays what `ops/verify.ts` records.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { UsageError, ValidationError } from '../core/errors.ts';
import { whichSync } from '../core/exec.ts';
import { displayPath, findProjectRoot, runtimePaths } from '../core/paths.ts';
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
  localTests,
  type ReadinessGrade,
  syncHint,
} from '../core/readiness.ts';
import { allowedToolsOf, runnerArgsFor, uncoveredExecutables } from '../core/roles.ts';
import {
  authorityOf,
  type CheckStatus,
  formatPolicy,
  parsePolicy,
  parsePolicyText,
  POLICY_FILE,
  policyFingerprint,
  type VerificationPolicy,
} from '../core/verification.ts';
import { baseRef, describeRepo, remoteExists } from '../git/repo.ts';
import { git, tryGit } from '../git/run.ts';
import { mergeAssurance, type MergeAssurance } from '../core/workflow.ts';
import { pruneWorktrees, removeWorktree } from '../git/worktree.ts';
import { branchRuleFacts } from '../integrations/github.ts';
import { loadConfigFile } from './factory.ts';
import { jobRepository } from './repo.ts';
import { policyAt, runCheck } from './verify.ts';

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
  | 'baseline-failed'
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
 * names the branch a job would start from; it defaults to the checked-out branch. A `branch` that
 * is not the one checked out (a detached HEAD counts) is judged by its committed policy alone:
 * the working-tree `factory.json` is not consulted. `root` is the top level of `repo ?? cwd`
 * and `checkedOut` its current branch when the caller already knows them (the Repos tab), saving
 * the Git runs that would ask again.
 */
export function checkReadiness(
  cwd: string,
  repo?: string,
  branch?: string,
  root = findProjectRoot(repo ?? cwd),
  checkedOut?: string,
): Readiness {
  const where = repo ?? cwd;
  const base: Readiness = {
    status: 'no-git-repository',
    ready: false,
    root: root ?? null,
    path: root ? join(root, POLICY_FILE) : null,
    baseRef: null,
    checks: [],
    missingTools: [],
    detail: `${displayPath(where)} is not inside a Git repository.`,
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
  // Off base: a job would start from a branch that is not checked out here, so nothing it uses
  // comes from the working tree; only the policy committed at that branch is judged (decision
  // 2026-12-26-new-job-base-is-origin-default-branch).
  checkedOut ??= describeRepo(root).currentBranch;
  const offBase = branch !== undefined && branch !== checkedOut;
  const checkIds = (p: VerificationPolicy): string[] =>
    p.commands.map((c) => `${c.id}${c.required ? '' : ' (optional)'}`);
  const commit = `git add ${POLICY_FILE} && git commit -m "Add factory verification policy"`;
  // The checkout's policy; replaced by the trusted one off base or when only behind origin.
  let policy: VerificationPolicy | undefined;
  if (!offBase) {
    if (!existsSync(file)) {
      return at(
        'missing',
        `${displayPath(file)} does not exist.`,
        'Run orch init --command ... to create it.',
      );
    }
    try {
      policy = parsePolicyText(readFileSync(file, 'utf8'));
    } catch (err) {
      return at('invalid', (err as Error).message, `Fix ${POLICY_FILE} and commit the correction.`);
    }
    base.checks = checkIds(policy);
    if (tryGit(root, 'check-ignore', '-q', POLICY_FILE) !== undefined) {
      return at(
        'ignored',
        `${POLICY_FILE} is ignored by Git, so it can never become the trusted policy.`,
        `Remove the ignore rule and commit ${POLICY_FILE}.`,
      );
    }
    if (tryGit(root, 'status', '--porcelain', '--', POLICY_FILE) !== '') {
      return at('uncommitted', `${POLICY_FILE} has uncommitted changes.`, commit);
    }
  }
  // Exactly what a job on this base does: its worktree starts at baseRef (origin/<branch> as
  // last fetched, else the local branch), and `effectivePolicy` reads factory.json at the merge
  // base, which for a new job is that commit.
  const currentBranch = branch ?? checkedOut;
  const ref = baseRef(root, currentBranch);
  if (!ref) {
    const why =
      currentBranch === 'HEAD'
        ? 'HEAD is detached'
        : `branch ${currentBranch} has no commits (locally or on origin)`;
    return at(
      'no-base-branch',
      `${why}; a job started here has no base branch to read its policy from.`,
      currentBranch !== 'HEAD' && remoteExists(root)
        ? `Run git fetch origin (origin may have a ${currentBranch} this clone never fetched), or check out a branch with commits (or push it to origin), and run the check again.`
        : 'Check out a branch with commits (or push it to origin) and run the check again.',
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
  // Set only when factory.json differs from origin/<branch>: the commits only on origin. Read by
  // the hints below and by the ready detail.
  let behind = 0;
  if (policy === undefined) {
    policy = trusted;
    base.checks = checkIds(policy);
  } else if (policyFingerprint(trusted) !== policyFingerprint(policy)) {
    if (!ref.startsWith('origin/')) {
      return at('uncommitted', `${POLICY_FILE} is not committed on ${currentBranch}.`, commit);
    }
    // Commits only on local <branch>, then only on origin/<branch>; no answer without a local branch.
    const counts = /^(\d+)\s+(\d+)$/.exec(
      tryGit(root, 'rev-list', '--left-right', '--count', `${currentBranch}...${ref}`) ?? '',
    );
    const ahead = counts ? Number(counts[1]) : 0;
    behind = counts ? Number(counts[2]) : 0;
    if (ahead > 0 || behind === 0) {
      return at(
        'unpushed',
        `${POLICY_FILE} differs from ${ref}, which is where a job started from ${currentBranch} reads its policy.`,
        syncHint(currentBranch, { ahead, behind }),
      );
    }
    // Only behind: a job starts from origin/<branch> and reads its policy there, so nothing it
    // uses comes from this checkout. The trusted policy is judged from here on (decision
    // 2026-12-21-behind-origin-checkout-is-ready).
    policy = trusted;
    base.checks = checkIds(policy);
  }
  // The fix for a policy judged at origin starts from origin: an edit of the stale local file
  // would be committed on an old base and its push refused.
  const pullFirst = behind > 0 ? 'git pull --ff-only, then: ' : '';
  if (policy.commands.length === 0) {
    return at(
      'unconfigured',
      `${POLICY_FILE} at ${ref} declares no verification commands; jobs would stop at configuration-required.`,
      offBase
        ? `Commit ${POLICY_FILE} with at least one check on ${currentBranch} and push it (or merge the branch that adds it there).`
        : `${pullFirst}Add at least one check (orch init --force --command ...), commit, and push.`,
    );
  }
  base.missingTools = [...new Set(policy.commands.map((c) => c.command))].filter(
    (c) => whichSync(c) === undefined,
  );
  if (base.missingTools.length > 0) {
    return at(
      'missing-tools',
      `Not on PATH: ${base.missingTools.join(', ')}. Checks would fail to start on this machine.`,
      `${pullFirst}Install the missing tools or change the commands.`,
    );
  }
  return {
    ...base,
    status: 'ready',
    ready: true,
    detail:
      `${String(policy.commands.length)} check(s) committed at ${ref} (${sha.slice(0, 7)}): ${base.checks.join(', ')}.` +
      (behind > 0
        ? ` Local ${currentBranch} is ${String(behind)} commit(s) behind ${ref}; jobs start from ${ref}.`
        : offBase
          ? ` ${checkedOut === 'HEAD' ? 'A detached HEAD' : checkedOut} is checked out; jobs start from ${ref}.`
          : ''),
    next: behind > 0 ? 'git pull --ff-only (optional)' : null,
  };
}

export interface BaselineCheck {
  id: string;
  required: boolean;
  status: CheckStatus;
  durationMs: number;
  /** Absolute path of the check's log, under `runtimePaths().logs`. */
  log: string;
}

/** What `--check` says about the CI-only part of the policy, from its `authority`. */
const CI_ONLY = {
  local: 'none',
  ci: 'the full test suite runs only in GitHub CI (authority "ci"); the policy checks are the local fast checks',
} as const;

export interface GradedReadiness extends Readiness {
  /** Readiness grade: advice, never a gate. Null outside a Git repository. */
  grade: ReadinessGrade | null;
  /** The `--allowedTools` a factory session here gets (`runnerArgsFor`). Null outside Git. */
  allowedTools: string[] | null;
  /** The trusted policy has a `verification.regression` command. Null without a trusted policy. */
  regression: 'on' | 'off' | null;
  /** What a merge here can rely on (`mergeAssurance`, as the merge receipt). Null outside Git. */
  assurance: MergeAssurance | null;
  /** Checks that run only in CI, from the trusted policy's authority. Null without one. */
  ciOnly: string | null;
  /** `--run` only, and only when otherwise ready: each check's baseline result, in policy order. */
  baseline: BaselineCheck[] | null;
}

/**
 * Run `policy` once at `sha` in a detached temporary worktree under `runtimePaths().tmp`, each
 * check through `runCheck` (the runner `orch verify` uses), logs under `runtimePaths().logs`. The
 * worktree is removed whatever happens; the repository's working tree, index, and refs are untouched.
 */
function runBaseline(root: string, sha: string, policy: VerificationPolicy): BaselineCheck[] {
  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${String(process.pid)}`;
  const paths = runtimePaths();
  const wt = join(paths.tmp, `init-baseline-${stamp}`);
  const logs = join(paths.logs, 'init-baseline', stamp);
  git(root, 'worktree', 'add', '--detach', '--quiet', wt, sha);
  try {
    return policy.commands.map((spec) => {
      const log = join(logs, `${spec.id}.log`);
      const r = runCheck(spec, wt, log);
      return {
        id: spec.id,
        required: spec.required,
        status: r.status,
        durationMs: r.durationMs,
        log,
      };
    });
  } finally {
    try {
      removeWorktree(root, wt, true);
    } catch {
      rmSync(wt, { recursive: true, force: true });
    }
    pruneWorktrees(root);
  }
}

/** The policy at `ref` and the commit it was read from, or null when it cannot be read. */
function trustedPolicy(
  root: string,
  ref: string | null,
): { sha: string; policy: VerificationPolicy } | null {
  if (!ref) return null;
  try {
    const sha = git(root, 'rev-parse', `${ref}^{commit}`);
    return { sha, policy: policyAt(root, sha) };
  } catch {
    return null;
  }
}

/**
 * `checkReadiness` plus the readiness grade (decision 2026-11-25-readiness-grade-is-advice).
 * GitHub is asked, read-only, only when origin is github.com/<owner>/<name>; otherwise its facts
 * stay null and `gh` never runs. Nothing gates on the result.
 */
export function gradedReadiness(
  cwd: string,
  repo?: string,
  branch?: string,
  run = false,
): GradedReadiness {
  const r = checkReadiness(cwd, repo, branch);
  const none = { regression: null, assurance: null, ciOnly: null, baseline: null };
  if (!r.root) return { ...r, grade: null, allowedTools: null, ...none };
  const info = describeRepo(r.root);
  const base = branch ?? info.currentBranch;
  const trusted = trustedPolicy(r.root, r.baseRef);
  // Ready means the trusted policy is the one that was judged, so its commands are these.
  const commands = r.ready && trusted ? trusted.policy.commands : [];
  const policyTest = localTests(commands);
  const { args, gap } = permissionGap(
    r.root,
    commands.map((c) => c.command),
  );
  const nameWithOwner = /^github\.com\/([^/]+\/[^/]+)$/.exec(info.remote ?? '')?.[1];
  const github =
    nameWithOwner && base !== 'HEAD'
      ? branchRuleFacts(nameWithOwner, base, r.root)
      : { requiredChecks: null, upToDate: null, protection: null };
  const out: GradedReadiness = {
    ...r,
    grade: gradeReadiness({ policyTest, ...github }, gap),
    allowedTools: allowedToolsOf(args),
    regression: trusted ? (trusted.policy.regression ? 'on' : 'off') : null,
    assurance: mergeAssurance(github.upToDate),
    ciOnly: trusted ? CI_ONLY[authorityOf(trusted.policy)] : null,
    baseline: null,
  };
  // Only a ready repository runs anything, so the baseline is always the policy a job would trust.
  if (!run || !r.ready || !r.baseRef || !trusted) return out;
  out.baseline = runBaseline(r.root, trusted.sha, trusted.policy);
  const failed = out.baseline.filter((c) => c.required && c.status !== 'passed');
  if (failed.length > 0) {
    out.status = 'baseline-failed';
    out.ready = false;
    out.detail = `The policy at ${r.baseRef} fails on the base branch itself: ${failed
      .map((c) => `${c.id} ${c.status}, log ${displayPath(c.log)}`)
      .join('; ')}.`;
    out.next =
      'Read the log, fix the base branch or the policy (commit and push), and run orch init --check --run again.';
  }
  return out;
}
