/** Shapes shared by the API (src/server/api.ts) and the web client (web/src). Types only. */
import type { Flake } from '../core/flake.ts';
import type { ReadinessGrade } from '../core/readiness.ts';
import type { DrawnModels } from '../core/roles.ts';
import type { SessionLinks, SessionRef } from '../core/session.ts';
import type { TicketStatus } from '../core/tickets.ts';
import type {
  BriefBox,
  Choice,
  Completion,
  JobMode,
  PrPhase,
  SpecChallengeState,
} from '../core/workflow.ts';
import type { DashboardAction } from '../ops/actions.ts';
import type { Plan } from '../ops/factory.ts';
import type { MergeView } from '../ops/merge-view.ts';
import type { HumanReviewStatus } from '../ops/receipt.ts';
import type { FinishOption, TicketFinish } from '../ops/tickets.ts';
import type { RunFailure, VerificationStatus } from '../ops/verify.ts';
import type { Artifact, Event, Job, Review } from '../storage/schema.ts';

export type SafeJob = Omit<Job, 'ownerToken'>;
export type { Flake };
// The ticket and controller views the dashboard reads; web/ imports them from here only.
export type { Area, BlockReason, Priority, TicketStatus, TicketType } from '../core/tickets.ts';
import type { Metrics } from '../ops/metrics.ts';
export type { Metrics };
export type { ControllerStatus, RunnerStatus } from '../ops/run.ts';
import type { ControllerStatus, InFlightStatus, RunnerStatus } from '../ops/run.ts';
export type {
  FinishOption,
  TicketDetail,
  TicketFinish,
  TicketJob,
  TicketList,
  TicketOutcome,
  FlowCiRead,
  FlowRepository,
  FlowRun,
  TicketFlow,
  TicketSummary,
  TicketView,
} from '../ops/tickets.ts';
export type {
  Actor,
  FlowEdge,
  FlowEdgePass,
  FlowGraph,
  FlowNode,
  FlowPass,
  FlowStep,
  NodeId,
} from '../core/flow.ts';
export type { TicketEvent } from '../storage/schema.ts';
export type {
  AcceptanceDiff,
  AcceptanceFileView,
  AcceptanceItemView,
  AcceptanceView,
} from '../ops/acceptance.ts';
import type { AcceptanceView } from '../ops/acceptance.ts';

/**
 * Execution state, distinct from the workflow stage. `running` means the status is running AND
 * the lease is live, which still only proves a session touched the job recently, not that it is
 * alive now; `stale` is running with a lapsed lease. `completed` and `cancelled` are never merged:
 * a cancelled job is not a success.
 */
export type Liveness =
  'running' | 'stale' | 'idle' | 'interrupted' | 'failed' | 'blocked' | 'completed' | 'cancelled';

/** Why a job is not progressing, derived from persisted state only (never from prose). */
export type BlockerKind =
  | 'interrupted' // execution stopped: the lease lapsed or another session took the job over
  | 'failed' // a stage was marked failed
  | 'verification' // the latest verification run failed
  | 'findings' // reviewers still requested changes at the last allowed round
  | 'decision' // the approver escalated: a human product or policy decision
  | 'escalated' // escalated for a reason the persisted state does not classify
  | 'ci' // the ci stage stopped: repairs exhausted, no checks, checks that never ran, PR closed or moved
  | 'waiting' // no live session owns it; a session must resume it
  | 'stopped' // the factory controller gave the ticket up (runner.stopped) and nothing happened since
  | 'cancelled';

export interface Blocker {
  kind: BlockerKind;
  /** One line for the board, built from structured fields. */
  summary: string;
  /** The recorded free-text reason, verbatim, when one exists. */
  detail: string | null;
  /** For `stopped`: the command the controller recorded as what a person does next. */
  next?: string | null;
}

/**
 * Resume availability. `command` is `/factory resume <id>` when a session may take the job now;
 * null while a live lease is held, with the holder named so the UI can say why. The dashboard
 * never forces ownership.
 */
export interface Resume {
  command: string | null;
  heldBy: { session: string; leaseExpiresAt: string | null } | null;
}

export interface Verdict {
  reviewer: string;
  verdict: Review['verdict'];
}

/**
 * The CI reconciliation state of a job, from persisted fields only: the rollup columns on the job
 * row, the newest `ci.observed` event (an `orch gh ci` reconciliation carries an outcome, a
 * `pr status` observation does not), and the `job.completed` event. A verdict is only ever shown
 * with the commit it was read for.
 */
