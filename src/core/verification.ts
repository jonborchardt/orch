/**
 * Verification policy and evidence rules. Pure: parses a repository's `factory.json`
 * `verification` section (and the optional top-level `humanReview` command), fingerprints it, compares two policies, and decides whether a recorded
 * run is still valid evidence for a commit. Running commands is `src/ops/verify.ts`.
 */
import { createHash } from 'node:crypto';

import { ValidationError } from './errors.ts';
import { TOOL_NAME } from './exec.ts';
import { type ChangeStatus, classifyChanges } from './sensitive.ts';

/** Name of the repository-level policy file (at the worktree root). */
export const POLICY_FILE = 'factory.json';
export const DEFAULT_TIMEOUT_MS = 10 * 60_000;
export const MAX_TIMEOUT_MS = 3 * 60 * 60_000;
/** Output kept per check (head + tail); the rest is dropped and the log marked truncated. */
export const OUTPUT_CAP = 256 * 1024;

const CHECK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface VerificationCheckSpec {
  id: string;
  /** Executable name resolved on PATH; never a shell string. */
  command: string;
  args: string[];
  /** Working directory relative to the worktree root. */
  cwd: string;
  required: boolean;
  timeoutMs: number;
  /** Regex source (`u` flag): an exit 0 without a matching output line is `pattern-missing`. */
  successPattern?: string | undefined;
  /** Regex source (`u` flag): matching output lines are the skipped count when no summary parsed. */
  skipPattern?: string | undefined;
}

/** Longest `successPattern` or `skipPattern` source accepted (a ReDoS ceiling, with per-line matching). */
const MAX_PATTERN_LENGTH = 200;

/**
 * Which run is the authoritative test gate: `local` (the default) runs the full policy locally
 * and CI once more at the end; `ci` runs only the policy's fast checks locally and needs GitHub CI
 * to pass on the exact commit before review (decision 2026-11-22-ci-authoritative-verification).
 */
export const AUTHORITIES = ['local', 'ci'] as const;
export type Authority = (typeof AUTHORITIES)[number];

/**
 * The opt-in bug-fix regression command: run with the job's changed test files appended, once
 * with the non-test changes reverted to the merge base (must fail) and once at HEAD (must pass).
 */
export type RegressionSpec = Omit<VerificationCheckSpec, 'id' | 'required'>;

export interface VerificationPolicy {
  commands: VerificationCheckSpec[];
  /** Absent means `local`. */
  authority?: Authority | undefined;
  /** Absent means no regression evidence is recorded. */
  regression?: RegressionSpec | undefined;
  /**
   * Under `ci` only: the GitHub check names the pre-review ci pass waits for, instead of the base
   * branch's required checks, which every other ci pass still needs (decision
   * 2026-12-16-two-tier-github-ci). Absent means every pass needs the required checks.
   */
  preReviewChecks?: string[] | undefined;
  /**
   * The top-level `humanReview` command, shaped like `regression`; `orch verify` runs it after a
   * passed run and records its answer (`core/human-review.ts`). Absent when the key is absent.
   */
  humanReview?: RegressionSpec | undefined;
}

/** The policy's authority, `local` when it names none. */
export function authorityOf(policy: VerificationPolicy): Authority {
  return policy.authority ?? 'local';
}

export type PolicySource = 'baseline' | 'authorized';
export type RunStatus = 'running' | 'passed' | 'failed' | 'interrupted';
export type CheckStatus =
  'pending' | 'passed' | 'failed' | 'timed-out' | 'error' | 'pattern-missing';
export type IntegrationStatus = 'started' | 'up-to-date' | 'merged' | 'conflict' | 'interrupted';

function fail(msg: string): never {
  throw new ValidationError(`${POLICY_FILE}: ${msg}`);
}

/** Parse the `verification` section of a repository factory.json. Strict: unknown keys fail. */
export function parsePolicy(raw: unknown): VerificationPolicy {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail('must be a JSON object');
  const top = raw as Record<string, unknown>;
  for (const key of Object.keys(top)) {
    if (key !== 'verification' && key !== 'humanReview') {
      fail(`unknown key "${key}" (only "verification" and "humanReview" are allowed)`);
    }
  }
  const out = parseVerification(top['verification']);
  if (top['humanReview'] !== undefined) {
    out.humanReview = parseCommand(top['humanReview'], 'humanReview');
  }
  return out;
}

