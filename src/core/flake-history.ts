/**
 * The class of a test over its recorded verification failures (decision
 * 2026-12-01-verification-failure-history). Pure. A class is a label for a human: it never changes
 * a run's status, its validity, a gate, or a retry.
 */
import { normalisePath } from './flake.ts';

export const FAILURE_CLASSES = [
  'baseline',
  'intermittent',
  'regression-candidate',
  'unknown',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** The default window of `orch verify history` and the job's Verification tab. */
export const HISTORY_DAYS = 30;

/** What is known about one recorded failure of a test. */
export interface FailureFact {
  /** The job changed the test file or its subject; null when that is not known. */
  changed: boolean | null;
  /** The failing run's head was its merge base: the job had no commits, so the base fails alone. */
  base: boolean;
  /** Some run, of any job, passed on the failing run's tree under the same policy. */
  passedOnTree: boolean;
}

/** First match wins: baseline, intermittent, regression-candidate, unknown. */
export function classify(failures: readonly FailureFact[]): FailureClass {
  if (failures.some((f) => f.base)) return 'baseline';
  if (failures.some((f) => f.changed === false && f.passedOnTree)) return 'intermittent';
  if (failures.length > 0 && failures.every((f) => f.changed === true)) {
    return 'regression-candidate';
  }
  return 'unknown';
}

/** `tests/flake.test.ts` and `src/core/flake.ts` both have the stem `flake`. */
function stem(file: string): string {
  const base = file.slice(file.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).replace(/\.(test|spec)$/, '');
}

// ponytail: the subject is found by file name alone; it can miss one or match an unrelated file.
/**
 * The failing file as stored (worktree-relative when it can be) and whether the job changed it or
 * its subject, a changed file with the same stem. `changed` is the job's changed paths, null when
 * they could not be listed.
 */
export function changedOf(
  cwd: string,
  file: string,
  changed: readonly string[] | null,
): { file: string; changed: boolean | null } {
  const p = normalisePath(cwd, file);
  if (p === null) return { file, changed: null };
  if (changed === null) return { file: p, changed: null };
  const s = stem(p);
  return {
    file: p,
    changed: changed.some((c) => {
      const n = normalisePath('.', c);
      return n !== null && (n === p || stem(n) === s);
    }),
  };
}