export interface CiView {
  /** PR head commit the recorded rollup describes; null until something observed the PR. */
  head: string | null;
  /** Whether that commit is the worktree HEAD; null when the worktree was not inspected (board). */
  current: boolean | null;
  status: Job['ciStatus'];
  checkedAt: string | null;
  repairs: number;
  maxRepairs: number;
  /** Newest reconciliation outcome for `head` (pending, passing, failing, infrastructure, none, outdated, closed, merged, base-failing, dropped, unconfirmed). */
  outcome: string | null;
  /** GitHub's reason from that reconciliation, verbatim. */
  reason: string | null;
  /** Required checks that failed in that reconciliation, with GitHub's URL and the saved log path. */
  failures: { name: string; conclusion: string; url: string | null; log: string | null }[];
  /**
   * How a completed job finished: GitHub's verdict for `head`, a human merge of the PR at `head`
   * before CI finished (`merged`), a human close-out (recorded with its reason), or a job
   * completed before the ci stage existed, which carries no verdict at all.
   */
  completion: Completion;
  /** What the CI state means for the reader, and what happens or may be done next. */
  line: string;
  guidance: string;
}

/**
 * The eight presentation steps, in workflow order; `needs-human` and `completed` are never steps.
 * A fast job's progress has only build, pr, ci, and done.
 */
export type StepId = 'spec' | 'build' | 'simplify' | 'review' | 'approve' | 'pr' | 'ci' | 'done';
export type StepState = 'done' | 'current' | 'stopped' | 'not-started';

/**
 * Where a job is in the workflow, for people who do not know orch's stage names. At most one step
 * is current or stopped; steps before it are done and steps after it not started, even when an
 * earlier pass reached them (the timeline shows that pass).
 */
export interface Progress {
  steps: { id: StepId; label: string; state: StepState }[];
  /** Index of the current or stopped step; -1 when none is known; `steps.length` when completed. */
  position: number;
  /** Short text for the position, e.g. "Build", "CI, needs human", "Done", "Needs human". */
  label: string;
  /**
   * The spec challenge (`spec-review-N.md`), shown as a sub-step of Spec: its verdict and whether
   * the spec was revised (`specChallengeState`). Null for a fast job, before spec.md, and for a
   * job past spec that has no challenge.
   */
  specChallenge: SpecChallengeState | null;
}

/** One stage entry or exit from the job's events, oldest first; going back is a new entry. */
export interface TimelineEntry {
  at: string;
  step: StepId | null;
  kind: 'started' | 'completed' | 'back' | 'stopped' | 'resumed';
  label: string;
}

/** Every stage entry and exit of the job, uncapped. */
export interface Timeline {
  entries: TimelineEntry[];
}

/**
 * How a completed job ended, from recorded fields only: a merged PR (recorded `prState`), a ready
 * PR on a passing CI verdict, a human close-out, or plain `completed` when the record is not enough.
 * Workflow completion is not a merge: only `merged` says the PR was merged.
 */
export type OutcomeKind = 'merged' | 'ready' | 'human' | 'completed';
export interface Outcome {
  kind: OutcomeKind;
  /** Status chip text after the glyph, e.g. "completed: merged". */
  label: string;
}

export interface BoardRow {
  id: string;
  title: string;
  repo: string;
  repoPath: string;
  stage: Job['stage'];
  status: Job['status'];
  /** `fast`: build, pr, ci only (the board shows a chip); `full` otherwise. */
  mode: Job['mode'];
  liveness: Liveness;
  /** Null unless the job completed. */
  outcome: Outcome | null;
  round: number;
  maxRounds: number;
  owner: { session: string; leaseExpiresAt: string | null; live: boolean } | null;
  worktreePath: string | null;
  branch: string | null;
  reviews: Verdict[];
  /** BLOCKING count from the newest consolidated.md, or null when there is none. */
  blocking: number | null;
  blocker: Blocker | null;
  /** Null for finished jobs; otherwise whether and how a session may resume it. */
  resume: Resume | null;
  /** The job's first stage start (not its creation); null until then. */
  startedAt: string | null;
  updatedAt: string;
  /**
   * Wall-clock time from creation to completion or cancellation (to now while active), blocked
   * and waiting time included. Null when a finished job's end time cannot be established.
   */
  elapsedMs: number | null;
  /**
   * `url` is the recorded PR URL only when it parses with an http(s) scheme (as `links.pr`).
   * `phase` is orch's recorded view (`prPhase`); GitHub is asked again only on Merge or Refresh PR.
   * `refreshable`: the server allows Refresh PR now (`cannotRefreshPr` is null).
   */
  pr: { url: string | null; state: string | null; phase: PrPhase; refreshable: boolean };
  /** Job that replaced this one, and jobs this one replaced (`orch job supersede`). */
  supersededBy: string | null;
  supersedes: string[];
  /** The ticket this job works on; null for a job started without one. */
  ticketId: number | null;
  /** When a human archived this finished job; archived rows are hidden from the default views. */
  archivedAt: string | null;
  ci: CiView;
  progress: Progress;
  /**
   * Newest likely-flaky verification failure; null for finished jobs and once a newer run passed.
   * `sharedWith` names other jobs failing the same test. A label, never a blocker.
   */
  flake: Flake | null;
  /**
   * How many acceptance items a completed job's merge still waits for (`awaitingMerge`); 0 for
   * every other job.
   */
  awaitingAcceptance: number;
}

