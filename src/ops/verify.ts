/**
 * `orch verify`: run the repository's verification policy inside the job worktree and record the
 * evidence, plus the questions the gates ask of it (which policy applies, is the latest run still
 * valid for HEAD). The policy comes from the merge base (code the job did not write) unless a
 * human authorized the worktree's own factory.json through the dashboard.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { NotFoundError, ValidationError } from '../core/errors.ts';
import { spawnCommand, type ToolResult } from '../core/exec.ts';
import {
  type FailedTest,
  type Flake,
  flakeKey,
  flakeReason,
  type FlakeRule,
  flakeView,
  FLAKY_EVENT,
  integrateFirstAdvice,
  normalisePath,
  parseFailures,
  countMatchingLines,
  parseTestSummary,
  passedOnRerun,
  shareFlakes,
  unchangedFile,
} from '../core/flake.ts';
import {
  changedOf,
  classify,
  type FailureClass,
  type FailureFact,
  HISTORY_DAYS,
} from '../core/flake-history.ts';
import {
  HUMAN_REVIEW_EVENT,
  humanReviewAnswer,
  type HumanReviewOutcome,
  type HumanReviewRecord,
} from '../core/human-review.ts';
import {
  displayPath,
  canonicalPath,
  jobArtifactDir,
  verifyLockPath,
  verifyQueueDir,
} from '../core/paths.ts';
import { sharedFiles } from '../core/overlap.ts';
import { scrub } from '../core/scrub.ts';
import {
  buildReport,
  type ChangedPath,
  classifyPath,
  type DiffScan,
  policyScriptPaths,
  scanDiff,
  type SensitiveReport,
} from '../core/sensitive.ts';
import { ticketKey } from '../core/tickets.ts';
import {
  acceptsSkip,
  type Authority,
  authorityOf,
  type BaseMergeDecision,
  baseMergeSkip,
  busyReason,
  diffPolicy,
  latestCleanMerge,
  OUTPUT_CAP,
  parsePolicyText,
  POLICY_FILE,
  type PolicyDiff,
  policyFingerprint,
  type PolicySource,
  regressionEscalation,
  regressionPlan,
  regressionReason,
  type RegressionStatus,
  runInvalidReason,
  type SkippedRun,
  type VerificationCheckSpec,
  type VerificationPolicy,
} from '../core/verification.ts';
import { baseMoveKind, now, TERMINAL_STATUSES } from '../core/workflow.ts';
import { dirtyFiles } from '../git/repo.ts';
import { git, tryGit } from '../git/run.ts';
import {
  changesBetween,
  containsRef,
  namesBetween,
  restoreHead,
  revertToBase,
} from '../git/worktree.ts';
import { requiredChecksOf } from '../integrations/github.ts';
import type { Store } from '../storage/client.ts';
import { eventsOfTypes, latestEventsByJob } from '../storage/events.ts';
import {
  type Auth,
  authorize,
  getJob,
  listJobs,
  recordEvent,
  renewLease,
  verifiedMergeCommits,
} from '../storage/jobs.ts';
import type { Job, RegressionRun, VerificationCheck, VerificationRun } from '../storage/schema.ts';
import { getTicket } from '../storage/tickets.ts';
import {
  allFailures,
  allRuns,
  baseRunCandidates,
  type CheckResult,
  type FailureInput,
  finishRun,
  latestRegression,
  latestRun,
  latestRunsByJob,
  listChecks,
  listIntegrations,
  listRuns,
  markFlaky,
  recordCheck,
  recordFailures,
  recordRegression,
  runDetail,
  type RunDetail,
  startRun,
} from '../storage/verification.ts';
// A cycle with factory.ts (which imports this module): `loadConfig` is used only inside a
// function body.
import { loadConfig } from './factory.ts';
import { fileFlakyTickets } from './flaky-tickets.ts';
import { type RunLoad, startLoad } from './load.ts';
import { repoFilter } from './tickets.ts';
import { requireClean, type Tree, worktreeOf } from './tree.ts';
import {
  acquireVerifyLock,
  type VerifyLock,
  type VerifyQueueState,
  verifyQueueState,
} from './verify-lock.ts';

export interface EffectivePolicy {
  policy: VerificationPolicy;
  source: PolicySource;
  /** Commit the policy was read from (merge base, or the authorized head). */
  head: string | null;
  fingerprint: string;
  /** The worktree's own factory.json at HEAD, when it differs from the effective policy. */
  diff: PolicyDiff | null;
  /** The worktree's factory.json could not be parsed. */
  candidateError: string | null;
  mergeBase: string | null;
}

/**
 * factory.json text by worktree and full commit id, for this process only (the CLI exits after one
 * command; the dashboard keeps it while it runs). A commit id names its content, so the file at
 * <worktree, sha> cannot change; every gate asks for the merge-base and HEAD policies, and this
 * spares the repeated `git show`. Only files that were found are kept: "absent" and "git failed"
 * look the same here, so neither is remembered.
 */
const policyText = new Map<string, string>();

/** The policy committed at `sha` (a commit, not a ref name); empty when the file is absent. */
export function policyAt(wt: string, sha: string): VerificationPolicy {
  const key = /^[0-9a-f]{40}$/.test(sha) ? `${canonicalPath(wt)}\0${sha}` : null;
  let text = key ? policyText.get(key) : undefined;
  if (text === undefined) {
    text = tryGit(wt, 'show', `${sha}:${POLICY_FILE}`);
    if (text !== undefined && key) policyText.set(key, text);
  }
  if (text === undefined) return { commands: [] };
  return parsePolicyText(text, `${POLICY_FILE} at ${sha.slice(0, 7)}`);
}

/** Which policy governs this job right now, and whether HEAD proposes a different one. */
export function effectivePolicy(job: Job, wt: Tree): EffectivePolicy {
  const base = wt.baseRef;
  const mergeBase = base ? (tryGit(wt.path, 'merge-base', base, 'HEAD') ?? null) : null;
  let policy: VerificationPolicy;
  let source: PolicySource;
  let head: string | null;
  if (job.policy) {
    policy = job.policy;
    source = 'authorized';
    head = job.policyHead;
  } else {
    if (!mergeBase) throw new ValidationError(`Base branch ${job.baseBranch} not found.`);
    policy = policyAt(wt.path, mergeBase);
    source = 'baseline';
    head = mergeBase;
  }
  const fingerprint = policyFingerprint(policy);
  let diff: PolicyDiff | null = null;
  let candidateError: string | null = null;
  try {
    const candidate = policyAt(wt.path, wt.head);
    const d = diffPolicy(policy, candidate);
    // A reordering changes the fingerprint (and so what a run proves) without changing any check.
    if (d.changed || policyFingerprint(candidate) !== fingerprint) diff = { ...d, changed: true };
  } catch (err) {
    candidateError = (err as Error).message;
    diff = { changed: true, added: [], removed: [], modified: [], weakened: [] };
  }
  return { policy, source, head, fingerprint, diff, candidateError, mergeBase };
}

