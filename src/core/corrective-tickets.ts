/**
 * When orch itself files a corrective ticket for an intervention cause that keeps recurring, or
 * notes the open one (decision 2026-12-06-orch-files-corrective-tickets). Pure:
 * ops/corrective-tickets.ts supplies the occurrences (`attributeInterventions`), the matching
 * tickets, and the post-fix facts. Once a cause qualifies, the answer is `filingDecision`, the
 * body the unreliable-test rule shares.
 */
import { type FilingDecision, type FilingMatch, filingDecision } from './flaky-tickets.ts';
import type { Cause, InterventionClass } from './intervention.ts';

/**
 * Distinct jobs of one repository a cause must have stopped within the window. The factory runs
 * several tickets a day, so three separate jobs in a week is a pattern, not a coincidence.
 */
export const CORRECTIVE_JOBS = 3;
/** The window, in days: the unreliable-test rule's, so both rules read one week. */
export const CORRECTIVE_DAYS = 7;

/** Every kind of decision the rule gives; each evaluation records one as an event. */
export const CORRECTIVE_OUTCOMES = ['none', 'file', 'note', 'not-filed'] as const;

/** The event of one evaluated cause, and of an evaluation that threw. */
export const CORRECTIVE_EVENT = 'corrective.decision';
export const CORRECTIVE_FAILED_EVENT = 'corrective.filing-failed';

/** The filed ticket's title, which is also the text the matcher compares. */
export function correctiveTitle(cause: string): string {
  return `Recurring intervention: ${cause}`;
}

export interface CorrectiveTemplate {
  /** The autonomous behaviour wanted, written into the ticket verbatim. */
  wanted: string;
  /** `build`: a `bug` ticket the factory runs. `question`: the pattern, for a person to decide. */
  fix: 'build' | 'question';
  /** Acceptance boxes of a build ticket. */
  boxes?: readonly string[];
  /** `external` causes only: orch could detect or route the condition itself. */
  routable?: boolean;
}

/** No diagnosis is invented: the pattern, as a question. */
const UNKNOWN: CorrectiveTemplate = {
  wanted:
    'None is stated: the recorded evidence names no cause, so this ticket records the pattern only.',
  fix: 'question',
};

/**
 * One template per qualifying cause; like `CAUSE_CLASSES`, a judgement kept in this one table.
 * An `inherently-human` cause has none, and an `external` cause without a routable one never
 * files.
 */
export const TEMPLATES: Partial<Record<Cause, CorrectiveTemplate>> = {
  'review-budget': {
    wanted:
      'A job that uses up its review rounds on findings one more bounded round would close ' +
      'continues without a person.',
    fix: 'question',
  },
  'ci-repair-budget': {
    wanted:
      'A job whose CI repairs are used up by a failure it did not cause continues without a person.',
    fix: 'question',
  },
  'scope-gap': {
    wanted: 'A job that built less than its ticket asks reworks from the spec without a person.',
    fix: 'question',
  },
  'recovery-budget': {
    wanted:
      'A job the recovery worker gave up on is continued, or handed back with the step that ' +
      'continues it, without a person finding it.',
    fix: 'question',
  },
  'spec-challenge-budget': {
    wanted: 'A spec the challenger keeps refusing is settled without a person.',
    fix: 'question',
  },
  'ci-not-reported': {
    wanted:
      "When a required check never starts or never reports on the pull request's head, orch " +
      'triggers CI for that head again once and reads it again before it stops.',
    fix: 'build',
    boxes: [
      'A required check that never started or reported on the head is triggered again once, without a person.',
      'A second miss on the same head stops as it does today, and the stop names the retry.',
    ],
  },
  'merge-conflict': {
    wanted:
      'A conflict with the base that the job can integrate is integrated and verified again ' +
      'without a person.',
    fix: 'question',
  },
  'dependency-wait': {
    wanted: 'A job that waits on another ticket continues by itself once that ticket is done.',
    fix: 'question',
  },
  'orch-rebuilt': {
    wanted:
      'A controller that stops for a rebuilt orch hands its tickets to the new build without a person.',
    fix: 'question',
  },
  'regression-not-deterministic': {
    wanted:
      'A ticket for a failure that cannot be made red deterministically (a flaky or ' +
      'load-dependent test) does not stop at the bug-fix regression gate for a person to retype it.',
    fix: 'question',
  },
  'already-delivered': {
    wanted:
      'A ticket whose work another ticket already merged is recognised as delivered and offered ' +
      'for closing without a job stopping on it.',
    fix: 'question',
  },
  'artifact-write-denied': {
    wanted:
      'A reviewer or approver writes its own result file in the job artifact directory on its ' +
      'first or second run, so no job stops for a missing review or decision file.',
    fix: 'question',
  },
  'orch-defect': {
    wanted:
      'The stop codes behind this cause are states orch should not reach; each is fixed where it arises.',
    fix: 'question',
  },
  'ci-provider': {
    wanted:
      "A check still pending when the controller's CI wait ends is read again later by the " +
      'controller, not handed to a person.',
    fix: 'build',
    boxes: [
      'A job stopped with its checks still pending is taken up again by the controller once they report, without a person.',
      'The wait stays bounded, and a check that never reports still stops the job.',
    ],
    routable: true,
  },
  environment: {
    wanted:
      'A bad configuration or a checkout that does not answer Git is detected at dispatch and ' +
      'reported once for the repository, not once per ticket.',
    fix: 'build',
    boxes: [
      'The condition is detected before a ticket is taken, and reported once for the repository.',
      'No ticket is stopped for it one by one.',
    ],
    routable: true,
  },
  unknown: UNKNOWN,
};