/**
 * The execution session last attached to the job: metadata, so the dashboard can point at it. It
 * never implies the session is alive (the lease does that), and it is not needed to resume.
 */
export interface SessionView extends SessionRef {
  attachedAt: string;
  /** Who recorded it (the launching session or the owner). */
  by: string | null;
  links: SessionLinks;
  /** Earlier attachments (the job was resumed or adopted by other sessions). */
  previous: number;
}

export interface RoundView {
  round: number;
  /**
   * A carried review (no reviewer ran; `review record --carry`) names the round its PASS comes
   * from and the head it was given at; both null for a run review. `detail()` always sets them;
   * optional only so a view built before the fields existed (a test fixture) still types.
   */
  reviews: (Omit<Review, 'carriedFromRound'> & {
    path: string | null;
    carriedFromRound?: number | null;
    carriedFromHead?: string | null;
  })[];
  consolidated: string | null;
  blocking: number | null;
}

export interface JobDetailView {
  job: SafeJob;
  /**
   * The drawn model of each role of the job's mode (`roleInMode`), from the job's `models.drawn`
   * event; null when not recorded.
   */
  models: DrawnModels | null;
  /**
   * The run that stands for the job's verified head, by the merge receipt's rule (`verifiedRun`
   * in `src/ops/receipt.ts`), read from the database, so it is there without a worktree; null
   * without one. `detail()` always sets it; optional like `verificationSkip`.
   */
  verifiedRun?: { id: number; status: string; head: string } | null;
  liveness: Liveness;
  /** Null unless the job completed. */
  outcome: Outcome | null;
  artifacts: Artifact[];
  /** Markdown content of registered artifacts, keyed by relative path (size-capped). */
  contents: Record<string, string>;
  /**
   * The PR body the PR tab shows: the one published on GitHub (`ci/pr-body.md`, with the merge
   * receipt) when it exists and no receipt failure is outstanding, else the registered `pr.md` as
   * a draft; null without either.
   */
  prBody: { text: string; published: boolean } | null;
  rounds: RoundView[];
  /** The newest events, at most `TIMELINE_EVENTS` of them, oldest first. */
  events: Event[];
  /** `events` hit its cap, so older events are not loaded (the Events tab says `N+`). */
  eventsCapped: boolean;
  plan: Plan | null;
  planError: string | null;
  /**
   * Every verification run recorded for the job with its checks, newest first; read from the
   * database, so it is listed without a worktree. History only: whether a run is evidence for
   * HEAD is `plan.verification.valid`, about `plan.verification.run` alone. `failures` is the
   * failing tests recorded for the run, each with its class over the last 30 days in the job's
   * repository (`orch verify history`): a label, never a verdict.
   */
  verificationRuns: (NonNullable<VerificationStatus['run']> & { failures: RunFailure[] })[];
  /**
   * The merge receipt's line (`skipLine`, as plain text) when the job's head (the worktree's, else
   * the CI head) is delivered without a local run of its own after a clean base merge: from the
   * plan's `verification.skip` in `pr` and `ci` (before the push), else from the
   * `verification.skipped` event the push recorded; null otherwise, and null once a passed run
   * is recorded at that head (`shownSkip` in `src/ops/receipt.ts`). `detail()` always sets it;
   * it is optional only so a view built before the field existed (a test fixture) still types.
   */
  verificationSkip?: string | null;
  /**
   * The answer of the repository's `humanReview` command for the job's verified head
   * (`humanReviewStatus` in `src/ops/receipt.ts`), and `mergeWaits`: the answer asks for a
   * person and the PR is ready to merge, so the merge waits for the dashboard's Merge. `reason`
   * is the command's own output: plain text, never Markdown. `detail()` always sets it;
   * optional like `verificationSkip`.
   */
  humanReview?: HumanReviewStatus & { mergeWaits: boolean };
  /** The id of the run that line names (the run that stands for the head); null without one. */
  verificationSkipRun?: number | null;
  blocker: Blocker | null;
  ci: CiView;
  progress: Progress;
  timeline: Timeline;
  /**
   * Newest likely-flaky verification failure; null for finished jobs and once a newer run passed.
   * `sharedWith` names other jobs failing the same test. A label, never a blocker.
   */
  flake: Flake | null;
  /**
   * The job's acceptance items with their states, files, and decisions (`acceptanceView`); null
   * for a job without items. Merge stays refused while `awaiting` is above 0.
   */
  acceptance: AcceptanceView | null;
  /** Where the PR stands in delivery, from recorded fields (`prPhase`). */
  prPhase: PrPhase;
  /** Dashboard actions the workflow allows in this state (the server re-checks on POST). */
  actions: DashboardAction[];
  /**
   * The answers a job waiting in needs-human offers (`currentChoices`): the newest `job.blocked`
   * event's choices, with the default primary first when none of them continues the job; null
   * otherwise. Answered with the `answer` action by index; `action` is what that runs,
   * `available` whether it is in `actions`.
   */
  choices: ChoiceView[] | null;
  /** While choices are offered: what is needed, in one plain sentence (`needsHuman`); else null. */
  needed: string | null;
  /** While choices are offered: what was asked, the ticket's boxes, and why it stopped; else null. */
  brief: Brief | null;
  /**
   * While choices are offered: what happens after an answer (`afterAction`), "the controller
   * continues it" or the command a person runs; null otherwise.
   */
  afterAction: string | null;
  /**
   * This job's PR merged but its ticket stays in-progress with unticked boxes (`ticketFinish`):
   * what is left; the ticket page finishes it. Null otherwise.
   */
  finish: TicketFinish | null;
  /** `finishOptions` for `finish`, in order; empty when there is nothing to finish. */
  finishOptions: FinishOption[];
  /** The tickets this job filed (`orch ticket add --from-job`, or `ORCH_JOB`), by id. */
  filedTickets?: { id: number; key: string; title: string; status: TicketStatus }[];
  /**
   * What reports merge conflicts with the base (approve, pr, ci, or a completed job with an open
   * PR not yet superseded): files from the local base ref probe and/or GitHub's last recorded
   * CONFLICTING; null when neither does or the action does not apply. Backs Fix merge conflicts.
   */
  conflicts: { files: string[]; github: boolean } | null;
  /**
   * `vscode://file/...` for the worktree (when recorded) and for the initiating checkout; the
   * branch's GitHub tree URL once a recorded PR or `branch.pushed` event shows it is on the remote.
   * `pr` is the recorded PR URL only when it parses with an http(s) scheme; every PR href in the
   * detail view uses it. `repo` is `https://github.com/<owner>/<repo>` for a github.com identity and
   * null for any other remote; commit links are built from it alone. `branchUnpushed` is true
   * when a github.com job has no PR and no `branch.pushed` event, so `branch` has no link yet.
   * `pushedHeads` is the string `head` of every `branch.pushed` event, newest first. These three
   * come from the job's full event history, not the timeline cap. `logs` maps each log-shaped
   * check `outputPath` of every run in `verificationRuns` and each CI failure `log` to its
   * artifact route; a path missing from it is not served and is shown as text.
   */
  links: {
    vscode: string | null;
    checkout: string;
    pr: string | null;
    repo: string | null;
    branch: string | null;
    branchUnpushed: boolean;
    pushedHeads: string[];
    logs: Record<string, string>;
  };
  /** Current execution session, or null when none was ever attached. */
  session: SessionView | null;
  /**
   * Every claude-code session ever attached (all `session.attached` events, not the timeline
   * cap), newest first, one per ref. The first is the one the Session tab reads.
   */
  claudeSessions: ClaudeSession[];
  /** Null for finished jobs; otherwise whether and how a session may resume it. */
  resume: Resume | null;
  resumeCommand: string;
  /** Ids of the jobs this one replaced (`job.supersededBy` names its own replacement). */
  supersedes: string[];
  /** Set exactly when the PR is recorded merged: the Git tab's merged summary and history. */
  merge: MergeView | null;
}