/** The worktree's factory.json at HEAD, parsed, for a human to accept. */
export function candidatePolicy(wt: Tree): VerificationPolicy {
  return policyAt(wt.path, wt.head);
}

export interface VerificationStatus {
  configured: boolean;
  policy: {
    source: PolicySource;
    head: string | null;
    fingerprint: string;
    checks: string[];
    /** Which run is the authoritative test gate (decision 2026-11-22-ci-authoritative-verification). */
    authority: Authority;
    authorization: SensitiveReport['authorization'];
    candidateError: string | null;
  };
  /** Latest run, if any. */
  run: (VerificationRun & { checks: VerificationCheck[] }) | null;
  /** Whether that run is evidence for the current HEAD and policy. */
  valid: boolean;
  reason: string | null;
  /**
   * Set when no run is valid for HEAD and the delivery gate does not ask for one (`baseMergeSkip`):
   * the run that stands for the head before a clean base merge. Never affects `valid`; only
   * `requireDeliverable` accepts it.
   */
  skip: SkippedRun | null;
  /**
   * Why `baseMergeSkip` asks for the run after all, when the repository is opted in, no run is
   * valid for HEAD, and `skip` is null; null otherwise. Text for the delivery gate's refusal.
   */
  skipRefused: string | null;
  /** A run of this job waiting for, or holding, the machine-wide verify lock. Never affects `valid`. */
  queue: VerifyQueueState | null;
}

const lines = (out: string | undefined): string[] | null =>
  out === undefined ? null : out.split(/\r?\n/).filter(Boolean);

/**
 * The facts of `baseMergeSkip` for the job's HEAD, read from the user's config, the store, and
 * local Git. Git is read only once the setting, the authority, and the integration rows allow a
 * skip, and GitHub only when every other condition holds; whatever cannot be read requires the run.
 */
export function baseMergeDecision(
  store: Store,
  job: Job,
  wt: Tree,
  eff: EffectivePolicy,
): BaseMergeDecision {
  const enabled = loadConfig(store).baseMergeCiRepos.includes(job.repo);
  const authority = authorityOf(eff.policy);
  const integrations = listIntegrations(store.db, job.id);
  const i = enabled && authority === 'ci' ? latestCleanMerge(integrations, wt.head) : null;
  const first = i
    ? lines(
        tryGit(wt.path, 'rev-list', '--first-parent', '--parents', `${i.fromHead}..${i.baseSha}`),
      )
    : null;
  const names = (to: string): string[] | null =>
    i?.mergeBase ? namesBetween(wt.path, i.mergeBase, to, false) : null;
  const run = i?.verificationRunId == null ? undefined : runDetail(store.db, i.verificationRunId);
  return baseMergeSkip({
    enabled,
    authority,
    head: wt.head,
    integrations,
    move: baseMoveKind(
      first && {
        commits: first.map((l) => {
          const [sha = '', ...parents] = l.split(' ');
          return { sha, parents };
        }),
        aheadBy: first.length,
      },
      first ? verifiedMergeCommits(store.db, job.repo) : new Set<string>(),
    ),
    shared: i ? sharedFiles(names(i.fromHead), [names(i.baseSha)]) : null,
    run: run?.run.jobId === job.id ? run.run : null,
    fromTree: (i && tryGit(wt.path, 'rev-parse', `${i.fromHead}^{tree}`)) ?? null,
    fingerprint: eff.fingerprint,
    requiredChecks: () => requiredChecksOf(job.repo, job.baseBranch, wt.path),
  });
}

/**
 * Whether a refused delivery should say why the rule did not apply: the repository is opted in
 * and the base was merged into the job at least once. A job that never integrated asked nothing.
 */
function asked(store: Store, job: Job, d: BaseMergeDecision & { skip: null }): boolean {
  if (d.condition === 'setting') return false;
  return (
    d.condition !== 'integration' ||
    listIntegrations(store.db, job.id).some((i) => i.status !== 'up-to-date')
  );
}

/** Evaluate the latest run against the worktree as it is now. Read-only. */
export function verificationStatus(
  store: Store,
  job: Job,
  wt: Tree,
  eff: EffectivePolicy = effectivePolicy(job, wt),
): VerificationStatus {
  const latest = latestRun(store.db, job.id);
  const tree = tryGit(wt.path, 'rev-parse', 'HEAD^{tree}') ?? '';
  const configured = eff.policy.commands.length > 0;
  const authorization = eff.diff
    ? 'required'
    : eff.source === 'authorized'
      ? 'authorized'
      : 'not-needed';
  let reason: string | null = 'no verification run recorded';
  if (!configured) reason = `no verification commands configured (${POLICY_FILE})`;
  else if (latest) {
    reason = runInvalidReason(latest.run, {
      head: wt.head,
      tree,
      dirty: wt.dirty,
      configFingerprint: eff.fingerprint,
    });
    reason ??= regressionRefusal(store, job, eff, wt.head, tree)?.reason ?? null;
  }
  const valid = configured && latest !== undefined && reason === null;
  const decision =
    valid || !configured || wt.dirty.length > 0 ? null : baseMergeDecision(store, job, wt, eff);
  return {
    configured,
    policy: {
      source: eff.source,
      head: eff.head,
      fingerprint: eff.fingerprint,
      checks: eff.policy.commands.map((c) => `${c.id}${c.required ? '' : ' (optional)'}`),
      authority: authorityOf(eff.policy),
      authorization,
      candidateError: eff.candidateError,
    },
    run: latest ? { ...latest.run, checks: latest.checks } : null,
    valid,
    reason,
    skip: decision?.skip ?? null,
    skipRefused: decision?.skip === null && asked(store, job, decision) ? decision.reason : null,
    queue: verifyQueueState(verifyLockPath(store.paths), verifyQueueDir(store.paths), job.id),
  };
}

/**
 * The bug-fix regression gate (decision 2026-11-25-bug-regression-evidence): a bug job under a
 * policy with `regression` needs a `passed` or `exempt` record for this HEAD, tree, merge base, and
 * policy. The ticket type is read now, never cached. Null when the gate does not apply or holds.
 */
