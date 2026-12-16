/**
 * The repository's `humanReview` command (factory.json): whether a person is required for a head,
 * decided from what the command did. Pure; `src/ops/verify.ts` runs the command and records the
 * answer as a `verification.human-review` job event; `mergeDecision` refuses a merge that is not a
 * person's click when it says `required` (decision 2026-12-11-repository-review-check-gates-the-merge).
 */
import { policyScriptPaths } from './sensitive.ts';

export const HUMAN_REVIEW_EVENT = 'verification.human-review';

/** The reason is the first lines of the command's stdout, at most this much. */
export const REASON_MAX_LINES = 20;
export const REASON_MAX_CHARS = 2000;

/** The integrity rule's reason, whatever the command returned. */
export const EDITS_REVIEW_CHECK = 'this change edits the review check itself';

export type HumanReviewFailure =
  'timeout' | 'launch-error' | 'dirty' | 'head-moved' | 'no-merge-base';

export interface HumanReviewOutcome {
  /** The command's exit code; null when it did not run or did not exit on its own. */
  exitCode: number | null;
  failure: HumanReviewFailure | null;
  /** Scrubbed stdout. */
  stdout: string;
  /** What names the failure: the launch error, the files left dirty, the timeout. */
  detail?: string | undefined;
}

export interface HumanReviewAnswer {
  required: boolean;
  exitCode: number | null;
  failure: HumanReviewFailure | null;
  reason: string;
}

/** What `verification.human-review` carries: the answer, bound to the commit it was given for. */
export interface HumanReviewRecord extends HumanReviewAnswer {
  run: number;
  head: string;
  tree: string;
  fingerprint: string;
  /** Relative to the job's artifact directory; null when the command did not run. */
  log: string | null;
}

/** The first lines of `stdout`, capped. */
export function reasonOf(stdout: string): string {
  return stdout
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .slice(0, REASON_MAX_LINES)
    .join('\n')
    .slice(0, REASON_MAX_CHARS);
}

const FAILURE_TEXT: Record<HumanReviewFailure, string> = {
  timeout: 'the review command timed out',
  'launch-error': 'the review command could not start',
  dirty:
    'the review command left the worktree dirty (restore it with git checkout HEAD -- . and ' +
    'remove untracked files)',
  'head-moved': 'the review command moved HEAD',
  'no-merge-base': 'the changes since the merge base could not be read',
};

/**
 * Fail closed: only a command that ran, exited 0, and left the commit as it found it says no
 * person is required, and never for a change that edits a path the command names.
 */
export function humanReviewAnswer(
  changed: readonly string[],
  spec: { command: string; args: readonly string[]; cwd: string },
  outcome: HumanReviewOutcome,
): HumanReviewAnswer {
  const { exitCode, failure } = outcome;
  const scripts = policyScriptPaths([spec]);
  if (changed.some((p) => scripts.includes(p))) {
    return { required: true, exitCode, failure, reason: EDITS_REVIEW_CHECK };
  }
  if (failure) {
    const reason = FAILURE_TEXT[failure] + (outcome.detail ? `: ${outcome.detail}` : '');
    return { required: true, exitCode, failure, reason };
  }
  const said = reasonOf(outcome.stdout);
  if (exitCode === 0) return { required: false, exitCode, failure, reason: said };
  const reason = said || `the review command exited ${String(exitCode)}`;
  return { required: true, exitCode, failure, reason };
}