export interface ClaudeSession {
  /** The Claude Code session UUID (`claude --resume <ref>`). */
  ref: string;
  attachedAt: string;
}

/** A subagent of the tied session, from its `agent-<id>.meta.json`; null where the meta is missing. */
export interface SessionAgent {
  id: string;
  type: string | null;
  description: string | null;
}

export type SessionEntryKind = 'user' | 'assistant' | 'tool' | 'result' | 'error';

/** One normalized transcript record: plain text, capped at `ENTRY_TEXT_MAX`. */
export interface SessionEntry {
  at: string;
  kind: SessionEntryKind;
  text: string;
  /** The text was cut at `ENTRY_TEXT_MAX`. */
  truncated: boolean;
  /** Null for the main session. */
  agent: SessionAgent | null;
}

/** One file read: `main` or `agent-<id>`, with how much of it was read from its end. */
export interface SessionFile {
  source: string;
  size: number;
  bytesRead: number;
  truncated: boolean;
  modifiedAt: string;
}

export interface SubagentSummary extends SessionAgent {
  /** The meta file's `finished`; null when absent or not a boolean. */
  finished: boolean | null;
  modifiedAt: string;
}

/** `GET /api/jobs/:id/readiness`: the job repository's readiness grade, advice beside Merge. */
export interface ReadinessView {
  /** null when the job's repository path is no longer a Git repository. */
  grade: ReadinessGrade | null;
}