function regressionRefusal(
  store: Store,
  job: Job,
  eff: EffectivePolicy,
  head: string,
  tree: string,
): { reason: string; logs: string[] } | null {
  if (!eff.policy.regression || job.ticketId === null) return null;
  if (getTicket(store.db, job.ticketId).type !== 'bug') return null;
  const r = latestRegression(store.db, job.id, head, eff.fingerprint);
  // A null merge base matches no record, so it refuses rather than skips.
  const match = r?.tree === tree && r.mergeBase === eff.mergeBase ? r : undefined;
  const reason = regressionReason(match ? match.status : null);
  if (reason === null) return null;
  const logs = [match?.redLog, match?.greenLog].filter((l): l is string => !!l);
  return { reason, logs };
}

/**
 * Disabled and removed tests in the surviving test files of `changes` (`from...to`); undefined
 * when Git cannot produce the diff.
 */
export function testScan(
  repo: string,
  from: string,
  to: string,
  changes: readonly ChangedPath[],
): DiffScan | undefined {
  const testFiles = changes
    .filter((c) => c.status !== 'deleted' && classifyPath(c.path)?.kind === 'tests')
    .map((c) => c.path);
  if (testFiles.length === 0) return scanDiff('');
  const diff = tryGit(repo, 'diff', `${from}...${to}`, '--', ...testFiles);
  return diff === undefined ? undefined : scanDiff(diff);
}

/** Sensitive-path report for the job's diff against its base. */
export function sensitiveReport(wt: Tree, eff: EffectivePolicy): SensitiveReport {
  const scan = wt.baseRef ? testScan(wt.path, wt.baseRef, 'HEAD', wt.changes) : undefined;
  return buildReport(
    wt.changes,
    scan ?? scanDiff(''),
    eff.diff,
    eff.source === 'authorized',
    policyScriptPaths(eff.policy.commands),
  );
}

export interface VerifyResult {
  jobId: string;
  status: 'passed' | 'failed' | 'configuration-required';
  runId: number | null;
  head: string;
  policy: VerificationStatus['policy'];
  checks: VerificationCheck[];
  /**
   * What the coordinator should do when the result is not `passed`; with `skipped`, the sentence
   * saying that no run was made for HEAD.
   */
  hint: string | null;
  /** The latest run was still valid for this clean HEAD and policy, so nothing ran. */
  reused: boolean;
  /**
   * The bug-fix regression attempt of this run (on reuse, the latest one recorded for this HEAD
   * and policy); null when none applies. For a bug job a record that does not prove the fix turns
   * a passed policy run into `failed` (`regressionRefusal`).
   */
  regression: RegressionView | null;
  /**
   * The failed run this one reran, in the same hold of the verify lock, because it ran on a busy
   * machine (`busyReason`); null when nothing was rerun. The result is this run's alone.
   */
  rerun: { runId: number; reason: string } | null;
  /**
   * In `pr` and `ci`, the delivery gate does not ask for a run at this head (`baseMergeSkip`), so
   * nothing ran: `runId` and `checks` are those of the run for `skipped.fromHead`, `reused` is
   * false (no run is valid for HEAD), and `hint` says so. Absent otherwise.
   */
  skipped?: SkippedRun;
  /**
   * The answer of the policy's `humanReview` command for this head, tree, and policy (on reuse,
   * the one recorded); absent when the policy has no such command or none was recorded.
   */
  humanReview?: HumanReviewRecord;
}

export interface RegressionView {
  status: RegressionStatus;
  files: string[];
  base: string;
  head: string;
  /** Exit codes at the base (red) and at HEAD (green); null when that side did not run. */
  red: number | null;
  green: number | null;
}

function regressionView(r: RegressionRun): RegressionView {
  return {
    status: r.status,
    files: r.testFiles,
    base: r.mergeBase,
    head: r.head,
    red: r.redExit,
    green: r.greenExit,
  };
}

/** Keep the head and tail of a long stream; the middle is replaced by a marker. */
export function cap(text: string): { text: string; truncated: boolean } {
  if (text.length <= OUTPUT_CAP) return { text, truncated: false };
  const half = Math.floor(OUTPUT_CAP / 2);
  const dropped = text.length - 2 * half;
  return {
    text: `${text.slice(0, half)}\n\n[... ${String(dropped)} characters truncated by orch ...]\n\n${text.slice(-half)}`,
    truncated: true,
  };
}

/** Resolve a check's cwd under the worktree; links that lead outside it are refused. */
function resolveCwd(wtPath: string, rel: string): string {
  const root = realpathSync.native(wtPath);
  const abs = path.resolve(root, rel);
  let real: string;
  try {
    real = realpathSync.native(abs);
  } catch {
    throw new Error(`cwd ${rel} does not exist in the worktree`);
  }
  const inside = real === root || real.startsWith(root + path.sep);
  if (!inside) throw new Error(`cwd ${rel} resolves outside the worktree`);
  if (!statSync(real).isDirectory()) throw new Error(`cwd ${rel} is not a directory`);
  return real;
}

/** Run one check in `wtPath` and write its log; `orch verify` and `orch init --check --run` share it. */
export function runCheck(
  spec: VerificationCheckSpec,
  wtPath: string,
  logFile: string,
): CheckResult {
  return execCheck(spec, wtPath, logFile).result;
}

/** `runCheck`, plus the scrubbed stdout as saved; `env` replaces the inherited environment. */
function execCheck(
  spec: VerificationCheckSpec,
  wtPath: string,
  logFile: string,
  env?: NodeJS.ProcessEnv,
): { result: CheckResult; stdout: string } {
  const startedAt = now();
  const t0 = Date.now();
  let r;
  let cwd: string | undefined;
  try {
    cwd = resolveCwd(wtPath, spec.cwd);
    r = spawnCommand(spec.command, spec.args, {
      cwd,
      timeout: spec.timeoutMs,
      ...(env ? { env } : {}),
    });
  } catch (err) {
    r = { status: null, stdout: '', stderr: '', signal: null, error: (err as Error).message };
  }
  const durationMs = Date.now() - t0;
  // Scrubbed before the cap, so a truncation cannot split a secret (best effort, ticket 0038).
  const out = cap(scrub(r.stdout));
  const errOut = cap(scrub(r.stderr));
  // Both streams as saved: many non-Vitest runners print their summary on stderr.
  const both = `${out.text}\n${errOut.text}`;
  const missing =
    spec.successPattern !== undefined && countMatchingLines(both, spec.successPattern) === 0;
  const status: CheckResult['status'] = r.timedOut
    ? 'timed-out'
    : r.error !== undefined
      ? 'error'
      : r.status !== 0
        ? 'failed'
        : missing
          ? 'pattern-missing'
          : 'passed';
  const text = [
    `# orch verify: ${spec.id}`,
    `command: ${JSON.stringify([spec.command, ...spec.args])}`,
    `cwd: ${cwd ?? spec.cwd}`,
    `status: ${status}  exit: ${String(r.status)}  signal: ${String(r.signal ?? null)}  duration: ${String(durationMs)}ms`,
    r.error ? `error: ${r.error}` : '',
    status === 'pattern-missing'
      ? `pattern-missing: no output line matched successPattern ${JSON.stringify(spec.successPattern)}`
      : '',
    r.cleanup ? `descendants: ${describeCleanup(r.cleanup)}` : '',
    '',
    '--- stdout ---',
    out.text,
    '--- stderr ---',
    errOut.text,
    '',
  ].join('\n');
  mkdirSync(path.dirname(logFile), { recursive: true });
  writeFileSync(logFile, scrub(text));
  // The log's stdout section as saved: the log itself always ends with the stderr section.
  const counts = parseTestSummary(out.text);
  const skipped =
    counts?.skipped ??
    (spec.skipPattern === undefined ? null : countMatchingLines(both, spec.skipPattern));
  const result: CheckResult = {
    testsPassed: counts?.passed ?? null,
    testsFailed: counts?.failed ?? null,
    testsSkipped: skipped,
    status,
    startedAt,
    completedAt: now(),
    durationMs,
    exitCode: r.status,
    signal: r.signal ?? null,
    outputPath: null, // filled by the caller (relative form)
    outputSha256: createHash('sha256').update(text).digest('hex'),
    truncated: out.truncated || errOut.truncated,
    // A tree that could not be fully stopped is recorded with the check, not silently dropped.
    error:
      r.error ??
      (r.cleanup && (r.cleanup.failed.length > 0 || r.cleanup.error)
        ? `process tree not fully terminated: ${describeCleanup(r.cleanup)}`
        : null),
  };
  return { result, stdout: out.text };
}

