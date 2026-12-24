/**
 * Human actions on a job from the dashboard (or any non-session tool). Each one is a short
 * ownership episode as session `dashboard`: claim, apply validated workflow transitions, release.
 * Nothing here wakes a Claude session; the result always says the job must be resumed.
 * `cancelJob` is shared with `orch factory cancel`, where the caller is a session of its own.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkArtifact } from '../core/artifact-rules.ts';
import { ValidationError } from '../core/errors.ts';
import { displayPath, DEFAULT_PORT, jobArtifactDir } from '../core/paths.ts';
import {
  type ActionSource,
  type BoxNote,
  briefBoxes,
  type BriefBox,
  cannotAcceptDelivery,
  cannotMerge,
  cannotRefreshPr,
  cannotRetriggerCi,
  type Choice,
  type ChoiceKind,
  type ChoiceTaken,
  type Completion,
  defaultChoices,
  dispositionChoices,
  type DispositionKind,
  isDisposition,
  MAX_CI_REPAIRS_REASON,
  MAX_ROUNDS_REASON,
  SCOPE_GAP_REASON,
  type Stage,
  TERMINAL_STATUSES,
  withDefaultChoice,
} from '../core/workflow.ts';
import type { Brief, ChoiceView } from '../server/types.ts';
import { viewPr } from '../integrations/github.ts';
import type { Store } from '../storage/client.ts';
import { findArtifact } from '../storage/artifacts.ts';
import { eventsOfTypes, latestEventsByJob } from '../storage/events.ts';
import { policyFingerprint } from '../core/verification.ts';
import { ticketKey } from '../core/tickets.ts';
import {
  getJob,
  listJobs,
  mergeRecordedFor,
  postNotice as storeNotice,
  setArchived,
  supersedeJob,
  transitionJob,
} from '../storage/jobs.ts';
import { allTickets, getTicket } from '../storage/tickets.ts';
import type { Event, Job, Ticket } from '../storage/schema.ts';
import { authorizePolicy } from '../storage/verification.ts';
import { ghCwd, repoCheckout, requireBaseOnOrigin } from './repo.ts';
import { pauseMessage, setRepositoryPaused } from './tickets.ts';
import { terminalAt } from './stats.ts';
import { observePr, retriggerCi } from './github.ts';
import { type LeaseMode, withLease } from './lease.ts';
import { acceptanceLines, acceptanceView, acceptItem, rejectItem } from './acceptance.ts';
import { addArtifact } from './gates.ts';
import {
  completionFor,
  mergeJob,
  type MergeResult,
  refreshPr,
  relandJob,
  setMergeForRepository,
  ticketText,
} from './merge.ts';
import { worktreeOf } from './tree.ts';
import { candidatePolicy } from './verify.ts';
import { loadConfig, planJob } from './factory.ts';
import { controllerContinues, requestStop, runnerSlots } from './runner-state.ts';
import {
  type BaseConflicts,
  baseConflicts,
  dropWorktree,
  fixConflictsRoute,
  integrateBase,
} from './worktree.ts';

export const DASHBOARD_ACTIONS = [
  'approve',
  'request-review',
  'request-rework',
  'accept-policy',
  'accept-delivery',
  'retrigger-ci',
  'cancel',
  'archive',
  'unarchive',
  'merge',
  'refresh-pr',
  'remove-worktree',
  'fix-conflicts',
  'answer',
  'edit-spec',
  'accept-item',
  'reject-item',
] as const;
export type DashboardAction = (typeof DASHBOARD_ACTIONS)[number];
export const DASHBOARD_SESSION = 'dashboard';

/** The dashboard action that answers a needs-human choice of each kind. */
export const CHOICE_ACTIONS: Record<ChoiceKind, DashboardAction> = {
  resume: 'approve',
  rework: 'request-rework',
  review: 'request-review',
  'accept-delivery': 'accept-delivery',
  'accept-policy': 'accept-policy',
  'retrigger-ci': 'retrigger-ci',
  cancel: 'cancel',
  duplicate: 'cancel',
  close: 'cancel',
  split: 'cancel',
  'split:hold': 'cancel',
  drop: 'cancel',
  question: 'cancel',
};

/**
 * The choices a human may answer while the job waits in needs-human, null otherwise: the newest
 * `job.blocked` event's, with the default primary added when none of them continues the job
 * (`withDefaultChoice`), so an event that recorded none still offers `defaultChoices`; then,
 * while the job's ticket is in progress, the ticket decisions none of them is
 * (`dispositionChoices`), so an escalation orch wrote itself offers them too. Existing indexes
 * never move. Every reader of choices uses this rule.
 */
export function currentChoices(store: Store, job: Job): Choice[] | null {
  return blocked(store, job)?.choices ?? null;
}

interface Blocked {
  choices: Choice[];
  /** How many of `choices`, at the end, are derived ticket decisions. */
  derived: number;
  reason: string | null;
  ticket: Ticket | null;
  boxes: BriefBox[];
}

function blocked(store: Store, job: Job): Blocked | null {
  if (job.stage !== 'needs-human' || TERMINAL_STATUSES.includes(job.status)) return null;
  const payload = eventsOfTypes(store.db, job.id, ['job.blocked'])[0]?.payload ?? {};
  const recorded = Array.isArray(payload['choices']) ? (payload['choices'] as Choice[]) : [];
  const reason = typeof payload['reason'] === 'string' ? payload['reason'] : null;
  const own = withDefaultChoice(recorded, defaultChoices(job, reason));
  const ticket = job.ticketId === null ? null : getTicket(store.db, job.ticketId);
  const notes = Array.isArray(payload['boxes']) ? (payload['boxes'] as BoxNote[]) : [];
  const boxes = ticket === null ? [] : briefBoxes(ticket.body, notes);
  const derived = ticket?.status === 'in-progress' ? dispositionChoices(ticket.id, boxes, own) : [];
  return { choices: [...own, ...derived], derived: derived.length, reason, ticket, boxes };
}

/** What a ticket decision does to the job's ticket, in words that name it. */
const DISPOSITION_EFFECT: Record<DispositionKind, (ticket: string) => string> = {
  close: (t) => `${t} is closed as done, with the boxes recorded as met ticked`,
  split: (t) =>
    `${t} is closed as done; its boxes not met move to a new follow-up ticket the queue runs`,
  'split:hold': (t) =>
    `${t} is closed as done; its boxes not met move to a follow-up question held for a person`,
  drop: (t) => `${t} is dropped; it will not be run again`,
  question: (t) =>
    `${t} goes back to open as a question for a person; no controller runs it until it is retyped`,
};