/**
 * The Session tab: a bounded, read-only tail of the job's Claude Code transcript and its
 * subagents' transcripts (src/server/transcript.ts). `found: false` carries the reason.
 */
export interface SessionLogView {
  found: boolean;
  reason: string | null;
  /** The claude-code session UUID read, or null when the job has none attached. */
  ref: string | null;
  /**
   * The command the job's own session runs (through /factory) to tie itself to the job; named for
   * reference only, never as something the dashboard user runs (it needs the owner's token).
   */
  attach: string;
  /** How many project directories hold `<ref>.jsonl`; the newest-modified one is read. */
  matches: number;
  /** Every file read (`main` and each subagent), newest-modified first, the order the budget took. */
  files: SessionFile[];
  subagents: SubagentSummary[];
  /** Subagent files not read because of `MAX_SUBAGENT_FILES`. */
  subagentsNotRead: number;
  /** Main and subagent entries merged by timestamp, newest first. */
  entries: SessionEntry[];
  /** A file was cut, or a cap (files, bytes, entries, response size) was hit. */
  truncated: boolean;
}

export interface ActionRequest {
  action: DashboardAction;
  reason?: string;
  force?: boolean;
  to?: string;
  /** `answer` only: the index into `JobDetailView.choices`. */
  choice?: number;
  /** `edit-spec` only: the new spec.md text. */
  content?: string;
  /** `accept-item` and `reject-item`: the item id and the digest its card showed. */
  item?: string;
  digest?: string;
  /** `reject-item` of a question: the person's own answer. */
  answer?: string;
}

export interface ChoiceView extends Choice {
  action: DashboardAction;
  available: boolean;
  /** What picking it does, in one line (`needsHuman`). */
  effect: string;
  /** For a ticket decision only: the `orch job answer <job> <n>` that answers it. */
  command?: string;
}

/** What a needs-human job's escalation says besides its choices (`needsHuman`). */
export interface Brief {
  /** The key of the job's ticket; null for a job with none. */
  ticket: string | null;
  /** What was asked: the ticket's title, or the job's. */
  title: string;
  /** Every box of the ticket in body order, with its status and evidence; empty with no ticket. */
  boxes: BriefBox[];
  /** Why the job stopped, as the escalation recorded it. */
  reason: string | null;
  /** The index of the recommended choice: always the first. For a question, of its options. */
  recommended: number;
  /**
   * The job's acceptance items, one line each with its state (`acceptanceLines`), so an
   * escalation over an item that could not be produced shows which one is missing; empty when
   * the job has none.
   */
  acceptance: string[];
  /**
   * A question ticket's brief only (`TicketView.brief`, decision
   * 2026-12-05-question-tickets-carry-a-brief): what it asks, what the person must do or decide,
   * the event it waits for and who records its evidence, the type its retype option makes it,
   * and the ticket its duplicate option points at.
   */
  asks?: string;
  needs?: string | null;
  waitsFor?: string | null;
  recordedBy?: string | null;
  type?: 'bug' | 'feature' | 'chore' | null;
  of?: number | null;
  /** Why orch asks the person at all (a held agent filing's hold reason); null when not said. */
  why?: string | null;
}

export interface ActionResponse {
  job: SafeJob;
  message: string;
  resumeCommand?: string;
}

export interface SessionInfo {
  csrf: string;
}

export interface ApiError {
  error: { type: string; message: string };
}

/** `GET /api/runs`: aggregates over every job, archived included. Null means not measurable. */
export interface RunsView {
  total: number;
  completed: number;
  cancelled: number;
  /** pending, running, blocked, interrupted, or failed. */
  active: number;
  /** completed / (completed + cancelled). */
  completionRate: number | null;
  /** Completed jobs only, from creation to finish. */
  durationMs: { average: number | null; median: number | null };
  /** Completed jobs whose finish or span is unknown. */
  durationUnknown: number;
  /** Completed jobs per hour from the earliest creation to the latest completed finish. */
  completedPerHour: number | null;
  /** Trust and cost per mode; the per-ticket figures cover the mode's merged tickets. */
  trust: { full: TrustRow; fast: TrustRow };
  /** One row per merged ticket, newest merge (the merged job's finish) first. */
  tickets: MergedTicketRow[];
  /**
   * Every job of every repository (the request's `repo` does not narrow it), for the Repository
   * and Period counts: its identity and finish time, null when unfinished or unrecorded.
   */
  jobs: { repo: string; finishedAt: string | null }[];
  /** The only part the route's `since` and `until` narrow. */
  headline: RunsHeadline;
}

type Dist = Metrics['timeToMerge'];