function describeCleanup(c: NonNullable<ToolResult['cleanup']>): string {
  return (
    `killed ${String(c.killed.length)} (${c.killed.join(', ') || 'none'})` +
    (c.failed.length ? `; could not terminate ${c.failed.join(', ')}` : '') +
    (c.error ? `; process table unavailable: ${c.error}` : '')
  );
}

export interface VerifyOptions {
  /** Told once when another verification holds the lock (the CLI prints it to stderr). */
  onWait?: ((message: string) => void) | undefined;
  /** Lock poll interval; tests shorten it. */
  pollMs?: number | undefined;
  /** The machine-load sample taken under the lock before the checks; default 1000 ms. */
  loadSampleMs?: number | undefined;
  /** Tests: the load recorded for every run of this call, instead of the machine's. */
  load?: RunLoad | undefined;
}

/** Renew a waiting verify's lease this often: well inside the default 30-minute lease. */
const RENEW_EVERY_MS = 5 * 60_000;

/** The job's clean worktree and the policy that governs it now. */
function prepare(store: Store, job: Job) {
  const wt = worktreeOf(job);
  if (!wt)
    throw new ValidationError(`Job ${job.id} has no worktree; run orch worktree create first.`);
  requireClean(wt, 'verification covers committed snapshots only. Commit first.');
  const eff = effectivePolicy(job, wt);
  return { wt, eff, status: verificationStatus(store, job, wt, eff) };
}

/**
 * Run the effective policy in the job's clean worktree and record every step. Checks run one
 * verification at a time per runtime home: this call waits for the lock, renewing the owner's
 * lease (never the token) before and while it waits.
 */
export function verifyJob(
  store: Store,
  id: string,
  auth: Auth,
  opts: VerifyOptions = {},
): VerifyResult {
  const job = authorize(store, id, auth);
  const { wt, eff, status } = prepare(store, job);
  if (!status.configured) {
    return {
      jobId: id,
      status: 'configuration-required',
      runId: null,
      head: wt.head,
      policy: status.policy,
      checks: [],
      hint:
        eff.diff || eff.candidateError
          ? `No verification policy on the base branch. The worktree's ${POLICY_FILE} proposes one; ` +
            'a human can accept it from the dashboard (accept-policy), or add it to the base branch.'
          : `No verification policy: add a ${POLICY_FILE} to the repository base branch (orch init, ` +
            'review, commit, push), or propose one in the worktree for a human to accept.',
      reused: false,
      regression: null,
      rerun: null,
    };
  }
  // Nothing changed since a passed run (same clean HEAD, tree, and policy): it is still the
  // evidence every gate would accept, so return it without taking the lock or running again.
  if (status.valid && status.run) {
    const r = latestRegression(store.db, id, wt.head, eff.fingerprint);
    const review = recordedReview(store, id, wt.head, status.run.tree, eff.fingerprint);
    return {
      jobId: id,
      status: 'passed',
      runId: status.run.id,
      head: wt.head,
      policy: status.policy,
      checks: status.run.checks,
      hint: null,
      reused: true,
      regression: r ? regressionView(r) : null,
      rerun: null,
      ...(review ? { humanReview: review } : {}),
    };
  }
  // Only where the delivery gate is the one that asks: build, simplify, and approve completions
  // still need a run valid for HEAD, so there the checks run as always.
  if (status.skip && acceptsSkip(job.stage)) {
    const s = status.skip;
    return {
      jobId: id,
      status: 'passed',
      runId: s.run,
      head: wt.head,
      policy: status.policy,
      checks: listChecks(store.db, s.run),
      hint:
        `No run was made for HEAD ${s.head.slice(0, 7)}: run #${String(s.run)} is for ` +
        `${s.fromHead.slice(0, 7)}, the commit before a clean base merge, and stands for delivery ` +
        '(base-merge-ci); GitHub CI on HEAD is the proof.',
      // Not a reuse: no run is valid for HEAD, and none is taken to be.
      reused: false,
      regression: null,
      rerun: null,
      skipped: s,
    };
  }
  // A renewal bumps the revision; a caller pinning one follows it.
  const follow = (j: Job): Auth =>
    auth.expectRevision === undefined ? auth : { ...auth, expectRevision: j.revision };
  let owner = renewLease(store, id, auth);
  let renewedAt = Date.now();
  const release = acquireVerifyLock(verifyLockPath(store.paths), {
    jobId: id,
    queueDir: verifyQueueDir(store.paths),
    pollMs: opts.pollMs,
    onWait: (holder, ahead) =>
      opts.onWait?.(
        'orch verify: waiting for another verification to finish' +
          (holder
            ? ` (${holder.jobId ? `job ${holder.jobId}, ` : ''}pid ${String(holder.pid)})`
            : '') +
          `, ${String(ahead)} queued ahead of this one; checks run one at a time.`,
      ),
    onPoll: () => {
      if (Date.now() - renewedAt < RENEW_EVERY_MS) return;
      owner = renewLease(store, id, follow(owner));
      renewedAt = Date.now();
    },
  });
  try {
    // The worktree may have moved while waiting.
    const prep = prepare(store, owner);
    if (prep.eff.fingerprint !== eff.fingerprint) {
      throw new ValidationError(
        'The verification policy changed while waiting for the lock; run orch verify again.',
      );
    }
    const run = runPolicy(store, owner, follow(owner), prep, release, opts);
    // One rerun at most, of a run a required check failed on a busy machine (decision
    // 2026-12-10-verify-reruns-once-under-load); a regression refusal passed its checks.
    const reason = run.failed ? busyReason(run.load, run.failed.status) : null;
    const again = reason === null ? null : rerunnable(store, id, prep);
    if (reason === null || !again) return run.result;
    owner = renewLease(store, id, follow(getJob(store.db, id)));
    const rerun = { runId: run.result.runId, reason };
    // It already holds the lock: no wait of its own.
    const wait = { requestedAt: now(), waitedMs: 0, waiters: release.waiters };
    return {
      ...runPolicy(store, owner, follow(owner), again, wait, opts, rerun).result,
      rerun,
    };
  } finally {
    release();
  }
}

