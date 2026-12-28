/**
 * The foreground factory controller behind `orch start`, `orch do`, and `orch resume` (decision
 * 2026-11-21-foreground-factory-runner): take a ticket from the queue, run its job with the
 * existing /factory skill in a `claude -p` child, read GitHub's CI verdict where no agent is
 * needed, merge through `mergeJob`, and go on to the next ticket. It sequences what exists and
 * decides nothing about a job's stages: every step re-reads the job row, so taking a ticket
 * again after any interruption continues from wherever the durable state is.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  CheckoutTimeoutError,
  LostLockError,
  OrchError,
  OwnershipError,
  ToolError,
  UsageError,
  ValidationError,
} from '../core/errors.ts';
import {
  type AdmissionFacts,
  admissionRefusal,
  inFlightSetting,
  type InFlightSetting,
  type OutOfOrder,
  outOfOrderLine,
  preferIndependent,
} from '../core/admission.ts';
import { unaccepted } from '../core/acceptance.ts';
import { childSlots, nextChild, type SlotEntry } from '../core/child-slot.ts';
import { apiUnreachable, claudeLimit, claudeSignedOut, limitUntil } from '../core/claude-limit.ts';
import { runForeground } from '../core/exec.ts';
import { HANDOFF_EVENT } from '../core/intervention.ts';
import { displayPath, installRoot, jobArtifactDir } from '../core/paths.ts';
import { leaseExpired } from '../core/ownership.ts';
import {
  acceptedUnmerged,
  BASE_FAILING,
  BUDGET_SPENT,
  budgetSpent,
  codeOf,
  type PassedOver,
  retake,
  SKIPPED,
  waitsFor,
} from '../core/retake.ts';
import { type InFlightLimit, OWN_ALLOWANCE_MODELS, runnerArgsFor } from '../core/roles.ts';
import { scrub } from '../core/scrub.ts';
import { checkoutWait, orderTickets, ticketKey, WAITING_ON_TICKET } from '../core/tickets.ts';
import {
  endsRun,
  MERGE_BLOCKS,
  REPO_ENDING_CODES,
  now,
  personMergeStep,
  RESUMABLE_STATUSES,
  TERMINAL_STATUSES,
  transientGitHubError,
} from '../core/workflow.ts';
import {
  type ChildExit,
  type ClaudeChild,
  launchClaude,
  type LaunchInput,
} from '../integrations/claude-session.ts';
import type { NeedsItem, TokenCounts } from '../server/types.ts';
import { listArtifacts } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import {
  eventsAfter,
  eventsOfTypes,
  latestEventsByJob,
  listEvents,
  maxEventId,
} from '../storage/events.ts';
import {
  acceptanceEntries,
  attachSession,
  baseReopens,
  claimJob,
  getJob,
  mergeEvidence,
  recordEvent,
  releaseJob,
  renewLease,
} from '../storage/jobs.ts';
import type { Event, Job } from '../storage/schema.ts';
import { activeJobOf, getTicket, ticketJobs, waitingOn } from '../storage/tickets.ts';
import {
  briefLines,
  type ChoiceLink,
  choiceLinks,
  needsHuman,
  type policyDrift,
} from './actions.ts';
import { fileCorrectiveTickets } from './corrective-tickets.ts';
import { needsHumanLines } from './run-report.ts';
import { dispatchJob } from './dispatch.ts';
import { loadConfig, resumeFactoryJob, specResumeSteps } from './factory.ts';
import { transitionGuarded } from './gates.ts';
import { isObservation, reconcileCi } from './github.ts';
import {
  buildStamp,
  type InstallBuild,
  installBuild,
  REBUILD_STEPS,
  stampCommit,
} from './install-build.ts';
import { otherChildRepos } from './load.ts';
import { mailWatermark, reportJobMail, reportRunMail } from './mail.ts';
import { mergeAuthorized, mergeJob } from './merge.ts';
import { mergedHead } from './merge-view.ts';
import { needsYou, questionsOf } from './needs.ts';
import { changedFiles } from './overlap.ts';
import { type LimitRecord, limitRecord, neededFallbacks } from './model-limit.ts';
import {
  checkoutForJobs,
  describeBase,
  type NewJobBase,
  newJobBase,
  type JobCheckoutStatus,
  jobCheckoutStatuses,
  runnerScope,
  scopesOverlap,
  ticketRunnerScope,
} from './repo.ts';
import {
  acquireRunnerLock,
  appendSessionEvidence,
  appendSessionLog,
  attemptsOf,
  childIdentity,
  childMayBeAlive,
  clearStop,
  type InFlight,
  inFlightOf,
  interruptedRefusal,
  readSession,
  requestStop,
  type RunnerChild,
  type RunnerLock,
  type RunnerSession,
  type RunnerSlot,
  runnerSlots,
  type SessionEvidence,
  type WaitOutcome,
  slotName,
  slotOpen,
  slotPid,
  type StopRequests,
  stopRequests,
  TICKET_OUTCOMES,
  type TicketOutcome,
  type TicketResult,
  writeSession,
} from './runner-state.ts';
import {
  type CheckoutLookup,
  finishLines,
  jobCheckoutsOf,
  listTickets,
  REPO_CHECK_BUDGET_MS,
  type TicketSummary,
  showTicket,
  ticketFinish,
} from './tickets.ts';
import { jobSeconds, jobTokens, recordSession } from './token-usage.ts';
import { sleep } from './verify-lock.ts';
import { showWorktree } from './worktree.ts';

/** The controller's owner identity on every job it runs; its Claude child claims under it too. */
export const RUNNER_SESSION = 'orch-runner';
/** A Claude session that ends this many times in a row without moving the job stops the ticket. */
export const MAX_IDLE_LAUNCHES = 2;
/** CI observations of one job by the controller itself before it gives the ticket up. */
export const CI_MAX_POLLS = 60;
/** Attempts at a step that failed for a passing reason (GitHub unreadable, mergeability unknown). */
export const TRANSIENT_ATTEMPTS = 5;
export const RETRY_SECONDS = 30;
/**
 * Waits before each retry of a GitHub call that failed transiently (`transientGitHubError`):
 * 1, 2, 4, 8, 16 minutes, so at most six attempts at one step (decision
 * 2026-11-25-bounded-github-retry).
 */
export const GITHUB_BACKOFF_SECONDS: readonly number[] = [60, 120, 240, 480, 960];
/**
 * How the controller waits out an account usage limit, a rate limit, or an unreachable API before
 * relaunching the same job (decision 2026-11-26-controller-waits-for-limits).
 */
export interface LimitWaits {
  /** Waiting in a row, over every kind, before the run stops resumably; also the farthest reset waited for. */
  boundSeconds: number;
  /** Added to a parsed reset time. */
  marginSeconds: number;
  /** Between relaunches when a usage limit gave no parsed reset. */
  probeSeconds: number;
  /** A rate limit or an unreachable API: the n-th wait in a row; the last one repeats. */
  backoffSeconds: readonly number[];
}
export const LIMIT_WAITS: LimitWaits = {
  boundSeconds: 12 * 3600,
  marginSeconds: 60,
  probeSeconds: 30 * 60,
  backoffSeconds: [60, 120, 240, 480, 900],
};
/**
 * How the controller waits for a ticket's checkout that did not answer Git at dispatch
 * (`CheckoutTimeoutError`) before dispatching the same ticket again: the n-th wait in a row (the
 * last one repeats), at most `boundSeconds` in total, then the run stops resumably (decision
 * 2026-11-27-controller-waits-for-slow-git).
 */
export const CHECKOUT_WAITS = {
  boundSeconds: 30 * 60,
  backoffSeconds: [15, 30, 60, 120] as readonly number[],
};
export type CheckoutWaits = typeof CHECKOUT_WAITS;
/**
 * How a queue session waits, before it ends for an empty queue, for passed-over tickets that
 * become workable without a person (`waitsFor`): at most `boundSeconds` in a row, reading CI once
 * per tick, `tickSeconds` apart unless a read named a shorter wait (decision
 * 2026-12-01-controller-waits-for-self-clearing-work).
 */
export const QUEUE_WAITS = { boundSeconds: 60 * 60, tickSeconds: 60 };
export type QueueWaits = typeof QUEUE_WAITS;
const POLL_MS = 2000;
const BEAT_MS = 30_000;
/** The stop code of a child that hit a Claude usage or rate limit; the run stays resumable. */
const USAGE_LIMIT = 'usage-limit';
/** The stop code of a child that could not reach the Claude API past the wait's bound. */
const API_UNREACHABLE = 'api-unreachable';
/** The stop code of a child whose Claude credential is signed out, revoked, or expired. */
const CLAUDE_SIGNED_OUT = 'claude-signed-out';
/** The stop code of a ticket whose checkout did not answer Git past the checkout wait's bound. */
const CHECKOUT_TIMEOUT = 'checkout-timeout';
/**
 * Every code a `runner.stopped` can carry (`out`'s `code`). Only literal-typed sources: never
 * spread a `string[]` (the `*_ENDING_CODES` lists), which would widen `StopCode` to `string`.
 * A new code is added here and to one of the three tables of `core/intervention.ts`
 * (`tests/intervention.test.ts` fails until it is).
 */
export const STOP_CODES = [
  ...TICKET_OUTCOMES,
  ...MERGE_BLOCKS,
  WAITING_ON_TICKET,
  BASE_FAILING,
  USAGE_LIMIT,
  API_UNREACHABLE,
  CLAUDE_SIGNED_OUT,
  CHECKOUT_TIMEOUT,
  'orch-rebuilt',
  'database-newer',
  'bad-config',
  'no-progress',
  'claude-failed',
  'ci-pending',
  'github-unreadable',
  'unverified-merge',
  'ticket-open',
  'merge-no-answer',
  'merge-blocked',
  'ownership',
  'error',
] as const;
export type StopCode = (typeof STOP_CODES)[number];
export const REBUILT_REASON = 'orch was rebuilt since this controller started; run orch resume';
/**
 * Run-wide stops that leave the session unfinished with its ticket in flight, for `orch resume`
 * (decisions 2026-11-24-usage-limit-ends-run-resumably, 2026-11-25-environment-stops-are-resumable,
 * 2026-11-26-controller-waits-for-limits, 2026-11-27-controller-waits-for-slow-git,
 * 2026-12-07-signed-out-claude-ends-the-run, 2026-12-12-newer-database-ends-the-run).
 */
const RESUMABLE_CODES: readonly string[] = [
  USAGE_LIMIT,
  API_UNREACHABLE,
  CLAUDE_SIGNED_OUT,
  CHECKOUT_TIMEOUT,
  'orch-rebuilt',
  'database-newer',
  'bad-config',
];
const resumable = (code: string | undefined): boolean =>
  code !== undefined && RESUMABLE_CODES.includes(code);

/** The validation message of a `factory.json` that `loadConfig` rejects, or null when it loads. */
function configProblem(store: Store): string | null {
  try {
    loadConfig(store);
    return null;
  } catch (err) {
    if (err instanceof ValidationError) return err.message;
    throw err;
  }
}

export interface RunOptions {
  /** Starts the Claude child; tests replace it. */
  launch?: ((input: LaunchInput) => ClaudeChild) | undefined;
  /** Resolves after `ms`; tests replace it to skip the waits. */
  sleep?: ((ms: number) => Promise<unknown>) | undefined;
  log?: ((line: string) => void) | undefined;
  /** Aborting it is `orch stop`: Ctrl+C in the controller's terminal. */
  signal?: AbortSignal | undefined;
  /** How often the stop request and the child are looked at. */
  pollMs?: number | undefined;
  /** When the process at a PID started (`processStartMs`); tests replace it. */
  startTime?: ((pid: number) => number | null) | undefined;
  /** CI observations before giving the ticket up; tests lower it. Defaults to `CI_MAX_POLLS`. */
  ciMaxPolls?: number | undefined;
  /** Waits before retrying a transient GitHub failure; tests shorten it. Defaults to `GITHUB_BACKOFF_SECONDS`. */
  githubBackoff?: readonly number[] | undefined;
  /** The limit and outage waits; tests shorten them. Defaults to `LIMIT_WAITS`. */
  limitWaits?: Partial<LimitWaits> | undefined;
  /** The slow-checkout waits at dispatch; tests shorten them. Defaults to `CHECKOUT_WAITS`. */
  checkoutWaits?: Partial<CheckoutWaits> | undefined;
  /** The empty-queue wait; tests shorten it. Defaults to `QUEUE_WAITS`. */
  queueWaits?: Partial<QueueWaits> | undefined;
  /** The installed build's identity (`buildStamp`); tests replace it. */
  build?: (() => string | null) | undefined;
  /** How often the session heartbeat runs; tests shorten it. Defaults to `BEAT_MS`. */
  beatMs?: number | undefined;
  /** When a `ci-pending` ticket is taken again; tests shorten it. Defaults to `CI_PENDING_RETAKE_SECONDS`. */
  ciRetakeSeconds?: number | undefined;
  /** Called after each step of a ticket in flight (`step`); tests observe the loop with it. */
  onStep?: ((step: StepTrace) => void) | undefined;
  /**
   * Test only (ticket 0483, docs/parallel-children.md): how many Claude children the run may have
   * at once, one per job, instead of the user's `maxChildren` (`inFlightSetting`). No command,
   * flag, or route names this field.
   */
  childLimit?: number | undefined;
}

export interface RunSummary {
  /** Why the session ended. */
  reason: string;
  /** Ended by `orch stop` (or Ctrl+C): the session is left for `orch resume`. */
  stopped: boolean;
  /** Ended run-wide by a rebuilt `orch` or a bad `factory.json`; left for `orch resume`. */
  interrupted: boolean;
  attempted: number;
  /** Tickets whose merge was verified and whose lifecycle says done. */
  completed: number;
  blocked: number;
  relands: number;
  elapsedSeconds: number;
  tickets: TicketResult[];
  skipped: RunnerSession['skipped'];
  /** Ready tickets taken ahead of earlier ones beside a ticket in flight (`preferIndependent`). */
  outOfOrder?: OutOfOrder[] | undefined;
  /** The `done` tickets with the evidence of their result job: display only, nothing decides from it. */
  merged: MergedTicket[];
  /** Tickets whose job still waits in needs-human, with its choices: display only, like `merged`. */
  waiting: WaitingJob[];
  /** Passed-over tickets whose attempts in this session are spent (`budgetSpent`). */
  spent: { ticketId: number; attempts: number }[];
  /** Repositories whose tickets a whole-queue session left alone after one ended repository-wide. */
  suspended: Suspended[];
  /**
   * The open question tickets in the session's scope when it ended (every repository's, or the
   * one repository's of `orch start --repo`), read from the ticket store: display only.
   */
  questions: TicketSummary[];
  /**
   * Set only when the run halted on `orch-rebuilt`: the session is handed to the new build's
   * `orch resume` (`handOff`). `repo` names the slot to resume (`--repo`); null is the unscoped one.
   */
  handoff?: { repo: string | null };
}

/** A repository a whole-queue session suspended, with the code and reason of the result that did. */
export interface Suspended {
  repo: string;
  code: string;
  reason: string;
}

/** A job waiting in needs-human as the terminal shows it (`needsHuman`), derived when rendered. */
export interface WaitingJob {
  ticketId: number;
  jobId: string;
  needed: string;
  choices: ChoiceLink[];
  /** The brief as text (`briefLines`): asked, boxes, why, then one line per choice. */
  brief: string[];
}

/** The job's needs-human view, or null; never throws, so it never stops the controller. */
export function waitingJob(
  store: Store,
  ticketId: number,
  jobId: string,
  drift?: StatusReads['drift'],
): WaitingJob | null {
  try {
    const view = needsHuman(store, getJob(store.db, jobId), undefined, drift);
    if (view === null) return null;
    return {
      ticketId,
      jobId,
      needed: view.needed,
      choices: choiceLinks(jobId, view),
      brief: briefLines(jobId, view),
    };
  } catch {
    return null;
  }
}

/** A merged ticket's head, receipt link, and recorded cost, all of its result job only. */
export interface MergedTicket {
  ticketId: number;
  title: string;
  jobId: string;
  /** GitHub's PR head at merge time (`mergedHead`); null if unknown. */
  head: string | null;
  mergeCommit: string | null;
  /** The receipt: the PR body carries the merge receipt (`writeReceipt`). */
  prUrl: string | null;
  /** Summed `runner.session` seconds; null when none is recorded. */
  seconds: number | null;
  tokens: TokenCounts | null;
}

interface Run {
  store: Store;
  session: RunnerSession;
  /** The key of the controller slot this run holds; none is the unscoped slot. */
  slot: string | undefined;
  launch: (input: LaunchInput) => ClaudeChild;
  log: (line: string) => void;
  pollMs: number;
  ciMaxPolls: number;
  githubBackoff: readonly number[];
  limitWaits: LimitWaits;
  checkoutWaits: CheckoutWaits;
  queueWaits: QueueWaits;
  /**
   * Own-allowance limits with no known reset, remembered for this controller process only
   * (decision 2026-11-26-per-model-limit-falls-back); ones with a reset time are read from events.
   */
  limits: LimitRecord[];
  /** The commit of the build this process started from (`stampCommit`); null without a stamp. */
  buildCommit: string | null;
  /** The checkouts whose new-job base this process has logged (once each, before a dispatch). */
  basesSaid: Set<string>;
  /** Whether this controller still holds the lock it took. */
  owned(): boolean;
  /**
   * Throws `LostLockError` once another controller took the lock. Every write and every job step
   * passes it first; nothing turns the error into a ticket result.
   */
  assertOwned(): void;
  save(): void;
  /**
   * Append a `wait`, `admission`, or `take` line to the slot's session log (decision
   * 2026-12-04-controller-records-waits-and-admission). Evidence only: never throws, writes
   * nothing after a lost lock, and nothing reads it back.
   */
  record(evidence: SessionEvidence): void;
  stopNow(): boolean;
  /** Wait `seconds`, returning early once a stop-now request is seen. */
  wait(seconds: number): Promise<void>;
  pause(ms: number): Promise<unknown>;
  /**
   * Checked before each ticket and each child launch: a rebuilt `orch`, a database a newer orch
   * migrated, or a `factory.json` that fails validation, as the run-wide stop it is; null when
   * none.
   */
  environment(): Blocked | null;
  /** The same check without recording it in `halted`. */
  environmentBlock(): Blocked | null;
  /** The run-wide stop the last `environment` check found; it ends the session unfinished. */
  halted: Blocked | null;
  /** The tickets in flight, as the loop drives them (`Entry`). */
  entries: Entry[];
  /** The jobs whose child exited since the slot rule was last asked (`childSlots`). */
  exited: string[];
  /**
   * Seconds waited in a row on limits and outages, and how many waits: once per run, since they
   * describe the account. `since` is the run's launch count when the latest wait began: only a
   * child launched after it starts the count again (`launchOnce`).
   */
  limit: { waited: number; waits: number; since: number };
  /** The limit or outage wait under way (`startLimitWait`): no child is launched while it lasts. */
  limitWait: LimitWait | null;
  /** Children the run has launched; a child's number is its `seq`. */
  launches: number;
  /**
   * How many Claude children the run may have at once, one per job: the user's `maxChildren` for
   * a repository-scoped queue session, read with `maxJobsInFlight`; 1 otherwise.
   */
  maxChildren: number;
  /** The run is ending and waits for its children's own exits (`drain`): nothing starts or waits. */
  draining: boolean;
  onStep: ((step: StepTrace) => void) | undefined;
  /**
   * How many tickets this run may have in flight (decision 2026-12-03-ci-overlap-mode): the
   * user's `maxJobsInFlight` for a repository-scoped queue session, read once when the run
   * started or resumed; 1 for the whole queue and `orch do`, which never admit.
   */
  maxJobsInFlight: InFlightLimit;
}