/** The headline of `orch metrics` for the request's repository and window (docs/metrics.md). */
export interface RunsHeadline {
  unattended: { n: number; of: number; rate: number | null };
  /** `metrics().unattended.adjusted`: shown beside the raw rate, never instead of it. */
  adjustedUnattended: Metrics['unattended']['adjusted'];
  incidentsByClass: Metrics['attribution']['byClass'];
  incidentsByCause: Metrics['attribution']['byCause'];
  incidentTrend: Metrics['attribution']['trend'];
  incidentOutcomes: Metrics['attribution']['outcomes'];
  unattendedTrend: Metrics['attribution']['unattendedTrend'];
  /** Jobs per intervention cause. */
  interventions: Record<string, number>;
  timeToMerge: Dist;
  /** `repeats / visits` of the build stage; null without a build visit. */
  repeatBuildRate: { repeats: number; visits: number; rate: number | null };
  verificationWait: Dist;
  /** `failed / runs`; null without a run. */
  verificationFailureRate: { failed: number; runs: number; rate: number | null };
  /** Each metric's definition, the sentence in docs/metrics.md. */
  definitions: Record<Exclude<keyof RunsHeadline, 'definitions'>, string>;
}

export interface MedianMax {
  median: number | null;
  max: number | null;
}

/** One mode's trust figures; medians and maxima skip nulls and are null when none is left. */
export interface TrustRow {
  /** Jobs of the mode that are completed or cancelled. */
  finishedJobs: number;
  /** Finished jobs with a `job.blocked` event / finished jobs. */
  escalationRate: number | null;
  /** Merged jobs with round <= 1 and no `job.reworked` or `job.blocked` / merged jobs. */
  firstPassRate: number | null;
  rounds: MedianMax;
  ciRepairs: MedianMax;
  /** Medians over the mode's merged tickets. */
  elapsedMs: number | null;
  agentSeconds: number | null;
  /** Plain total tokens (input + output + cacheRead + cacheCreation), never weighted. */
  tokens: number | null;
}

/** A ticket the factory merged; cost sums every job of the ticket that has a recorded value. */
export interface MergedTicketRow {
  ticketKey: string;
  title: string;
  /** The merged job with the newest finish. */
  jobId: string;
  mode: JobMode;
  jobCount: number;
  rounds: number;
  ciRepairs: number;
  /** Any job of the ticket has a `job.blocked` event. */
  escalated: boolean;
  elapsedMs: number | null;
  agentSeconds: number | null;
  tokens: TokenCounts | null;
  /** Jobs of the ticket with recorded tokens. */
  tokenJobs: number;
}

/** Durations of an Agents row: over runs with a duration above zero; `unmeasured` are the rest. */
export interface AgentTiming {
  unmeasured: number;
  averageMs: number | null;
  medianMs: number | null;
  /** Sum of the measured durations; null when none is measured. */
  totalMs: number | null;
}

/**
 * A role's tokens over attributed recorded sessions (its subagent files only, never the
 * coordinator's); null when no recorded session is attributed.
 */
export interface RoleTokens {
  tokens: TokenCounts | null;
}

/** A reviewer: runs = pass + changes; runs with no verdict yet are not counted. */
export interface ReviewerRow extends AgentTiming, RoleTokens {
  role: string;
  runs: number;
  pass: number;
  changes: number;
}

/** A stage role: runs = the sum of the six end columns; visits with no end are not counted. */
export interface StageRow extends AgentTiming, RoleTokens {
  role: string;
  runs: number;
  completed: number;
  failed: number;
  escalated: number;
  sentBack: number;
  cancelled: number;
  interrupted: number;
}

/**
 * A per-model row's key: `model` null = not recorded (legacy); `sameAsAuthor` null = no author.
 * `model` is the one that ran; `fellBack` rows come from jobs with a `models.fallback` event.
 */
export interface ModelKey {
  role: string;
  model: string | null;
  sameAsAuthor: boolean | null;
  fellBack: boolean;
}

/** Objections of a judging role's group; `objectionRate` null when it has no reviews. */
export interface RateRow {
  reviews: number;
  objections: number;
  objectionRate: number | null;
}

/**
 * The spec challenger per model: verdicts of its registered spec reviews. `medianMs` is the
 * median of its measured passes (spec.md registration to spec-review-N.md), null when none is.
 */
export type ChallengerModelRow = ModelKey & RateRow & { medianMs: number | null };

/**
 * A reviewer per model. Findings counts cover attributed blocking findings it raised (open ones
 * excluded); `fixed` are fixed findings it asked changes for again in the next round.
 */
export interface ReviewerModelRow extends ModelKey, RateRow {
  onlyObjector: number;
  realCatches: number;
  fixed: number;
  unresolved: number;
  falseAlarms: { total: number; declined: number; overruled: number; vanished: number };
  /**
   * Escapes over (job, reviewer) pairs, each on the row of the reviewer's latest PASS in the job:
   * `of` pairs with a PASS, `total` those with a CI repair or a confirmed or inferred cause. Each
   * split field counts pairs with at least one of it; `suspected` is shown, never in `total`.
   */
  escapes: {
    total: number;
    of: number;
    ciRepair: number;
    confirmed: number;
    inferred: number;
    suspected: number;
  };
  medianMs: number | null;
}