/**
 * The job's worktree and policy re-read after a failed run, when they are still what that run
 * ran on (clean, same HEAD, tree, and policy); null otherwise. Never throws: a rerun that cannot
 * start must not replace the recorded failure with an error.
 */
function rerunnable(
  store: Store,
  id: string,
  before: ReturnType<typeof prepare>,
): ReturnType<typeof prepare> | null {
  try {
    const job = getJob(store.db, id);
    const wt = worktreeOf(job);
    // `head` is the full commit id, and one commit has one tree.
    if (!wt || wt.dirty.length > 0 || wt.head !== before.wt.head) return null;
    const eff = effectivePolicy(job, wt);
    if (eff.fingerprint !== before.eff.fingerprint) return null;
    return { wt, eff, status: verificationStatus(store, job, wt, eff) };
  } catch {
    return null;
  }
}

/**
 * Under the lock: run the policy in the prepared worktree and record every step. `failed` is the
 * required check that failed, if one did.
 */
function runPolicy(
  store: Store,
  job: Job,
  auth: Auth,
  { wt, eff, status }: ReturnType<typeof prepare>,
  lock: Pick<VerifyLock, 'requestedAt' | 'waitedMs' | 'waiters'>,
  opts: VerifyOptions,
  rerun?: { runId: number; reason: string },
): {
  result: VerifyResult & { runId: number };
  failed: VerificationCheck | undefined;
  load: RunLoad;
} {
  const id = job.id;
  const tree = git(wt.path, 'rev-parse', 'HEAD^{tree}');
  const run = startRun(store, id, {
    ...auth,
    head: wt.head,
    tree,
    dirty: wt.dirty,
    configFingerprint: eff.fingerprint,
    policySource: eff.source,
    policyHead: eff.head,
    checks: eff.policy.commands,
    wait: { requestedAt: lock.requestedAt, waitedMs: lock.waitedMs, waiters: lock.waiters },
    rerun,
  });
  const forced = opts.load;
  const sample = forced ? { end: () => forced } : startLoad(store, id, opts.loadSampleMs ?? 1000);
  const artifactDir = jobArtifactDir(id, store.paths);
  const checks: VerificationCheck[] = [];
  let failed = false;
  for (const row of run.checks) {
    const spec = eff.policy.commands.find((c) => c.id === row.checkId);
    if (!spec || failed) {
      checks.push(row);
      continue;
    }
    const rel = `verification/${String(run.run.id)}/${row.checkId}.log`;
    const result = runCheck(spec, wt.path, path.join(artifactDir, ...rel.split('/')));
    result.outputPath = rel;
    // A revoked token here throws and leaves the run `running`, which is never evidence.
    checks.push(recordCheck(store, id, auth, row.id, result));
    if (spec.required && result.status !== 'passed') failed = true;
  }
  const load = sample.end();
  const finished = finishRun(store, id, auth, run.run.id, failed ? 'failed' : 'passed', load);
  if (finished.status === 'failed') {
    const changed = wt.changes.map((c) => c.path);
    recordFailures(store.db, failuresOf(store, id, finished.id, checks, changed).rows);
  }
  const flaky = flagFlakes(store, id, auth, wt, finished, checks);
  const regression =
    finished.status === 'passed'
      ? runRegression(store, job, auth, wt, eff, run.run.id, tree)
      : null;
  const refused =
    finished.status === 'passed' ? regressionRefusal(store, job, eff, wt.head, tree) : null;
  // After the regression evidence is recorded, so the command cannot touch the tree before it.
  const review =
    finished.status === 'passed' && !refused
      ? runHumanReview(store, job, auth, wt, eff, run.run.id, tree)
      : undefined;
  fileFlakes(store, job, auth, finished);
  const first = checks.find((c) => c.required && c.status !== 'passed' && c.status !== 'pending');
  const behind = wt.behind ?? 0;
  const next =
    flaky && behind > 0
      ? integrateFirstAdvice(id, behind)
      : 'Fix, commit, and run orch verify again.';
  const result: VerifyResult & { runId: number } = {
    jobId: id,
    status: finished.status === 'passed' && !refused ? 'passed' : 'failed',
    runId: run.run.id,
    head: wt.head,
    policy: status.policy,
    checks,
    hint: first
      ? `Required check ${first.checkId} ${first.status} (exit ${String(first.exitCode)}); see ${displayPath(first.outputPath ?? '')}. ${next}`
      : refused
        ? `The checks passed, but ${refused.reason}` +
          (refused.logs.length ? `; see ${refused.logs.join(', ')}` : '') +
          '. Add a test that fails on the merge base and passes with the fix, commit, and run orch verify again. ' +
          regressionEscalation(ticketKey(job.ticketId ?? 0))
        : null,
    reused: false,
    regression,
    rerun: null,
    ...(review ? { humanReview: review } : {}),
  };
  return { result, failed: first, load };
}

/** The answer recorded for this head, tree, and policy, if one was. */
function recordedReview(
  store: Store,
  id: string,
  head: string,
  tree: string,
  fingerprint: string,
): HumanReviewRecord | undefined {
  return humanReviewRecords(store, id).find(
    (p) => p.head === head && p.tree === tree && p.fingerprint === fingerprint,
  );
}

/** The recorded answer for one head: who must merge, why, and where the command's log is. */
export interface HumanReviewFact {
  required: boolean;
  reason: string;
  /** The head the answer was recorded for; null when none was (`required`, fail closed). */
  head: string | null;
  log: string | null;
}

/**
 * The answer of the repository's `humanReview` command for `head`, from what `orch verify`
 * recorded; the command never runs here. The policy is the one the job's latest verification run
 * was judged by. Null only when it declares no command; declared with no answer for `head` is
 * `required` (decision 2026-12-11-repository-review-check-gates-the-merge). The one reader behind
 * the merge gate and every surface that shows the answer.
 */