function parseVerification(v: unknown): VerificationPolicy {
  if (v === undefined) return { commands: [] };
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    fail('"verification" must be an object');
  }
  const section = v as Record<string, unknown>;
  for (const key of Object.keys(section)) {
    if (!['commands', 'authority', 'regression', 'preReviewChecks'].includes(key)) {
      fail(`verification: unknown key "${key}"`);
    }
  }
  const list = section['commands'];
  if (!Array.isArray(list)) fail('verification.commands must be an array');
  const commands = list.map((item, i) => parseCheck(item, `verification.commands[${String(i)}]`));
  const ids = new Set<string>();
  for (const c of commands) {
    if (ids.has(c.id)) fail(`duplicate check id "${c.id}"`);
    ids.add(c.id);
  }
  const authority = section['authority'] === undefined ? 'local' : section['authority'];
  if (!AUTHORITIES.includes(authority as Authority)) {
    fail(`verification.authority must be one of ${AUTHORITIES.map((a) => `"${a}"`).join(', ')}`);
  }
  // `local` is the default, so it is not stored: every existing policy keeps its exact shape.
  const out: VerificationPolicy = { commands };
  if (authority === 'ci') out.authority = 'ci';
  if (section['regression'] !== undefined) {
    out.regression = parseCommand(section['regression'], 'verification.regression');
  }
  const pre = section['preReviewChecks'];
  if (pre !== undefined) {
    if (authority !== 'ci')
      fail('verification.preReviewChecks is allowed only with authority "ci"');
    if (
      !Array.isArray(pre) ||
      pre.length === 0 ||
      !pre.every((n) => typeof n === 'string' && n !== '') ||
      new Set(pre).size !== pre.length
    ) {
      fail('verification.preReviewChecks must be a non-empty array of unique, non-empty strings');
    }
    out.preReviewChecks = pre as string[];
  }
  return out;
}

/** A lone command (`verification.regression`, `humanReview`): a check without `id` or `required`. */
function parseCommand(item: unknown, where: string): RegressionSpec {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    fail(`${where} must be an object`);
  }
  for (const key of Object.keys(item)) {
    if (!['command', 'args', 'cwd', 'timeoutMs'].includes(key)) {
      fail(`${where}: unknown key "${key}"`);
    }
  }
  const { command, args, cwd, timeoutMs } = parseCheck({ ...item, id: 'regression' }, where);
  return { command, args, cwd, timeoutMs };
}

/** Parse the text of a factory.json (`where` names the source in the error, e.g. a commit). */
export function parsePolicyText(text: string, where = POLICY_FILE): VerificationPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ValidationError(`${where} is not JSON: ${(err as Error).message}`);
  }
  return parsePolicy(raw);
}

/** The text `orch init` writes: pretty-printed, keys in a fixed order, defaults omitted. */
export function formatPolicy(policy: VerificationPolicy): string {
  const commands = policy.commands.map((c) => ({
    id: c.id,
    command: c.command,
    args: c.args,
    ...(c.cwd === '.' ? {} : { cwd: c.cwd }),
    ...(c.required ? {} : { required: false }),
    ...(c.timeoutMs === DEFAULT_TIMEOUT_MS ? {} : { timeoutMs: c.timeoutMs }),
    ...patterns(c),
  }));
  const ci = authorityOf(policy) === 'ci' ? { authority: 'ci' } : {};
  const r = policy.regression;
  const regression = r
    ? {
        regression: {
          command: r.command,
          args: r.args,
          ...(r.cwd === '.' ? {} : { cwd: r.cwd }),
          ...(r.timeoutMs === DEFAULT_TIMEOUT_MS ? {} : { timeoutMs: r.timeoutMs }),
        },
      }
    : {};
  return (
    JSON.stringify(
      {
        verification: {
          ...ci,
          ...(policy.preReviewChecks ? { preReviewChecks: policy.preReviewChecks } : {}),
          commands,
          ...regression,
        },
      },
      null,
      2,
    ) + '\n'
  );
}

/**
 * What a bug job does when its fix cannot show a deterministic red (decision
 * 2026-11-25-bug-regression-evidence): escalate; a person reclassifies the ticket.
 */