/** A building role (builder, fast-builder, spec-writer) per model it ran, over its jobs. */
export interface BuilderModelRow extends ModelKey {
  jobs: number;
  /** Jobs whose first finished verification run passed, over jobs with one; null when none. */
  firstPassRate: number | null;
  meanRounds: number | null;
  meanCiRepairs: number | null;
  escalationsPerJob: number | null;
  /** Jobs with recorded sessions, and their mean whole-job tokens (all four kinds); null when none. */
  tokenJobs: number;
  meanTokens: number | null;
}

/** A role's totals split by whether its model matched its author's. */
export type AuthorTotalRow = { role: string; sameAsAuthor: boolean | null } & RateRow;

export interface ModelNoteView {
  role: string;
  text: string;
  n: number;
  confidence: 'low' | 'medium' | 'high';
}

/** `GET /api/agents`: every role in `ROLES` in exactly one list, in `ROLES` order. */
export interface AgentsView {
  reviewers: ReviewerRow[];
  stages: StageRow[];
  /** Per role, per model, per same-as-author value, in `ROLES` order. */
  byModel: {
    challengers: ChallengerModelRow[];
    reviewers: ReviewerModelRow[];
    builders: BuilderModelRow[];
    authorTotals: AuthorTotalRow[];
  };
  notes: ModelNoteView[];
  /** Tokens of main transcripts, and of subagents no role names, over attributed sessions. */
  coordinator: TokenCounts | null;
  other: TokenCounts | null;
  /** Recorded sessions carrying a per-agent split, of all recorded sessions. */
  attributed: { sessions: number; of: number };
  /** The effective role -> model pool table `orch factory config` resolves. */
  models: { role: string; pool: string[] }[];
  configFile: string;
}

/** Token counts of the four kinds Claude Code reports per assistant message. */
export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

/** One UTC hour; `missing` names the jobs whose transcripts could not be read for it. */
export interface UsageBucket extends TokenCounts {
  /** ISO start of the UTC hour. */
  hour: string;
  missing: string[];
}

/** One job's tokens in the range; `missing` says why its transcripts are incomplete, else null. */
export interface UsageJobRow extends TokenCounts {
  id: string;
  title: string;
  missing: string | null;
}

/** The ranges the Usage section offers, in hours. */
export type UsageRange = 24 | 168 | 720;

/** `GET /api/usage?hours=<24|168|720>`: tokens per UTC hour from the jobs' Claude Code transcripts. */
export interface UsageView {
  hours: UsageRange;
  /** Oldest bucket first; the last is the current, partial hour. */
  buckets: UsageBucket[];
  /** `complete` is false when any job in the range has a missing source. */
  total: TokenCounts & { complete: boolean };
  /** Jobs whose span overlaps the range and that have a claude-code session, by id. */
  jobs: UsageJobRow[];
}

/** One plottable health series; `ms` and `rounds` are medians, `count` a count. */
export interface HealthSeries {
  id: string;
  label: string;
  group: 'errors' | 'reviewers' | 'throughput';
  unit: 'count' | 'ms' | 'rounds';
}

export interface HealthBucket {
  /** ISO start of the UTC hour. */
  hour: string;
  /** One key per series: a count (0 when empty) or a median (null when there are no spans). */
  values: Record<string, number | null>;
}

/**
 * `GET /api/health?hours=<24|168|720>`: errors and stops, reviewer effectiveness, and throughput
 * per UTC hour, derived from recorded events and rows. Display only.
 */
export interface HealthView {
  hours: UsageRange;
  /** Oldest bucket first; the last is the current, partial hour. */
  buckets: HealthBucket[];
  /** `stop.<code>` series appear only for codes seen in the range; the rest are fixed. */
  series: HealthSeries[];
  /** Counts summed over the range; medians taken over every span in the range. */
  total: Record<string, number | null>;
}

/**
 * One thing that waits for a person, on Home's Needs you list (ticket 0258) and `orch status`'s
 * Waiting on you (ticket 0755), both from `needsYou` in ops/needs.ts.
 */