export function humanReviewFor(
  store: Store,
  job: Pick<Job, 'id' | 'policy'>,
  cwd: string,
  head: string | null,
): HumanReviewFact | null {
  const run = latestRun(store.db, job.id)?.run;
  const policy = job.policy ?? (run?.policyHead ? policyAt(cwd, run.policyHead) : null);
  const answers = humanReviewRecords(store, job.id).filter(
    (p) => p.fingerprint === run?.configFingerprint,
  );
  // An answer under this policy proves the command was declared, even when `git show` now fails
  // (which `policyAt` reads as an empty policy).
  if (!policy?.humanReview && answers.length === 0) return null;
  const answer = answers.find((p) => p.head === head);
  return answer
    ? { required: answer.required, reason: answer.reason, head: answer.head, log: answer.log }
    : {
        required: true,
        reason: 'the review check has not run for this head',
        head: null,
        log: null,
      };
}

/** Every `humanReview` answer recorded on the job, newest first. */
export function humanReviewRecords(store: Store, id: string): HumanReviewRecord[] {
  return eventsOfTypes(store.db, id, [HUMAN_REVIEW_EVENT]).map(
    (e) => e.payload as unknown as HumanReviewRecord,
  );
}

/**
 * The policy's `humanReview` command, after the run passed and under the same lock: once per
 * head, tree, and policy, in the worktree, told the merge base and the base branch. Its answer is
 * a job event and never changes the run; anything but a clean exit 0 says a person is required
 * (`humanReviewAnswer`). A tree it dirtied is left as it is: nothing here deletes work.
 */
function runHumanReview(
  store: Store,
  job: Job,
  auth: Auth,
  wt: Tree,
  eff: EffectivePolicy,
  runId: number,
  tree: string,
): HumanReviewRecord | undefined {
  const spec = eff.policy.humanReview;
  if (!spec) return undefined;
  const recorded = recordedReview(store, job.id, wt.head, tree, eff.fingerprint);
  if (recorded) return recorded;
  const base = eff.mergeBase;
  // Without rename detection, so a renamed script is listed under both of its paths.
  const changes = base ? changesBetween(wt.path, base, wt.head, false) : null;
  let outcome: HumanReviewOutcome = { exitCode: null, failure: 'no-merge-base', stdout: '' };
  let log: string | null = null;
  if (base && changes) {
    log = `verification/${String(runId)}/human-review.log`;
    const { result, stdout } = execCheck(
      { ...spec, id: 'human-review', required: true },
      wt.path,
      path.join(jobArtifactDir(job.id, store.paths), ...log.split('/')),
      { ...process.env, ORCH_REVIEW_BASE: base, ORCH_REVIEW_BASE_BRANCH: job.baseBranch },
    );
    const dirty = dirtyFiles(wt.path);
    const failure: Pick<HumanReviewOutcome, 'failure' | 'detail'> =
      tryGit(wt.path, 'rev-parse', 'HEAD') !== wt.head
        ? { failure: 'head-moved' }
        : dirty.length > 0
          ? { failure: 'dirty', detail: dirty.slice(0, 5).join(', ') }
          : result.status === 'timed-out'
            ? { failure: 'timeout', detail: `after ${String(spec.timeoutMs)} ms` }
            : result.status === 'error'
              ? { failure: 'launch-error', detail: result.error ?? undefined }
              : { failure: null };
    outcome = { exitCode: result.exitCode, stdout, ...failure };
  }
  const answer = humanReviewAnswer(
    (changes ?? []).map((c) => c.path),
    spec,
    outcome,
  );
  const record: HumanReviewRecord = {
    run: runId,
    ...answer,
    head: wt.head,
    tree,
    fingerprint: eff.fingerprint,
    log,
  };
  recordEvent(store, job.id, { token: auth.token }, HUMAN_REVIEW_EVENT, { ...record });
  return record;
}

/**
 * orch's tickets for recurring unreliable tests (`fileFlakyTickets`): a side effect that never
 * changes the run's result. An error is recorded on the job, and only when that can be written.
 */
function fileFlakes(store: Store, job: Job, auth: Auth, finished: VerificationRun): void {
  try {
    fileFlakyTickets(store, job, auth, finished);
  } catch (e) {
    try {
      recordEvent(store, job.id, { token: auth.token }, 'flaky.filing-failed', {
        run: finished.id,
        error: e instanceof Error ? e.message : String(e),
      });
    } catch {
      /* the run's evidence is already recorded; nothing else to do */
    }
  }
}

/**
 * A bug job's red-then-green evidence, after its policy passed and under the same lock: the job's
 * changed tests run with every other change reverted to the merge base (they must fail), then at
 * HEAD (they must pass). `regressionRefusal` is the gate that reads the record.
 */
function runRegression(
  store: Store,
  job: Job,
  auth: Auth,
  wt: Tree,
  eff: EffectivePolicy,
  runId: number,
  tree: string,
): RegressionView | null {
  const spec = eff.policy.regression;
  const base = eff.mergeBase;
  if (!spec || !base || job.ticketId === null) return null;
  if (getTicket(store.db, job.ticketId).type !== 'bug') return null;
  const startedAt = now();
  const changes = changesBetween(wt.path, base, wt.head);
  if (!changes) throw new ValidationError(`Cannot list the changes since ${base.slice(0, 7)}.`);
  const plan = regressionPlan(changes);
  const artifactDir = jobArtifactDir(job.id, store.paths);
  const logOf = (side: string) => `verification/${String(runId)}/regression-${side}.log`;
  const record = (status: RegressionStatus, red?: CheckResult, green?: CheckResult) =>
    regressionView(
      recordRegression(store, job.id, auth, {
        runId,
        mergeBase: base,
        head: wt.head,
        tree,
        configFingerprint: eff.fingerprint,
        testFiles: plan.files,
        redExit: red ? red.exitCode : null,
        greenExit: green ? green.exitCode : null,
        redLog: red ? logOf('red') : null,
        greenLog: green ? logOf('green') : null,
        status,
        startedAt,
      }),
    );
  if (plan.status !== 'run') return record(plan.status);
  const files = plan.files.map((f) => path.posix.relative(spec.cwd, f));
  const exec = (side: string) =>
    runCheck(
      { ...spec, id: `regression-${side}`, args: [...spec.args, ...files], required: true },
      wt.path,
      path.join(artifactDir, ...logOf(side).split('/')),
    );
  // Without rename detection, so a renamed source file is reverted under both of its paths.
  const revert = (changesBetween(wt.path, base, wt.head, false) ?? []).filter(
    (c) => classifyPath(c.path)?.kind !== 'tests',
  );
  let red: CheckResult;
  try {
    revertToBase(wt.path, base, revert);
    red = exec('red');
  } finally {
    restoreHead(wt.path, revert);
  }
  const dirty = dirtyFiles(wt.path);
  if (dirty.length > 0 || git(wt.path, 'rev-parse', 'HEAD') !== wt.head) {
    throw new ValidationError(
      `The regression run did not leave ${displayPath(wt.path)} clean at ${wt.head.slice(0, 7)} ` +
        `(${dirty.slice(0, 5).join(', ')}); restore it with git checkout HEAD -- . and remove ` +
        'the files the job deleted, then run orch verify again.',
    );
  }
  if (red.status === 'passed') return record('not-red', red);
  const green = exec('green');
  return record(green.status === 'passed' ? 'passed' : 'not-green', red, green);
}