/** `code` says which budget or refusal stopped the job; it goes on `runner.stopped`. */
interface Blocked {
  code: StopCode;
  reason: string;
}

/**
 * A ticket in flight as the loop holds it, beside its `InFlight` record: the budgets and the
 * position of its drive. In memory only, never in `runner.json` and never a copy of job state: a
 * resumed session starts them again, as it always did.
 */
interface Entry {
  ticketId: number;
  /** How the loop took it: `orch do`'s ticket or one `orch resume` continues, a retake, the queue's next. */
  how: 'first' | 'again' | 'next';
  /** The mail watermark of this attempt (`reportJobMail`). */
  mark: number;
  ticket: ReturnType<typeof showTicket>['ticket'];
  /** The next step named after an error; it names the ticket's first job. */
  retry: string;
  relands: number;
  /** Claude sessions in a row that did not move the job. */
  idle: number;
  /**
   * When a step first found the job needing a Claude session, since its last one (`childWaitMs`
   * on `runner.session`); null while it needs none. Evidence only.
   */
  needAt: number | null;
  /** `orch resume` continues it and it has needed a session ever since: this process did not see the need arise. */
  blind: boolean;
  /**
   * The current `ci` visit: the lease it holds, its reads, and its GitHub failures in a row (the
   * transient ones apart). `token` is null in a visit that began with two tickets in flight:
   * each read then claims and releases on its own (`stepCi`). `last` is what its last read said,
   * for admission (`admits`). `refusedBy` and `admitted` are what admission did during the visit,
   * for its one `admission` line (`endVisit`). Null outside a visit.
   */
  ci: {
    token: string | null;
    reads: number;
    failures: number;
    transient: number;
    last: AdmissionFacts['lastCi'];
    refusedBy: string[];
    admitted: boolean;
  } | null;
  /** The merge under way: `mergeJob` calls, mergeability waits, and transient retries. */
  merge: { attempts: number; waits: number; retries: number } | null;
  /** The slow-checkout wait at dispatch: seconds waited in a row, and how many waits. */
  checkout: { waited: number; waits: number };
  /** Seconds until its next step; the loop counts it down. */
  due: number;
  /** Set once, by `out`; the loop then settles the entry. */
  result: TicketResult | null;
  /** Its Claude child, from launch until the loop answered its exit (`reap`); null without one. */
  child: LiveChild | null;
  /**
   * A wait holds it (its dispatch in `take`, the limit wait its child's exit began or joined):
   * `stepOthers` leaves it out.
   */
  held: boolean;
}

/** A Claude child the controller started, until the loop answered its exit (`reap`). */
interface LiveChild {
  handle: ClaudeChild;
  /** Its entry in the session record's `children`. */
  recorded: RunnerChild;
  /** The `--session-id` it was started with, attached to the job. */
  sessionId: string;
  /** Set once the process has exited. */
  exit: ChildExit | undefined;
  /** Ended by the controller (`killChildren`), not on its own. */
  stopped: boolean;
  /** Ended for a run that ends for good: `settle` gives its entry the result, not `endStopped`. */
  quiet: boolean;
  /** Its number among the run's launches (`run.limit.since`). */
  seq: number;
  /** What its exit means for its entry (`launchOnce`). */
  finish(exit: ChildExit): void;
}

/** The run-wide limit or outage wait under way, counted down by the loop one poll at a time. */
interface LimitWait {
  wait: NonNullable<RunnerSession['wait']>;
  /** What it adds to `run.limit.waited` when it runs out. */
  seconds: number;
  /** Milliseconds still to wait. */
  left: number;
  /** The entries whose child's exit began or joined it: not stepped while it lasts. */
  held: Entry[];
  /** Records its end on the session log (`waitStarted`). */
  ended(outcome: WaitOutcome): void;
}

/**
 * What the controller itself did to a job, on the job's own event log: `runner.session` (one
 * Claude child, from start to exit) and `runner.stopped` (the controller gave the ticket up
 * without completing it), and `runner.handoff` (a rebuilt controller's stop was continued by the
 * new build, `noteHandoffs`). They describe the controller, never the job's stage or status.
 */
interface Note {
  type: 'runner.session' | 'runner.stopped' | typeof HANDOFF_EVENT;
  payload: Record<string, unknown>;
}

/**
 * Leave a job as it is for whoever continues it: as its owner, record `note` when there is one,
 * then release. Only a job the controller holds or nobody holds is touched; one another session
 * holds is theirs, and nothing is written to it. Returns why it could not be done, or null:
 * never throws, so evidence cannot change what happened to the ticket.
 */