export interface NeedsItem {
  /**
   * `needs-human`: a job waits on a choice. `awaiting-acceptance`: a completed job's PR waits for
   * a person to accept its acceptance items (the href opens the panel). `person-merge`: a
   * completed job's PR only a person may merge. `accept-policy`: a job's changed factory.json
   * waits to be accepted. `ticket`: an in-progress ticket no job is working on. `question`: an
   * open question ticket waiting on the person.
   */
  kind:
    | 'needs-human'
    | 'awaiting-acceptance'
    | 'person-merge'
    | 'accept-policy'
    | 'ticket'
    | 'question';
  repo: string;
  /** The job id, or the ticket's zero-padded key. */
  ref: string;
  title: string;
  /** The dashboard hash of the job or ticket. */
  href: string;
  /** The ticket's zero-padded key; null for a job with no ticket. */
  ticket: string | null;
  /** The job's PR URL (for a ticket, its newest job's); null when there is none. */
  prUrl: string | null;
  /** The needed sentence, the merge step, the ticket's state, or what the question needs. */
  text: string;
  /**
   * For `needs-human`: each choice, with `chooseLink` and its command when available now, and
   * whether the brief recommends it.
   */
  choices: {
    label: string;
    effect: string;
    link: string | null;
    recommended: boolean;
    command: string | null;
  }[];
  /** For `ticket`: the unticked boxes of a merged ticket (`ticketFinish`); empty otherwise. */
  remaining: string[];
  /**
   * For a merged ticket with boxes left: each `finishOptions` entry, with its `?finish=` hash (a
   * step links to the ticket page) and its command (null for a step).
   */
  finish: { label: string; href: string; command: string | null }[];
}

/** `GET /api/home`: what needs a person across every repository, and whether `orch ui` is stale. */
export interface HomeView {
  needs: NeedsItem[];
  /** web/dist/index.html is newer than when this `orch ui` started. */
  dashboardStale: boolean;
}

/** One open PR of a repository, from recorded rows only. */
export interface RepoPr {
  jobId: string;
  title: string;
  url: string | null;
  phase: PrPhase;
  ci: CiView;
}

/**
 * One row of the Repos tab: a repository identity known from tickets, jobs, `mergeRepos`,
 * `jobCheckouts`, or a pause.
 */
export interface RepoRow {
  identity: string;
  /** The row's checkout (`repoCheckout`); null with `checkoutReason` when there is none. */
  checkout: string | null;
  checkoutReason: string | null;
  /**
   * The checkout the user's `jobCheckouts` names for it, which its ticket jobs are created from,
   * and why that entry is refused (then no ticket job is created); null when none is set.
   */
  jobCheckout: { path: string; refused: string | null } | null;
  /**
   * The keys of every controller slot that overlaps this repository (`scopesOverlap`), the
   * unscoped slot excluded: the row's controller is the runner poll's entry with one of them.
   */
  slotKeys: string[];
  tickets: { ready: number; inProgress: number; blocked: number };
  prs: RepoPr[];
  /** `checkReadiness` on the job checkout when one is set and usable, else on the checkout; null without one. */
  readiness: { status: string; ready: boolean; detail: string; next: string | null } | null;
  autoMerge: boolean;
  /** Paused (`orch repo pause`): its open tickets are blocked; work in progress continues. */
  paused: boolean;
  /** `verification.flaky` events of its jobs and completed runs, over the last 7 days. */
  flake: { flaky: number; runs: number };
}

/** `GET /api/repos/overview`: the Repos tab, loaded on open and on Refresh, never polled. */
export interface ReposOverview {
  rows: RepoRow[];
}

/** `POST /api/controllers/stop`: file a stop request for a live controller slot. */
export interface StopRequestBody {
  action: 'stop';
  which: 'next' | 'now';
  slot: string | null;
}

/** `POST /api/repos/merge`: the auto-merge switch, by identity (never a path). */
export interface RepoMergeBody {
  repo: string;
  enabled: boolean;
}

/** `POST /api/repos/pause`: pause or resume a repository, by identity (never a path). */
export interface RepoPauseBody {
  repo: string;
  paused: boolean;
}

/** `POST /api/jobs/archive`: archive finished jobs older than `days` days. */
export interface BulkArchiveBody {
  days: number;
}

/**
 * `GET /api/running`: the header's running dots (ticket 0519). What runs is a live controller
 * (`runnerStatus`) or a live checkout claim (`listCheckouts`); nothing else is detected.
 */
export interface RunningView {
  /** Live controllers, by start time. */
  controllers: {
    key: string | null;
    scope: string;
    repo: string | null;
    mode: ControllerStatus['mode'];
    startedAt: string | null;
    inFlight: InFlightStatus[];
  }[];
  /** Live checkout claims (sessions seen once they edit a file), by claim time. */
  sessions: {
    session: string;
    /** The checkout root, as shown (`displayPath`). */
    checkout: string;
    claimedAt: string;
    /** The later of the last claim renewal and the transcript's last write. */
    activeAt: string;
  }[];
  /**
   * Since when nothing has run: the latest of the last controller's end and every expired
   * claim's end. Released claims leave no trace, so this is approximate; `none` is no session
   * seen and no controller ended.
   */
  idle: {
    since: string | null;
    source: 'controller' | 'session' | 'none';
    last: RunnerStatus['last'];
  };
}