/** The cause's template; a cause without one is treated as `unknown`: a question, no diagnosis. */
export function templateOf(cause: Cause): CorrectiveTemplate {
  return TEMPLATES[cause] ?? UNKNOWN;
}

/** Whether an occurrence at `at` (its root event's time) is inside the window ending at `nowMs`. */
export function inWindow(at: string, nowMs: number): boolean {
  return Date.parse(at) >= nowMs - CORRECTIVE_DAYS * 86_400_000;
}

export interface CorrectiveFacts {
  cause: Cause;
  class: InterventionClass;
  /** Distinct jobs of the repository the cause stopped within the window (`inWindow`). */
  jobs: number;
  matches: readonly FilingMatch[];
  /** Tickets orch filed in the repository in the last 24 hours. */
  filedToday: number;
}

export type NoneReason = 'class' | 'not-routable' | 'below-threshold';

export type CorrectiveDecision =
  | { kind: 'none'; reason: NoneReason }
  | (Extract<FilingDecision, { kind: 'file' }> & { as: 'bug' | 'question' })
  | Exclude<FilingDecision, { kind: 'file' }>;

/**
 * Qualification first: never an `inherently-human` cause, an `external` one only when its
 * template says orch could route it, and only at `CORRECTIVE_JOBS` jobs. Then `filingDecision`.
 * A filing is a `bug` when the template names a build fix, else a question; an `unknown` class
 * is only ever a question.
 */
export function correctiveDecision(f: CorrectiveFacts): CorrectiveDecision {
  if (f.class === 'inherently-human') return { kind: 'none', reason: 'class' };
  const template = templateOf(f.cause);
  if (f.class === 'external' && template.routable !== true) {
    return { kind: 'none', reason: 'not-routable' };
  }
  if (f.jobs < CORRECTIVE_JOBS) return { kind: 'none', reason: 'below-threshold' };
  const d = filingDecision(f.matches, f.filedToday);
  if (d.kind !== 'file') return d;
  return { ...d, as: f.class !== 'unknown' && template.fix === 'build' ? 'bug' : 'question' };
}

/**
 * After-fix jobs a cause's outcome needs before it is judged (docs/metrics.md "Corrective
 * outcome"). It labels a reading and gates nothing.
 */
export const OUTCOME_JOBS = 10;

export type OutcomeVerdict = 'stopped' | 'reduced' | 'persists' | 'too early';

/** One side of a fix: jobs, a cause's incidents in them, and incidents per job (null for no job). */
export interface OutcomeSide {
  jobs: number;
  incidents: number;
  rate: number | null;
}

export function outcomeSide(jobs: number, incidents: number): OutcomeSide {
  return { jobs, incidents, rate: jobs === 0 ? null : incidents / jobs };
}

/** `too early` under `OUTCOME_JOBS` after-jobs; then `stopped`, `reduced`, or `persists`. */
export function outcomeVerdict(before: OutcomeSide, after: OutcomeSide): OutcomeVerdict {
  if (after.jobs < OUTCOME_JOBS) return 'too early';
  if (after.incidents === 0) return 'stopped';
  if (before.rate !== null && after.rate !== null && after.rate < before.rate) return 'reduced';
  return 'persists';
}

/** One incident placed on a side of a fix. */
export interface PlacedIncident {
  cause: Cause;
  repo: string;
  stage: string | null;
  after: boolean;
}

/**
 * The causes that may have taken `cause`'s place after its fix: each other cause with an
 * after-fix incident sharing a repository or a stage with one of `cause`'s before-fix incidents,
 * whose after-rate is above its before-rate (a null before-rate counts as lower). Sorted.
 */
export function alongside(
  cause: Cause,
  incidents: readonly PlacedIncident[],
  jobs: { before: number; after: number },
): Cause[] {
  const was = incidents.filter((i) => i.cause === cause && !i.after);
  const repos = new Set(was.map((i) => i.repo));
  const stages = new Set(was.flatMap((i) => (i.stage === null ? [] : [i.stage])));
  const candidates = new Set(
    incidents
      .filter(
        (i) =>
          i.cause !== cause &&
          i.after &&
          (repos.has(i.repo) || (i.stage !== null && stages.has(i.stage))),
      )
      .map((i) => i.cause),
  );
  const count = (d: Cause, after: boolean) =>
    incidents.filter((i) => i.cause === d && i.after === after).length;
  return [...candidates]
    .filter((d) => {
      const before = outcomeSide(jobs.before, count(d, false)).rate;
      const after = outcomeSide(jobs.after, count(d, true)).rate ?? 0;
      return before === null || after > before;
    })
    .sort();
}