function leave(store: Store, jobId: string, note?: (job: Job) => Note | null): string | null {
  try {
    const job = getJob(store.db, jobId);
    if (job.ownerSession !== null && job.ownerSession !== RUNNER_SESSION) return null;
    const n = note?.(job) ?? null;
    if (n === null && job.ownerSession === null) return null;
    const { token } = claimJob(store, jobId, { session: RUNNER_SESSION });
    try {
      if (n !== null) recordEvent(store, jobId, { token }, n.type, n.payload);
      // A recorded stop is where orch looks for a recurring cause; filing evidence, like
      // `flaky.not-filed`, and never part of the stop (decision
      // 2026-12-06-orch-files-corrective-tickets).
      if (n?.type === 'runner.stopped') {
        fileCorrectiveTickets(store, jobId, { token }, RUNNER_SESSION);
      }
    } finally {
      releaseJob(store, jobId, { token });
    }
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** How the queue took the ticket, for a `runner.*` payload; absent for `orch do`. */
const pickOf = (entry: InFlight | undefined) => (entry?.pick ? { pick: entry.pick } : {});
/**
 * Which controller session and build a `runner.*` event came from, and the run's
 * `maxJobsInFlight` and `maxChildren`, each when above 1 (absent is 1, as on events from before
 * tickets 0289 and 0485): evidence, never decided on.
 */
const idsOf = (run: Run) => ({
  controllerSession: run.session.id ?? null,
  buildCommit: run.buildCommit,
  ...(run.maxJobsInFlight > 1 ? { maxJobsInFlight: run.maxJobsInFlight } : {}),
  ...(run.maxChildren > 1 ? { maxChildren: run.maxChildren } : {}),
});

/** Release a lease the controller took with `token`, when it still holds the lock and the lease. */
function releaseIfHeld(run: Run, jobId: string, token: string): void {
  if (run.owned() && getJob(run.store.db, jobId).ownerToken === token) {
    releaseJob(run.store, jobId, { token });
  }
}

function leaveJob(run: Run, jobId: string, note?: (job: Job) => Note | null): void {
  run.assertOwned();
  const problem = leave(run.store, jobId, note);
  if (problem !== null) run.log(`  job ${jobId}: could not be recorded and released: ${problem}`);
}

/**
 * Record `models.*` events on a job as its owner, in one claim, then release it. False when it
 * could not be done (another session holds the job): the caller then changes nothing.
 */
function recordModelEvents(
  run: Run,
  jobId: string,
  events: { type: string; payload: Record<string, unknown> }[],
): boolean {
  run.assertOwned();
  try {
    const { token } = claimJob(run.store, jobId, { session: RUNNER_SESSION });
    try {
      for (const e of events) recordEvent(run.store, jobId, { token }, e.type, e.payload);
    } finally {
      releaseJob(run.store, jobId, { token });
    }
    return true;
  } catch (err) {
    if (!(err instanceof OrchError)) throw err;
    run.log(`  job ${jobId}: model events not recorded: ${err.message}`);
    return false;
  }
}

/**
 * Record `models.fallback` for every role of the job whose model is exhausted. True when at least
 * one was recorded; false when none is needed, when a role has no other model in its pool (all or
 * nothing: the account-wide path), or when the job could not be written.
 */
function fallBack(run: Run, jobId: string): boolean {
  const needed = neededFallbacks(run.store, jobId, run.limits);
  if (needed === null || needed.length === 0) return false;
  if (
    !recordModelEvents(
      run,
      jobId,
      needed.map((payload) => ({ type: 'models.fallback', payload })),
    )
  ) {
    return false;
  }
  for (const f of needed) {
    run.log(
      `  job ${jobId}: ${String(f['role'])} falls back from ${String(f['from'])} to ${String(f['to'])}`,
    );
  }
  return true;
}

/** The line of what the child left that `claudeLimit` reads as a limit. */
function limitLine(exit: ChildExit): string {
  const lines = [exit.stderrTail ?? '', exit.result?.result ?? ''].flatMap((t) => t.split(/\r?\n/));
  return lines.find((l) => claudeLimit(l, null) !== null) ?? '';
}

/** Events that follow a stop without anything having happened to the job. */
const AFTER_STOP = /^(job\.(claimed|released)|mail\.|corrective\.)/;

/** The job's newest `runner.stopped` while it is still its last news, else null. */
function lastStop(store: Store, jobId: string): Event | null {
  const events = listEvents(store.db, jobId, 20).reverse();
  const i = events.findIndex((e) => e.type === 'runner.stopped');
  const last = events[i];
  if (last === undefined) return null;
  return events.slice(0, i).every((e) => AFTER_STOP.test(e.type)) ? last : null;
}

/** The same stop is already the last thing on record: `orch do` again changed nothing. */
function sameStop(store: Store, jobId: string, code: string, reason: string): boolean {
  const last = lastStop(store, jobId);
  return last !== null && last.payload['code'] === code && last.payload['reason'] === reason;
}

/**
 * A resume that `handOff` started and that goes on to drive: record `runner.handoff` on each job
 * in flight whose `orch-rebuilt` stop is still its last news, naming that stop. It is what tells
 * a hand-off from a person's `orch resume` (decision
 * 2026-12-08-handed-off-rebuild-stops-are-not-interventions); only the intervention attribution
 * reads it.
 */
function noteHandoffs(run: Run): void {
  for (const { jobId } of run.session.inFlight) {
    if (jobId === null) continue;
    const stop = lastStop(run.store, jobId);
    if (stop?.payload['code'] !== 'orch-rebuilt') continue;
    leaveJob(run, jobId, () => ({
      type: HANDOFF_EVENT,
      payload: { stopped: stop.id, ...idsOf(run) },
    }));
  }
}

/** What a Claude session must change for its run to count as progress. */
function progressOf(store: Store, job: Job): string {
  const artifacts = listArtifacts(store.db, job.id).length;
  return [job.stage, job.round, job.ciRepairs, artifacts].join(':');
}

function promptFor(job: Job): string {
  return (
    `/factory ${job.id}\n\n` +
    `Factory job ${job.id} for ${job.repo}: ${job.title}. This session was started by orch start ` +
    `and nobody can answer it: pass --session ${RUNNER_SESSION} to every orch command that takes ` +
    'one, run every subagent and orch verify in the foreground, and do not end your turn while ' +
    'the plan still has a step for you. End it when the job is completed, waits in needs-human, ' +
    'is cancelled, waits on another ticket, or the plan tells you to release it. Never merge; orch ' +
    'does that afterwards.'
  );
}

/** The children of the run that have not exited, in admission order of their entries. */
const liveChildren = (run: Run): LiveChild[] =>
  run.entries.flatMap((e) => (e.child === null || e.child.exit !== undefined ? [] : [e.child]));

/**
 * Start one Claude session on the entry's job, from claim to launch; the loop answers its exit
 * (`reap`). Throws when another session holds the job.
 */
function runChild(run: Run, e: Entry, job: Job): LiveChild {
  const { store, session } = run;
  run.assertOwned();
  // `runLoop` is the only caller, and it gives a slot only below the limit, one per job.
  if (session.children.length >= run.maxChildren)
    throw new Error('unreachable: the Claude children are at the limit');
  if (e.child !== null || session.children.some((c) => c.jobId === job.id))
    throw new Error('unreachable: the job already has a Claude child');
  // Claim under the controller's name and make sure the worktree exists: the child's own
  // `orch factory resume` then renews this claim instead of meeting a foreign lease.
  const resumed = resumeFactoryJob(store, job.id, {
    session: RUNNER_SESSION,
    source: 'controller',
  });
  const cwd = resumed.job.worktreePath ?? job.repoPath;
  // ORCH_JOB: a ticket the child files records this job as its origin (`orch ticket add`).
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ORCH_SESSION: RUNNER_SESSION,
    ORCH_JOB: job.id,
  };
  delete env['ORCH_TOKEN'];
  // The job's artifact directory as a working directory, so the agents' Writes there are not left
  // to the auto-mode classifier (ticket 0693, decision 2026-12-26-artifact-dir-is-a-working-dir).
  // Appended last: launchClaude's `--name` ends the variadic `--add-dir`.
  const args = [
    ...runnerArgsFor(loadConfig(store), job.repo),
    '--add-dir',
    jobArtifactDir(job.id, store.paths),
  ];
  // The conversation's id is fixed up front and tied to the job before the child starts, so the
  // Session tab reads its transcript from the first minute.
  const sessionId = randomUUID();
  attachSession(store, job.id, {
    session: { provider: 'claude-code', ref: sessionId, cwd },
    token: resumed.token,
  });
  run.assertOwned();
  const child = run.launch({
    cwd,
    prompt: promptFor(job),
    args,
    name: `factory ${job.id}`,
    sessionId,
    env,
    onLine: (line) => {
      run.log(`  claude: ${line}`);
    },
  });
  const recorded: RunnerChild = { pid: child.pid, startedAt: child.startedAt, jobId: job.id };
  session.children.push(recorded);
  run.launches += 1;
  const live: LiveChild = {
    handle: child,
    recorded,
    sessionId,
    exit: undefined,
    stopped: false,
    quiet: false,
    seq: run.launches,
    finish: () => undefined,
  };
  void child.done.then((exit) => (live.exit = exit));
  // On the entry before the write: whatever ends the loop from here ends this child too
  // (`runLoop`'s catch).
  e.child = live;
  run.save();
  run.log(`  claude: started (pid ${String(child.pid)}) in ${displayPath(cwd)}`);
  return live;
}

/**
 * End every live child through the handle the controller holds, and wait for each to exit, one
 * poll at a time; `reap` then answers the exits. `quiet`: for a run that ends for good.
 */
async function killChildren(run: Run, line: string, quiet = false): Promise<void> {
  const live = liveChildren(run);
  for (const c of live) {
    c.stopped = true;
    c.quiet = quiet;
    c.handle.kill();
    run.log(line);
  }
  for (;;) {
    const left = live.filter((c) => c.exit === undefined);
    if (left.length === 0) return;
    await Promise.race([...left.map((c) => c.handle.done), run.pause(run.pollMs)]);
  }
}

/**
 * One poll of the loop: until a live child exits or `ms` passed. True when the time ran out.
 * Only the process ending ends a child's wait: a quiet session is a working one.
 */
async function tick(run: Run, ms: number): Promise<boolean> {
  const live = liveChildren(run);
  return Promise.race([
    ...live.map((c) => c.handle.done.then(() => false)),
    run.pause(ms).then(() => true),
  ]);
}

/**
 * Answer every child that has exited, in admission order: it leaves the session record's
 * `children` in this write, and its exit is read for what it means to its entry (`finish`).
 */
function reap(run: Run): void {
  for (const e of [...run.entries]) {
    const c = e.child;
    if (c?.exit === undefined) continue;
    e.child = null;
    run.session.children = run.session.children.filter((x) => x !== c.recorded);
    run.exited.push(c.recorded.jobId);
    run.save();
    try {
      c.finish(c.exit);
    } catch (err) {
      endFailed(run, e, c.recorded.jobId, err);
    }
  }
}

/**
 * A run that ends while children of its own are alive lets them reach their own exit first, so
 * no controller exits leaving a child alive (docs/parallel-children.md, "Stop, resume, status,
 * and a crash"): nothing is launched, entries without a child are still stepped, and every entry
 * stays in flight as it is. Only `orch stop` ends the children sooner; true when it did.
 */
async function drain(run: Run): Promise<boolean> {
  run.draining = true;
  let stopped = false;
  while (liveChildren(run).length > 0) {
    if (run.stopNow()) {
      stopped = true;
      await killChildren(run, '  claude: stopping on request');
    } else {
      stepOthers(run, run.pollMs);
      await tick(run, run.pollMs);
    }
    reap(run);
  }
  return stopped;
}

/**
 * One CI read of the entry's `ci` visit, as the job's owner: the seconds until the next read, null
 * when the stage moved on (the verdict acted: complete, rework to build, escalate; the way the
 * recovery worker does), or why the visit ends. No wait happens here: the loop owns it.
 */
function readCi(
  run: Run,
  jobId: string,
  ci: NonNullable<Entry['ci']>,
  token: string,
): 'stopped' | Blocked | number | null {
  const { store } = run;
  const auth = { token };
  if (ci.reads >= run.ciMaxPolls) {
    return {
      code: 'ci-pending',
      reason: `CI was still pending after ${String(run.ciMaxPolls)} observations by the controller`,
    };
  }
  ci.reads += 1;
  ci.last = null;
  if (run.stopNow()) return 'stopped';
  const job = getJob(store.db, jobId);
  if (job.stage !== 'ci') return null;
  if (job.status !== 'running') transitionGuarded(store, jobId, 'start', auth);
  try {
    const r = reconcileCi(store, jobId, auth);
    ci.failures = 0;
    ci.transient = 0;
    run.log(`  ci: ${r.action}: ${r.reason}`);
    if (r.action !== 'wait') return null;
    // The base fails the same checks: no wait here; the job is released and taken again
    // after another ticket lands (`runLoop`), or by orch start or orch do later.
    if (r.outcome === 'base-failing') {
      ci.last = 'base-failing';
      return { code: BASE_FAILING, reason: r.reason };
    }
    ci.last = 'wait';
    return r.waitSeconds ?? RETRY_SECONDS;
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    ci.last = 'unreadable';
    // Failures in a row: transient ones back off on `githubBackoff`, others retry on `RETRY_SECONDS`.
    const passing = transientGitHubError(err.message);
    if (passing) ci.transient += 1;
    else ci.failures += 1;
    run.log(`  ci: could not read GitHub (${err.message})`);
    if (passing ? ci.transient > run.githubBackoff.length : ci.failures >= TRANSIENT_ATTEMPTS) {
      return {
        code: 'github-unreadable',
        reason: `GitHub could not be read ${String(ci.failures + ci.transient)} times in a row: ${err.message}`,
      };
    }
    return passing ? (run.githubBackoff[ci.transient - 1] ?? RETRY_SECONDS) : RETRY_SECONDS;
  }
}

/**
 * End the entry's `ci` visit: the lease taken at its first read goes back for whoever continues
 * the job. Completing released it already, and after a lost lock it is left for the controller
 * that took over (same name). The one place a visit-long claim is released; a visit that claims
 * per read holds none here.
 */
function endVisit(run: Run, e: Entry): void {
  const { ci } = e;
  const jobId = jobOf(run, e);
  if (ci === null || jobId === null) return;
  e.ci = null;
  if (ci.token !== null) releaseIfHeld(run, jobId, ci.token);
  // Once per visit, never per read; a run that may hold one ticket has no admission to record.
  if (run.maxJobsInFlight > 1) {
    run.record({
      kind: 'admission',
      ticket: e.ticketId,
      job: jobId,
      reads: ci.reads,
      admitted: ci.admitted,
      refusedBy: ci.refusedBy,
    });
  }
}

/** The controller's claim on a job it reads CI for: under its own name, with the worktree there. */
function claimForCi(run: Run, jobId: string): string {
  run.assertOwned();
  return resumeFactoryJob(run.store, jobId, { session: RUNNER_SESSION, source: 'controller' })
    .token;
}

/**
 * The `ci` half of `step`: one read, then the entry is due again or its visit ends. A visit
 * without a lease of its own (two tickets in flight when it began) claims for this read and
 * releases after it, as `observeCi` does, so the job is unheld between steps; a claim another
 * session refuses ends the entry as `ownership` (`endFailed`), never a takeover.
 */
function stepCi(run: Run, e: Entry, jobId: string, ci: NonNullable<Entry['ci']>): void {
  let r: ReturnType<typeof readCi> = null;
  let own: string | null = null;
  try {
    r = readCi(run, jobId, ci, ci.token ?? (own = claimForCi(run, jobId)));
  } finally {
    // Also when the read threw.
    if (own !== null) releaseIfHeld(run, jobId, own);
    if (typeof r !== 'number') endVisit(run, e);
  }
  if (typeof r === 'number') e.due = r;
  else if (r === null) e.due = 0;
  else if (r === 'stopped') endStopped(run, e, jobId);
  else endBlocked(run, e, jobId, r.code, r.reason);
}

/**
 * Wait `seconds` for a checkout or for the empty queue with `wait` on the session record, checking
 * every `pollMs` for `orch stop`, `orch stop next`, and Ctrl+C. True when one ended it. The record
 * is cleared however it ends; while a limit or outage wait is under way the record shows that one
 * (`startLimitWait`). `of` names the wait for its two `wait` lines on the session log (start, and
 * end unless an error ended it); the empty-queue wait passes none, since `runLoop` records its
 * ticks as one wait.
 */
async function waitOut(
  run: Run,
  wait: NonNullable<RunnerSession['wait']>,
  seconds: number,
  of?: WaitOf,
): Promise<boolean> {
  const stop = () => stopAsked(run);
  run.session.wait = run.limitWait?.wait ?? wait;
  run.save();
  const started = of === undefined ? null : waitStarted(run, of, wait);
  let stopped: boolean | null = null;
  try {
    for (let left = seconds * 1000; left > 0; left -= run.pollMs) {
      if (stop()) return (stopped = true);
      stepOthers(run, Math.min(left, run.pollMs));
      await run.pause(Math.min(left, run.pollMs));
    }
    return (stopped = stop());
  } finally {
    run.session.wait = run.limitWait?.wait ?? null;
    if (run.owned()) run.save();
    if (stopped !== null) started?.(stopped ? 'stopped' : 'elapsed');
  }
}

/** `orch stop`, Ctrl+C, or `orch stop next`: what ends a wait. */
const stopAsked = (run: Run): boolean =>
  run.stopNow() || stopRequests(run.store.paths, run.slot).next;

/**
 * Begin the run's limit or outage wait on the entry whose child's exit asked for it: `wait` on
 * the session record and its start on the session log. The loop counts it down one poll at a
 * time (`runLoop`), stepping the entries it does not hold, and gives no child slot until it ends
 * (`endLimitWait`). It kills no child.
 */
function startLimitWait(
  run: Run,
  e: Entry,
  wait: LimitWait['wait'],
  seconds: number,
  of: WaitOf,
): void {
  run.session.wait = wait;
  run.save();
  run.limit.since = run.launches;
  e.held = true;
  run.limitWait = {
    wait,
    seconds,
    left: seconds * 1000,
    held: [e],
    ended: waitStarted(run, of, wait),
  };
}

/**
 * End the limit or outage wait under way: the record is cleared and its end logged. Run out, it
 * is counted once (`run.limit`); ended by a stop, every entry it held is `stopped`; ended for the
 * bound (`bound`), the caller ends the run.
 */
function endLimitWait(run: Run, outcome: 'elapsed' | 'stopped' | 'bound'): void {
  const w = run.limitWait;
  if (w === null) return;
  run.limitWait = null;
  for (const e of w.held) e.held = false;
  run.session.wait = null;
  if (run.owned()) run.save();
  w.ended(outcome);
  if (outcome === 'elapsed') {
    run.limit.waited += w.seconds;
    run.limit.waits += 1;
  }
  if (outcome !== 'stopped') return;
  for (const e of w.held) {
    const jobId = jobOf(run, e);
    if (e.result === null && jobId !== null) endStopped(run, e, jobId);
  }
}

/** What a limit or outage wait is for, as `runner.json` and the session log say it. */
export const LIMIT_WAIT_REASONS = {
  outage: 'the next try at reaching the Claude API',
  rate: 'the next try after a rate limit',
  limit: 'the usage limit to reset',
  probe: 'the next usage limit probe',
} as const;

/** Which wait a `wait` line is about, and the ticket and job it holds up, when there is one. */
type WaitOf = Pick<Extract<SessionEvidence, { kind: 'wait' }>, 'wait' | 'ticket' | 'job'>;

/** Record that a wait started; the returned function records its end, with the time it took. */
function waitStarted(
  run: Run,
  of: WaitOf,
  wait: NonNullable<RunnerSession['wait']>,
): (outcome: WaitOutcome) => void {
  const at = Date.now();
  const line = { kind: 'wait', ...of, reason: wait.reason, until: wait.until } as const;
  run.record({ ...line, phase: 'start' });
  return (outcome) => {
    run.record({
      ...line,
      phase: 'end',
      startedAt: new Date(at).toISOString(),
      elapsedSeconds: Math.round((Date.now() - at) / 100) / 10,
      outcome,
    });
  };
}

/**
 * A child slot, for an entry whose job needs an agent (`place` returned its row): one Claude
 * session on the job, from the idle budget to its launch; the loop goes on, and answers its exit
 * when it comes (`reap`). The entry then has its result or is due at once, and its next step
 * reads the job row for where the session left it. A limit or an outage begins the run's wait
 * (`startLimitWait`), after which the same job is launched again.
 */
function launchJob(run: Run, e: Entry, job: Job, at: number): void {
  try {
    launchOnce(run, e, job, at);
  } catch (err) {
    endFailed(run, e, job.id, err);
  }
}

/**
 * Evidence for a `no-progress` reason (ticket 0042): the job branch's commits ahead of its base,
 * so a person can tell unsubmitted work (resume) from none (restart). Never throws.
 */
function aheadPhrase(store: Store, jobId: string, base: string): string {
  try {
    const { worktree: w } = showWorktree(store, jobId);
    if (w.ahead !== null && w.baseRef !== null) {
      return `${String(w.ahead)} commit${w.ahead === 1 ? '' : 's'} ahead of ${w.baseRef}`;
    }
    return `commits ahead of ${w.baseRef ?? base} could not be read${w.problem ? ` (${w.problem})` : ''}`;
  } catch (err) {
    return `commits ahead of ${base} could not be read (${(err as Error).message})`;
  }
}

/** `at`: when the loop gave the entry the slot (`runLoop`), for `childWaitMs`. */
function launchOnce(run: Run, e: Entry, job: Job, at: number): void {
  const { store } = run;
  const jobId = job.id;
  if (e.idle >= MAX_IDLE_LAUNCHES) {
    endBlocked(
      run,
      e,
      jobId,
      'no-progress',
      `the Claude session ended ${String(e.idle)} times without moving the job ` +
        `(still ${job.stage}/${job.status}); ${aheadPhrase(store, jobId, job.baseBranch)}`,
    );
    return;
  }
  const env = run.environment();
  if (env !== null) {
    endBlocked(run, e, jobId, env.code, env.reason);
    return;
  }
  // A role drawn as a model whose own allowance is spent runs the next one in its pool.
  fallBack(run, jobId);
  const mark = maxEventId(store.db);
  const before = progressOf(store, job);
  const startedMs = Date.now();
  // Evidence only (ticket 0352): the tickets in flight when the child started, and how long the
  // job waited for the slot, from the step that first found it needing a session to the pass
  // that gave it the slot (0 when that is the same pass). Nothing decides from it.
  const slot = {
    inFlight: run.session.inFlight.length,
    ...(e.blind ? {} : { childWaitMs: Math.max(0, at - (e.needAt ?? at)) }),
  };
  e.blind = false;
  e.needAt = null;
  // Evidence only (ticket 0454): the repository of each other live child at launch and at exit.
  const otherStart = otherChildRepos(store, jobId);
  const child = runChild(run, e, job);
  // Evidence only (ticket 0483), and only in a run that may have more than one child: the
  // session's live children at this launch, this one included, and the run's limit.
  const company =
    run.maxChildren > 1
      ? { children: run.session.children.length, maxChildren: run.maxChildren }
      : {};
  child.finish = (exit) => {
    finishChild(run, e, child, exit, { mark, before, startedMs, slot, company, otherStart });
  };
}

/** What `launchOnce` knew at the launch, for the exit's `runner.session` and its reading. */
interface Launched {
  mark: number;
  before: string;
  startedMs: number;
  slot: Record<string, unknown>;
  company: Record<string, unknown>;
  otherStart: ReturnType<typeof otherChildRepos>;
}

/** What a child's exit means for its entry: the `runner.session` note, then limits, signed-out, idle. */
function finishChild(
  run: Run,
  e: Entry,
  child: LiveChild,
  exit: ChildExit,
  { mark, before, startedMs, slot, company, otherStart }: Launched,
): void {
  const { store } = run;
  const { sessionId, stopped } = child;
  const { jobId, pid } = child.recorded;
  // Seconds waited in a row on limits and outages, and how many waits (`run.limit`): a launch
  // made after the latest wait began that moves the job, or ends any other way than on a limit,
  // resets both (decision 2026-11-26-controller-waits-for-limits). A child that was already
  // alive when the wait began says nothing about the account since, and resets nothing.
  const reset = () => {
    if (child.seq > run.limit.since) run.limit = { waited: 0, waits: 0, since: run.limit.since };
  };
  const otherEnd = otherChildRepos(store, jobId);
  const after = getJob(store.db, jobId);
  const moved = progressOf(store, after) !== before;
  // The exit code is a hint; the job row is the outcome. `exited` says only that the process
  // ended on its own, and `moved` only that the job is somewhere else than before.
  leaveJob(run, jobId, () => ({
    type: 'runner.session',
    payload: {
      outcome: stopped ? 'stopped' : exit.error !== null ? 'failed' : 'exited',
      exitCode: exit.code,
      signal: exit.signal,
      error: exit.error,
      pid: pid === 0 ? null : pid,
      seconds: Math.round((Date.now() - startedMs) / 1000),
      moved,
      stage: after.stage,
      status: after.status,
      // What the child left behind, for when it failed: evidence, never decided on.
      sessionId,
      stderrTail: exit.stderrTail == null ? null : scrub(exit.stderrTail),
      result: exit.result
        ? { ...exit.result, result: exit.result.result === null ? null : scrub(exit.result.result) }
        : null,
      ...slot,
      ...company,
      otherChildRepos: { start: otherStart, end: otherEnd },
      ...pickOf(run.session.inFlight.find((e) => e.jobId === jobId)),
      ...idsOf(run),
    },
  }));
  // The session ended: record its token counts once. Evidence only, like the note above.
  try {
    const problem = recordSession(store, jobId, sessionId, 'runner');
    if (problem !== null) run.log(`  usage: session ${sessionId} not recorded: ${problem}`);
  } catch (err) {
    run.log(`  usage: session ${sessionId} not recorded: ${(err as Error).message}`);
  }
  if (stopped) {
    // Ended for a run that ends for good: `settle` records the entry with the ending code.
    if (!child.quiet) endStopped(run, e, jobId);
    return;
  }
  if (moved) reset();
  // A signed-out credential fails every launch until a person signs in: end the run resumably at
  // once, never waiting and never counting the exit as idle (decision
  // 2026-12-07-signed-out-claude-ends-the-run).
  // Scrubbed before the slice below, so a cut never leaves a token too short to match.
  const signedOutLine = claudeSignedOut(exit.stderrTail, exit.result);
  const signedOut = signedOutLine === null ? null : scrub(signedOutLine);
  if (signedOut !== null) {
    endBlocked(
      run,
      e,
      jobId,
      CLAUDE_SIGNED_OUT,
      `Claude is signed out (${signedOut.slice(0, 200)}); sign in with claude /login, then orch resume continues the session`,
    );
    return;
  }
  // A spent account or an unreachable API would fail every ticket the same way: wait it out
  // here and relaunch the same job, never counting the exit as idle; past the bound, end the run
  // resumably (decision 2026-11-26-controller-waits-for-limits).
  const limit = claudeLimit(exit.stderrTail, exit.result);
  // Limits the session reported for a subagent (`orch job limit`) while this child ran, and the
  // child's own when it names a model: recorded here, since the child could not.
  const hits = eventsAfter(store.db, jobId, mark, ['models.limit']).map(
    (ev) => ev.payload as unknown as LimitRecord,
  );
  if (limit !== null && limit.model !== null) {
    const own = limitRecord(limit.model, limitLine(exit));
    recordModelEvents(run, jobId, [{ type: 'models.limit', payload: { ...own } }]);
    hits.push(own);
  }
  const limited = limit !== null || hits.length > 0;
  const unreachableLine = limited ? null : apiUnreachable(exit.stderrTail, exit.result);
  const unreachable = unreachableLine === null ? null : scrub(unreachableLine);
  if (limited || unreachable !== null) {
    // Only a model with an allowance of its own falls back, and only when every affected role
    // has another model (decision 2026-11-26-per-model-limit-falls-back); else the run waits.
    // (`limit?.model` is undefined when only the session reported one.)
    if (
      limited &&
      limit?.model !== null &&
      hits.every((h) => OWN_ALLOWANCE_MODELS.includes(h.model))
    ) {
      run.limits.push(...hits.filter((h) => h.until === null));
      if (fallBack(run, jobId)) return;
    }
    // The run is ending (`drain`): no wait begins, and the entry stays in flight as it is.
    if (run.draining) return;
    const ws = run.limitWaits;
    const rate = limit?.limit === 'rate limit';
    // The earliest known reset of the limit and the hits; ISO times sort as text.
    const until = rate
      ? null
      : ([limitUntil(limit?.resetsAt, new Date()), ...hits.map((h) => h.until)]
          .filter((u): u is string => u !== null)
          .sort()[0] ?? null);
    const backoff = ws.backoffSeconds[Math.min(run.limit.waits, ws.backoffSeconds.length - 1)] ?? 0;
    const toReset =
      until === null ? null : Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 1000));
    const probe = limited && !rate;
    const seconds =
      toReset === null ? (probe ? ws.probeSeconds : backoff) : toReset + ws.marginSeconds;
    const pastBound = (): void => {
      const resets = until ?? limit?.resetsAt ?? null;
      if (unreachable !== null) {
        endBlocked(
          run,
          e,
          jobId,
          API_UNREACHABLE,
          `the Claude API could not be reached (${unreachable.slice(0, 200)}); orch resume continues the session`,
        );
      } else {
        endBlocked(
          run,
          e,
          jobId,
          USAGE_LIMIT,
          `Claude ${limit?.limit ?? 'usage limit'} reached${resets === null ? '' : ` (resets ${resets})`}; orch resume continues the session`,
        );
      }
    };
    // A wait is under way: this exit adds no second one, and its entry waits with the others.
    // Only a known reset later than the wait's end makes it longer, within the same bound.
    const open = run.limitWait;
    if (open !== null) {
      const waited = open.seconds - open.left / 1000;
      if (toReset !== null && until !== null && toReset + ws.marginSeconds > open.left / 1000) {
        if (run.limit.waited + waited + toReset > ws.boundSeconds) {
          endLimitWait(run, 'bound');
          pastBound();
          return;
        }
        open.left = seconds * 1000;
        open.seconds = waited + seconds;
        open.wait = {
          reason: open.wait.reason,
          until: new Date(Date.parse(until) + ws.marginSeconds * 1000).toISOString(),
        };
        run.session.wait = open.wait;
        run.save();
      }
      e.held = true;
      open.held.push(e);
      return;
    }
    if (run.limit.waited + (toReset ?? seconds) > ws.boundSeconds) {
      pastBound();
      return;
    }
    const what =
      unreachable !== null ? 'outage' : rate ? 'rate' : until !== null ? 'limit' : 'probe';
    const wait = {
      reason: LIMIT_WAIT_REASONS[what],
      until: new Date(
        (until === null ? Date.now() : Date.parse(until)) +
          (until === null ? seconds : ws.marginSeconds) * 1000,
      ).toISOString(),
    };
    run.log(
      `  claude: ${unreachable ?? limitLine(exit)}; waiting for ${wait.reason} at ${wait.until}`,
    );
    startLimitWait(run, e, wait, seconds, { wait: what, ticket: e.ticketId, job: jobId });
    return;
  }
  reset();
  run.log(
    `  claude: exited (${exit.error ?? `code ${String(exit.code ?? exit.signal)}`}); ` +
      `job is ${after.stage}/${after.status}`,
  );
  if (exit.error !== null) {
    endBlocked(run, e, jobId, 'claude-failed', `claude: ${exit.error}`);
    return;
  }
  e.idle = moved ? 0 : e.idle + 1;
}

