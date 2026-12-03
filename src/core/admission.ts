/**
 * CI-overlap admission (ticket 0289, docs/ci-overlap.md "Admission", decision
 * 2026-12-03-ci-overlap-mode): whether a repository's controller may take a second ticket while
 * its one job waits for a CI verdict. Pure: every fact is read by the caller (`runLoop` in
 * `src/ops/run.ts`), which then takes a ticket through the queue's existing selection only.
 */

export interface AdmissionFacts {
  /** `maxJobsInFlight` for the run's repository, read once when the run started or resumed. */
  setting: number;
  /** A repository-scoped queue session (`orch start --repo`); never the whole queue or `orch do`. */
  repoQueue: boolean;
  /** Entries in flight. */
  inFlight: number;
  /** The one job in flight, from its row. */
  job: { stage: string; status: string; prUrl: string | null } | null;
  /**
   * What the last CI read of its current `ci` visit said: a pending verdict (`wait`), a base that
   * fails the same checks, or a GitHub read that failed; null before a read or outside a visit.
   */
  lastCi: 'wait' | 'base-failing' | 'unreadable' | null;
  /** The job is in its pre-review CI pass (`isPreReview`); a failure to tell counts as true. */
  preReview: boolean;
  childAlive: boolean;
  /** A limit, outage, checkout, or empty-queue wait is under way. */
  waiting: boolean;
  stop: { next: boolean; now: boolean };
  /** No rebuilt `orch` and a valid user `factory.json` (the run's `environment` check). */
  environmentOk: boolean;
}

/**
 * Whether a second ticket may be admitted. The conditions are checked in order and stop at the
 * first that fails, so a caller may pass the costly facts (`preReview`, `environmentOk`) as
 * getters that are read only when every cheaper one holds.
 */
export function admits(f: AdmissionFacts): boolean {
  return (
    f.setting === 2 &&
    f.repoQueue &&
    f.inFlight === 1 &&
    f.job !== null &&
    f.job.stage === 'ci' &&
    f.job.status === 'running' &&
    f.job.prUrl !== null &&
    f.lastCi === 'wait' &&
    !f.childAlive &&
    !f.waiting &&
    !f.stop.next &&
    !f.stop.now &&
    !f.preReview &&
    f.environmentOk
  );
}