export function regressionEscalation(ticketKey: string): string {
  return (
    `If the defect cannot fail deterministically (flaky, load-dependent), escalate the job: a ` +
    `person, never an agent, runs orch ticket edit ${ticketKey} --type chore; a red obtained by ` +
    'chance (retrying until the test fails) is not accepted as evidence.'
  );
}

function parseCheck(item: unknown, where: string): VerificationCheckSpec {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    fail(`${where} must be an object`);
  }
  const o = item as Record<string, unknown>;
  const allowed = new Set([
    'id',
    'command',
    'args',
    'cwd',
    'required',
    'timeoutMs',
    'successPattern',
    'skipPattern',
  ]);
  for (const key of Object.keys(o)) if (!allowed.has(key)) fail(`${where}: unknown key "${key}"`);
  const id = o['id'];
  if (typeof id !== 'string' || !CHECK_ID.test(id)) {
    fail(`${where}.id must match ${CHECK_ID.source}`);
  }
  const command = o['command'];
  if (typeof command !== 'string' || !TOOL_NAME.test(command)) {
    fail(`${where}.command must be a plain executable name (no paths, no shell)`);
  }
  const args = o['args'] ?? [];
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string' && !/[\r\n\0]/.test(a))) {
    fail(`${where}.args must be an array of single-line strings`);
  }
  const cwd = o['cwd'] ?? '.';
  if (typeof cwd !== 'string' || cwd === '' || /^[/\\]|^[a-zA-Z]:|\0/.test(cwd)) {
    fail(`${where}.cwd must be a relative path`);
  }
  if (cwd.split(/[/\\]/).includes('..')) fail(`${where}.cwd must not contain ".."`);
  const required = o['required'] ?? true;
  if (typeof required !== 'boolean') fail(`${where}.required must be a boolean`);
  const timeoutMs = o['timeoutMs'] ?? DEFAULT_TIMEOUT_MS;
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    fail(`${where}.timeoutMs must be an integer between 1000 and ${String(MAX_TIMEOUT_MS)}`);
  }
  const successPattern = parsePattern(o['successPattern'], `${where}.successPattern`);
  const skipPattern = parsePattern(o['skipPattern'], `${where}.skipPattern`);
  return {
    id,
    command,
    args: args as string[],
    cwd:
      cwd
        .split('\\')
        .join('/')
        .replace(/^\.\/+/, '') || '.',
    required,
    timeoutMs,
    ...patterns({ successPattern, skipPattern }),
  };
}

function parsePattern(p: unknown, where: string): string | undefined {
  if (p === undefined) return undefined;
  if (typeof p !== 'string' || p === '' || /[\r\n\0]/.test(p) || p.length > MAX_PATTERN_LENGTH) {
    fail(
      `${where} must be a non-empty single-line string of at most ${String(MAX_PATTERN_LENGTH)} characters`,
    );
  }
  try {
    new RegExp(p, 'u');
  } catch (err) {
    fail(`${where} is not a valid regular expression: ${(err as Error).message}`);
  }
  return p;
}

/** A check's patterns, each only when set, so a policy without them keeps its exact shape. */
function patterns(
  c: Pick<VerificationCheckSpec, 'successPattern' | 'skipPattern'>,
): Pick<VerificationCheckSpec, 'successPattern' | 'skipPattern'> {
  return {
    ...(c.skipPattern === undefined ? {} : { skipPattern: c.skipPattern }),
    ...(c.successPattern === undefined ? {} : { successPattern: c.successPattern }),
  };
}

/**
 * Canonical form: the parsed checks in order with sorted keys, so formatting changes do not count.
 * The authority joins only when it is `ci`, and the regression and human-review commands and
 * `preReviewChecks` only when set, so every policy without them keeps its fingerprint.
 */
export function canonicalPolicy(policy: VerificationPolicy): string {
  const checks = policy.commands.map((c) => ({
    args: c.args,
    command: c.command,
    cwd: c.cwd,
    id: c.id,
    required: c.required,
    ...patterns(c),
    timeoutMs: c.timeoutMs,
  }));
  const ci = authorityOf(policy) === 'ci';
  const r = policy.regression;
  const h = policy.humanReview;
  if (!ci && !r && !h) return JSON.stringify(checks);
  return JSON.stringify({
    ...(ci ? { authority: 'ci' } : {}),
    commands: checks,
    ...(h ? { humanReview: canonicalRegression(h) } : {}),
    ...(policy.preReviewChecks ? { preReviewChecks: policy.preReviewChecks } : {}),
    ...(r ? { regression: canonicalRegression(r) } : {}),
  });
}