/**
 * The merge half of `step`: one `mergeJob` call. An answer ends the ticket or hands it another
 * job to run; "try again" makes the entry due later, within a small budget: an unknown
 * mergeability after `RETRY_SECONDS` up to `TRANSIENT_ATTEMPTS` times, an `error` or a
 * `github-refused` the rule calls transient after the next `githubBackoff`. No wait happens here.
 */
function stepMerge(run: Run, e: Entry, jobId: string, m: NonNullable<Entry['merge']>): void {
  const key = e.ticket.key;
  // After a wait; the first call follows the stop check that placed the entry.
  if (m.attempts > 0 && run.stopNow()) {
    out(run, e, 'stopped', 'stopped on request', jobId, 'orch resume');
    return;
  }
  m.attempts += 1;
  const refuse = (code: StopCode, reason: string): void => {
    // A refusal only a person can lift waits for that person, like an escalation (decision
    // 2026-11-23-queue-passes-over-person-merge-blocks).
    const person = personMergeStep(code, jobId, key, reason);
    if (person !== null) {
      out(run, e, 'needs-human', reason, jobId, person, code);
      return;
    }
    // Merged and verified: nothing is left to retry, only the boxes the merge left open.
    const next =
      code === 'ticket-open'
        ? `finish the ticket on the dashboard (orch ui), one of: ${finishLines(e.ticketId, ticketFinish(run.store, e.ticketId)).join('; ')}`
        : `orch do ${key} tries again`;
    out(run, e, 'blocked', reason, jobId, next, code);
  };
  run.assertOwned();
  const r = mergeJob(run.store, jobId, { session: RUNNER_SESSION });
  run.log(`  merge: ${r.outcome}${r.code ? ` (${r.code})` : ''}: ${r.reason}`);
  switch (r.outcome) {
    case 'merged':
    case 'already_merged':
      // Merged is not enough: only the head CI passed on counts, and only the ticket's own
      // lifecycle says it is done.
      if (!r.verified) refuse('unverified-merge', `unverified merge: ${r.reason}`);
      else if (r.ticket?.completed)
        out(run, e, 'done', `merged and verified (job ${jobId})`, jobId);
      else {
        refuse(
          'ticket-open',
          `merged, but the ticket stays ${r.ticket?.status ?? 'open'}: ${r.ticket?.reason ?? 'not closed'}`,
        );
      }
      return;
    case 'base-moved':
      // The job is back in pr (or build) on a merge commit: the next step takes it from there.
      run.log(`  job ${jobId}: reopened for a moved base`);
      enter(run, e, jobId);
      return;
    case 'reland':
      if (r.relandJob === null) {
        refuse('reland-refused', r.reason);
        return;
      }
      e.relands += 1;
      run.log(`  job ${r.relandJob}: re-land`);
      enter(run, e, r.relandJob);
      return;
    case 'blocked': {
      const code: StopCode = r.code ?? 'merge-blocked';
      if (code !== 'github-refused' || !transientGitHubError(r.reason)) {
        refuse(code, `${code}: ${r.reason}`);
        return;
      }
      if (m.retries >= run.githubBackoff.length) {
        refuse(code, `${code} in ${String(m.attempts)} attempts: ${r.reason}`);
        return;
      }
      break;
    }
    case 'waiting':
      m.waits += 1;
      if (m.waits >= TRANSIENT_ATTEMPTS) {
        refuse(
          'merge-no-answer',
          `merge gave no answer in ${String(m.attempts)} attempts: ${r.reason}`,
        );
        return;
      }
      e.due = RETRY_SECONDS;
      return;
    case 'error':
      if (m.retries >= run.githubBackoff.length) {
        refuse(
          'merge-no-answer',
          `merge gave no answer in ${String(m.attempts)} attempts: ${r.reason}`,
        );
        return;
      }
      break;
  }
  // A transient failure: back off, then ask mergeJob again.
  e.due = run.githubBackoff[m.retries] ?? 0;
  m.retries += 1;
}

/** `waits on 0210, 0213 in build: <the newest job.waiting reason>`, for the summary and the stop record. */
function waitLine(store: Store, job: Job, on: readonly number[]): string {
  const why = latestEventsByJob(store.db, [job.id], ['job.waiting']).get(job.id)?.get('job.waiting')
    ?.payload['reason'];
  return (
    `waits on ${on.map(ticketKey).join(', ')} in ${job.stage}: ` +
    (typeof why === 'string' ? why : 'a dependency of its ticket is not done')
  );
}

function blockedReason(store: Store, jobId: string): string {
  const reason = latestEventsByJob(store.db, [jobId], ['job.blocked'])
    .get(jobId)
    ?.get('job.blocked')?.payload['reason'];
  return typeof reason === 'string' ? reason : 'no reason recorded';
}

/**
 * The ticket's one way out: every result passes here, so this is where a job the controller gives
 * up is handed back: with a `runner.stopped` event when it was not completed and not stopped on
 * request. A cancelled job already says why it ended. The result waits on the entry for the loop
 * (`settle`).
 */
function out(
  run: Run,
  e: Entry,
  outcome: TicketOutcome,
  reason: string,
  jobId: string | null,
  next: string | null = null,
  code: StopCode = outcome,
): void {
  const { store, session } = run;
  const { ticketId, ticket } = e;
  // A job waiting in needs-human leads with what is needed and a link per choice; the recorded
  // reason (returned and on `runner.stopped`) is unchanged and printed below.
  const waiting =
    outcome === 'needs-human' && jobId !== null ? waitingJob(store, ticketId, jobId) : null;
  if (waiting === null) run.log(`  ticket ${ticket.key}: ${outcome}: ${reason}`);
  else {
    const [head, ...rest] = needsHumanLines(waiting, reason);
    run.log(`  ticket ${ticket.key}: ${head ?? ''}`);
    for (const l of rest) run.log(`    ${l}`);
  }
  if (jobId !== null && outcome === 'stopped') leaveJob(run, jobId);
  if (jobId !== null && (outcome === 'blocked' || outcome === 'needs-human')) {
    leaveJob(run, jobId, (job) =>
      job.status === 'cancelled' || sameStop(store, jobId, code, reason)
        ? null
        : {
            type: 'runner.stopped',
            payload: {
              outcome,
              code,
              reason,
              stage: job.stage,
              status: job.status,
              next,
              ...pickOf(inFlightOf(session, ticketId)),
              ...idsOf(run),
            },
          },
    );
  }
  e.result = {
    ticketId,
    title: ticket.title,
    repo: ticket.repo,
    jobId,
    outcome,
    code,
    reason,
    relands: e.relands,
    next,
  };
}

function endStopped(run: Run, e: Entry, jobId: string): void {
  out(run, e, 'stopped', 'stopped on request; the job is kept as it is', jobId, 'orch resume');
}

/** A budget or a refusal stopped the job: the ticket is blocked, with what continues it. */
function endBlocked(run: Run, e: Entry, jobId: string, code: StopCode, reason: string): void {
  const key = e.ticket.key;
  const next = resumable(code)
    ? 'orch resume'
    : code === BASE_FAILING
      ? `nothing for a person: this session takes it again after another ticket lands, else orch do ${key} once the base is green`
      : code === WAITING_ON_TICKET
        ? `nothing for a person: it continues where it stopped once the tickets it waits on are done (this session takes it again; else orch start or orch do ${key})`
        : e.retry;
  out(run, e, 'blocked', reason, jobId, next, code);
}

/** An error while the ticket's job was driven: the ticket's result, unless it is the run's own. */
function endFailed(run: Run, e: Entry, jobId: string, err: unknown): void {
  // A lost lock is never a ticket result: it goes up to the command, which exits.
  if (err instanceof LostLockError || !(err instanceof OrchError)) throw err;
  // A job another session holds is left alone: `leave` writes nothing to it.
  if (err instanceof OwnershipError) {
    out(run, e, 'blocked', err.message, jobId, e.retry, 'ownership');
    return;
  }
  // A config read deeper in the ticket failed: that is the run's problem, not the ticket's.
  const bad = configProblem(run.store);
  if (bad !== null) out(run, e, 'blocked', bad, jobId, 'orch resume', 'bad-config');
  else out(run, e, 'blocked', err.message, jobId, e.retry, 'error');
}

/**
 * The first thing done for a ticket taken: dispatch its job or pick up the one it has.
 * Idempotent: it looks at the ticket's jobs first, so taking a ticket again never creates a
 * second job for work already under way. A cancelled job is replaced by a new one.
 */
async function begin(run: Run, e: Entry): Promise<void> {
  const { store, session } = run;
  const { ticketId, ticket } = e;
  const key = ticket.key;
  run.log(`ticket ${key} [${ticket.repo}] ${ticket.title}`);
  if (ticket.status === 'done') {
    out(run, e, 'done', 'the ticket is already done', null);
    return;
  }
  if (ticket.status !== 'open' && ticket.status !== 'in-progress') {
    out(run, e, 'refused', `the ticket is ${ticket.status}`, null);
    return;
  }

  // The unfinished job if there is one; else, for a ticket still in progress, its last job
  // unless that job was cancelled. An open ticket (never started, reopened by a person or by
  // cancelling its job) and an in-progress ticket whose last job was cancelled get a new job.
  const jobs = ticketJobs(store.db, ticketId);
  const last = ticket.status === 'in-progress' ? jobs.at(-1) : undefined;
  let job =
    jobs.find((j) => !TERMINAL_STATUSES.includes(j.status)) ??
    (last?.status === 'cancelled' ? undefined : last);
  // `orch do --fast` decides the mode of a job created for its own ticket, and nothing else.
  const fast = session.fast === true && session.ticket === ticketId;
  if (job === undefined) {
    // Seconds waited in a row for a checkout that did not answer Git, and how many waits.
    const waits = e.checkout;
    // Said once per repository, before its first job is created: a wrong base shows here.
    if (!run.basesSaid.has(ticket.repoPath)) {
      run.basesSaid.add(ticket.repoPath);
      const base = newJobBase(
        checkoutForJobs(jobCheckoutsOf(store), ticket.repo, ticket.repoPath).path,
      );
      if (base !== null) run.log(`  base: new jobs get ${describeBase(base)}`);
    }
    while (job === undefined) {
      run.assertOwned();
      try {
        job = dispatchJob(store, {
          ticket: ticketId,
          session: RUNNER_SESSION,
          cwd: ticket.repoPath,
          mode: fast ? 'fast' : 'full',
        }).job;
      } catch (err) {
        if (!(err instanceof OrchError)) throw err;
        // A slow Git answer is the machine's state, not the ticket's: keep the ticket, wait, and
        // dispatch it again (decision 2026-11-27-controller-waits-for-slow-git).
        if (err instanceof CheckoutTimeoutError) {
          const cw = run.checkoutWaits;
          const seconds =
            cw.backoffSeconds[Math.min(waits.waits, cw.backoffSeconds.length - 1)] ?? 0;
          if (waits.waited + seconds > cw.boundSeconds) {
            // A whole-queue run goes on with other repositories (`suspendedRepos`).
            const whole = wholeQueue(session);
            out(
              run,
              e,
              'blocked',
              whole
                ? `${err.message} Its repository is left alone for the rest of this session`
                : `${err.message} orch resume continues the session`,
              null,
              whole ? 'orch start, in a new session' : 'orch resume',
              CHECKOUT_TIMEOUT,
            );
            return;
          }
          const wait = {
            reason: 'the repository checkout to answer Git',
            until: new Date(Date.now() + seconds * 1000).toISOString(),
          };
          run.log(`  ticket ${key}: ${err.message} Waiting until ${wait.until}`);
          if (
            await waitOut(run, wait, seconds, { wait: 'checkout', ticket: ticketId, job: null })
          ) {
            out(
              run,
              e,
              'stopped',
              'stopped on request; nothing was dispatched',
              null,
              'orch resume',
            );
            return;
          }
          waits.waited += seconds;
          waits.waits += 1;
          const env = run.environment();
          if (env !== null) {
            out(run, e, 'blocked', env.reason, null, 'orch resume', env.code);
            return;
          }
          continue;
        }
        // Losing the claim to another process is an ordinary outcome: its job is the ticket's job.
        const other = showTicket(store, ticketId).ticket.activeJob;
        if (other !== null) {
          out(run, e, 'claimed', `job ${other} was created for it meanwhile`, other);
          return;
        }
        const bad = configProblem(store);
        if (bad !== null) out(run, e, 'blocked', bad, null, 'orch resume', 'bad-config');
        else out(run, e, 'refused', err.message, null);
        return;
      }
    }
    run.log(`  job ${job.id}: dispatched${job.mode === 'fast' ? ' (fast)' : ''}`);
  } else {
    run.log(`  job ${job.id}: found in ${job.stage}/${job.status}`);
    if (fast) {
      run.log(
        `  job ${job.id}: --fast applies only to a new job; this one continues in its recorded mode, ${job.mode}`,
      );
    }
  }
  e.retry = `orch do ${key} tries again; /factory ${job.id} continues the job by hand`;
  enter(run, e, job.id);
}

/** The job the entry drives, from its `InFlight` record: null until `begin` dispatched or found it. */
const jobOf = (run: Run, e: Entry): string | null =>
  inFlightOf(run.session, e.ticketId)?.jobId ?? null;

/**
 * The entry runs this job from here (its first, the same one reopened for a moved base, or a
 * re-land): named on the session record, due at once, with its launch budget started again. The
 * run's limit count is not: only a child's exit starts it again (`finishChild`), and outside a
 * streak of waits it is zero already.
 */
function enter(run: Run, e: Entry, jobId: string): void {
  e.merge = null;
  e.idle = 0;
  e.due = 0;
  const entry = inFlightOf(run.session, e.ticketId);
  if (entry !== undefined) entry.jobId = jobId;
  run.save();
}

/**
 * Where the entry's job is, read from its row: a result when the job is cancelled, waits for a
 * person, waits on another ticket, or a stop was requested; the start of a merge when it is
 * completed; the start of a `ci` visit (one lease, taken here and released by `endVisit`, unless
 * two tickets are in flight) when it waits for a verdict. Returns the row when the job needs a
 * Claude session instead.
 */
function place(run: Run, e: Entry, jobId: string): Job | null {
  const { store, session } = run;
  const key = e.ticket.key;
  if (run.stopNow()) {
    endStopped(run, e, jobId);
    return null;
  }
  const job = getJob(store.db, jobId);
  if (job.status === 'cancelled') {
    out(
      run,
      e,
      'blocked',
      `job ${jobId} was cancelled; its ticket was reopened`,
      jobId,
      `orch do ${key} runs it with a new job; orch ticket drop ${key} stops it for good`,
    );
    return null;
  }
  if (job.stage === 'needs-human') {
    out(
      run,
      e,
      'needs-human',
      `job ${jobId} waits for a person at ${job.returnStage ?? 'an unknown stage'}: ${blockedReason(store, jobId)}`,
      jobId,
      job.returnStage === 'spec'
        ? specResumeSteps(jobId, jobArtifactDir(jobId, store.paths), e.ticketId)
        : session.mode === 'queue'
          ? `decide it on the dashboard (orch ui): this orch start session takes it again; once it has ended, orch do ${key}`
          : `decide it on the dashboard (orch ui), then orch do ${key}`,
    );
    return null;
  }
  if (TERMINAL_STATUSES.includes(job.status)) {
    e.merge = { attempts: 0, waits: 0, retries: 0 };
    return null;
  }
  // Parked on another ticket, in any stage: no CI read, no child, until that ticket is done.
  const on = waitingOn(store.db, job);
  if (on.length > 0) {
    endBlocked(run, e, jobId, WAITING_ON_TICKET, waitLine(store, job, on));
    return null;
  }
  if (job.stage !== 'ci' || job.prUrl === null) return job;
  // With two tickets in flight each read claims on its own (`stepCi`), so a job with no child is
  // unheld between steps; a session with one keeps the visit-long lease it always had.
  const token = session.inFlight.length > 1 ? null : claimForCi(run, jobId);
  e.ci = { token, reads: 0, failures: 0, transient: 0, last: null, refusedBy: [], admitted: false };
  return null;
}

/** What the switching rule (`nextChild`) is told about a job, read from its row and ticket links. */
const slotEntry = (store: Store, job: Job): SlotEntry => ({
  jobId: job.id,
  terminal: TERMINAL_STATUSES.includes(job.status),
  needsHuman: job.stage === 'needs-human',
  waiting: waitingOn(store.db, job).length > 0,
  ciWithPr: job.stage === 'ci' && job.prUrl !== null,
});

/** What one `step` did, for tests (`RunOptions.onStep`). */
export interface StepTrace {
  ticketId: number;
  /** The kind of step: a `ci` visit's read, a merge call, or neither (the entry was only placed). */
  op: 'ci' | 'merge' | null;
  /** Seconds until the entry is due again; null when it has its result or needs a Claude session. */
  due: number | null;
}

/**
 * One step of an entry without the child slot: at most one `reconcileCi` read or one `mergeJob`
 * call, as the job's owner, after re-reading the job row; then the entry has its result, is due
 * again after `due` seconds, or needs a Claude session (its row is returned, and the loop gives it
 * the child slot). Nothing waits in here. Called by the loop, and through `stepOthers` on every
 * poll of a running child and of `waitOut`.
 */
function step(run: Run, e: Entry, at = Date.now()): Job | null {
  const jobId = jobOf(run, e);
  if (e.result !== null || jobId === null) return null;
  let needs: Job | null = null;
  let op: StepTrace['op'] = null;
  try {
    if (e.ci === null && e.merge === null) needs = place(run, e, jobId);
    if (e.ci !== null) {
      op = 'ci';
      stepCi(run, e, jobId, e.ci);
    } else if (e.merge !== null) {
      op = 'merge';
      stepMerge(run, e, jobId, e.merge);
    }
  } catch (err) {
    endFailed(run, e, jobId, err);
  }
  // Evidence only: when the need for a session arose. A step that found none saw the next arise.
  e.needAt = needs === null ? null : (e.needAt ?? at);
  if (needs === null) e.blind = false;
  // `place` returns a row only when it left the entry without a result.
  run.onStep?.({ ticketId: e.ticketId, op, due: needs !== null || hasResult(e) ? null : e.due });
  return needs;
}

/** Whether `out` gave the entry its result (a function, so no earlier check narrows it away). */
const hasResult = (e: Entry): boolean => e.result !== null;

/**
 * Every poll of a wait (the children while no slot is free, the limit wait, `waitOut`, `drain`)
 * calls this before it pauses `ms`: the entries without a child that no wait holds go on, each
 * stepped when due. With one entry in flight there is none. An entry that gets its result or
 * needs a session here waits for the loop's own turn: results are settled and child slots given
 * only there (`runLoop`), never during a wait.
 */