/** What picking a choice of each kind does, in one line (the dialog in Actions.tsx says more). */
function choiceEffect(c: Choice, ticket: string | null): string {
  if (isDisposition(c.kind)) {
    const t = ticket === null ? 'its ticket' : `ticket ${ticket}`;
    return `the job ends for good and ${DISPOSITION_EFFECT[c.kind](t)}`;
  }
  switch (c.kind) {
    case 'resume':
      return `the job goes back to ${c.to ?? 'its stage'} and carries on from there`;
    case 'rework':
      return 'the builder reworks the change, then it is reviewed again';
    case 'review':
      return 'the reviewers look at the current change again';
    case 'accept-delivery':
      return 'the job is closed as delivered without a CI verdict; nothing is merged';
    case 'accept-policy':
      return 'the changed verification checks (factory.json) are accepted and the job continues';
    case 'retrigger-ci':
      return 'the PR is closed and reopened so GitHub runs its checks for the same commit (anyone watching the PR is notified), and the job goes back to ci';
    case 'cancel':
      return 'the job ends for good; its branch and worktree are kept';
    case 'duplicate':
      return `the job ends for good and its ticket is closed as a duplicate of ${c.of === undefined ? 'the named ticket' : ticketKey(c.of)}; it will not be run again`;
  }
}

/** Why the job stopped, in words a person needs no orch knowledge for. */
function situation(job: Job, reason: string | null): string {
  if (reason === MAX_ROUNDS_REASON)
    return 'Reviewers still ask for changes after the last allowed round';
  if (reason === MAX_CI_REPAIRS_REASON) return 'CI still fails after the allowed repairs';
  if (reason === SCOPE_GAP_REASON) return 'The approver still finds requested work missing';
  switch (job.returnStage) {
    case 'ci':
      return 'CI cannot go on without a decision';
    case 'approve':
      return 'The approver asks a person to decide';
    case 'spec':
      return 'The spec needs a decision from a person';
    case 'review':
      return 'The review needs a decision from a person';
    default:
      return 'The job needs a decision from a person';
  }
}

export interface NeedsHuman {
  /** One plain sentence: what is needed, naming each available choice. */
  needed: string;
  /** `currentChoices` in order (the index is the `answer` choice), each with its effect. */
  choices: ChoiceView[];
  /** What was asked, each ticket box with its status, and why the job stopped. */
  brief: Brief;
}

/**
 * What a job waiting in needs-human asks of a person, null otherwise: the one view the dashboard,
 * the status mail, the controller's stop line, its summary, and `orch status` all show. `actions`
 * is the detail view's `allowedActions`; without it they are derived as the mail does.
 */
export function needsHuman(
  store: Store,
  job: Job,
  actions?: readonly DashboardAction[],
  // Home and the runner's waiting jobs (GET /api/home, GET /api/runner) pass a cached one
  // (decision 2026-12-13-dashboard-read-caches).
  drift: typeof policyDrift = policyDrift,
  /** With `actions`: the `candidateError` of the plan they came from (`drift` is not read then). */
  candidateError: string | null = null,
): NeedsHuman | null {
  const b = blocked(store, job);
  if (b === null) return null;
  let allowed = actions;
  // Why the installed orch cannot read the worktree's factory.json: Accept policy cannot succeed.
  let unreadable = candidateError;
  if (allowed === undefined) {
    const d = drift(store, job);
    unreadable = d.candidateError;
    allowed = allowedActions(
      job,
      d.required,
      null,
      null,
      true,
      mergeRecordedFor(store.db, [job.id]).has(job.id),
    );
  }
  const key = b.ticket === null ? null : ticketKey(b.ticket.id);
  const choices = b.choices.map((c, n): ChoiceView => {
    const action = CHOICE_ACTIONS[c.kind];
    const decides = isDisposition(c.kind);
    return {
      ...c,
      action,
      // A ticket decision applies only to a ticket still in progress (`disposeTicketForCancel`).
      available:
        allowed.includes(action) &&
        (!decides || b.ticket?.status === 'in-progress') &&
        (c.kind !== 'accept-policy' || unreadable === null),
      effect: choiceEffect(c, key),
      ...(decides ? { command: `orch job answer ${job.id} ${String(n)}` } : {}),
    };
  });
  // The sentence names the recorded or default answers; the derived ticket decisions are one clause.
  const own = choices.slice(0, choices.length - b.derived);
  const open = own.filter((c) => c.available);
  const labels = (open.length > 0 ? open : own).map((c) => `"${c.label}"`);
  const list =
    labels.length <= 1
      ? (labels[0] ?? '')
      : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1) ?? ''}`;
  const decide = b.derived > 0 && key !== null ? `, or decide ticket ${key}` : '';
  const cannotRead =
    unreadable === null
      ? ''
      : `The installed orch cannot read the worktree's factory.json (${unreadable}), so its policy cannot be accepted until orch is updated or the file is fixed. `;
  return {
    needed: `${cannotRead}${situation(job, b.reason)}: pick ${list}${decide}.`,
    choices,
    brief: {
      ticket: key,
      title: b.ticket?.title ?? job.title,
      boxes: b.boxes,
      reason: b.reason,
      recommended: 0,
      acceptance: acceptanceLines(acceptanceView(store, job)),
    },
  };
}

interface PolicyDrift {
  /** The job's factory.json changed so a person must accept it (`accept-policy`). */
  required: boolean;
  /** Why the installed orch cannot parse the worktree's factory.json, or null when it can. */
  candidateError: string | null;
}

/** The job's policy drift, from its plan (Git). */
export function policyDrift(store: Store, job: Job): PolicyDrift {
  try {
    const policy = planJob(store, job.id).verification?.policy;
    return {
      required: policy?.authorization === 'required',
      candidateError: policy?.candidateError ?? null,
    };
  } catch {
    return { required: false, candidateError: null }; // no plan: no policy drift, as on the board
  }
}

/** The dashboard link that opens choice `n`'s confirm dialog; opening it changes nothing. */
export function chooseLink(jobId: string, n: number): string {
  return `http://127.0.0.1:${String(DEFAULT_PORT)}/#/jobs/${jobId}?choose=${String(n)}`;
}