function canonicalRegression(r: RegressionSpec | undefined): RegressionSpec | undefined {
  return r && { args: r.args, command: r.command, cwd: r.cwd, timeoutMs: r.timeoutMs };
}

export function policyFingerprint(policy: VerificationPolicy): string {
  return createHash('sha256').update(canonicalPolicy(policy)).digest('hex').slice(0, 16);
}

export interface PolicyDiff {
  changed: boolean;
  added: string[];
  removed: string[];
  modified: string[];
  /**
   * Required checks that were removed, made optional, or had their command changed; plus
   * `authority` when the candidate moves the test gate from local to CI; plus `humanReview` when
   * the candidate removes that command or changes its `command` or `args`.
   */
  weakened: string[];
  /** The authority change, when the candidate names another one (e.g. "local -> ci"). */
  authority?: string | undefined;
}

/** What a candidate policy does to the effective one. */
export function diffPolicy(
  effective: VerificationPolicy,
  candidate: VerificationPolicy,
): PolicyDiff {
  const before = new Map(effective.commands.map((c) => [c.id, c]));
  const after = new Map(candidate.commands.map((c) => [c.id, c]));
  const added = [...after.keys()].filter((id) => !before.has(id));
  const removed = [...before.keys()].filter((id) => !after.has(id));
  const modified = [...before.keys()].filter((id) => {
    const a = before.get(id);
    const b = after.get(id);
    return a && b && canonicalPolicy({ commands: [a] }) !== canonicalPolicy({ commands: [b] });
  });
  const weakened = [...before.values()]
    .filter((c) => c.required)
    .filter((c) => {
      const next = after.get(c.id);
      if (!next) return true;
      if (!next.required) return true;
      return next.command !== c.command || next.args.join('\0') !== c.args.join('\0');
    })
    .map((c) => c.id);
  const from = authorityOf(effective);
  const to = authorityOf(candidate);
  if (from === 'local' && to === 'ci') weakened.push('authority');
  const regression =
    JSON.stringify(canonicalRegression(effective.regression)) !==
    JSON.stringify(canonicalRegression(candidate.regression));
  const hBefore = effective.humanReview;
  const hAfter = candidate.humanReview;
  const humanReview =
    JSON.stringify(canonicalRegression(hBefore)) !== JSON.stringify(canonicalRegression(hAfter));
  const hKept =
    hAfter?.command === hBefore?.command && hAfter?.args.join('\0') === hBefore?.args.join('\0');
  if (hBefore && !hKept) {
    weakened.push('humanReview');
  }
  const preReview =
    JSON.stringify(effective.preReviewChecks) !== JSON.stringify(candidate.preReviewChecks);
  return {
    changed:
      added.length + removed.length + modified.length > 0 ||
      from !== to ||
      regression ||
      humanReview ||
      preReview,
    added,
    removed,
    modified,
    weakened,
    ...(from !== to ? { authority: `${from} -> ${to}` } : {}),
  };
}

/** The persisted shape `isValidRun` needs; matches the storage rows without importing them. */
export interface RunEvidence {
  status: RunStatus;
  head: string;
  tree: string;
  configFingerprint: string;
  completedAt: string | null;
}

export interface Snapshot {
  head: string;
  tree: string;
  dirty: string[];
  configFingerprint: string;
}

/** Why a run is not evidence for `now`, or null when it is. */
export function runInvalidReason(run: RunEvidence, now: Snapshot): string | null {
  if (run.status === 'running') return 'the run did not finish';
  if (run.status === 'interrupted') return 'the run was interrupted';
  if (run.status === 'failed') return 'a required check failed';
  if (run.completedAt === null) return 'the run has no completion time';
  if (now.dirty.length > 0) return `the worktree has uncommitted changes (${now.dirty[0] ?? ''})`;
  if (run.head !== now.head)
    return `it ran at ${run.head.slice(0, 7)}, HEAD is ${now.head.slice(0, 7)}`;
  if (run.tree !== now.tree) return 'the tree differs from the one verified';
  if (run.configFingerprint !== now.configFingerprint) return 'the verification policy changed';
  // A run is `passed` only when every check the policy of that fingerprint required passed.
  return null;
}