function stepOthers(run: Run, ms: number): void {
  for (const e of run.entries) {
    if (e.held || e.child !== null) continue;
    if (e.due <= 0) step(run, e);
    e.due -= ms / 1000;
  }
}

/** Whether the session runs the queue of every repository (`orch start` without one). */
function wholeQueue(session: RunnerSession): boolean {
  return session.mode === 'queue' && session.repo === null;
}

/**
 * Whether this result ends the session's run: `endsRun`'s answer, with its facts read from the
 * session record. "Just before" is the order of `session.results` (by end time, one entry per
 * ticket), and it counts only for the result that ended last: a later result means the run went on.
 */
function ends(session: RunnerSession, r: TicketResult): boolean {
  const i = session.results.indexOf(r);
  const before = i > 0 && i === session.results.length - 1 ? session.results[i - 1] : undefined;
  return endsRun(r.code, {
    wholeQueue: wholeQueue(session),
    transient: transientGitHubError(r.reason),
    afterClaudeFailure: before?.code === 'claude-failed' && before.ticketId !== r.ticketId,
  });
}

/**
 * Whether the queue passes this ticket over (until `retake` takes it again) and goes on: every
 * outcome but done and stopped, unless its result ends the run (`ends`, decision
 * 2026-11-30-narrowed-run-ending-outcomes).
 */
const passesOver = (session: RunnerSession, r: TicketResult): boolean =>
  r.outcome !== 'done' && r.outcome !== 'stopped' && !ends(session, r);

/**
 * The repositories a whole-queue session leaves alone: one of their tickets ended with a code
 * that concerns the repository (`REPO_ENDING_CODES`). Derived from the session's results, so it
 * holds across `orch resume`; only a new session tries the repository again.
 */
function suspendedRepos(session: RunnerSession): Suspended[] {
  if (!wholeQueue(session)) return [];
  const out = new Map<string, Suspended>();
  for (const r of session.results) {
    if (r.code !== undefined && REPO_ENDING_CODES.includes(r.code) && !out.has(r.repo)) {
      out.set(r.repo, { repo: r.repo, code: r.code, reason: r.reason });
    }
  }
  return [...out.values()];
}

/**
 * Whether the queue continues this in-progress ticket's job (decision
 * 2026-11-24-queue-resumes-stranded-tickets): active (pending, running, failed, or interrupted;
 * ticket 0305), not waiting for a person or on another ticket, and nobody holds a live lease on
 * it. Read from the job row and ticket links, never from events.
 */
export function stranded(store: Store, jobId: string | null): boolean {
  if (jobId === null) return false;
  const job = getJob(store.db, jobId);
  return (
    (job.status === 'pending' ||
      job.status === 'running' ||
      RESUMABLE_STATUSES.includes(job.status)) &&
    job.stage !== 'needs-human' &&
    job.stage !== 'completed' &&
    (job.ownerSession === null || leaseExpired(job, now())) &&
    waitingOn(store.db, job).length === 0
  );
}

/** A job's acceptance entries for its CI-verified head, the read every queue rule decides from. */
function ciEntries(store: Store, job: Job) {
  return acceptanceEntries(store.db, job, job.ciHead);
}

/**
 * The job the queue continues for this in-progress ticket, or null: its stranded active job, or,
 * with no unfinished job, a last job completed on an unmerged PR whose acceptance items a person
 * has all accepted (`acceptedUnmerged`, decision
 * 2026-12-07-queue-takes-accepted-unmerged-tickets), which `begin` hands to `mergeJob`. Read from
 * job rows, acceptance events, and artifact rows only.
 */
function resumeJobOf(store: Store, t: { id: number; activeJob: string | null }): string | null {
  if (t.activeJob !== null) return stranded(store, t.activeJob) ? t.activeJob : null;
  const last = ticketJobs(store.db, t.id).at(-1);
  if (last === undefined) return null;
  const entries = ciEntries(store, last);
  const items = { total: entries.length, unaccepted: unaccepted(entries).length };
  return acceptedUnmerged(last, items, now()) ? last.id : null;
}

/**
 * Whether `r` is its ticket's newest result in the session and a person answered its job after it
 * ended: a `job.resumed` carrying `to` (only a needs-human resume writes one) or an acceptance
 * accept, created after `r.endedAt` (decision 2026-12-24-an-answer-reopens-a-spent-budget). The
 * next result ends later, so one answer counts once. False for a record without `endedAt`.
 */
function answeredAfter(store: Store, session: RunnerSession, r: TicketResult): boolean {
  const { endedAt, jobId } = r;
  if (endedAt === undefined || jobId === null) return false;
  const i = session.results.indexOf(r);
  const newer = session.results.some(
    (x, j) => j !== i && x.ticketId === r.ticketId && (j > i || (x.endedAt ?? '') > endedAt),
  );
  if (newer) return false;
  const after = Date.parse(endedAt);
  return eventsOfTypes(store.db, jobId, ['job.resumed', 'acceptance.decided']).some(
    (e) =>
      Date.parse(e.createdAt) > after &&
      (e.type === 'job.resumed'
        ? typeof e.payload['to'] === 'string'
        : e.payload['decision'] === 'accept'),
  );
}

interface PassedEntry {
  ticketId: number;
  jobId: string | null;
  facts: PassedOver;
}

/**
 * The session's passed-over tickets with the facts `retake` and `waitsFor` decide from, in the
 * order they ended (skips last); a suspended repository's are left out. Facts come from the job
 * row, its ticket links, the session record, and the merge configuration only: never GitHub or Git.
 */
function passedOver(store: Store, session: RunnerSession): PassedEntry[] {
  const at = now();
  const jobFacts = (jobId: string | null): PassedOver['job'] => {
    if (jobId === null) return null;
    const job = getJob(store.db, jobId); // job rows are never deleted
    const deps = waitingOn(store.db, job);
    return {
      ...job,
      waits: deps.length > 0,
      dependencyLeased: deps.some((id) => {
        const active = activeJobOf(store.db, id);
        if (active === null) return false;
        const j = getJob(store.db, active);
        return j.ownerSession !== null && !leaseExpired(j, at);
      }),
      unaccepted: unaccepted(ciEntries(store, job)).length,
    };
  };
  const suspended = new Set(suspendedRepos(session).map((s) => s.repo));
  return [
    ...session.results.flatMap((r, i) => {
      if (!passesOver(session, r) || suspended.has(r.repo)) return [];
      const later = session.results.slice(i + 1);
      const { endedAt } = r;
      const ended = endedAt !== undefined;
      const facts: PassedOver = {
        outcome: r.outcome,
        code: r.code,
        attempts: attemptsOf(session, r.ticketId),
        answeredAfter: answeredAfter(store, session, r),
        endedAfter: later.length > 0,
        doneAfter: later.some((x) => x.outcome === 'done'),
        ageSeconds: ended ? (Date.parse(at) - Date.parse(endedAt)) / 1000 : null,
        ended: ended ? { prState: r.prState ?? null, ciHead: r.ciHead ?? null } : null,
        job: jobFacts(r.jobId),
        mergeAuthorized: mergeAuthorized(store, r.repo),
        now: at,
      };
      return [{ ticketId: r.ticketId, jobId: r.jobId, facts }];
    }),
    ...session.skipped.flatMap((s) => {
      const { repo } = showTicket(store, s.ticketId).ticket;
      if (suspended.has(repo)) return [];
      const facts: PassedOver = {
        outcome: SKIPPED,
        attempts: attemptsOf(session, s.ticketId),
        answeredAfter: false,
        endedAfter: false,
        doneAfter: false,
        ageSeconds: null,
        ended: null,
        job: null,
        mergeAuthorized: mergeAuthorized(store, repo),
        now: at,
      };
      return [{ ticketId: s.ticketId, jobId: null, facts }];
    }),
  ];
}

/**
 * The first passed-over ticket the retake rule (`retake`) takes now, with its answer; null when
 * none. A ticket in flight is never taken again.
 */
export function nextRetake(
  store: Store,
  session: RunnerSession,
  ciWaitSeconds: number | undefined,
): { ticketId: number; reason: string } | null {
  for (const { ticketId, facts } of passedOver(store, session)) {
    if (inFlightOf(session, ticketId) !== undefined) continue;
    const answer = retake(facts, ciWaitSeconds);
    if (answer.retake) return { ticketId, reason: answer.reason };
  }
  return null;
}

const CI_CODES: readonly string[] = ['ci-pending', BASE_FAILING];

/**
 * One CI observation of each passed-over `ci-pending` or `base-failing` job that is in ci,
 * unheld, and has attempts left: the empty-queue wait's read, since `retake` reads rows only.
 * Each is read as the job's owner through `reconcileCi` and released after; a read may act
 * (complete, rework, escalate), and spends no attempt. Returns the shortest wait a read named,
 * or null. A read that fails is logged and changes nothing.
 */
function observeCi(run: Run): number | null {
  const { store } = run;
  let tick: number | null = null;
  for (const { jobId, facts } of passedOver(store, run.session)) {
    const code = codeOf(facts);
    const job = facts.job;
    if (jobId === null || job === null || !CI_CODES.includes(code)) continue;
    if (budgetSpent(facts)) continue;
    if (job.stage !== 'ci' || job.status === 'cancelled') continue;
    if (job.ownerSession !== null && !leaseExpired(job, facts.now)) continue;
    run.assertOwned();
    let token: string | undefined;
    try {
      ({ token } = resumeFactoryJob(store, jobId, {
        session: RUNNER_SESSION,
        source: 'controller',
      }));
      const auth = { token };
      if (getJob(store.db, jobId).status !== 'running') {
        transitionGuarded(store, jobId, 'start', auth);
      }
      const r = reconcileCi(store, jobId, auth);
      run.log(`  ci (${jobId}): ${r.action}: ${r.reason}`);
      if (r.waitSeconds !== null) tick = Math.min(tick ?? r.waitSeconds, r.waitSeconds);
    } catch (err) {
      // A lost lock is never swallowed; any refusal of the read leaves the job as it is.
      if (err instanceof LostLockError || !(err instanceof OrchError)) throw err;
      run.log(`  ci (${jobId}): could not be read (${err.message})`);
    } finally {
      if (token !== undefined) releaseIfHeld(run, jobId, token);
    }
  }
  return tick;
}

/**
 * What the empty queue waits for: the first passed-over ticket `waitsFor` names, then the first
 * blocked ticket in scope the queue could take whose checkout did not answer Git (`checkoutWait`),
 * with how many more; null when every one waits for a person or will not change by itself.
 */
function queueWait(store: Store, session: RunnerSession): string | null {
  const passedWaits = passedOver(store, session).flatMap(({ ticketId, jobId, facts }) => {
    // The newest observation of the head that says what CI did: a PR status read records none.
    const head = facts.job?.ciHead ?? null;
    const last = (jobId === null ? [] : listEvents(store.db, jobId, 1000))
      .filter((e) => isObservation(e, head))
      .at(-1)?.payload['outcome'];
    const what = waitsFor({ ...facts, ciOutcome: typeof last === 'string' ? last : null });
    return what === null ? [] : [`${what} for ticket ${ticketKey(ticketId)}`];
  });
  const { open, scope } = takeable(session);
  const checkoutWaits = listTickets(store, { view: 'blocked', status: 'open', ...scope })
    .tickets.filter(open)
    .flatMap((t) => {
      const what = checkoutWait(t.blockedBy);
      return what === null ? [] : [`${what} for ticket ${t.key}`];
    });
  const waits = [...passedWaits, ...checkoutWaits];
  const [first] = waits;
  if (first === undefined) return null;
  return waits.length > 1 ? `${first} (and ${String(waits.length - 1)} more)` : first;
}

/**
 * Which tickets the queue may take: not passed over, not in flight, not of a suspended repository,
 * and in the session's scope (the `listTickets` filter).
 */
function takeable(session: RunnerSession) {
  // Results hold one entry per ticket.
  const passed = new Set([
    ...session.skipped.map((s) => s.ticketId),
    ...session.results.filter((r) => passesOver(session, r)).map((r) => r.ticketId),
  ]);
  // A suspended repository's tickets are neither resumed nor started (`suspendedRepos`).
  const suspended = new Set(suspendedRepos(session).map((s) => s.repo));
  const open = (t: { id: number; repo: string }): boolean =>
    !passed.has(t.id) && !suspended.has(t.repo) && inFlightOf(session, t.id) === undefined;
  const scope = session.repo === null ? {} : { repo: session.repo };
  return { passed, open, scope };
}

/**
 * The queue's next ticket after the retake rule: the best in-progress one it continues (`resume`,
 * with its job `resumeJob` from `resumeJobOf`), else the best ready one, both undefined when none.
 * Passed-over tickets (`passed`) stay passed over for the session, across `orch resume` too, until
 * the retake rule takes them again; a suspended repository's tickets and the tickets in flight are
 * never returned.
 */
export function queueNext(store: Store, session: RunnerSession) {
  const { passed, open, scope } = takeable(session);
  // `orderTickets` ranks open tickets only, so the in-progress ones are ranked as if open.
  const inProgress = listTickets(store, { view: 'all', status: 'in-progress', ...scope }).tickets;
  for (const t of orderTickets(inProgress.map((x) => ({ ...x, status: 'open' as const })))) {
    const resumeJob = open(t) ? resumeJobOf(store, t) : null;
    if (resumeJob !== null) return { passed, resume: t, resumeJob, next: t };
  }
  // Beside a ticket in flight, independent work first (`preferIndependent`); it only reorders.
  const ready = listTickets(store, { view: 'ready', ...scope }).tickets.filter(open);
  // Nothing to reorder: no Git read, no body.
  if (ready.length < 2 || session.inFlight.length === 0) return { passed, next: ready[0] };
  const inFlight = session.inFlight.map((e) => ({
    ...showTicket(store, e.ticketId).ticket,
    // The files its job has changed so far; a read that fails names none.
    changed: e.jobId === null ? [] : changedFiles(getJob(store.db, e.jobId)),
  }));
  const withBody = ready.map((t) => ({ ...t, body: showTicket(store, t.id).ticket.body }));
  const preferred = preferIndependent(withBody, inFlight);
  const next = preferred ? ready[withBody.indexOf(preferred.chosen)] : undefined;
  return { passed, next, outOfOrder: preferred?.note };
}

/**
 * Take a ticket: it is in flight from here (counted as an attempt unless `orch resume` continues
 * it), and `begin` dispatches its job or finds the one it has. The queue takes one at a time:
 * only the entries of the record `orch resume` continues (`first`) join another in flight, and a
 * further ticket only by admission (`admitting`), under a run whose `maxJobsInFlight` is above 1.
 */
async function take(
  run: Run,
  ticketId: number,
  pick: InFlight['pick'],
  how: Entry['how'],
  counted = true,
  why: { admitted?: boolean; reason?: string; outOfOrder?: OutOfOrder | null | undefined } = {},
): Promise<void> {
  const { store, session } = run;
  if (how !== 'first' && run.entries.length >= run.maxJobsInFlight) {
    throw new Error('unreachable: the queue takes a ticket only below maxJobsInFlight');
  }
  // Taken: the ticket is in flight, its job not known yet (`begin` names it).
  const taken: InFlight = { ticketId, pick, jobId: null };
  session.inFlight = inFlightOf(session, ticketId)
    ? session.inFlight.map((e) => (e.ticketId === ticketId ? taken : e))
    : [...session.inFlight, taken];
  if (counted) {
    session.attempts = {
      ...session.attempts,
      [String(ticketId)]: attemptsOf(session, ticketId) + 1,
    };
  }
  run.save();
  run.record({
    kind: 'take',
    ticket: ticketId,
    how,
    pick,
    admitted: why.admitted === true,
    reason: why.reason ?? null,
    outOfOrder: why.outOfOrder ?? null,
  });
  // Admitted beside a job in a `ci` visit: its visit-long lease goes back, and the visit goes on
  // per read (`stepCi`), so that job is unheld between steps (docs/ci-overlap.md). Marked here,
  // before `begin`, whose waits may end that visit.
  if (how !== 'first') {
    for (const o of run.entries) {
      if (o.ci) o.ci.admitted = true;
      const jobId = jobOf(run, o);
      if (o.ci?.token == null || jobId === null) continue;
      releaseIfHeld(run, jobId, o.ci.token);
      o.ci.token = null;
    }
  }
  const mark = mailWatermark(store);
  const e: Entry = {
    ticketId,
    how,
    mark,
    ticket: showTicket(store, ticketId).ticket,
    retry: '',
    relands: 0,
    idle: 0,
    needAt: null,
    blind: !counted,
    ci: null,
    merge: null,
    checkout: { waited: 0, waits: 0 },
    due: 0,
    result: null,
    child: null,
    held: true,
  };
  run.entries.push(e);
  // Its dispatch holds the loop: `stepOthers` leaves it out until `begin` returned.
  try {
    await begin(run, e);
  } finally {
    e.held = false;
  }
}

/**
 * An entry whose result is known leaves the loop: the mail report, the result on the session
 * record, and its removal from the list, in that order. A result that ends the run for good
 * (not resumably) takes every other entry with it, in the same write: each is recorded `blocked`
 * with the same code (`out`: a `runner.stopped` event, its job released and otherwise left as it
 * is, a stranded in-progress ticket for the next `orch start`), so no entry is left without one.
 * Their live children are ended first, the way `orch stop` ends them.
 */
async function settle(run: Run, e: Entry, ran: TicketResult): Promise<TicketResult> {
  const { store, session } = run;
  run.assertOwned();
  await reportJobMail(store, e.mark);
  // The snapshot the retake rule compares with later (`nextRetake`).
  const stamped = (r: TicketResult): TicketResult => {
    const job = r.jobId === null ? null : getJob(store.db, r.jobId);
    return { ...r, endedAt: now(), prState: job?.prState ?? null, ciHead: job?.ciHead ?? null };
  };
  const result = stamped(ran);
  session.results = [...session.results.filter((r) => r.ticketId !== e.ticketId), result];
  const ending = result.outcome !== 'done' && result.outcome !== 'stopped' && ends(session, result);
  // A stopped ticket, or one that ended the run resumably, stays in flight with every other
  // entry, for `orch resume`; a whole-queue `checkout-timeout` suspends its repository instead.
  if (result.outcome !== 'stopped' && !(ending && resumable(result.code))) {
    if (ending) {
      await killChildren(run, '  claude: stopping: the session ended', true);
      reap(run);
    }
    const leaving = ending ? [...run.entries] : [e];
    const others: TicketResult[] = [];
    for (const o of leaving) {
      if (o === e) continue;
      endVisit(run, o);
      if (o.result === null) {
        const code = result.code ?? result.outcome;
        const reason = `the session ended on ticket ${e.ticket.key}: ${result.reason}`;
        out(run, o, 'blocked', reason, jobOf(run, o), 'orch start continues it', code);
      }
      await reportJobMail(store, o.mark);
      if (o.result !== null) others.push(stamped(o.result));
    }
    const gone = new Set(leaving.map((x) => x.ticketId));
    // The ending result stays last: `ends` reads the one just before it.
    session.results = [...session.results.filter((r) => !gone.has(r.ticketId)), ...others, result];
    session.inFlight = session.inFlight.filter((x) => !gone.has(x.ticketId));
    run.entries = run.entries.filter((x) => !leaving.includes(x) || x === e);
  }
  run.save();
  run.entries = run.entries.filter((x) => x !== e);
  return result;
}