export interface ChoiceLink {
  label: string;
  effect: string;
  /** `chooseLink` for an available choice; null when its action is not allowed now. */
  link: string | null;
  /** The first choice: the one the escalation recommends. */
  recommended: boolean;
  /** `orch job answer <job> <n>` for an available ticket decision; null otherwise. */
  command: string | null;
}

/** The choices as text surfaces print them: label, effect, and link by `currentChoices` index. */
export function choiceLinks(jobId: string, view: NeedsHuman): ChoiceLink[] {
  return view.choices.map((c, n) => ({
    label: c.label,
    effect: c.effect,
    link: c.available ? chooseLink(jobId, n) : null,
    recommended: n === view.brief.recommended,
    command: c.available ? (c.command ?? null) : null,
  }));
}

/** One line per choice for mail and terminal. */
export function choiceLine(c: ChoiceLink): string {
  const how = c.link ?? '(not available now)';
  return (
    `${c.label}${c.recommended ? ' (recommended)' : ''}: ${c.effect}. ${how}` +
    (c.command === null ? '' : ` (or ${c.command})`)
  );
}

/**
 * The brief as every text surface prints it (status mail, `orch job show`, `orch status`, the
 * controller's stop line and summary): what was asked, each ticket box with its status and
 * evidence, why the job stopped, then one line per choice.
 */
export function briefLines(jobId: string, view: NeedsHuman): string[] {
  const { brief } = view;
  return [
    `Asked: ${brief.ticket === null ? '' : `ticket ${brief.ticket} `}${brief.title}`,
    ...(brief.boxes.length === 0 ? [] : ['Boxes:']),
    ...brief.boxes.map(
      (b) => `  [${b.status}] ${b.item}${b.evidence === null ? '' : `: ${b.evidence}`}`,
    ),
    `Why: ${brief.reason ?? 'no reason was recorded'}`,
    ...(brief.acceptance.length === 0 ? [] : ['Acceptance items:']),
    ...brief.acceptance.map((l) => `  ${l}`),
    'Choices:',
    ...choiceLinks(jobId, view).map((c) => `  ${choiceLine(c)}`),
  ];
}

export interface ActionInput {
  action: DashboardAction;
  reason?: string | undefined;
  /** Take the job from a session whose lease is still live. */
  force?: boolean | undefined;
  /** For `approve`: stage to return to (defaults to the stage the job was escalated from). */
  to?: Stage | undefined;
  /** For `answer`: the index of the picked choice in `currentChoices`. */
  choice?: number | undefined;
  /** For `edit-spec`: the new spec.md text. */
  content?: string | undefined;
  /** For `accept-item` and `reject-item`: the acceptance item's id. */
  item?: string | undefined;
  /** For `accept-item` and `reject-item`: the digest the person was shown. */
  digest?: string | undefined;
  /** For `reject-item` of a question: the person's own answer. */
  answer?: string | undefined;
}

/** Job row minus the credential; the only shape that leaves the process. */
export function withoutToken(job: Job): Omit<Job, 'ownerToken'> {
  const copy: Partial<Job> = { ...job };
  delete copy.ownerToken;
  return copy as Omit<Job, 'ownerToken'>;
}

/**
 * Actions `dashboardAction` would not refuse outright in this state. The dashboard renders only
 * these; the server still re-checks every POST, so this is presentation, not authorization.
 */
export function allowedActions(
  job: Pick<
    Job,
    | 'status'
    | 'stage'
    | 'round'
    | 'returnStage'
    | 'prUrl'
    | 'ciHead'
    | 'ciStatus'
    | 'prState'
    | 'archivedAt'
    | 'worktreePath'
    | 'supersededBy'
  >,
  policyDrift: boolean,
  completion: Completion = null,
  /** `baseConflicts` for the job: what reports conflicts with the base, or null for none. */
  conflicts: BaseConflicts | null = null,
  /** `currentChoices` found choices to answer. */
  choices = false,
  /** The job has merge evidence (`mergeRecordedFor`): Refresh PR has nothing left to record. */
  mergeRecorded = false,
): DashboardAction[] {
  const pr: DashboardAction[] = [];
  if (cannotMerge(job, completion) === null) pr.push('merge');
  if (cannotRefreshPr(job, mergeRecorded) === null) pr.push('refresh-pr');
  const fix =
    conflicts !== null &&
    (conflicts.files.length > 0 || conflicts.github) &&
    fixConflictsRoute(job) !== null;
  // A finished job can only be hidden from (or brought back to) the board's default views, have
  // its PR merged or re-read, a conflicting open PR re-landed, and, once that PR is merged or
  // when the job is cancelled, have its worktree removed.
  if (TERMINAL_STATUSES.includes(job.status)) {
    if (fix) pr.push('fix-conflicts');
    if (cannotRemoveWorktree(job) === null) pr.push('remove-worktree');
    return [...pr, job.archivedAt === null ? 'archive' : 'unarchive'];
  }
  const out: DashboardAction[] = [...pr];
  if (job.stage === 'needs-human') out.push('approve');
  if (job.stage === 'needs-human' && choices) out.push('answer');
  if (cannotEditSpec(job) === null) out.push('edit-spec');
  if (fix) out.push('fix-conflicts');
  if (job.round > 0) out.push('request-review');
  out.push('request-rework');
  if (policyDrift) out.push('accept-policy');
  // The same rule the transition applies: never for a pending or failing CI result.
  if (cannotAcceptDelivery(job) === null) out.push('accept-delivery');
  if (cannotRetriggerCi(job) === null) out.push('retrigger-ci');
  out.push('cancel');
  return out;
}

/**
 * Why spec.md may not be edited from the dashboard, or null: only while a spec escalation waits
 * in needs-human (`returnStage` spec), the one state `assertStageOwns` lets it be re-registered.
 */
export function cannotEditSpec(job: Pick<Job, 'status' | 'stage' | 'returnStage'>): string | null {
  if (TERMINAL_STATUSES.includes(job.status)) return `the job is ${job.status}`;
  if (job.stage !== 'needs-human' || job.returnStage !== 'spec') {
    return 'only a job waiting in needs-human after a spec escalation qualifies';
  }
  return null;
}