/**
 * Label likely flakes after a run finishes: a failed run whose failing tests are all in files the
 * job did not change, or earlier failed runs at the tree this run just passed. Labels only.
 * Returns whether this failed run is an unchanged-file flake (the caller's integrate-first hint).
 */
function flagFlakes(
  store: Store,
  id: string,
  auth: Auth,
  wt: Tree,
  finished: VerificationRun,
  checks: VerificationCheck[],
): boolean {
  const artifactDir = jobArtifactDir(id, store.paths);
  const failure = (cs: VerificationCheck[]) => {
    const c = cs.find((x) => x.required && x.status !== 'passed' && x.status !== 'pending');
    if (!c) return { check: '', tests: [] as FailedTest[], cwd: '.' };
    let tests: FailedTest[] = [];
    if (c.outputPath) {
      try {
        tests = parseFailures(
          readFileSync(path.join(artifactDir, ...c.outputPath.split('/')), 'utf8'),
        );
      } catch {
        /* no saved log: the label names the check */
      }
    }
    return { check: c.checkId, tests, cwd: c.cwd };
  };
  const flag = (
    run: VerificationRun,
    f: ReturnType<typeof failure>,
    rule: FlakeRule,
    why: string,
  ) =>
    markFlaky(store, id, auth, {
      runId: run.id,
      head: run.head,
      tree: run.tree,
      check: f.check,
      tests: f.tests,
      rule,
      reason: flakeReason(run, f.check, f.tests, why),
    });
  if (finished.status === 'failed') {
    const f = failure(checks);
    const changed = wt.changes.map((c) => c.path);
    if (!unchangedFile(f.tests, f.cwd, changed)) return false;
    const file = normalisePath(f.cwd, f.tests[0]?.file ?? '') ?? '';
    const key = flakeKey(f);
    const others = [...currentFlakes(store)]
      .filter(([j, x]) => j !== id && flakeKey(x) === key)
      .map(([j]) => j);
    const shared = others.length
      ? `; the same test also failed in ${others.join(', ')}, likely machine-wide`
      : '';
    flag(finished, f, 'unchanged-file', `the job did not change ${file}${shared}`);
    return true;
  }
  for (const r of listRuns(store.db, id)) {
    if (!passedOnRerun(r, finished)) continue;
    const why = `run ${String(finished.id)} passed at the same tree`;
    flag(r, failure(listChecks(store.db, r.id)), 'passed-on-rerun', why);
  }
  return false;
}

/**
 * Every unfinished job's shown flag (none once a newer run passed), with `sharedWith` filled
 * across jobs so one test failing in several jobs reads as one machine-wide cause.
 */
export function currentFlakes(store: Store, all: Job[] = listJobs(store.db)): Map<string, Flake> {
  const live = all.filter((j) => !TERMINAL_STATUSES.includes(j.status));
  const ids = live.map((j) => j.id);
  const flags = latestEventsByJob(store.db, ids, [FLAKY_EVENT]);
  const passed = latestRunsByJob(store.db, ids, 'passed');
  const out = new Map<string, Flake>();
  for (const j of live) {
    const view = flakeView(j, flags.get(j.id)?.get(FLAKY_EVENT), passed.get(j.id)?.id ?? null);
    if (view) out.set(j.id, view);
  }
  return shareFlakes(out);
}

/** Read-only view for `orch verify show` and the plan. */
export function showVerification(store: Store, id: string): VerificationStatus | null {
  const job = getJob(store.db, id);
  const wt = worktreeOf(job);
  if (!wt?.baseRef) return null;
  return verificationStatus(store, job, wt);
}

export function latestValidRun(store: Store, job: Job, wt: Tree): RunDetail | undefined {
  const s = verificationStatus(store, job, wt);
  return s.valid && s.run ? { run: s.run, checks: s.run.checks } : undefined;
}

// ponytail: newest 20 candidates, one `git merge-base --is-ancestor` each; raise if base runs
// are routinely further back than that.
const BASE_RUN_CANDIDATES = 20;

/**
 * Test count items for the coverage list (decision 2026-12-03-test-counts-per-check): per check,
 * fewer tests run (passed + failed) or more skipped in the job's passing `run` than in its base
 * run, the newest passed run of the same repo and policy whose head is `mergeBase` or an ancestor
 * of it (checked in `gitDir`). Nothing without a passing run, a merge base, a base run, or counts.
 */
export function testCountItems(
  store: Store,
  job: Job,
  run: RunDetail | undefined,
  mergeBase: string | null,
  gitDir: string,
): string[] {
  if (run?.run.status !== 'passed' || !mergeBase) return [];
  const base = baseRunCandidates(
    store.db,
    job.repo,
    run.run.configFingerprint,
    BASE_RUN_CANDIDATES,
  ).find((b) => containsRef(gitDir, b.run.head, mergeBase));
  if (!base) return [];
  const items: string[] = [];
  for (const c of run.checks) {
    const b = base.checks.find((x) => x.checkId === c.checkId);
    if (!b) continue;
    const ran = sum(c.testsPassed, c.testsFailed);
    const baseRan = sum(b.testsPassed, b.testsFailed);
    if (ran !== null && baseRan !== null && ran < baseRan) {
      items.push(`${c.checkId}: tests run dropped from ${String(baseRan)} to ${String(ran)}`);
    }
    if (c.testsSkipped !== null && b.testsSkipped !== null && c.testsSkipped > b.testsSkipped) {
      items.push(
        `${c.checkId}: skipped tests rose from ${String(b.testsSkipped)} to ${String(c.testsSkipped)}`,
      );
    }
  }
  return items;
}

const sum = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : a + b;

/**
 * The failing tests of a run's checks that did not pass, parsed from their saved logs (decision
 * 2026-12-01-verification-failure-history). `changed` is the job's changed paths, null when they
 * are not known. `logs` counts the logs that could be read.
 */