/**
 * Take the queue's next ticket by its existing selection: a passed-over ticket the retake rule
 * takes again (`nextRetake`; taken directly, the way `orch do` would, so a completed job goes
 * straight to `mergeJob`), else an in-progress ticket the queue continues (`resumeJobOf`), else
 * the best ready one (`queueNext`). Null once one was taken; else the passed-over tickets, for the
 * empty queue's reason. `admitted`: it joins a ticket in flight (`admitting`), and the log says so.
 */
async function takeNext(
  run: Run,
  ciWaitSeconds: number | undefined,
  admitted = false,
): Promise<Set<number> | null> {
  const { store, session } = run;
  const as = admitted ? ' (admitted while a job waits for CI)' : '';
  const again = nextRetake(store, session, ciWaitSeconds);
  if (again !== null) {
    run.log(`ticket ${ticketKey(again.ticketId)} taken again${as}: ${again.reason}`);
    session.skipped = session.skipped.filter((s) => s.ticketId !== again.ticketId);
    await take(run, again.ticketId, 'resume', 'again', true, { admitted, reason: again.reason });
    return null;
  }
  const { passed, resumeJob, next, outOfOrder } = queueNext(store, session);
  if (next === undefined) return passed;
  if (outOfOrder) {
    run.log(`ticket ${outOfOrderLine(outOfOrder)}`);
    // Saved by `take`, with the ticket it is about.
    session.outOfOrder = [...(session.outOfOrder ?? []), outOfOrder];
  }
  run.log(
    resumeJob === undefined
      ? `ticket ${next.key}: new from ready${as}`
      : `ticket ${next.key}: resuming in-progress job ${resumeJob}${as}`,
  );
  await take(run, next.id, resumeJob === undefined ? 'ready' : 'resume', 'next', true, {
    admitted,
    outOfOrder,
  });
  return null;
}

/**
 * Whether the admission rule (`admits`) lets the loop take a further ticket now, from the facts
 * of this run (docs/parallel-children.md "Admission"): an entry with a live child is exempt, and
 * every other one must be waiting for a CI verdict. The environment check and the read of the
 * jobs' reopens run only once every cheaper fact holds. The check is not a stop: `run.halted` is
 * left as it was. A run that may hold one reads nothing. The first condition that failed is kept
 * on the `ci` visit of every entry that has one, for `endVisit`; one that reads no entry
 * (`setting`, `repoQueue`, `inFlight`) on the first entry's only.
 */
function admitting(run: Run): boolean {
  if (run.maxJobsInFlight === 1) return false;
  const { store, session } = run;
  const childless = run.entries
    .filter((e) => e.child === null)
    .map((e) => {
      const jobId = jobOf(run, e);
      return { job: jobId === null ? null : getJob(store.db, jobId), lastCi: e.ci?.last ?? null };
    });
  const [first, ...others] = childless;
  const facts: AdmissionFacts = {
    setting: run.maxJobsInFlight,
    repoQueue: session.mode === 'queue' && session.repo !== null,
    inFlight: run.entries.length,
    job: first?.job ?? null,
    lastCi: first?.lastCi ?? null,
    others,
    allHaveChild: first === undefined,
    childAlive: liveChildren(run).length >= run.maxChildren,
    waiting: session.wait !== null,
    stop: {
      next: stopRequests(store.paths, run.slot).next,
      get now() {
        return run.stopNow();
      },
    },
    get environmentOk() {
      return run.environmentBlock() === null;
    },
    // A job orch's own merge reopened is still in flight: nothing more that could merge under it.
    get reopened() {
      return session.inFlight.some(
        (e) => e.jobId !== null && baseReopens(store.db, e.jobId).expected > 0,
      );
    },
  };
  const refusal = admissionRefusal(facts);
  // A refusal that reads no entry (the session is full, or not one that admits) stays on the
  // first entry's visit, as decision 2026-12-04-controller-records-waits-and-admission reads it.
  const ofSession = refusal === 'setting' || refusal === 'repoQueue' || refusal === 'inFlight';
  if (refusal !== null) {
    for (const e of ofSession ? run.entries.slice(0, 1) : run.entries) refused(e, refusal);
  }
  return refusal === null;
}

/** Keep why admission did not happen on the entry's `ci` visit, once per distinct reason. */
function refused(e: Entry, why: string): void {
  if (e.ci && !e.ci.refusedBy.includes(why)) e.ci.refusedBy.push(why);
}

/**
 * The controller's one loop, for `orch start`, `orch do`, and `orch resume`. With nothing in
 * flight it takes a ticket: first `firsts` (`orch do`'s ticket, or what `orch resume` continues),
 * then the queue's choice: a passed-over ticket the retake rule takes again (`nextRetake`), else
 * an in-progress ticket the queue continues (`resumeJobOf`), else the best ready one. With a
 * ticket in flight it steps it when due (`step`), gives it a child slot when it needs a Claude
 * session (`launchJob`), and waits until it is due again: the only wait between two CI reads or
 * two merge calls. A ticket that could not be finished stays passed over (`passesOver`); its
 * dependents are not ready until it is done. Returns why the run ended, or null when `orch stop`
 * interrupted it.
 *
 * A child is started and not awaited (docs/parallel-children.md): each pass first answers the
 * children that exited (`reap`). While no slot is free (always, with a child alive at a limit of
 * one) or a limit or outage wait is under way, a pass is one poll: the entries without a child
 * are stepped (`stepOthers`), and nothing is settled, taken, or launched. Otherwise it is the
 * loop's own turn: results are settled, tickets taken, and free slots given by the slot rule
 * (`childSlots`). The run never returns or throws leaving a child of its own alive.
 */
async function runLoop(
  run: Run,
  firsts: readonly Pick<InFlight, 'ticketId' | 'pick'>[],
  counted: boolean,
  ciWaitSeconds: number | undefined,
): Promise<string | null> {
  const { store, session } = run;
  const queued = [...firsts];
  // The empty-queue wait in a row: seconds waited, and when its budget ends. A take resets it.
  let waited = 0;
  let until: string | null = null;
  // Its `wait` lines: one start at its first tick and one end, however many ticks it takes.
  let queueWaitEnds: ((outcome: WaitOutcome) => void) | null = null;
  const endQueueWait = (outcome: WaitOutcome) => {
    queueWaitEnds?.(outcome);
    queueWaitEnds = null;
  };
  // The run ends for `reason` (null: stopped) once its live children reached their own exit.
  const end = async (reason: string | null) => ((await drain(run)) ? null : reason);
  try {
    for (;;) {
      reap(run);
      // `orch stop` ends every child, and each is waited for; its entry is then `stopped`.
      if (liveChildren(run).length > 0 && run.stopNow()) {
        await killChildren(run, '  claude: stopping on request');
        continue;
      }
      const limitWait = run.limitWait;
      if (limitWait !== null || liveChildren(run).length >= run.maxChildren) {
        let ms = run.pollMs;
        if (limitWait !== null) {
          if (stopAsked(run)) {
            endLimitWait(run, 'stopped');
            continue;
          }
          if (limitWait.left <= 0) {
            endLimitWait(run, 'elapsed');
            continue;
          }
          ms = Math.min(limitWait.left, run.pollMs);
        }
        stepOthers(run, ms);
        // A poll a child's exit cut short is not counted against the wait.
        if ((await tick(run, ms)) && limitWait !== null) limitWait.left -= run.pollMs;
        continue;
      }
      for (const e of [...run.entries]) {
        if (e.result === null) continue;
        const key = ticketKey(e.ticketId);
        const r = await settle(run, e, e.result);
        if (r.outcome === 'stopped') return await end(null);
        if (
          (e.how === 'first' && session.mode === 'ticket') ||
          (r.outcome !== 'done' && !passesOver(session, r))
        ) {
          return await end(`ticket ${key} is ${r.outcome}: ${r.reason}`);
        }
        if (e.how === 'next' && r.outcome !== 'done') {
          run.log(`ticket ${key} passed over: ${r.code ?? r.outcome}`);
        }
        // The queue is not started on a halted run (`environment`).
        if (e.how === 'first' && queued.length === 0 && run.halted !== null) {
          return await end(run.halted.reason);
        }
      }
      // Every entry `orch resume` continues is taken before any is stepped, in admission order.
      const first = queued.shift();
      if (first !== undefined) {
        await take(run, first.ticketId, first.pick, 'first', counted);
        continue;
      }
      if (run.entries.length === 0) {
        if (run.stopNow()) {
          endQueueWait('stopped');
          return null;
        }
        if (stopRequests(store.paths, run.slot).next) {
          endQueueWait('stopped');
          return 'stopped after the current ticket (orch stop next)';
        }
        // Before any ticket is taken.
        const env = run.environment();
        if (env !== null) {
          endQueueWait('halted');
          return env.reason;
        }
        const passed = await takeNext(run, ciWaitSeconds);
        if (passed === null) {
          endQueueWait('taken');
          waited = 0;
          until = null;
          continue;
        }
        const human = session.results.filter((r) => r.outcome === 'needs-human').length;
        const over = passed.size - human;
        const end =
          over > 0
            ? `no ready ticket is left that can be started (${String(over)} passed over)`
            : 'no ready ticket is left';
        const reason = human > 0 ? `${end} (${String(human)} waits for a person)` : end;
        // Before ending: what is passed over may become workable without a person (decision
        // 2026-12-01-controller-waits-for-self-clearing-work). One CI read per evaluation.
        const tick = observeCi(run);
        if (nextRetake(store, session, ciWaitSeconds) !== null) continue;
        const waiting = queueWait(store, session);
        if (waiting === null) {
          endQueueWait('nothing-to-wait-for');
          return reason;
        }
        const { boundSeconds, tickSeconds } = run.queueWaits;
        if (waited >= boundSeconds) {
          endQueueWait('bound');
          return `${reason}; waited ${String(Math.round(waited / 60))} min for ${waiting}`;
        }
        const seconds = Math.min(tick ?? tickSeconds, boundSeconds - waited);
        until ??= new Date(Date.now() + (boundSeconds - waited) * 1000).toISOString();
        if (waited === 0) run.log(`waiting for ${waiting} until ${until} at the latest`);
        // Once per wait in a row, also when a tick of no seconds leaves `waited` at 0.
        queueWaitEnds ??= waitStarted(
          run,
          { wait: 'queue', ticket: null, job: null },
          { reason: waiting, until },
        );
        // A stop ends it; the top of the loop answers it, and checks the environment after a tick.
        await waitOut(run, { reason: waiting, until }, seconds);
        waited += seconds;
        continue;
      }
      // Step every entry without a child that is due; then the free child slots go to those
      // that need a Claude session, by the slot rule. Started, not awaited: the next pass polls.
      const needing: (SlotEntry & { e: Entry; job: Job })[] = [];
      const at = Date.now();
      for (const e of run.entries) {
        if (e.result !== null || e.child !== null || e.due > 0) continue;
        const job = step(run, e, at);
        if (job === null) continue;
        needing.push({ ...slotEntry(store, job), needAt: e.blind ? null : e.needAt, e, job });
      }
      // A result is settled before a slot is given: it may have ended the run. `run.exited`
      // holds for the pass that does choose.
      if (run.entries.some((e) => e.result !== null)) continue;
      const free = run.maxChildren - liveChildren(run).length;
      const chosen = childSlots(needing, run.exited, free);
      run.exited = [];
      if (chosen.length > 0) {
        for (const next of chosen) {
          launchJob(run, next.e, next.job, at);
          // A launch that ended its ticket instead (a budget, the environment) is settled before
          // another child starts: it may have ended the run.
          if (next.e.result !== null) break;
        }
        continue;
      }
      // Admission: while every job without a child waits for its verdict and a child slot is
      // free, a further ticket may be taken.
      if (admitting(run)) {
        if ((await takeNext(run, ciWaitSeconds, true)) === null) continue;
        for (const e of run.entries) refused(e, 'no-ticket');
      }
      // Children run and a slot is free: one poll, as while none is free.
      if (liveChildren(run).length > 0) {
        await tick(run, run.pollMs);
        for (const e of run.entries) if (e.child === null) e.due -= run.pollMs / 1000;
        continue;
      }
      // Count down to the earliest due entry as `run.wait` always did: in `pollMs` slices, ended
      // early only by a stop-now request, which the entry's next step answers.
      const seconds = Math.max(0, Math.min(...run.entries.map((e) => e.due)));
      await run.wait(seconds);
      for (const e of run.entries) e.due -= seconds;
    }
  } catch (err) {
    // A lost lock, like any error that ends the loop, ends every child the way a stop request
    // does, and the error goes up once all have exited. Nothing is recorded: after a lost lock
    // the record belongs to the controller that took over.
    await killChildren(
      run,
      err instanceof LostLockError
        ? '  claude: stopping: another controller took the lock'
        : '  claude: stopping: the controller failed',
    );
    throw err;
  } finally {
    // An error during a limit wait leaves it on the record: cleared, with no end line.
    if (run.limitWait !== null) {
      run.limitWait = null;
      session.wait = null;
      if (run.owned()) run.save();
    }
    // Only an error leaves a `ci` visit open: its lease goes back unless the lock was lost.
    for (const e of run.entries) endVisit(run, e);
  }
}

/** What a merged ticket's result job has on record: never estimated, never a second head lookup. */
function mergedTicket(store: Store, r: TicketResult & { jobId: string }): MergedTicket {
  const commit = mergeEvidence(store.db, r.jobId)?.['mergeCommit'];
  return {
    ticketId: r.ticketId,
    title: r.title,
    jobId: r.jobId,
    head: mergedHead(store, r.jobId),
    mergeCommit: typeof commit === 'string' ? commit : null,
    prUrl: getJob(store.db, r.jobId).prUrl,
    seconds: jobSeconds(store, r.jobId),
    tokens: jobTokens(store, r.jobId),
  };
}

function summarize(
  store: Store,
  session: RunnerSession,
  reason: string,
  stopped: boolean,
): RunSummary {
  const count = (...o: TicketOutcome[]) =>
    session.results.filter((r) => o.includes(r.outcome)).length;
  return {
    reason,
    stopped,
    interrupted: false,
    attempted: session.results.length,
    completed: count('done'),
    blocked: count('blocked', 'needs-human', 'refused'),
    relands: session.results.reduce((n, r) => n + r.relands, 0),
    elapsedSeconds: Math.round((Date.now() - Date.parse(session.startedAt)) / 1000),
    tickets: session.results,
    skipped: session.skipped,
    outOfOrder: session.outOfOrder ?? [],
    merged: session.results
      .filter(
        (r): r is TicketResult & { jobId: string } => r.outcome === 'done' && r.jobId !== null,
      )
      .map((r) => mergedTicket(store, r)),
    waiting: waitingOf(store, session.results),
    spent: session.results.flatMap((r) => {
      const attempts = attemptsOf(session, r.ticketId);
      return passesOver(session, r) &&
        budgetSpent({ ...r, attempts, answeredAfter: answeredAfter(store, session, r) })
        ? [{ ticketId: r.ticketId, attempts }]
        : [];
    }),
    suspended: suspendedRepos(session),
    questions: questionsOf(store, session.mode === 'queue' ? session.repo : null),
  };
}

/** The waiting jobs among `results`, once per job. */
function waitingOf(
  store: Store,
  results: readonly Pick<TicketResult, 'ticketId' | 'jobId'>[],
  drift?: StatusReads['drift'],
): WaitingJob[] {
  const seen = new Set<string>();
  const out: WaitingJob[] = [];
  for (const r of results) {
    if (r.jobId === null || seen.has(r.jobId)) continue;
    seen.add(r.jobId);
    const w = waitingJob(store, r.ticketId, r.jobId, drift);
    if (w !== null) out.push(w);
  }
  return out;
}

/** At most one lease renewal attempt per job in this long (ticket 0177). */
export const LEASE_RENEW_EVERY_MS = 3 * 60_000;

/**
 * The heartbeat's memory, for one child's job, of its last renewal attempt and of the child that
 * was refused one.
 */
export interface LeaseKeep {
  at: number;
  refused: RunnerChild | null;
}

/**
 * While a child of the controller runs, keep its job's lease live (ticket 0177): a long foreground
 * subagent runs no `orch` command, so nothing else renews it. Only a job `orch-runner` holds,
 * renewed as the row's current owner at its revision, so a claim landing in between fails with
 * exit 4 instead of being overwritten; that refusal ends renewals for this child. Called once per
 * recorded child, each with its own `keep`. Never throws.
 */
function keepChildLease(
  store: Store,
  child: RunnerChild,
  keep: LeaseKeep,
  log: (line: string) => void,
  at = Date.now(),
): void {
  if (keep.refused === child) return;
  const { jobId } = child;
  if (at - keep.at < LEASE_RENEW_EVERY_MS) return;
  try {
    const job = getJob(store.db, jobId);
    if (job.ownerSession !== RUNNER_SESSION || job.leaseExpiresAt === null) return;
    if (Date.parse(job.leaseExpiresAt) - at > (job.leaseMinutes * 60_000) / 2) return;
    keep.at = at;
    renewLease(store, jobId, { token: job.ownerToken ?? undefined, expectRevision: job.revision });
  } catch (err) {
    keep.at = at;
    if (err instanceof OwnershipError) keep.refused = child;
    try {
      log(`  job ${jobId}: lease not renewed: ${err instanceof Error ? err.message : String(err)}`);
    } catch {
      // the heartbeat never throws
    }
  }
}

/** The heartbeat's keeps, one per child's job. */
export type LeaseKeeps = Map<string, LeaseKeep>;

/**
 * The heartbeat step: `keepChildLease` for each recorded child, each with the keep of its own
 * job, so a refusal and the renewal clock of one never reach another. Never throws.
 */
export function keepChildLeases(
  store: Store,
  session: RunnerSession,
  keeps: LeaseKeeps,
  log: (line: string) => void,
  at = Date.now(),
): void {
  for (const child of session.children) {
    let keep = keeps.get(child.jobId);
    if (keep === undefined) keeps.set(child.jobId, (keep = { at: 0, refused: null }));
    keepChildLease(store, child, keep, log, at);
  }
}