/**
 * Edit spec.md: validate the text, write it, and register it with `replace` through
 * `addArtifact`, the path `orch job artifact add --replace` takes. The job stays in needs-human;
 * the challenger reviews the edit once a human answers the resume-to-spec choice.
 */
function editSpec(store: Store, before: Job, input: ActionInput): ActionResult {
  const refuse = (job: Job) => {
    const why = cannotEditSpec(job);
    if (why) throw new ValidationError(`Cannot edit spec.md: ${why}.`);
  };
  refuse(before);
  const content = input.content ?? '';
  // Before touching disk, so an invalid edit never overwrites the last valid spec.
  checkArtifact('spec.md', content);
  const file = join(jobArtifactDir(before.id, store.paths), 'spec.md');
  const previous = findArtifact(store.db, before.id, 'spec.md')?.sha256 ?? null;
  if (createHash('sha256').update(content).digest('hex') === previous) {
    return {
      job: withoutToken(before),
      message: 'spec.md is unchanged; nothing was replaced.',
    };
  }
  const artifact = withLease(store, before, DASHBOARD_SESSION, input.force, (token) => {
    refuse(getJob(store.db, before.id));
    let old: string | null = null;
    try {
      old = readFileSync(file, 'utf8');
    } catch {
      /* no spec.md on disk: nothing to restore */
    }
    writeFileSync(file, content, 'utf8');
    try {
      return addArtifact(store, before.id, 'spec.md', { token, replace: true });
    } catch (err) {
      if (old !== null) writeFileSync(file, old, 'utf8');
      throw err;
    }
  });
  const job = getJob(store.db, before.id);
  return {
    job: withoutToken(job),
    message:
      `spec.md replaced (${(artifact.sha256 ?? '').slice(0, 7)}). The job still waits in ` +
      'needs-human: pick the resume-to-spec choice so the spec challenger reviews the edit.',
  };
}

/**
 * Why a worktree may not be removed without the owner token (dashboard, tokenless
 * `orch worktree remove`), or null: only on a cancelled job, whatever its PR, or a finished job
 * after its PR merged. A completed job with an unmerged PR keeps its worktree: Merge integrates a
 * moved base there (decision 2026-12-09-cancelled-worktrees-remove-without-token).
 */
export function cannotRemoveWorktree(
  job: Pick<Job, 'status' | 'prState' | 'worktreePath'>,
): string | null {
  if (!TERMINAL_STATUSES.includes(job.status)) return `the job is still ${job.status}`;
  if (job.worktreePath === null) return 'the job has no worktree';
  if (job.status === 'cancelled' || job.prState === 'merged') return null;
  return `the PR is ${job.prState ?? 'not recorded'}, not merged`;
}

export interface ActionResult {
  job: Omit<Job, 'ownerToken'>;
  message: string;
  /** Present unless the job is finished: the command a session runs to carry on. */
  resumeCommand?: string;
}

function target(action: DashboardAction, job: Job, to: Stage | undefined): Stage {
  if (action === 'request-review') {
    if (job.round === 0)
      throw new ValidationError('Nothing has been built yet; request rework instead.');
    return 'review';
  }
  if (action === 'request-rework') return 'build';
  // approve
  const stage = to ?? job.returnStage ?? undefined;
  if (!stage || stage === 'needs-human' || stage === 'completed') {
    throw new ValidationError('Resume needs a stage to return to (to: <stage>).');
  }
  return stage;
}

export interface CancelInput {
  session: string;
  /** Who cancels, kept on `job.cancelled`. */
  source: ActionSource;
  /** The needs-human choice a dashboard answer took, kept on `job.cancelled`. */
  choice?: ChoiceTaken | undefined;
  /** A `duplicate` answer: close the job's ticket as a duplicate of this one, not reopen it. */
  duplicateOf?: number | undefined;
  /** A ticket decision answered: applied to the job's ticket in the cancel's transaction. */
  disposition?: DispositionKind | undefined;
  /** Recorded verbatim on the `job.cancelled` event. */
  reason: string;
  /** Take the job from a session whose lease is still live. */
  force?: boolean | undefined;
  /** Defaults to `session` (a CLI caller); the dashboard passes `dashboard`. */
  mode?: LeaseMode | undefined;
  /** Run inside the lease on the re-read job before cancelling; throws to refuse (`answer`). */
  check?: ((current: Job) => void) | undefined;
}

/**
 * Cancel a job in one short episode as `session`: refuse a finished job before claiming, claim,
 * cancel (which releases the job in the same write). `orch factory cancel` and the dashboard's
 * Cancel both come here.
 */
export function cancelJob(store: Store, id: string, input: CancelInput): ActionResult {
  const before = getJob(store.db, id);
  if (TERMINAL_STATUSES.includes(before.status)) {
    throw new ValidationError(`Job is already ${before.status}.`);
  }
  if (input.reason.trim() === '') {
    throw new ValidationError('Cancelling needs a reason; it is recorded with the job.');
  }
  withLease(
    store,
    before,
    input.session,
    input.force,
    (token) => {
      input.check?.(getJob(store.db, id));
      transitionJob(store, id, 'cancel', {
        token,
        reason: input.reason,
        source: input.source,
        choice: input.choice,
        duplicateOf: input.duplicateOf,
        disposition: input.disposition,
      });
    },
    input.mode ?? 'session',
  );
  return { job: withoutToken(getJob(store.db, id)), message: `Job cancelled (${input.reason}).` };
}

export interface RemoveWorktreeInput {
  session: string;
  force?: boolean | undefined;
  /** Defaults to `session` (a CLI caller); the dashboard passes `dashboard`. */
  mode?: LeaseMode | undefined;
  repo?: string | undefined;
}

/**
 * Remove the worktree of a cancelled job, or of a finished job once its PR merged
 * (`cannotRemoveWorktree`), in one short episode as `session`. The
 * dashboard's Remove worktree and a tokenless `orch worktree remove` both come here. dropWorktree
 * refuses uncommitted changes and keeps the branch.
 */