function failuresOf(
  store: Store,
  jobId: string,
  runId: number,
  checks: readonly VerificationCheck[],
  changed: readonly string[] | null,
): { rows: FailureInput[]; logs: number } {
  const dir = jobArtifactDir(jobId, store.paths);
  const rows: FailureInput[] = [];
  let logs = 0;
  for (const c of checks) {
    if (c.status === 'passed' || !c.outputPath) continue;
    let log: string;
    try {
      log = readFileSync(path.join(dir, ...c.outputPath.split('/')), 'utf8');
    } catch {
      continue; // no saved log: nothing to parse
    }
    logs += 1;
    for (const t of parseFailures(log)) {
      rows.push({
        runId,
        checkId: c.checkId,
        name: t.name ?? '',
        ...changedOf(c.cwd, t.file, changed),
      });
    }
  }
  return { rows, logs };
}

interface FailureBackfill {
  /** Failed runs in the store. */
  runs: number;
  /** Failure rows added by this pass. */
  added: number;
  /** Failed runs with no saved log left to read. */
  skipped: number;
}

/**
 * `orch verify backfill`: record the failing tests of every failed run from its saved logs. Rows
 * already recorded are left alone, so a second pass adds none. Whether the job changed a test is
 * asked of Git in the job's repository, and stays unknown when Git cannot answer or the policy
 * was an authorized one (its `policyHead` is not the merge base).
 */
export function backfillFailures(store: Store): FailureBackfill {
  const jobs = new Map(listJobs(store.db).map((j) => [j.id, j]));
  const out: FailureBackfill = { runs: 0, added: 0, skipped: 0 };
  for (const run of allRuns(store.db)) {
    if (run.status !== 'failed') continue;
    out.runs += 1;
    const repo = jobs.get(run.jobId)?.repoPath;
    const changes =
      run.policySource === 'baseline' && run.policyHead && repo
        ? changesBetween(repo, run.policyHead, run.head)
        : null;
    const found = failuresOf(
      store,
      run.jobId,
      run.id,
      listChecks(store.db, run.id),
      changes ? changes.map((c) => c.path) : null,
    );
    if (found.logs === 0) out.skipped += 1;
    out.added += recordFailures(store.db, found.rows);
  }
  return out;
}

/** One test's recorded failures in a repository over the window, with its class. */
export interface TestHistory {
  repo: string;
  check: string;
  file: string;
  /** Empty for a whole-file failure. */
  name: string;
  failures: number;
  /** Distinct jobs it failed in. */
  jobs: number;
  lastFailedAt: string;
  class: FailureClass;
}

/** A failing test of one run, with its class over the window. */
export type RunFailure = Pick<TestHistory, 'check' | 'file' | 'name' | 'class'>;

export const testKey = (r: { repo: string; check: string; file: string; name: string }): string =>
  JSON.stringify([r.repo, r.check, r.file, r.name]);

// ponytail: reads every failure and run row on each call; filter in SQL when the tables grow.
/** Every recorded failure, and each test's history over the last `days`. */
export function histories(store: Store, days: number, nowMs: number) {
  const rows = allFailures(store.db);
  const treeKey = (r: { tree: string; configFingerprint: string }): string =>
    `${r.tree} ${r.configFingerprint}`;
  const passed = new Set(
    allRuns(store.db)
      .filter((r) => r.status === 'passed')
      .map(treeKey),
  );
  const from = nowMs - days * 86_400_000;
  const groups = new Map<string, { test: TestHistory; jobs: Set<string>; facts: FailureFact[] }>();
  for (const r of rows) {
    if (Date.parse(r.at) < from) continue;
    const key = testKey(r);
    let g = groups.get(key);
    if (!g) {
      g = {
        test: {
          repo: r.repo,
          check: r.check,
          file: r.file,
          name: r.name,
          failures: 0,
          jobs: 0,
          lastFailedAt: r.at,
          class: 'unknown',
        },
        jobs: new Set(),
        facts: [],
      };
      groups.set(key, g);
    }
    g.test.failures += 1;
    g.jobs.add(r.jobId);
    if (r.at > g.test.lastFailedAt) g.test.lastFailedAt = r.at;
    g.facts.push({
      changed: r.changed,
      base: r.policySource === 'baseline' && r.head === r.policyHead,
      passedOnTree: passed.has(treeKey(r)),
    });
  }
  for (const g of groups.values()) {
    g.test.jobs = g.jobs.size;
    g.test.class = classify(g.facts);
  }
  return { rows, tests: new Map([...groups].map(([k, g]) => [k, g.test])) };
}

interface HistoryFilter {
  /** A checkout path, a repository identity, or its last segment (`repoFilter`). */
  repo?: string | undefined;
  /** A substring of `file > name`. */
  test?: string | undefined;
  days?: number | undefined;
}

/** `orch verify history`: the tests that failed in the window, most failures first. Read-only. */
export function failureHistory(
  store: Store,
  filter: HistoryFilter = {},
  nowMs = Date.now(),
): TestHistory[] {
  const jobs: { repo: string; repoPath: string }[] = listJobs(store.db);
  const inRepo = filter.repo === undefined ? undefined : repoFilter(jobs, filter.repo);
  // A repository no job was created in is a mistyped filter, not a clean history.
  if (inRepo && !jobs.some(inRepo)) {
    throw new NotFoundError(`No job's repository matches --repo ${String(filter.repo)}`);
  }
  const { rows, tests } = histories(store, filter.days ?? HISTORY_DAYS, nowMs);
  // A path names a checkout; its repository is the one of the jobs created from it.
  const repos = inRepo && new Set(rows.filter(inRepo).map((r) => r.repo));
  return [...tests.values()]
    .filter(
      (t) =>
        (!repos || repos.has(t.repo)) &&
        (filter.test === undefined ||
          (t.name ? `${t.file} > ${t.name}` : t.file).includes(filter.test)),
    )
    .sort((a, b) => b.failures - a.failures || b.lastFailedAt.localeCompare(a.lastFailedAt));
}

/** The failing tests of each of a job's runs, by run id, classed over the default window. */
export function runFailures(store: Store, jobId: string): Map<number, RunFailure[]> {
  const { rows, tests } = histories(store, HISTORY_DAYS, Date.now());
  const out = new Map<number, RunFailure[]>();
  for (const r of rows) {
    if (r.jobId !== jobId) continue;
    const failure: RunFailure = {
      check: r.check,
      file: r.file,
      name: r.name,
      // A run older than the window has no history in it.
      class: tests.get(testKey(r))?.class ?? 'unknown',
    };
    out.set(r.runId, [...(out.get(r.runId) ?? []), failure]);
  }
  return out;
}