/**
 * The session's `maxJobsInFlight` and `maxChildren` and whether the user's settings are ignored
 * (`inFlightSetting`): the settings for the repository of a repository-scoped queue session (by
 * its scope's identity), else 1 and 1. A `factory.json` that does not load is no setting here;
 * the run's `environment` check stops on it.
 */
function maxJobsInFlight(store: Store, session: RunnerSession): InFlightSetting {
  try {
    const config = loadConfig(store);
    return inFlightSetting(session, config.maxJobsInFlight, config.maxChildren);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return inFlightSetting(session, {});
  }
}

/**
 * Run the session to its end as the lock holder; `resuming` continues the ticket in flight, and
 * `handoff` says a rebuilt controller's `handOff` started this resume.
 */
async function drive(
  store: Store,
  lock: RunnerLock,
  session: RunnerSession,
  resuming: boolean,
  opts: RunOptions,
  slot: string | undefined,
  handoff = false,
): Promise<RunSummary> {
  const paths = store.paths;
  const pause = opts.sleep ?? ((ms: number) => delay(ms, undefined, { ref: true }));
  const write = () => {
    session.beatAt = now();
    writeSession(paths, session, slot);
  };
  // The build this process's code came from; null (no stamp) turns the check off.
  const build = opts.build ?? buildStamp;
  const builtAt = build();
  const buildCommit = stampCommit(builtAt);
  // ponytail: a starter can take the next generation between a check and the write after it;
  // the next check stops this controller. Closing that gap needs a real mutex (a lock redesign).
  const inFlight = maxJobsInFlight(store, session);
  let unrecorded = false;
  const run: Run = {
    store,
    session,
    slot,
    launch: opts.launch ?? launchClaude,
    log: opts.log ?? (() => undefined),
    pollMs: opts.pollMs ?? POLL_MS,
    ciMaxPolls: opts.ciMaxPolls ?? CI_MAX_POLLS,
    githubBackoff: opts.githubBackoff ?? GITHUB_BACKOFF_SECONDS,
    limitWaits: { ...LIMIT_WAITS, ...opts.limitWaits },
    checkoutWaits: { ...CHECKOUT_WAITS, ...opts.checkoutWaits },
    queueWaits: { ...QUEUE_WAITS, ...opts.queueWaits },
    limits: [],
    buildCommit,
    basesSaid: new Set(),
    owned: () => lock.owned(),
    assertOwned: () => {
      if (!lock.owned()) throw new LostLockError(slotPid(paths, slot));
    },
    save: () => {
      run.assertOwned();
      write();
    },
    record: (evidence) => {
      if (appendSessionEvidence(paths, slot, lock, session, evidence) || unrecorded) return;
      // Said once: a log that cannot be written fails every line the same way.
      unrecorded = true;
      run.log('  session log: evidence lines are not being appended');
    },
    stopNow: () => {
      run.assertOwned();
      return opts.signal?.aborted === true || stopRequests(paths, slot).now;
    },
    pause,
    wait: async (seconds) => {
      for (let left = seconds * 1000; left > 0 && !run.stopNow(); left -= run.pollMs) {
        await pause(Math.min(left, run.pollMs));
      }
    },
    environmentBlock: () => {
      // A rebuilt build first: it knows the migration, and the run is handed to it.
      if (builtAt !== null && build() !== builtAt) {
        return { code: 'orch-rebuilt', reason: REBUILT_REASON };
      }
      const newer = store.unknownMigrations();
      // Every orch command a session ran would be refused (decision 2026-12-12-newer-database-ends-the-run).
      if (newer.length > 0) {
        return {
          code: 'database-newer',
          reason:
            `the database was migrated by a newer orch than this controller's build (migrations it does ` +
            `not know: ${newer.join(', ')}), so every orch command a session runs is refused; ` +
            'upgrade the installed orch, then run orch resume',
        };
      }
      const reason = configProblem(store);
      return reason === null ? null : { code: 'bad-config', reason };
    },
    environment: () => {
      run.halted = run.environmentBlock();
      return run.halted;
    },
    halted: null,
    entries: [],
    exited: [],
    limit: { waited: 0, waits: 0, since: 0 },
    limitWait: null,
    launches: 0,
    maxChildren: Math.max(1, opts.childLimit ?? inFlight.children),
    draining: false,
    onStep: opts.onStep,
    maxJobsInFlight: inFlight.limit,
  };
  // A stop-now request was for the controller alive when it was made.
  clearStop(paths, 'now', slot);
  // Evidence only (decision 2026-11-29-controller-session-log): before the first save, so a run a
  // killed controller left open is closed at that session's last heartbeat.
  const entry = (kind: 'start' | 'resume' | 'end', end?: { code: string; reason: string }) => {
    appendSessionLog(
      paths,
      slot,
      lock,
      {
        kind,
        session,
        build: buildCommit,
        end,
        maxJobsInFlight: run.maxJobsInFlight,
        maxChildren: run.maxChildren,
      },
      run.log,
    );
  };
  entry(resuming ? 'resume' : 'start');
  if (inFlight.ignored !== null) run.log(inFlight.ignored);
  session.pid = process.pid;
  session.children = [];
  session.wait = null;
  run.save();
  // Never throws: after a lost lock it writes nothing, and the main flow stops at its next check.
  const keeps: LeaseKeeps = new Map();
  const beat = setInterval(() => {
    if (!lock.owned()) return;
    write();
    keepChildLeases(store, session, keeps, run.log);
  }, opts.beatMs ?? BEAT_MS);
  beat.unref();

  try {
    let reason: string | null = null;
    let stopped = false;
    // `orch do`'s ticket, or what `orch resume` continues: every ticket in flight, in admission
    // order, each keeping how it was taken. `orch resume` does not count them again: the same
    // attempt goes on.
    const firsts: Pick<InFlight, 'ticketId' | 'pick'>[] =
      session.mode === 'ticket'
        ? session.ticket === null
          ? []
          : [{ ticketId: session.ticket, pick: null }]
        : resuming
          ? session.inFlight
          : [];
    if (firsts.length === 0 || run.environment() === null) {
      if (handoff) noteHandoffs(run);
      reason = await runLoop(run, firsts, !resuming, opts.ciRetakeSeconds);
      stopped = reason === null;
    }
    // Rebuilt or bad config: unfinished, so `orch resume` continues once the cause is gone. A stop
    // before a ticket has none in flight, so the reason comes from here, not from a result.
    // Not when `orch stop` ended the children such a run was waiting for (`drain`): a stop is
    // not handed off.
    if (run.halted !== null && !stopped) {
      run.save();
      entry('end', { code: run.halted.code, reason: run.halted.reason });
      const s = { ...summarize(store, session, run.halted.reason, false), interrupted: true };
      return run.halted.code === 'orch-rebuilt'
        ? { ...s, handoff: { repo: slotRepo(store, session, slot) } }
        : s;
    }
    if (stopped || reason === null) {
      run.save(); // first: a lost lock leaves the stop request to the controller that has it
      clearStop(paths, 'now', slot);
      const stop = 'stopped on request; orch resume continues the session';
      entry('end', { code: 'stopped', reason: stop });
      return summarize(store, session, stop, true);
    }
    // Only after a resumably ended ticket is anything still in flight here (`settle`): the run
    // ended on it, and the session stays unfinished with every entry, so `orch resume` continues
    // them.
    const limited = session.results.find(
      (r) => inFlightOf(session, r.ticketId) !== undefined && resumable(r.code),
    );
    if (limited !== undefined) {
      run.save();
      entry('end', { code: limited.code ?? 'limit', reason: limited.reason });
      return summarize(store, session, limited.reason, false);
    }
    session.finished = { at: now(), reason };
    session.inFlight = [];
    run.save();
    clearStop(paths, 'next', slot);
    entry('end', { code: 'finished', reason });
    return summarize(store, session, reason, false);
  } catch (err) {
    // After a lost lock this appends nothing (`appendSessionLog`); the error goes on as it was.
    entry('end', { code: 'error', reason: (err as Error).message });
    throw err;
  } finally {
    clearInterval(beat);
  }
}

/**
 * A path inside the repository of a scoped slot, for `orch resume --repo`: the queue's own, or
 * `orch do`'s ticket checkout. Null for the unscoped slot, which a bare `orch resume` finds.
 */
function slotRepo(store: Store, session: RunnerSession, slot: string | undefined): string | null {
  if (slot === undefined) return null;
  if (session.mode === 'ticket' && session.ticket !== null) {
    return showTicket(store, session.ticket).ticket.repoPath;
  }
  return session.repo;
}

/** A handoff child that exits non-zero within this long refused the session: reported, not retried. */
export const HANDOFF_REFUSAL_MS = 10_000;

/**
 * The mark `handOff` puts in its child's environment, and nothing else does: the `orch resume`
 * that reads it (`cli/run.ts`, which removes it from its own environment so no child inherits
 * it) is a hand-off, not a person's. An older build ignores it.
 */
export const HANDOFF_ENV = 'ORCH_HANDOFF';

/**
 * Runs the handoff child in the foreground with `env` added to its environment and resolves with
 * its exit code; tests replace it.
 */