export function removeMergedWorktree(
  store: Store,
  id: string,
  input: RemoveWorktreeInput,
): ActionResult {
  const before = getJob(store.db, id);
  const refused = cannotRemoveWorktree(before);
  if (refused) throw new ValidationError(`Cannot remove the worktree: ${refused}.`);
  const path = before.worktreePath ?? '';
  withLease(
    store,
    before,
    input.session,
    input.force,
    (token) => dropWorktree(store, id, { token }, { repo: input.repo }),
    input.mode ?? 'session',
  );
  return {
    job: withoutToken(getJob(store.db, id)),
    message: `Removed the worktree ${displayPath(path)}. The branch ${before.branch ?? ''} is kept.`,
  };
}

/**
 * Post a notice for the job's session: shown by its next `orch factory next|status` until the
 * owner acknowledges it. No lease: the poster is not the owner. `orch job notice post` and the
 * dashboard's prompt box (todo 0058) both come here.
 */
export function postNotice(
  store: Store,
  id: string,
  input: { text: string; actor: string },
): ReturnType<typeof storeNotice> {
  return storeNotice(store, id, input);
}

export interface SupersedeInput {
  /** The replacement job. */
  by: string;
  session: string;
  force?: boolean | undefined;
}

/** `orch job supersede`: record that another job replaced this one, as a short episode. */
export function supersede(store: Store, id: string, input: SupersedeInput): Job {
  const before = getJob(store.db, id);
  withLease(store, before, input.session, input.force, (token) =>
    supersedeJob(store, id, { token }, input.by),
  );
  return getJob(store.db, id);
}

/** What a human at the dashboard can do about a merge `mergeJob` did not make. */
function mergeAdvice(r: MergeResult): string {
  if (r.outcome === 'waiting') return r.reason.replace('try again', 'try Merge again');
  switch (r.code) {
    case 'pr-draft':
      return 'it is a draft on GitHub; mark it ready there, then Refresh PR';
    case 'pr-closed':
      return `${r.reason}; Refresh PR records that here`;
    case 'head-changed':
      return (
        `its head is ${r.prHead?.slice(0, 7) ?? '?'}, not the verified ` +
        `${r.verifiedHead?.slice(0, 7) ?? '?'}; the new commits have no verdict here, so review ` +
        'and merge them on GitHub'
      );
    case 'conflict':
      return 'GitHub reports it CONFLICTING; resolve the conflict on GitHub, then merge there';
    default:
      return r.reason;
  }
}

/**
 * Merge (a human's click) or re-read the PR. Merge is `mergeJob`, the operation `orch job merge`
 * runs, asked not to re-land (Fix merge conflicts does that here); what it did not merge is
 * returned as the error, with what a human can do, except a moved base, which `mergeJob` merges
 * into the branch and reopens the job for (returned as the message).
 */
function prAction(store: Store, before: Job, input: ActionInput): ActionResult {
  if (input.action !== 'merge') {
    const { message } = refreshPr(store, before.id, {
      session: DASHBOARD_SESSION,
      force: input.force,
      mode: 'dashboard',
    });
    return { job: withoutToken(getJob(store.db, before.id)), message };
  }
  const refused = cannotMerge(before, completionFor(store, before));
  if (refused) throw new ValidationError(`Cannot merge: ${refused}.`);
  const url = before.prUrl ?? '';
  const r = mergeJob(store, before.id, {
    session: DASHBOARD_SESSION,
    force: input.force,
    mode: 'dashboard',
    reland: false,
  });
  // Not a failure: the moved base is merged into the branch and the job is back in delivery.
  if (r.outcome === 'base-moved') {
    return { job: withoutToken(getJob(store.db, before.id)), message: r.reason };
  }
  if (r.outcome !== 'merged' && r.outcome !== 'already_merged') {
    throw new ValidationError(
      r.code === 'github-refused' || r.outcome === 'error'
        ? r.reason
        : `Cannot merge ${url}: ${mergeAdvice(r)}.`,
    );
  }
  const did = r.outcome === 'merged' ? 'Merged' : 'GitHub had already merged';
  return {
    job: withoutToken(getJob(store.db, before.id)),
    message: `${did} ${url} at ${r.prHead?.slice(0, 7) ?? '?'}.${ticketText(r.ticket)}`,
  };
}

const resumeCommand = (id: string): string => `orch factory resume ${id} --session <name>`;

/** The command that continues the job when no controller will: `orch do` for a ticket. */
const continueCommand = (job: Job): string =>
  job.ticketId === null ? resumeCommand(job.id) : `orch do ${ticketKey(job.ticketId)}`;

/**
 * What happens to the job after a human acts on it, in words (`controllerContinues`): the running
 * queue controller takes it again, or a person runs the command that continues it. The detail
 * view's after-action line, the action results, and the controller's next step say the same.
 */
export function afterAction(store: Store, job: Job): string {
  if (controllerContinues(store.paths, job)) return 'the controller continues it';
  return job.ticketId === null
    ? `no session is running it; resume it from a Claude Code session with: ${resumeCommand(job.id)}`
    : `no session is running it; run ${continueCommand(job)}`;
}

/**
 * A completed job whose open PR GitHub reports CONFLICTING cannot transition, so it is replaced:
 * re-read the PR, then create a `(re-land)` job that supersedes this one in the same transaction
 * (`relandJob`; nothing else: no claim, worktree, or session).
 */
function reland(store: Store, before: Job, force: boolean | undefined): ActionResult {
  const url = before.prUrl ?? '';
  const created = withLease(store, before, DASHBOARD_SESSION, force, (token) => {
    const pr = viewPr(url, ghCwd(before));
    observePr(store, before.id, pr, { token });
    if (pr.state !== 'OPEN' || pr.mergeable !== 'CONFLICTING') {
      throw new ValidationError(
        `Nothing to re-land: GitHub reports ${url} ${pr.state} and ${pr.mergeable ?? 'UNKNOWN'}, ` +
          'not OPEN and CONFLICTING. No job was created.',
      );
    }
    return relandJob(store, before, token, DASHBOARD_SESSION);
  });
  return {
    job: withoutToken(getJob(store.db, before.id)),
    message:
      `Created ${created.id} to re-land this work on ${before.baseBranch}; this job is marked ` +
      `superseded by it. No session was started: start it in a new Claude Code session with ` +
      `/factory ${created.id}. Once its PR merges, close the old ` +
      `PR: gh pr close ${url} --comment "Superseded by <new PR url>."`,
    resumeCommand: `/factory ${created.id}`,
  };
}