/** The fields of an integration row the base-merge rule and its reader use; matches the storage row. */
export interface IntegrationFact {
  id: number;
  status: IntegrationStatus;
  fromHead: string;
  baseSha: string;
  mergeBase: string | null;
  resultHead: string | null;
  material: string[] | null;
  verificationRunId: number | null;
}

/**
 * The integration `head` is the result of, when it is the job's latest one that is not
 * `up-to-date`, `merged`, and without an edit inside the merge commit; null otherwise (a conflict,
 * an interrupted or later merge, a material merge, or another head).
 */
export function latestCleanMerge(
  rows: readonly IntegrationFact[],
  head: string,
): IntegrationFact | null {
  const last = rows.filter((i) => i.status !== 'up-to-date').sort((a, b) => b.id - a.id)[0];
  return last?.status === 'merged' && last.material?.length === 0 && last.resultHead === head
    ? last
    : null;
}

/**
 * The stages whose gate (`requireDeliverable`) accepts a `baseMergeSkip`: the one place that names
 * them, for `orch verify` and the job page.
 */
export const acceptsSkip = (stage: string): boolean => stage === 'pr' || stage === 'ci';

/** What `verification.skipped` records: the local run that stands, and the head delivered without one. */
export interface SkippedRun {
  integration: number;
  run: number;
  fromHead: string;
  head: string;
  baseSha: string;
}

export interface BaseMergeFacts {
  /** The repository is in the user's `baseMergeCiRepos`. */
  enabled: boolean;
  authority: Authority;
  head: string;
  integrations: readonly IntegrationFact[];
  /**
   * `baseMoveKind` of the base's first-parent commits in `fromHead..baseSha`, the two ends being
   * those of the integration row `latestCleanMerge` returns.
   */
  move: 'expected' | 'external';
  /** Files both the base (`mergeBase..baseSha`) and the job (`mergeBase..fromHead`) changed; null when unread. */
  shared: readonly string[] | null;
  /** The run that integration row names, when it is this job's. */
  run: (RunEvidence & { id: number }) | null;
  /** The tree of that integration's `fromHead`; null when Git could not read it. */
  fromTree: string | null;
  /** The effective policy's fingerprint now. */
  fingerprint: string;
  /** GitHub's required checks on the base branch (null: unread). Asked last, only when all else holds. */
  requiredChecks: () => readonly string[] | null;
}

export type BaseMergeCondition =
  'setting' | 'authority' | 'integration' | 'base-move' | 'files' | 'run' | 'required-checks';

export type BaseMergeDecision =
  { skip: SkippedRun } | { skip: null; condition: BaseMergeCondition; reason: string };

/**
 * Whether delivery of `head` may go on to push and CI without a new local run (decision
 * 2026-12-10-ci-proves-clean-disjoint-base-merge): the repository opted in, CI is the authority
 * with required checks, `head` is a clean base merge of verified orch merges only that touched
 * none of the job's files, and the run recorded before it was valid for `fromHead` under the
 * policy in force now. Otherwise the first condition that failed. No run is reused: `skip` names
 * the run for `fromHead`, never one for `head`.
 */
export function baseMergeSkip(f: BaseMergeFacts): BaseMergeDecision {
  const no = (condition: BaseMergeCondition, reason: string): BaseMergeDecision => ({
    skip: null,
    condition,
    reason,
  });
  if (!f.enabled) return no('setting', 'the repository is not opted in to base-merge-ci');
  if (f.authority !== 'ci') return no('authority', 'the verification authority is local, not ci');
  const i = latestCleanMerge(f.integrations, f.head);
  if (!i) {
    return no(
      'integration',
      `HEAD ${f.head.slice(0, 7)} is not the result of the latest base integration, merged with no edit inside the merge commit`,
    );
  }
  if (f.move !== 'expected') {
    return no('base-move', 'the base gained commits that are not verified orch merges');
  }
  if (f.shared === null) {
    return no('files', 'the files the base and the job changed could not be read');
  }
  if (f.shared.length > 0) {
    return no('files', `the base and the job both changed ${f.shared.join(', ')}`);
  }
  const before = `${i.fromHead.slice(0, 7)}, the head before the integration`;
  if (f.run === null) return no('run', `no verification run was recorded for ${before}`);
  if (f.fromTree === null) return no('run', `the tree of ${before} could not be read`);
  const invalid = runInvalidReason(f.run, {
    head: i.fromHead,
    tree: f.fromTree,
    dirty: [],
    configFingerprint: f.fingerprint,
  });
  if (invalid !== null) return no('run', `no valid run for ${before}: ${invalid}`);
  const required = f.requiredChecks();
  if (required === null) {
    return no('required-checks', "GitHub's required checks on the base branch could not be read");
  }
  if (required.length === 0) {
    return no('required-checks', 'GitHub requires no checks on the base branch');
  }
  return {
    skip: {
      integration: i.id,
      run: f.run.id,
      fromHead: i.fromHead,
      head: f.head,
      baseSha: i.baseSha,
    },
  };
}