export type HandoffLaunch = (
  exe: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => Promise<number | null>;

/**
 * Hand a session that halted on `orch-rebuilt` to the new build (decision
 * 2026-11-26-rebuilt-controller-hands-off): the installed `dist/` entry's `orch resume` for the
 * same slot, run as a foreground child of this process in this terminal, once. Called after the
 * session returned, so its lock is released and the session left resumable; the child takes both.
 * Resolves with the exit code this process should end with: the child's, and 1 when a signal
 * ended it. Nothing here retries: a refusal leaves the session for a person's `orch resume`.
 * The child is marked (`HANDOFF_ENV`), so it records the hand-off it completes (`noteHandoffs`).
 */
export async function handOff(
  handoff: NonNullable<RunSummary['handoff']>,
  o: {
    json?: boolean | undefined;
    log: (line: string) => void;
    launch?: HandoffLaunch | undefined;
    clock?: (() => number) | undefined;
  },
): Promise<number> {
  const clock = o.clock ?? Date.now;
  const args = [
    join(installRoot(), 'dist', 'cli', 'main.js'),
    'resume',
    ...(handoff.repo === null ? [] : ['--repo', handoff.repo]),
    ...(o.json ? ['--json'] : []),
  ];
  o.log('Handing this session to the new build: orch resume');
  const started = clock();
  const code = await (o.launch ?? runForeground)(process.execPath, args, { [HANDOFF_ENV]: '1' });
  if (code !== 0 && clock() - started < HANDOFF_REFUSAL_MS) {
    o.log(
      `Handoff refused: the new build's orch resume exited ${code === null ? 'on a signal' : String(code)} ` +
        'at once. The session is left as it was; run orch resume.',
    );
  }
  return code ?? 1;
}

/** The session's end: mail its report when mail is configured (never throws), then return it. */
async function ended(store: Store, s: RunSummary, opts: RunOptions): Promise<RunSummary> {
  await reportRunMail(store, s, opts.log ?? (() => undefined));
  return s;
}

export interface StartInput {
  mode: RunnerSession['mode'];
  /** Queue scope: a path inside the one repository to work on; null for all. */
  repo?: string | null | undefined;
  /** The ticket of `orch do`. */
  ticket?: number | undefined;
  /** `orch do --fast`: a job created for that ticket is a fast job (never for `orch start`). */
  fast?: boolean | undefined;
}

/**
 * `orch start` and `orch do`: a new session in the slot of its repository (`runnerScope`; the
 * ticket's repository for `orch do`), or in the unscoped slot for the whole queue. Refused while
 * a controller is running or a session is left interrupted there or in an overlapping slot.
 */
export async function startSession(
  store: Store,
  input: StartInput,
  opts: RunOptions = {},
): Promise<RunSummary> {
  const scope =
    input.ticket !== undefined
      ? ticketRunnerScope(showTicket(store, input.ticket).ticket) // exit 3 before anything is taken
      : input.repo == null
        ? undefined
        : runnerScope(input.repo);
  const slot = scope?.key;
  const release = acquireRunnerLock(store.paths, slot, scope);
  try {
    const previous = readSession(store.paths, slot);
    if (previous !== null && previous.finished === null) {
      throw new ValidationError(interruptedRefusal(slot, previous));
    }
    clearStop(store.paths, 'next', slot);
    const ts = now();
    const session: RunnerSession = {
      id: randomUUID(),
      pid: process.pid,
      startedAt: ts,
      beatAt: ts,
      mode: input.mode,
      repo: input.repo ?? null,
      ...(scope === undefined ? {} : { scope: scope.name }),
      ticket: input.ticket ?? null,
      ...(input.fast === true && input.mode === 'ticket' ? { fast: true } : {}),
      inFlight: [],
      children: [],
      results: [],
      skipped: [],
      finished: null,
    };
    return await ended(store, await drive(store, release, session, false, opts, slot), opts);
  } finally {
    release();
  }
}

const interruptedSlot = (s: RunnerSlot): boolean => s.pid === null && slotOpen(s);

/** The open slot `--repo <path>` names: the repository's own, under whichever key it was started. */
function namedSlot(open: RunnerSlot[], repo: string): RunnerSlot {
  const scope = runnerScope(repo);
  const found = open.find(
    (s) => s.key !== undefined && scopesOverlap(scope, { key: s.key, commonDir: s.commonDir }),
  );
  if (found !== undefined) return found;
  throw new ValidationError(
    `No factory session is running or interrupted for ${displayPath(scope.name)}` +
      (open.length === 0 ? '.' : `; there is one for: ${open.map(slotName).join(', ')}.`),
  );
}

const several = (what: string, slots: RunnerSlot[]): UsageError =>
  new UsageError(
    `Several factory ${what}: ${slots.map(slotName).join(', ')}. ` +
      'Name one with --repo <path> (a path inside its repository).',
  );

/** The slot whose session ended last, over every slot. */
function lastFinished(slots: RunnerSlot[]): RunnerSlot | undefined {
  const at = (s: RunnerSlot) => s.session?.finished?.at ?? '';
  return slots.filter((s) => at(s) !== '').sort((a, b) => at(b).localeCompare(at(a)))[0];
}

/**
 * `orch resume`: continue an interrupted session with its own scope, ticket, and stop request,
 * under the lock of the slot that holds it: the one `repo` names, else the only one interrupted.
 * Refused when nothing was interrupted, and while the Claude process the dead controller started
 * may still be running: two agents must never work one job.
 */
export async function resumeSession(
  store: Store,
  input: {
    force?: boolean | undefined;
    repo?: string | undefined;
    /** Started by `handOff` (`HANDOFF_ENV`), never by a person. */
    handoff?: boolean | undefined;
  } = {},
  opts: RunOptions = {},
): Promise<RunSummary> {
  const all = runnerSlots(store.paths);
  const interrupted = all.filter(interruptedSlot);
  if (input.repo === undefined && interrupted.length > 1) {
    throw several('sessions were interrupted', interrupted);
  }
  // With nothing interrupted the slot only decides which refusal is given below.
  const target =
    input.repo !== undefined
      ? namedSlot(all.filter(slotOpen), input.repo)
      : (interrupted[0] ?? all.find((s) => s.pid !== null) ?? lastFinished(all));
  const slot = target?.key;
  const release = acquireRunnerLock(store.paths, slot);
  try {
    const session = readSession(store.paths, slot);
    if (session === null) {
      throw new ValidationError(
        'There is no factory session to resume. Start one with orch start.',
      );
    }
    if (session.finished !== null) {
      throw new ValidationError(
        `The last factory session ended on its own (${session.finished.reason}); ` +
          'there is nothing to resume. Start a new one with orch start.',
      );
    }
    if (!input.force) {
      const left = orphans(session, opts.startTime);
      if (left.length > 0) throw new ValidationError(orphanRefusal(left, 'orch resume'));
    }
    session.id ??= randomUUID(); // a record written before ids gets one, kept from here on
    const summary = await drive(store, release, session, true, opts, slot, input.handoff === true);
    return await ended(store, summary, opts);
  } finally {
    release();
  }
}

/** A recorded child of a dead controller that may still run, with what the OS said of its PID. */
interface Orphan {
  child: RunnerChild;
  identity: 'original' | 'unknown';
}

/** The recorded children resume and stop refuse for (`childIdentity`). Never signals a process. */
function orphans(session: RunnerSession, startTime?: (pid: number) => number | null): Orphan[] {
  return session.children.flatMap((child) => {
    const identity = childIdentity(child, startTime);
    return identity === 'original' || identity === 'unknown' ? [{ child, identity }] : [];
  });
}

/**
 * Why resume or stop refuses while a dead controller's children may still run, and what to do:
 * each one's job, PID, and recorded start. `left` is not empty.
 */
function orphanRefusal(left: Orphan[], rerun: string): string {
  const pids = left.map((o) => String(o.child.pid)).join(',');
  const inspect =
    process.platform === 'win32'
      ? `Get-Process -Id ${pids} | Select-Object Id,StartTime,Path`
      : `ps -o pid,lstart,command -p ${pids}`;
  const many = left.length > 1;
  return (
    left
      .map(
        ({ child, identity }) =>
          `The Claude process the interrupted controller started on job ${child.jobId} ` +
          `(PID ${String(child.pid)}, recorded start ${child.startedAt}) ` +
          (identity === 'original'
            ? 'is still running: the process at that PID started then (identity confirmed). '
            : 'may still be running: the start time of the process at that PID could not be read ' +
              '(identity unknown). '),
      )
      .join('') +
    `orch does not signal a PID it only read from a file. Inspect ${many ? 'them' : 'it'} with: ${inspect}. ` +
    (many
      ? 'If they are those Claude processes, wait for them to exit or end them yourself, '
      : 'If it is that Claude process, wait for it to exit or end it yourself, ') +
    `then run ${rerun} again. Only if it is another program, run orch resume --force.`
  );
}

/** Why a session `orch stop` discarded is finished; its tickets in flight stay on the record. */
export const DISCARDED_REASON = 'discarded by orch stop after an interruption';

export interface StopResult {
  requested: keyof StopRequests;
  /** The live controller's PID; null when the session was already interrupted. */
  pid: number | null;
  message: string;
}

/**
 * `orch stop next` and `orch stop`, for one controller: the one `repo` names, else the only live
 * one, else the only interrupted session. Against a live controller both only leave a request,
 * which the controller honours; `now` then waits briefly for it. Against an interrupted session
 * `next` is kept for `orch resume`, and `now` discards the session, handing its job back as it
 * is. Nothing is cancelled, and a PID read from a file is never signalled.
 */
export function stopSession(
  store: Store,
  which: keyof StopRequests,
  waitMs = 30_000,
  startTime?: (pid: number) => number | null,
  repo?: string,
): StopResult {
  const paths = store.paths;
  const open = runnerSlots(paths).filter(slotOpen);
  let target: RunnerSlot | undefined;
  if (repo !== undefined) target = namedSlot(open, repo);
  else {
    const live = open.filter((s) => s.pid !== null);
    const candidates = live.length > 0 ? live : open;
    if (candidates.length > 1) {
      throw several(
        live.length > 0 ? 'controllers are running' : 'sessions were interrupted',
        candidates,
      );
    }
    target = candidates[0];
  }
  if (target === undefined) {
    throw new ValidationError('No factory session is running or interrupted; nothing to stop.');
  }
  const { key: slot, pid, session } = target;
  // With two tickets in flight every message names each; with one they read as they always did.
  const keys = (session?.finished === null ? session.inFlight : []).map((e) =>
    ticketKey(e.ticketId),
  );
  const two = keys.length > 1;
  const jobsKept = two
    ? `The jobs of tickets ${keys.join(' and ')} are kept as they were`
    : 'Its job is kept as it was';
  if (which === 'next') {
    requestStop(paths, 'next', slot);
    return {
      requested: 'next',
      pid,
      message:
        (pid === null
          ? 'Recorded for the interrupted session: orch resume finishes '
          : 'The controller finishes ') +
        (two
          ? `tickets ${keys.join(' and ')} (re-lands included), one Claude session at a time`
          : pid === null
            ? 'its current ticket'
            : 'its current ticket (re-land included)') +
        ', then exits.',
    };
  }
  if (pid !== null) {
    requestStop(paths, 'now', slot);
    for (let waited = 0; waited < waitMs && slotPid(paths, slot) !== null; waited += 250)
      sleep(250);
    return {
      requested: 'now',
      pid,
      message:
        slotPid(paths, slot) !== null
          ? 'Stop requested; the controller has not exited yet (see orch status).'
          : `The controller stopped. ${jobsKept}; orch resume continues the session.`,
    };
  }
  if (session === null) throw new Error('unreachable: an open session exists');
  const left = orphans(session, startTime);
  if (left.length > 0) throw new ValidationError(orphanRefusal(left, 'orch stop'));
  const release = acquireRunnerLock(paths, slot);
  let kept: string | null = null;
  try {
    if (!release.owned()) throw new LostLockError(slotPid(paths, slot));
    // Every job in flight is handed back; the first refusal is reported.
    for (const { jobId } of session.inFlight) {
      const problem = jobId === null ? null : leave(store, jobId);
      kept ??= problem;
    }
    const reason = DISCARDED_REASON;
    writeSession(paths, { ...session, children: [], finished: { at: now(), reason } }, slot);
    appendSessionLog(paths, slot, release, {
      kind: 'end',
      session,
      build: stampCommit(buildStamp()),
      end: { code: 'discarded', reason },
    });
    clearStop(paths, 'next', slot);
    clearStop(paths, 'now', slot);
  } finally {
    release();
  }
  return {
    requested: 'now',
    pid: null,
    message:
      `The interrupted session was discarded. ${jobsKept}` +
      (keys.length === 0
        ? '.'
        : `; ${keys.map((k) => `orch do ${k}`).join(', then ')} ${two ? 'continue them' : 'continues it'}.`) +
      (kept === null ? '' : ` The job's lease could not be released: ${kept}`),
  };
}

/** One ticket in flight as `orch status` shows it, read from its job row. */
export interface InFlightStatus {
  ticket: string;
  /** How the queue took it (`InFlight.pick`); null for `orch do` and older records. */
  pick: 'resume' | 'ready' | null;
  job: string | null;
  repo: string | null;
  stage: Job['stage'] | null;
  status: Job['status'] | null;
  /** What the ticket is waiting on. */
  waiting: 'agent' | 'ci' | 'merge' | 'human' | null;
  /** The recorded Claude child of this entry (the one started for its job); null without one. */
  childPid: number | null;
  childAlive: boolean;
}

/** One open controller slot: a live controller, or a session nobody is running. */
export interface ControllerStatus {
  /** The slot's key (`runnerSlots`); null for the unscoped slot (the whole queue). */
  key: string | null;
  /** The repository it works on, as shown; `every repository` for the whole queue. */
  scope: string;
  /** `running`: a live controller. `interrupted`: a session nobody is running; resumable. */
  state: 'running' | 'interrupted';
  pid: number | null;
  mode: RunnerSession['mode'] | null;
  /** The repository the queue is restricted to. */
  repo: string | null;
  startedAt: string | null;
  stop: StopRequests;
  /**
   * The first ticket in flight, in admission order, that has a Claude child, else the one the
   * slot rule serves next (`nextChild`), else the first; null when none is in flight.
   */
  current: InFlightStatus | null;
  /** Every ticket in flight, in admission order, each with its own child. */
  inFlight: InFlightStatus[];
  /**
   * What a live controller waits for before relaunching its job (`RunnerSession.wait`), and
   * until when; null when it is not waiting out a limit or an outage.
   */
  wait: { reason: string; until: string } | null;
  /** What happens next, in one sentence. */
  next: string;
  /** The session's effective `maxJobsInFlight` (`inFlightSetting`, from the user config now); 1 without a session. */
  maxJobsInFlight: InFlightLimit;
  /**
   * The session's effective `maxChildren` (`inFlightSetting`, from the user config now); absent
   * is 1.
   */
  maxChildren?: InFlightLimit;
  /** Why the user's setting above 1 is ignored (whole queue, `orch do`); null when nothing is. */
  maxJobsInFlightIgnored: string | null;
  /**
   * The base a job this controller creates gets (`newJobBase` of its one repository); null for
   * the whole queue, and whenever no reader was passed (`StatusReads.base`: the dashboard).
   */
  base: NewJobBase | null;
}

export interface RunnerStatus {
  /** One per open slot, live ones first, then by start; empty when nothing runs or waits. */
  controllers: ControllerStatus[];
  /** How the session that ended last, over every slot, finished. */
  last: { scope: string; at: string; reason: string; completed: number; attempted: number } | null;
  /** The installed build against its checkout; null without a build stamp. */
  build: InstallBuild | null;
  /**
   * The recorded sessions' tickets (current or in their results) whose job waits in needs-human
   * now, with their choices and links: display only, never decided from.
   */
  waiting: WaitingJob[];
  /**
   * The same tickets whose job waits on other tickets now (`waitingOn`), which needs no person:
   * display only, like `waiting`.
   */
  parked: ParkedJob[];
  /**
   * The unfinished, unowned jobs of in-progress tickets an open session passed over and will not
   * take again, once per job, decided from the ticket's newest result: today only for a spent
   * attempt budget (`budgetSpent`). A job still in needs-human is under `waiting`. Display only.
   */
  notTaken: NotTakenJob[];
  /**
   * Every open question ticket of every repository, whatever the controllers are doing: read
   * from the ticket store, never from session state. Display only.
   */
  questions: TicketSummary[];
  /**
   * Everything waiting for a person across every repository (`needsYou`): the same list as
   * Home's Needs you. Display only.
   */
  needs: NeedsItem[];
  /**
   * The user's `jobCheckouts`: per repository, the checkout its ticket jobs are created from and
   * why that entry is refused, if it is. Empty when nothing is configured or the file is invalid.
   */
  jobCheckouts: JobCheckoutStatus[];
}

/** A job parked on other tickets, as `orch status` shows it. */
export interface ParkedJob {
  ticketId: number;
  jobId: string;
  on: number[];
}

/** The parked jobs among `results`, once per job. Job rows are never deleted. */
function parkedOf(
  store: Store,
  results: readonly Pick<TicketResult, 'ticketId' | 'jobId'>[],
): ParkedJob[] {
  const seen = new Set<string>();
  return results.flatMap((r) => {
    if (r.jobId === null || seen.has(r.jobId)) return [];
    seen.add(r.jobId);
    const on = waitingOn(store.db, getJob(store.db, r.jobId));
    return on.length > 0 ? [{ ticketId: r.ticketId, jobId: r.jobId, on }] : [];
  });
}

/** A job an open session will not take again, as `orch status` shows it. */
export interface NotTakenJob {
  ticketId: number;
  jobId: string;
  reason: string;
}

/** `RunnerStatus.notTaken` for the open slots' sessions. */
function notTakenOf(store: Store, slots: readonly RunnerSlot[]): NotTakenJob[] {
  const out = new Map<string, NotTakenJob>();
  for (const { session } of slots.filter(slotOpen)) {
    if (session === null) continue;
    // The ticket's newest entry decides (results end in order; skips carry no job).
    const newest = new Map(passedOver(store, session).map((p) => [p.ticketId, p]));
    for (const { ticketId, jobId, facts } of newest.values()) {
      const job = facts.job;
      if (jobId === null || job === null || out.has(jobId)) continue;
      if (inFlightOf(session, ticketId) !== undefined) continue;
      if (!budgetSpent(facts)) continue;
      if (job.stage === 'needs-human' || TERMINAL_STATUSES.includes(job.status)) continue;
      if (job.ownerSession !== null && !leaseExpired(job, facts.now)) continue;
      if (getTicket(store.db, ticketId).status !== 'in-progress') continue;
      out.set(jobId, { ticketId, jobId, reason: BUDGET_SPENT });
    }
  }
  return [...out.values()];
}

/** What `orch status` says next when no controller is open. */
export const IDLE_NEXT =
  'Nothing is running. orch start resumes a stranded in-progress ticket first, then takes the next ready one.';

/** `0001 and 0002`, or `0001, 0002, and 0003`. */
function keyList(entries: readonly InFlightStatus[]): string {
  const keys = entries.map((e) => e.ticket);
  return keys.length > 2
    ? `${keys.slice(0, -1).join(', ')}, and ${keys.at(-1) ?? ''}`
    : keys.join(' and ');
}

function controllerStatus(
  store: Store,
  slot: RunnerSlot,
  baseOf: StatusReads['base'],
): ControllerStatus {
  const { pid } = slot;
  const stop = stopRequests(store.paths, slot.key);
  const session = slot.session?.finished === null ? slot.session : null;
  const entries = session?.inFlight ?? [];
  const children = session?.children ?? [];
  const slots: SlotEntry[] = [];
  const inFlight = entries.map((entry): InFlightStatus => {
    let job: Job | null = null;
    try {
      if (entry.jobId !== null) job = getJob(store.db, entry.jobId);
    } catch {
      /* the record names a job this database does not have */
    }
    if (job !== null) slots.push(slotEntry(store, job));
    // The entry's own child; with one entry a child is that entry's, as it always was shown.
    const child =
      children.find((c) => c.jobId === entry.jobId) ??
      (entries.length === 1 ? children[0] : undefined);
    return {
      ticket: ticketKey(entry.ticketId),
      pick: entry.pick,
      job: entry.jobId,
      repo: job?.repo ?? null,
      stage: job?.stage ?? null,
      status: job?.status ?? null,
      waiting:
        job === null
          ? null
          : job.stage === 'needs-human'
            ? 'human'
            : job.stage === 'completed'
              ? 'merge'
              : job.stage === 'ci'
                ? 'ci'
                : 'agent',
      childPid: child?.pid ?? null,
      childAlive: child !== undefined && childMayBeAlive(child),
    };
  });
  // The entry with the child, else the one the switching rule gives the slot next, else the first.
  const slotNext = nextChild(slots, null);
  const current =
    inFlight.find((e) => e.childPid !== null) ??
    inFlight.find((e) => slotNext !== null && e.job === slotNext.jobId) ??
    inFlight[0] ??
    null;
  const wait = pid === null ? null : (session?.wait ?? null);
  const after =
    stop.next || session?.mode === 'ticket' ? 'then exit' : 'then take the next ready ticket';
  // The entries with a child, in admission order; each sentence names them first.
  const withChild = inFlight.filter((e) => e.childPid !== null);
  const alive = withChild.filter((e) => e.childAlive);
  let next: string;
  if (pid === null) {
    next =
      alive.length > 1
        ? `The controller is gone but its Claude processes (PIDs ${alive.map((e) => String(e.childPid)).join(', ')}) may still be running; ` +
          'orch resume checks whether each PID is still the same process, and continues once none is.'
        : alive[0] !== undefined
          ? `The controller is gone but its Claude process (PID ${String(alive[0].childPid)}) may still be running; ` +
            'orch resume checks whether that PID is still the same process, and continues once it is not.'
          : 'The controller is gone. orch resume continues the session; orch stop discards it.';
  } else if (stop.now)
    next =
      inFlight.length > 2
        ? 'Stopping now: every job is kept as it is.'
        : inFlight.length > 1
          ? 'Stopping now: both jobs are kept as they are.'
          : 'Stopping now: the current job is kept as it is.';
  else if (wait !== null && inFlight.length > 1)
    next = `Waiting for ${wait.reason} at ${wait.until}, then continue tickets ${keyList(inFlight)}.`;
  else if (wait !== null && current !== null)
    next = `Waiting for ${wait.reason} at ${wait.until}, then continue ticket ${current.ticket}.`;
  else if (wait !== null)
    next = `Waiting for ${wait.reason} until ${wait.until} at the latest, then take the next workable ticket or end.`;
  else if (current === null)
    next = `Resume a stranded in-progress ticket, else select the next ready one${stop.next ? ', unless stopped' : ''}.`;
  else if (inFlight.length > 1) {
    // What each ticket waits for: those with a child first, else the one next to get a slot.
    const first = withChild.length > 0 ? withChild : [current];
    const until =
      withChild.length > 1
        ? `a Claude session of tickets ${keyList(withChild)} ends`
        : `the Claude session of ticket ${current.ticket} ends`;
    const parts = [...first, ...inFlight.filter((e) => !first.includes(e))].map((e) =>
      e.waiting === 'ci'
        ? `read CI for ticket ${e.ticket} and merge it when it passes`
        : e.waiting === 'merge'
          ? `merge the verified PR of ticket ${e.ticket}`
          : e.waiting === 'human'
            ? `report that ticket ${e.ticket} waits for a person`
            : first.includes(e)
              ? `run ticket ${e.ticket} through the factory`
              : `run ticket ${e.ticket} through the factory once ${until}`,
    );
    const text = `${parts.join('; ')}; ${after}.`;
    next = text.charAt(0).toUpperCase() + text.slice(1);
  } else {
    const doing = {
      agent: 'Run the job through the factory',
      ci: 'Wait for the CI verdict on GitHub',
      merge: 'Merge the verified PR',
      human: 'Report that the job waits for a person',
    }[current.waiting ?? 'agent'];
    next = `${doing}, ${after}.`;
  }
  const setting =
    session === null
      ? { limit: 1 as const, children: 1 as const, ignored: null }
      : maxJobsInFlight(store, session);
  return {
    key: slot.key ?? null,
    scope: slotName(slot),
    state: pid !== null ? 'running' : 'interrupted',
    pid,
    mode: session?.mode ?? null,
    repo: session?.repo ?? null,
    startedAt: session?.startedAt ?? null,
    stop,
    current,
    inFlight,
    wait,
    next,
    maxJobsInFlight: setting.limit,
    maxChildren: setting.children,
    maxJobsInFlightIgnored: setting.ignored,
    base: baseOf === undefined || session === null ? null : baseOf(sessionCheckout(store, session)),
  };
}

/** The one checkout a session creates jobs in: its repository's, or its ticket's; else null. */
function sessionCheckout(store: Store, session: RunnerSession): string | null {
  if (session.repo !== null || session.ticket === null) return session.repo;
  try {
    return getTicket(store.db, session.ticket).repoPath;
  } catch {
    return null;
  }
}

/**
 * The build line as `orch status` and the dashboard show it: while a controller runs, rebuilding
 * would halt it (`orch-rebuilt`), so a stale build's advice says to stop it first.
 */
export function buildForStatus(
  build: InstallBuild | null,
  controllerRunning: boolean,
): InstallBuild | null {
  if (build === null || !build.stale || !controllerRunning) return build;
  return {
    ...build,
    message: build.message.replace(
      REBUILD_STEPS,
      `run \`orch stop next\`; when the controller exits: ${REBUILD_STEPS}, \`orch start\``,
    ),
  };
}

/**
 * What only `GET /api/runner` passes to `runnerStatus` (decision
 * 2026-12-13-dashboard-read-caches): the dashboard's cached checkout lookup and build check.
 * `orch status` passes nothing and asks Git fresh.
 */
export interface StatusReads {
  lookup?: CheckoutLookup | undefined;
  installBuild?: (() => InstallBuild | null) | undefined;
  /** A waiting job's `policyDrift` (its plan, from Git), for `needsHuman`. */
  drift?: typeof policyDrift | undefined;
  /**
   * `ControllerStatus.base` for a controller's checkout (null: the whole queue). Only
   * `orch status` passes it (`newJobBase`); it asks origin, so `GET /api/runner` never does.
   */
  base?: ((checkout: string | null) => NewJobBase | null) | undefined;
}

/**
 * `orch status`: every open controller slot with the job row of its ticket in flight, the
 * session that ended last, and what waits for a person. Read-only.
 */
export function runnerStatus(store: Store, reads: StatusReads = {}): RunnerStatus {
  const slots = runnerSlots(store.paths);
  const last = lastFinished(slots);
  const started = (c: ControllerStatus) => c.startedAt ?? '';
  const recorded = slots.flatMap(({ session }) =>
    session === null
      ? []
      : [
          ...session.inFlight.map(({ ticketId, jobId }) => ({ ticketId, jobId })),
          ...session.results,
        ],
  );
  // Read once: listed whole under `questions`, and the person's ones under `needs`.
  const questions = questionsOf(store, null, reads.lookup);
  const controllers = slots
    .filter(slotOpen)
    .map((s) => controllerStatus(store, s, reads.base))
    .sort(
      (a, b) =>
        Number(b.pid !== null) - Number(a.pid !== null) || started(a).localeCompare(started(b)),
    );
  return {
    controllers,
    last:
      last?.session?.finished == null
        ? null
        : {
            scope: slotName(last),
            at: last.session.finished.at,
            reason: last.session.finished.reason,
            completed: last.session.results.filter((r) => r.outcome === 'done').length,
            attempted: last.session.results.length,
          },
    build: buildForStatus(
      (reads.installBuild ?? installBuild)(),
      controllers.some((c) => c.state === 'running'),
    ),
    waiting: waitingOf(store, recorded, reads.drift),
    parked: parkedOf(store, recorded),
    notTaken: notTakenOf(store, slots),
    questions,
    needs: needsYou(store, { drift: reads.drift, lookup: reads.lookup, questions }),
    // An invalid `factory.json` is reported where it is used, not here.
    // ponytail: each entry gets the whole budget; share it if people configure many repositories.
    jobCheckouts: jobCheckoutStatuses(jobCheckoutsOf(store), REPO_CHECK_BUDGET_MS, reads.lookup),
  };
}