/**
 * Fix merge conflicts. In approve, pr, and ci the base is integrated: a conflicting merge is
 * aborted and recorded, and the job goes back to build for the builder to resolve (in ci without
 * spending a repair, and a clean merge too). A completed job with a conflicting open PR is
 * re-landed instead. orch resolves nothing and starts no session.
 */
function fixConflicts(store: Store, before: Job, force: boolean | undefined): ActionResult {
  if (baseConflicts(store, before) === null) {
    throw new ValidationError(
      'No merge conflicts with the base to fix: only a job in approve, pr, or ci, or a completed ' +
        'job with an open PR not yet superseded, whose branch conflicts with its base (or whose ' +
        'PR GitHub last reported CONFLICTING) qualifies.',
    );
  }
  if (fixConflictsRoute(before) === 're-land') return reland(store, before, force);
  const r = withLease(store, before, DASHBOARD_SESSION, force, (token) =>
    integrateBase(store, before.id, { token }),
  );
  const job = getJob(store.db, before.id);
  const resume = resumeCommand(before.id);
  const ref = r.integration.baseRef;
  const conflicts = r.integration.conflicts ?? [];
  let message: string;
  if (r.integration.status === 'conflict') {
    message =
      `Merging ${ref} conflicts in ${conflicts.join(', ') || 'unknown files'}: the merge was aborted ` +
      `and the job returned to ${job.stage} (pending) so the builder resolves them.`;
  } else if (r.next === 'rework' && before.stage === 'ci') {
    message =
      `Merged ${ref} cleanly at ${r.merge.head.slice(0, 7)}; the new head needs verification, ` +
      `approval, and the pr stage before it is pushed, so the job returned to ${job.stage} (pending).`;
  } else if (r.next === 'rework') {
    message = `Merged ${ref}, but the merge needs the builder: the job returned to ${job.stage} (pending).`;
  } else if (r.integration.status === 'up-to-date') {
    message = `Nothing to merge: the branch already contains ${ref}.`;
  } else {
    message =
      `Merged ${ref} cleanly at ${r.merge.head.slice(0, 7)} (the base changed since the check); ` +
      'the merge needs fresh verification.';
  }
  if (before.stage === 'ci' && r.next === 'rework') message += ' No CI repair was used.';
  return {
    job: withoutToken(job),
    message: `${message} No session is running it; resume it from a Claude Code session with: ${resume}`,
    resumeCommand: resume,
  };
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function dashboardAction(store: Store, id: string, input: ActionInput): ActionResult {
  if (input.action === 'accept-item' || input.action === 'reject-item') {
    return decideItem(store, id, input);
  }
  return input.action === 'answer' ? answer(store, id, input) : runAction(store, id, input);
}

/**
 * The acceptance panel's Accept and Reject (`ops/acceptance.ts`), as the dashboard: an accept
 * only records the decision; a reject also returns the job to build, in a short lease.
 */
function decideItem(store: Store, id: string, input: ActionInput): ActionResult {
  if (input.item === undefined || input.digest === undefined) {
    throw new ValidationError(`${input.action} needs the item and the digest it was shown with.`);
  }
  const decide = {
    item: input.item,
    digest: input.digest,
    note: input.reason,
    answer: input.answer,
    session: DASHBOARD_SESSION,
    source: 'dashboard',
    force: input.force,
  } as const;
  if (input.action === 'accept-item') {
    const r = acceptItem(store, id, decide);
    return { job: withoutToken(r.job), message: r.message };
  }
  const r = rejectItem(store, id, decide);
  return {
    job: withoutToken(r.job),
    message: `${r.message} ${capital(afterAction(store, r.job))}.`,
    resumeCommand: continueCommand(r.job),
  };
}

/**
 * `orch job answer`: answer ticket decision `choice` from a terminal, through the dashboard's
 * `answer` but claiming as `orch factory cancel` does (`session`, lease mode `session`, source
 * `cli`). Any other kind of choice is refused: those keep their own commands or the dashboard.
 */
export function answerFromCli(
  store: Store,
  id: string,
  input: {
    choice: number;
    note?: string | undefined;
    session: string;
    force?: boolean | undefined;
  },
): ActionResult {
  return answer(
    store,
    id,
    { action: 'answer', choice: input.choice, reason: input.note, force: input.force },
    input.session,
  );
}

/**
 * Answer a needs-human choice: run exactly the action it maps to, with that action's refusals,
 * after checking inside its lease that the job still offers the same choice. An unfinished job
 * then carries the answer to its next session as a notice. `cli` is the session of a terminal
 * caller (`answerFromCli`); absent, the dashboard answers.
 */
function answer(store: Store, id: string, input: ActionInput, cli?: string): ActionResult {
  const pick = (job: Job): Choice => {
    if (TERMINAL_STATUSES.includes(job.status)) {
      throw new ValidationError(`Job is already ${job.status}.`);
    }
    const choices = currentChoices(store, job);
    if (!choices) {
      throw new ValidationError('Only a job waiting in needs-human can be answered.');
    }
    const c = input.choice === undefined ? undefined : choices[input.choice];
    if (!c) {
      throw new ValidationError(`choice must be 0 to ${String(choices.length - 1)}.`);
    }
    return c;
  };
  const choice = pick(getJob(store.db, id));
  if (cli !== undefined && !isDisposition(choice.kind)) {
    throw new ValidationError(
      `Choice ${String(input.choice)} "${choice.label}" is not a ticket decision, so orch job ` +
        `answer does not take it: answer it on the dashboard, ${chooseLink(id, input.choice ?? 0)}`,
    );
  }
  const note = input.reason?.trim() ?? '';
  const said = `"${choice.label}"${note === '' ? '' : `: ${note}`}`;
  const r = runAction(
    store,
    id,
    {
      action: CHOICE_ACTIONS[choice.kind],
      to: choice.to,
      reason: `answer ${said}`,
      force: input.force,
    },
    (current) => {
      const again = pick(current);
      if (
        again.kind !== choice.kind ||
        again.to !== choice.to ||
        again.of !== choice.of ||
        again.label !== choice.label
      ) {
        throw new ValidationError('The job was escalated again with other choices; reload it.');
      }
    },
    choice,
    cli,
  );
  const job = getJob(store.db, id);
  if (TERMINAL_STATUSES.includes(job.status)) {
    const ticket =
      isDisposition(choice.kind) && job.ticketId !== null
        ? getTicket(store.db, job.ticketId)
        : null;
    const decided =
      ticket === null
        ? ''
        : ` Ticket ${ticketKey(ticket.id)} is now ${ticket.status}` +
          (choice.kind === 'question' ? ' as a question.' : '.');
    return { ...r, message: `Answered "${choice.label}": ${r.message}${decided}` };
  }
  // Outside the transition's transaction: if this fails the job has moved, and the note is still
  // in the recorded reason.
  postNotice(store, id, { text: `Human answered ${said}`, actor: DASHBOARD_SESSION });
  return {
    job: withoutToken(job),
    message:
      `Answered "${choice.label}": the job returned to ${job.stage} (pending), and the answer is ` +
      `posted as a notice for its next session. ${capital(afterAction(store, job))}.`,
    resumeCommand: continueCommand(job),
  };
}

function runAction(
  store: Store,
  id: string,
  input: ActionInput,
  check: (current: Job) => void = () => undefined,
  answered?: Choice,
  /** The session of a terminal caller (`answerFromCli`), which only ever reaches Cancel. */
  cli?: string,
): ActionResult {
  const choice: ChoiceTaken | undefined = answered && {
    kind: answered.kind,
    label: answered.label,
  };
  const by = { source: cli === undefined ? 'dashboard' : 'cli', choice } as const;
  const before = getJob(store.db, id);
  if (input.action === 'merge' || input.action === 'refresh-pr') {
    return prAction(store, before, input);
  }
  if (input.action === 'fix-conflicts') return fixConflicts(store, before, input.force);
  if (input.action === 'edit-spec') return editSpec(store, before, input);
  if (input.action === 'remove-worktree') {
    return removeMergedWorktree(store, id, {
      session: DASHBOARD_SESSION,
      force: input.force,
      mode: 'dashboard',
    });
  }
  if (input.action === 'archive' || input.action === 'unarchive') {
    const archive = input.action === 'archive';
    // Refuse before claiming so a refused request leaves the row untouched; setArchived
    // re-checks both rules inside its transaction.
    if (!TERMINAL_STATUSES.includes(before.status)) {
      throw new ValidationError(
        `Only a finished job can be archived; this one is ${before.status}.`,
      );
    }
    if (archive !== (before.archivedAt === null)) {
      throw new ValidationError(archive ? 'Job is already archived.' : 'Job is not archived.');
    }
    const note = input.reason?.trim();
    withLease(store, before, DASHBOARD_SESSION, input.force, (token) =>
      setArchived(store, id, { token }, archive, note === '' ? undefined : note),
    );
    return {
      job: withoutToken(getJob(store.db, id)),
      message: archive
        ? 'Job archived: hidden from the board unless Show is set to archived.'
        : 'Job unarchived: it is back in the board views.',
    };
  }
  if (TERMINAL_STATUSES.includes(before.status)) {
    throw new ValidationError(`Job is already ${before.status}.`);
  }
  if (input.action === 'approve' && before.stage !== 'needs-human') {
    throw new ValidationError('Only a job waiting in needs-human can be approved from here.');
  }
  if (input.action === 'accept-delivery') {
    const refused = cannotAcceptDelivery(before);
    if (refused) throw new ValidationError(`Cannot accept delivery: ${refused}.`);
    // A manual close-out is recorded with why the human made it; there is no default reason.
    if (!input.reason?.trim()) {
      throw new ValidationError('Accepting delivery needs a reason; it is recorded with the job.');
    }
  }
  if (input.action === 'retrigger-ci') {
    const refused = cannotRetriggerCi(before);
    if (refused) throw new ValidationError(`Cannot re-trigger CI: ${refused}.`);
  }
  const text = input.reason?.trim();
  const reason = `${by.source}: ${text !== undefined && text !== '' ? text : input.action}`;
  if (input.action === 'cancel') {
    return cancelJob(store, id, {
      session: cli ?? DASHBOARD_SESSION,
      reason,
      force: input.force,
      mode: cli === undefined ? 'dashboard' : 'session',
      check,
      // Only a `duplicate` choice carries a ticket (`parseChoices`).
      duplicateOf: answered?.of,
      disposition: answered && isDisposition(answered.kind) ? answered.kind : undefined,
      ...by,
    });
  }
  // A return to pr needs the base on origin (ticket 0603); checked before the lease, so a
  // refusal writes nothing.
  const returnsToPr =
    !['accept-delivery', 'accept-policy', 'retrigger-ci'].includes(input.action) &&
    target(input.action, before, input.to) === 'pr';
  if (returnsToPr) {
    requireBaseOnOrigin(ghCwd(before), before.baseBranch, `The job stays in ${before.stage}.`);
  }
  withLease(store, before, DASHBOARD_SESSION, input.force, (token) => {
    const current = getJob(store.db, id);
    check(current);
    if (input.action === 'accept-delivery') {
      // The pure transition re-checks the rule; this is the only path that completes a job by hand.
      transitionJob(store, id, 'resume', { token, to: 'completed', reason, ...by });
    } else if (input.action === 'accept-policy') {
      // A human adopts the worktree's factory.json at HEAD as this job's verification policy.
      const tree = worktreeOf(current);
      if (!tree) throw new ValidationError('The job has no worktree to read factory.json from.');
      const policy = candidatePolicy(tree);
      if (policy.commands.length === 0) {
        throw new ValidationError('factory.json at HEAD defines no verification commands.');
      }
      authorizePolicy(store, id, { token }, policy, tree.head, policyFingerprint(policy), by);
      // Accepting the policy is the human decision a needs-human job waits on: send it back to
      // the stage it was escalated from, as approve would. Spec escalations keep their own steps.
      const back = current.returnStage;
      if (
        current.stage === 'needs-human' &&
        back !== null &&
        !['spec', 'needs-human', 'completed'].includes(back)
      ) {
        transitionJob(store, id, 'resume', { token, to: back, reason, ...by });
      }
    } else if (input.action === 'retrigger-ci') {
      const refused = cannotRetriggerCi(current);
      if (refused) throw new ValidationError(`Cannot re-trigger CI: ${refused}.`);
      // Close and reopen the PR at its observed head; only a re-trigger that counted resumes.
      const { error, closed } = retriggerCi(store, id, { token }, 'dashboard');
      if (error !== null) {
        throw new ValidationError(
          `CI was not re-triggered: ${error}. ` +
            (closed
              ? 'The PR is left closed: reopen it on GitHub, then Resume at CI.'
              : 'The job still waits in needs-human.'),
        );
      }
      transitionJob(store, id, 'resume', { token, to: 'ci', reason, ...by });
    } else {
      const to = target(input.action, current, input.to);
      if (current.stage !== 'needs-human') {
        transitionJob(store, id, 'escalate', { token, reason });
      }
      transitionJob(store, id, 'resume', { token, to, reason, ...by });
    }
  });
  const job = getJob(store.db, id);
  const safe = withoutToken(job);
  const resume = resumeCommand(id);
  if (input.action === 'accept-delivery') {
    return {
      job: safe,
      message:
        `Delivery accepted by a human (${reason}): the job is completed without a passing CI verdict. ` +
        `CI was ${job.ciStatus ?? 'not observed'} for ${job.ciHead?.slice(0, 7) ?? '?'}; the PR is ` +
        `${job.prState ?? 'in an unknown state'}. Nothing was merged or marked ready.`,
    };
  }
  if (input.action === 'accept-policy') {
    const accepted =
      `Verification policy from factory.json at ${job.policyHead?.slice(0, 7) ?? '?'} accepted (${reason}). ` +
      'Earlier verification runs are stale; the next orch verify uses the accepted checks.';
    const returned = before.stage === 'needs-human' && job.stage !== 'needs-human';
    return {
      job: safe,
      message: returned
        ? `${accepted} The job returned to ${job.stage} (pending). ${capital(afterAction(store, job))}.`
        : accepted,
      resumeCommand: returned ? continueCommand(job) : resume,
    };
  }
  const after = before.stage === 'needs-human' ? afterAction(store, job) : null;
  const did =
    input.action === 'retrigger-ci'
      ? `Closed and reopened ${job.prUrl ?? 'the PR'} at ${job.ciHead?.slice(0, 7) ?? '?'} to re-trigger CI. `
      : '';
  return {
    job: safe,
    message:
      did +
      (after === null
        ? `Recorded: job returned to ${job.stage} (pending). No session is running it; ` +
          `resume it from a Claude Code session with: ${resume}`
        : `Recorded: job returned to ${job.stage} (pending). ${capital(after)}.`),
    resumeCommand: after === null ? resume : continueCommand(job),
  };
}

// ---------------------------------------------------------------------------------------------
// Repository and controller actions (ticket 0258, decision 2026-11-28-dashboard-files-controller-stops).

/**
 * The dashboard's Stop next and Stop: file the stop request `orch stop [next] --repo` files, for
 * a slot that has a live controller now, and return at once. Never waits, never discards an
 * interrupted session, never signals a process: the controller honours the request itself.
 * `slot` must be one of the keys `runnerSlots` lists (null: the unscoped slot).
 */
export function stopController(
  store: Store,
  input: { which: 'next' | 'now'; slot: string | null },
): { message: string } {
  const slot = runnerSlots(store.paths).find((s) => (s.key ?? null) === input.slot);
  if (slot === undefined) throw new ValidationError('No such controller slot.');
  if (slot.pid === null) {
    throw new ValidationError(
      'No controller is running in that slot now. An interrupted session is continued with orch ' +
        'resume or discarded with orch stop, in a terminal.',
    );
  }
  requestStop(store.paths, input.which, slot.key);
  return {
    message:
      input.which === 'next'
        ? 'Stop next requested: the controller finishes its current ticket, then exits.'
        : 'Stop requested: the controller ends its Claude session now and keeps the job as it is for orch resume.',
  };
}

/**
 * The Repos tab's auto-merge switch: `orch factory config merge enable|disable` on the row's
 * checkout, picked here and re-checked against `identity` before anything is written.
 */
export function setRepositoryMerge(
  store: Store,
  identity: string,
  enabled: boolean,
): { repo: string; enabled: boolean; message: string } {
  const { candidate } = repoCheckout([...allTickets(store.db), ...listJobs(store.db)], identity);
  const r = setMergeForRepository(store, identity, candidate, enabled);
  return {
    repo: r.repo,
    enabled: r.enabled,
    message: enabled
      ? `Auto-merge enabled for ${r.repo} in ${displayPath(r.file)}.`
      : `Auto-merge disabled for ${r.repo} in ${displayPath(r.file)}.`,
  };
}

/**
 * The Repos tab's Pause and Resume: `orch repo pause|resume <identity>`, by a known identity in
 * full, never a path. Only the block rule reads the flag; no job, session, or controller is
 * stopped (decision 2026-12-09-pause-stops-only-new-work).
 */
export function setRepositoryPause(
  store: Store,
  identity: string,
  paused: boolean,
): { repo: string; paused: boolean; message: string } {
  const r = setRepositoryPaused(store, identity, paused, loadConfig(store).mergeRepos);
  return { ...r, message: pauseMessage(r) };
}

export interface BulkArchiveResult {
  archived: string[];
  skipped: { id: string; reason: string }[];
}

/**
 * Archive every unarchived completed or cancelled job that finished more than `days` days ago,
 * each through the board's own Archive (`dashboardAction`), so each records `job.archived`.
 */
export function archiveFinished(store: Store, days: number, at = Date.now()): BulkArchiveResult {
  const cutoff = at - days * 86_400_000;
  const jobs = listJobs(store.db).filter(
    (j) => j.archivedAt === null && TERMINAL_STATUSES.includes(j.status),
  );
  const events = latestEventsByJob(
    store.db,
    jobs.map((j) => j.id),
    ['job.completed', 'job.cancelled'],
  );
  const out: BulkArchiveResult = { archived: [], skipped: [] };
  for (const job of jobs) {
    const end = terminalAt(job, events.get(job.id) ?? new Map<string, Event>());
    const ms = end === null ? NaN : Date.parse(end);
    if (Number.isNaN(ms)) {
      out.skipped.push({ id: job.id, reason: 'finish unknown' });
      continue;
    }
    if (ms >= cutoff) continue;
    try {
      dashboardAction(store, job.id, {
        action: 'archive',
        force: true,
        reason: `bulk archive: finished more than ${String(days)} days ago`,
      });
      out.archived.push(job.id);
    } catch (err) {
      out.skipped.push({ id: job.id, reason: (err as Error).message });
    }
  }
  return out;
}