export type RegressionStatus = 'passed' | 'not-red' | 'not-green' | 'no-tests' | 'exempt';

/**
 * Why a bug job's regression record does not prove the fix, or null when it does. `status` is the
 * record matching HEAD, tree, merge base, and policy; null when none matches.
 */
export function regressionReason(status: RegressionStatus | null): string | null {
  const why = {
    'not-red': 'the test passed at the base (not red)',
    'not-green': 'the test failed at HEAD',
    'no-tests': 'no test file changed',
  } as const;
  if (status === 'passed' || status === 'exempt') return null;
  return `bug-fix regression: ${status === null ? 'no regression run for this head' : why[status]}`;
}

/**
 * What a bug job's regression attempt runs, from the job's diff alone (no agent input): `exempt`
 * when every changed path is Markdown, else the added or modified files `classifyChanges` labels
 * `tests` (renamed ones do not count), `no-tests` when there are none.
 */
export function regressionPlan(
  changes: readonly { path: string; status: ChangeStatus }[],
): { status: 'exempt' | 'no-tests'; files: [] } | { status: 'run'; files: string[] } {
  if (changes.length > 0 && changes.every((c) => c.path.endsWith('.md'))) {
    return { status: 'exempt', files: [] };
  }
  const files = classifyChanges(changes)
    .filter((c) => c.kind === 'tests' && (c.status === 'added' || c.status === 'modified'))
    .map((c) => c.path.split('\\').join('/'));
  return files.length > 0 ? { status: 'run', files } : { status: 'no-tests', files: [] };
}

/** At or above this `load.start.busy` a failed run counts as run on a busy machine. */
export const BUSY_CPU = 0.8;
/** A check killed by its timeout counts from this `load.start.busy`. */
export const BUSY_CPU_TIMED_OUT = 0.5;
/** A share of the CPUs as a whole percentage, as the busy reasons and `orch verify --help` print it. */
export const pct = (share: number): string => `${String(Math.round(share * 100))}%`;

/**
 * Why a failed run counts as run on a busy machine, or null for a quiet one (decision
 * 2026-12-10-verify-reruns-once-under-load). `load` is the run's recorded
 * `{ start, end }` as on `verification.completed`; `failedStatus` is the status of its first
 * failed required check, null when there is none. A missing or malformed load is never busy.
 * `orch verify` reruns such a run once; nothing else may decide from the load.
 */
export function busyReason(load: unknown, failedStatus: string | null): string | null {
  if (failedStatus === null || failedStatus === 'passed') return null;
  const l = (load ?? {}) as { start?: Record<string, unknown>; end?: Record<string, unknown> };
  const busy = l.start?.['busy'];
  const before = l.start?.['otherChildRepos'];
  const after = l.end?.['otherChildRepos'];
  if (typeof busy !== 'number' || !Number.isFinite(busy)) return null;
  if (!Array.isArray(before) || !Array.isArray(after)) return null;
  if (busy >= BUSY_CPU) return `the CPUs were ${pct(busy)} busy when the run started`;
  const others = Math.max(before.length, after.length);
  if (others >= 1) return `${String(others)} other Claude session(s) ran beside the run`;
  if (failedStatus === 'timed-out' && busy >= BUSY_CPU_TIMED_OUT)
    return `the check timed out with the CPUs ${pct(busy)} busy when the run started`;
  return null;
}
