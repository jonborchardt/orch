/**
 * The workflow contract: stages, statuses, and the pure transition function.
 *
 * Claude requests a transition; this module decides whether it is legal given the job and its
 * registered results, and returns the new job fields plus the events to append. It performs no
 * I/O. `src/storage/jobs.ts` applies the result inside a transaction.
 */
import { type AcceptanceEntry, awaitingText } from './acceptance.ts';
import { SPEC_REVIEW_PATH } from './artifact-rules.ts';
import { UsageError, WorkflowError } from './errors.ts';
import type { Cause } from './intervention.ts';
import { DEFAULT_PORT } from './paths.ts';
import { ROLES } from './roles.ts';
import { checklistItems, parseTicketId, ticketKey } from './tickets.ts';
import type { Authority } from './verification.ts';
import type { Artifact, Integration, Job, Review } from '../storage/schema.ts';

export const STAGES = [
  'spec',
  'build',
  'simplify',
  'review',
  'approve',
  'pr',
  'ci',
  'needs-human',
  'completed',
] as const;
export type Stage = (typeof STAGES)[number];

export const STATUSES = [
  'pending',
  'running',
  'blocked',
  'interrupted',
  'completed',
  'failed',
  'cancelled',
] as const;
export type Status = (typeof STATUSES)[number];

/**
 * How a job travels through STAGES. `full`: every stage. `fast` (opt-in, `orch do --fast`): created
 * in build, then pr, ci, completed; no spec, simplify, review, or approve (decision
 * 2026-11-23-fast-mode). The same transition, gates, and delivery rules serve both.
 */
export const JOB_MODES = ['full', 'fast'] as const;
export type JobMode = (typeof JOB_MODES)[number];

/** Where a fast job may be resumed to from needs-human; anything else is a full-workflow job. */
const FAST_RESUME_TARGETS: readonly Stage[] = ['build', 'pr', 'ci', 'completed'];

/**
 * The artifact that is a job's approval, or undefined when none is registered: decision.md saying
 * APPROVE for a full job, build.md for a fast job (it has no approver). Its `head` is the approved
 * head; delivery (`requireApproved` in ops/gates.ts) refuses one recorded without a head. Every
 * reader of the approved head asks this; none branches on the mode itself.
 */
export function approvalEvidence(
  mode: JobMode,
  artifacts: readonly Artifact[],
): Artifact | undefined {
  const a = artifacts.find((x) => x.path === approvalPath(mode));
  return mode === 'fast' || a?.marker === 'approve' ? a : undefined;
}

/** The artifact `approvalEvidence` reads. */
export function approvalPath(mode: JobMode): 'build.md' | 'decision.md' {
  return mode === 'fast' ? 'build.md' : 'decision.md';
}

/** What `approvalEvidence` looks for, for refusals. */
export function approvalName(mode: JobMode): string {
  return mode === 'fast' ? 'build.md' : 'DECISION: APPROVE';
}

export const VERDICTS = ['pass', 'changes'] as const;
export type Verdict = (typeof VERDICTS)[number];

/** `closed` means closed without merging, as GitHub reported it; cancelling a job never implies it. */
export const PR_STATES = ['draft', 'ready', 'merged', 'closed'] as const;
export type PrState = (typeof PR_STATES)[number];

/** Rollup of a PR's checks: `none` when the PR has no checks configured. */
export const CI_STATUSES = ['pending', 'passing', 'failing', 'none'] as const;
export type CiStatus = (typeof CI_STATUSES)[number];

export const ACTIONS = [
  'start',
  'complete',
  'fail',
  'escalate',
  'resume',
  'rework',
  'cancel',
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * What a session escalating with `--choice` may offer the human: each kind is one existing
 * dashboard decision (decision 2026-11-23-needs-human-choices). `resume` names its stage;
 * `duplicate` names the ticket that already did the work, and is the one cancel that closes the
 * job's ticket instead of reopening it (decision 2026-12-05-duplicate-choice-closes-the-ticket).
 * The `DISPOSITION_KINDS` decide the job's ticket in the cancel's transaction as well (decision
 * 2026-12-05-escalation-brief-and-ticket-dispositions).
 */
export const DISPOSITION_KINDS = ['close', 'split', 'split:hold', 'drop', 'question'] as const;
export type DispositionKind = (typeof DISPOSITION_KINDS)[number];
export const isDisposition = (kind: string): kind is DispositionKind =>
  (DISPOSITION_KINDS as readonly string[]).includes(kind);
export const CHOICE_KINDS = [
  'resume',
  'rework',
  'review',
  'accept-delivery',
  'accept-policy',
  'retrigger-ci',
  'cancel',
  'duplicate',
  ...DISPOSITION_KINDS,
] as const;
export type ChoiceKind = (typeof CHOICE_KINDS)[number];
export interface Choice {
  kind: ChoiceKind;
  /** `resume` only: the stage the job returns to. */
  to?: Stage;
  /** `duplicate` only: the ticket the job's ticket duplicates. */
  of?: number;
  label: string;
}
/**
 * Who acted on a job, kept on `job.resumed`, `job.cancelled` and `policy.authorized` (decision
 * 2026-11-29-controller-session-log). Evidence only: `cli` means "through the CLI", which a
 * `/factory` session uses too, so it never proves a person acted.
 */
export type ActionSource = 'dashboard' | 'cli' | 'controller' | 'recovery';
/** The needs-human choice a dashboard answer took, kept beside `source` on the same events. */
export type ChoiceTaken = Pick<Choice, 'kind' | 'label'>;
/** The `source` and `choice` payload fields; empty for a caller that gave none (legacy). */
export const attribution = (by: {
  source?: ActionSource | undefined;
  choice?: ChoiceTaken | undefined;
}): { source?: ActionSource; choice?: ChoiceTaken } => ({
  ...(by.source === undefined ? {} : { source: by.source }),
  ...(by.choice === undefined ? {} : { choice: by.choice }),
});
export const MAX_CHOICES = 5;
export const CHOICE_LABEL_MAX = 120;
/** Stages a `resume:<stage>` choice may name: every stage the dashboard's Resume can return to. */
const CHOICE_STAGES: readonly Stage[] = STAGES.filter(
  (s) => s !== 'needs-human' && s !== 'completed',
);
// The same characters notices strip (`stripControl` in flake.ts): a label is shown as one line.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Parse `--choice "<kind>[:<stage>|:<ticket>]=<label>"` values; undefined when none were given.
 * Refuses (UsageError) an unknown kind, a stage on anything but resume or a missing or
 * undeliverable one, a ticket on anything but duplicate or a missing or malformed one,
 * and a blank, over-long, control-character, or duplicate label, and more than MAX_CHOICES.
 * A disposition kind (`split:hold` among them) takes no suffix.
 */
export function parseChoices(values: readonly string[] | undefined): Choice[] | undefined {
  if (values === undefined || values.length === 0) return undefined;
  if (values.length > MAX_CHOICES) {
    throw new UsageError(`At most ${String(MAX_CHOICES)} --choice values are allowed.`);
  }
  const out: Choice[] = [];
  for (const value of values) {
    const bad = (why: string): never => {
      throw new UsageError(`--choice ${JSON.stringify(value)}: ${why}`);
    };
    const eq = value.indexOf('=');
    if (eq < 0) bad('expected <kind>[:<stage>]=<label>');
    const head = value.slice(0, eq);
    const [kind, stage, ...extra] = head === 'split:hold' ? [head] : head.split(':');
    const label = value.slice(eq + 1).trim();
    if (!CHOICE_KINDS.includes(kind as ChoiceKind)) {
      bad(`kind must be one of ${CHOICE_KINDS.join(', ')}`);
    }
    if (extra.length > 0) bad('expected <kind>[:<stage>]=<label>');
    if (kind === 'resume' && !CHOICE_STAGES.includes(stage as Stage)) {
      bad(`resume needs :<stage>, one of ${CHOICE_STAGES.join(', ')}`);
    }
    let of: number | undefined;
    if (kind === 'duplicate') {
      try {
        of = parseTicketId(stage);
      } catch {
        bad('duplicate needs :<ticket>, the ticket this one duplicates (a number such as 85)');
      }
    } else if (kind !== 'resume' && stage !== undefined) {
      bad('only resume takes a :<stage> and only duplicate a :<ticket>');
    }
    if (label === '') bad('the label is blank');
    if (label.length > CHOICE_LABEL_MAX) {
      bad(`the label is longer than ${String(CHOICE_LABEL_MAX)} characters`);
    }
    if (CONTROL_CHAR.test(label)) bad('the label contains control characters');
    if (out.some((c) => c.label === label)) bad('the label is used by another choice');
    out.push({
      kind: kind as ChoiceKind,
      ...(kind === 'resume' ? { to: stage as Stage } : {}),
      ...(of === undefined ? {} : { of }),
      label,
    });
  }
  return out;
}

/** What a session may say of a ticket box when it escalates (`--box`). */
export const BOX_STATUSES = ['met', 'not-met', 'cannot'] as const;
/**
 * What a question ticket's brief may say of a box (`orch ticket brief --box`): `person` waits on
 * the person, `event` on the event the brief names. Never accepted by an escalation.
 */
export const QUESTION_BOX_STATUSES = ['met', 'not-met', 'person', 'event'] as const;
export type BoxStatus = (typeof BOX_STATUSES)[number] | (typeof QUESTION_BOX_STATUSES)[number];
/** A `--box` value: `n` numbers the ticket's unticked boxes in body order, as `orch ticket split` does. */
export interface BoxArg {
  n: number;
  status: BoxStatus;
  evidence: string;
}
/** A box assessment as `job.blocked` keeps it: by item text, so a later body edit cannot shift it. */
export interface BoxNote {
  item: string;
  status: BoxStatus;
  evidence: string;
}

/**
 * Parse `--box "<n>:<met|not-met|cannot>=<evidence>"` values; undefined when none were given.
 * Refuses (UsageError) a non-integer `n`, an unknown status, blank evidence, and a repeated `n`.
 * Whether `n` is one of the ticket's unticked boxes is checked where the ticket is read.
 * `allowed` is the caller's set of statuses: an escalation's by default, a question brief's own.
 */
export function parseBoxes(
  values: readonly string[] | undefined,
  allowed: readonly BoxStatus[] = BOX_STATUSES,
): BoxArg[] | undefined {
  if (values === undefined || values.length === 0) return undefined;
  const out: BoxArg[] = [];
  for (const value of values) {
    const bad = (why: string): never => {
      throw new UsageError(`--box ${JSON.stringify(value)}: ${why}`);
    };
    const m = /^([^:=]*):([^=]*)=(.*)$/s.exec(value);
    if (m === null) bad(`expected <n>:<${allowed.join('|')}>=<evidence>`);
    const [, num = '', status = '', text = ''] = m ?? [];
    if (!/^\d{1,6}$/.test(num)) bad('<n> must be a whole number');
    if (!(allowed as readonly string[]).includes(status)) {
      bad(`the status must be one of ${allowed.join(', ')}`);
    }
    const evidence = text.trim();
    if (evidence === '') bad('the evidence is blank');
    if (CONTROL_CHAR.test(evidence)) bad('the evidence contains control characters');
    const n = Number(num);
    if (out.some((b) => b.n === n)) bad(`box ${num} is given twice`);
    out.push({ n, status: status as BoxStatus, evidence });
  }
  return out;
}

/** One box of the ticket as an escalation's brief shows it. */
export interface BriefBox {
  item: string;
  ticked: boolean;
  /** Its number among the unticked boxes (`orch ticket split`); null for a ticked one. */
  n: number | null;
  status: BoxStatus | 'not-assessed';
  evidence: string | null;
}

/**
 * Every box of `body` in order with what is known of it: a ticked one is `met`, an unticked one
 * carries the note recorded for its text (each note once, so two boxes sharing a text take the
 * first match), the rest are `not-assessed`.
 */
export function briefBoxes(body: string, notes: readonly BoxNote[] = []): BriefBox[] {
  const left = [...notes];
  let n = 0;
  return checklistItems(body).map(({ item, ticked }) => {
    if (ticked) {
      return { item, ticked, n: null, status: 'met', evidence: 'ticked on the ticket' };
    }
    n += 1;
    const at = left.findIndex((b) => b.item === item);
    const note = at < 0 ? undefined : left.splice(at, 1)[0];
    return {
      item,
      ticked,
      n,
      status: note?.status ?? 'not-assessed',
      evidence: note?.evidence ?? null,
    };
  });
}

/** The notes for `--box` values against the ticket's body; a string says why one does not fit. */
export function boxNotes(body: string, boxes: readonly BoxArg[]): BoxNote[] | string {
  const open = checklistItems(body).filter((b) => !b.ticked);
  const bad = boxes.find((b) => b.n < 1 || b.n > open.length);
  if (bad !== undefined) {
    return open.length === 0
      ? 'the ticket has no unticked box for --box to describe'
      : `--box ${String(bad.n)}: the ticket's unticked boxes are 1 to ${String(open.length)}`;
  }
  return boxes.map((b) => ({
    item: open[b.n - 1]?.item ?? '',
    status: b.status,
    evidence: b.evidence,
  }));
}

/**
 * The ticket decisions every needs-human job on an in-progress ticket offers after `have`, in a
 * fixed order, each kind `have` lacks: `close` only when an unticked box is recorded met or none
 * is unticked, `split` and `split:hold` only when an unticked box exists, then `drop` and
 * `question`. Pure; whether the answer applies is checked again in the cancel's transaction.
 */
export function dispositionChoices(
  ticketId: number,
  boxes: readonly BriefBox[],
  have: readonly Choice[],
): Choice[] {
  const key = ticketKey(ticketId);
  const open = boxes.filter((b) => !b.ticked);
  const all: Choice[] = [
    ...(open.length === 0 || open.some((b) => b.status === 'met')
      ? [{ kind: 'close', label: `Close ticket ${key} as done` } as const]
      : []),
    ...(open.length > 0
      ? ([
          { kind: 'split', label: `Close ticket ${key} and move its open boxes to a follow-up` },
          {
            kind: 'split:hold',
            label: `Close ticket ${key} and hold its open boxes for a person`,
          },
        ] as const)
      : []),
    { kind: 'drop', label: `Drop ticket ${key}` },
    { kind: 'question', label: `Make ticket ${key} a question for a person` },
  ];
  return all.filter((c) => !have.some((h) => h.kind === c.kind));
}

/** Kinds that send the job on through the workflow (cancel and a close-out do not). */
const CONTINUING_KINDS: readonly ChoiceKind[] = [
  'resume',
  'rework',
  'review',
  'accept-policy',
  'retrigger-ci',
];
/** `resume --to <stage>`, `resume to <stage>`, `resumes --to <stage>`, any case. */
const NAMED_STAGE = /\bresumes?\s+(?:--to|to)\s+([a-z-]+)/i;

function resumeChoice(to: Stage): Choice {
  const verb = to === 'spec' || to === 'build' || to === 'simplify' ? 'Send back to' : 'Retry';
  return { kind: 'resume', to, label: `${verb} ${to}` };
}

/**
 * The answers every needs-human job offers when its escalation recorded none that continue it
 * (decision 2026-11-24-default-needs-human-choices): the stage the reason names (`completed`:
 * Accept delivery) first, then `returnStage`; then the buttons a known reason implies; Cancel
 * last. A fast job never gets a stage outside its resume targets. Pure: a heuristic over the
 * reason text, mapped only onto existing actions with their own refusals.
 */
export function defaultChoices(
  job: { mode?: JobMode | undefined; returnStage: Stage | null },
  reason: string | null | undefined,
): Choice[] {
  const text = reason ?? '';
  const reachable = (s: Stage) =>
    s !== 'needs-human' && (job.mode !== 'fast' || FAST_RESUME_TARGETS.includes(s));
  const named = NAMED_STAGE.exec(text)?.[1]?.toLowerCase() as Stage | undefined;
  const back =
    job.returnStage !== null && job.returnStage !== 'completed' && reachable(job.returnStage)
      ? job.returnStage
      : 'build';
  const out: Choice[] = [];
  if (named === 'completed' && reachable('completed')) {
    out.push({ kind: 'accept-delivery', label: 'Accept delivery' });
  } else if (named !== undefined && STAGES.includes(named) && reachable(named)) {
    out.push(resumeChoice(named));
  }
  out.push(resumeChoice(back));
  if (text === MAX_ROUNDS_REASON) out.push(resumeChoice('build'), resumeChoice('review'));
  if (/verification policy/i.test(text))
    out.push({ kind: 'accept-policy', label: 'Accept policy' });
  out.push({ kind: 'cancel', label: 'Cancel' });
  return out.filter(
    (c, i) =>
      (c.to === undefined || reachable(c.to)) && out.findIndex((o) => o.label === c.label) === i,
  );
}

/**
 * The choices a needs-human job offers: `recorded` as given when one of them continues the job,
 * else the default primary in front of them; behind them when one decides the ticket
 * (`DISPOSITION_KINDS`), so the session's first choice stays the recommended one.
 */
export function withDefaultChoice(
  recorded: readonly Choice[] | undefined,
  defaults: readonly Choice[],
): Choice[] {
  if (recorded === undefined || recorded.length === 0) return [...defaults];
  if (recorded.some((c) => CONTINUING_KINDS.includes(c.kind))) return [...recorded];
  const primary = defaults.find((c) => CONTINUING_KINDS.includes(c.kind)) ?? defaults[0];
  if (primary === undefined) return [...recorded];
  if (recorded.some((c) => isDisposition(c.kind))) {
    return recorded.some((c) => c.label === primary.label) ? [...recorded] : [...recorded, primary];
  }
  return [primary, ...recorded.filter((c) => c.label !== primary.label)];
}

export const TERMINAL_STATUSES: readonly Status[] = ['completed', 'cancelled'];
/** Statuses a session resumes from (`blocked` always comes with stage needs-human). */
export const RESUMABLE_STATUSES: readonly Status[] = ['interrupted', 'failed'];

/** Reason recorded on `job.blocked` when the `maxRounds`-th review round still counts a blocking finding. */
export const MAX_ROUNDS_REASON = 'max review rounds reached';
/** Reason recorded on `job.blocked` when CI still fails after `maxCiRepairs` repair cycles. */
export const MAX_CI_REPAIRS_REASON = 'max CI repair cycles reached';
/** Reason recorded on `job.blocked` when approval finds a scope gap after the automatic rework. */
export const SCOPE_GAP_REASON = 'scope gap found again after the automatic scope rework';

/**
 * Where a decision.md marker sends the job for a scope gap: `rework-build` (the code is less than
 * the spec) to build, `rework-spec` (the spec is less than the request) to spec. Null otherwise.
 */
export function scopeGapTarget(marker: string | null | undefined): 'build' | 'spec' | null {
  if (marker === 'rework-build') return 'build';
  if (marker === 'rework-spec') return 'spec';
  return null;
}

/**
 * Why spec may not complete after a REWORK-SPEC decision, or null: the spec.md that decision
 * judged (its recorded hash) must have been replaced first.
 */
export function scopeGapSpecRefusal(artifacts: readonly Artifact[]): string | null {
  const decision = artifacts.find((a) => a.path === 'decision.md');
  const spec = artifacts.find((a) => a.path === 'spec.md');
  if (decision?.marker !== 'rework-spec' || !decision.specSha256) return null;
  if (decision.specSha256 !== spec?.sha256) return null;
  return 'decision.md says REWORK-SPEC for this spec.md; revise spec.md (--replace) to cover the request, then re-challenge it';
}

/** Artifact a stage must register (relative to the job artifact dir) before it can complete. */
export function requiredArtifact(stage: Stage, round: number): string | undefined {
  switch (stage) {
    case 'spec':
      return 'spec.md';
    case 'build':
      return 'build.md';
    case 'simplify':
      return simplifyArtifact(round);
    case 'review':
      return `round-${String(round)}/consolidated.md`;
    case 'approve':
      return 'decision.md';
    case 'pr':
      return 'pr.md';
    default:
      return undefined;
  }
}

/** The builder's record of applied and declined simplify findings for a round. */
export function simplifyArtifact(round: number): string {
  return `round-${String(round)}/simplify.md`;
}

/**
 * The code evidence a review round's verdicts are checked against: the round's own simplify.md,
 * else the newest registered (`createdAt`; `--replace` rewrites it) of build.md and every earlier
 * round's simplify.md, which is the head the round's reviewers reviewed. A round opened by
 * `resume --to review` has no build or simplify of its own, so an earlier simplify commit that
 * moved the head stays the evidence. Ties go to simplify.md over build.md, then the higher round.
 */
export function reviewSourceArtifact(
  artifacts: readonly Artifact[],
  round: number,
): Artifact | undefined {
  const own = artifacts.find((a) => a.path === simplifyArtifact(round));
  if (own) return own;
  const simplifyRound = (path: string): number => {
    const m = /^round-(\d+)\/simplify\.md$/.exec(path);
    return m ? Number(m[1]) : 0;
  };
  let best: Artifact | undefined;
  for (const a of artifacts) {
    const k = simplifyRound(a.path);
    if (a.path !== 'build.md' && (k === 0 || k > round)) continue;
    if (
      !best ||
      a.createdAt > best.createdAt ||
      (a.createdAt === best.createdAt && k > simplifyRound(best.path))
    ) {
      best = a;
    }
  }
  return best;
}

/** Git facts about the commits from the built head to a reviewed head that contains it. */
export interface ReviewedHeadFacts {
  /** Non-merge commits in built..reviewed that are not on the base; undefined when Git could not answer. */
  ownCommits: readonly string[] | undefined;
  /** Merges in built..reviewed, not on the base, whose result matches neither parent. */
  editedMerges: readonly { sha: string; files: readonly string[] }[];
}

/**
 * Whether review verdicts for `reviewed` may complete a round whose code evidence (`what`:
 * simplify.md or build.md) describes `built`. The same head always may; a later head may only
 * when it follows `built` by clean base integration merges (the rule `requireApproved` applies to
 * the approval). `facts` is needed only when the heads differ; without it (including when
 * `reviewed` does not contain `built`) the round is refused.
 * Returns null when the review may complete, or the refusal.
 */
export function reviewedHeadRefusal(
  round: number,
  what: string,
  built: string | null,
  reviewed: string,
  facts?: ReviewedHeadFacts,
): string | null {
  if (built === reviewed) return null;
  const verdicts = `round ${String(round)} verdicts describe ${reviewed.slice(0, 7)}`;
  if (built === null || facts?.ownCommits === undefined || facts.ownCommits.length > 0) {
    return (
      `${verdicts} but ${what} describes ${built?.slice(0, 7) ?? 'no commit'}; ` +
      'the code changed after the build. Return the job to build and review again.'
    );
  }
  if (facts.editedMerges.length > 0) {
    const list = facts.editedMerges
      .map((m) => `${m.sha.slice(0, 7)}: ${m.files.join(', ')}`)
      .join('; ');
    return (
      `${verdicts} but ${what} describes ${built.slice(0, 7)}, and merge commit(s) since then ` +
      `contain edits that match neither parent (${list}); those edits are new code that was ` +
      'never built against the spec. Escalate so a human returns the job to build.'
    );
  }
  return null;
}

/** The simplifier's over-engineering findings for a round. */
export function simplifyReviewArtifact(round: number): string {
  return `round-${String(round)}/simplify-review.md`;
}

export function reviewArtifact(round: number, reviewer: string): string {
  return `round-${String(round)}/review-${reviewer}.md`;
}

/**
 * The independent spec challenge: `spec-review-1.md`, then `spec-review-2.md` and
 * `spec-review-3.md`, each after a revision answering a CHANGES (two automatic revisions).
 */
export const SPEC_CHALLENGER =
  ROLES.find((r) => r.kind === 'spec-challenge')?.agent ?? 'spec challenger';
/** The last spec challenge slot; a CHANGES there goes to a human. */
export const LAST_CHALLENGE_SLOT = 3;
/** Any spec-review-N.md name; only the three SPEC_REVIEW_PATH slots may be registered. */
const CHALLENGE_NAME = /^spec-review-\d+\.md$/;

/** The challenge slot (1 to 3) of `path`, or 0 when it is not a spec challenge. */
export function challengeSlot(path: string): number {
  return Number(SPEC_REVIEW_PATH.exec(path)?.[1] ?? 0);
}

export function isSpecChallenge(path: string): boolean {
  return challengeSlot(path) > 0;
}

/** True for every spec-review-N.md path, including the ones that are refused. */
export function looksLikeSpecChallenge(path: string): boolean {
  return CHALLENGE_NAME.test(path);
}

/** The registered spec challenge with the highest number, or undefined when there is none. */
export function latestChallenge(artifacts: readonly Artifact[]): Artifact | undefined {
  const num = (a: Artifact) => challengeSlot(a.path);
  return artifacts
    .filter((a) => isSpecChallenge(a.path))
    .reduce<Artifact | undefined>((best, a) => (!best || num(a) > num(best) ? a : best), undefined);
}

/** The spec challenge as the progress display shows it, under the Spec step. */
export interface SpecChallengeState {
  /** `pending` while the current spec.md has no challenge, else the newest challenge's verdict. */
  verdict: 'pending' | 'changes' | 'pass';
  /** A challenge reviewed an earlier spec.md, or spec-review-2.md (or later) exists. */
  revised: boolean;
}

/**
 * The spec challenge's state from the job's artifact rows, or null when there is none to show: a
 * fast job, no spec.md yet, or a job past spec with no challenge (older than the challenge).
 * Agrees with the plan's `case 'spec'`: pending while the newest challenge is not of this spec.
 */
export function specChallengeState(
  artifacts: readonly Artifact[],
  job: Pick<Job, 'stage'> & Partial<Pick<Job, 'mode'>>,
): SpecChallengeState | null {
  const spec = artifacts.find((a) => a.path === 'spec.md');
  if (job.mode === 'fast' || !spec?.sha256) return null;
  const challenges = artifacts.filter((a) => isSpecChallenge(a.path));
  const revised = challenges.some((c) => c.specSha256 !== spec.sha256 || challengeSlot(c.path) > 1);
  const latest = latestChallenge(artifacts);
  if (job.stage === 'spec' && latest?.specSha256 !== spec.sha256) {
    return { verdict: 'pending', revised };
  }
  if (!latest) return null;
  return { verdict: latest.marker === 'pass' ? 'pass' : 'changes', revised };
}

/**
 * The spec.md hash a challenge registered at `path` binds to. Refused for any spec-review-N.md
 * other than 1 to 3, before spec.md is registered, and for spec-review-N.md (N > 1) unless
 * spec-review-(N-1).md asked for changes.
 */
export function challengeSpecHash(path: string, artifacts: readonly Artifact[]): string {
  const slot = challengeSlot(path);
  if (slot === 0) {
    throw new WorkflowError(
      `${path} is not a spec challenge slot; only spec-review-1.md, spec-review-2.md and spec-review-3.md are accepted.`,
    );
  }
  const spec = artifacts.find((a) => a.path === 'spec.md');
  if (!spec?.sha256) {
    throw new WorkflowError(`${path} reviews spec.md; register spec.md first.`);
  }
  if (slot > 1) {
    const before = `spec-review-${String(slot - 1)}.md`;
    if (artifacts.find((a) => a.path === before)?.marker !== 'changes') {
      throw new WorkflowError(
        `${path} is only accepted after ${before} says CHANGES; register ${before} instead (--replace to re-challenge a revised spec).`,
      );
    }
  }
  return spec.sha256;
}

/**
 * Why the spec may not move on, or null when it may: the latest challenge must be a PASS given
 * against the spec.md that is registered now.
 */
export function specChallengeRefusal(
  artifacts: readonly Artifact[],
  resuming = false,
): string | null {
  const spec = artifacts.find((a) => a.path === 'spec.md');
  const latest = latestChallenge(artifacts);
  if (!latest) {
    return `no spec challenge is registered; run ${SPEC_CHALLENGER} and register spec-review-1.md`;
  }
  if (latest.marker !== 'pass') {
    const advice = resuming
      ? 'revise spec.md and re-challenge it, then resume'
      : 'revise spec.md or escalate';
    return `${latest.path} from ${SPEC_CHALLENGER} says ${(latest.marker ?? 'nothing').toUpperCase()}; ${advice}`;
  }
  if (latest.specSha256 !== spec?.sha256) {
    return `${latest.path} from ${SPEC_CHALLENGER} passed an earlier spec.md; challenge the current spec again`;
  }
  return null;
}

export interface Next {
  stage: Stage;
  status: Status;
  requiredArtifacts: string[];
  /** Present when the stage is simplify or review. */
  round?: number;
}

export function describeNext(job: Pick<Job, 'stage' | 'status' | 'round'>): Next {
  const required = requiredArtifact(job.stage, job.round);
  const next: Next = {
    stage: job.stage,
    status: job.status,
    requiredArtifacts: required ? [required] : [],
  };
  if (job.stage === 'simplify') next.requiredArtifacts.unshift(simplifyReviewArtifact(job.round));
  if (job.stage === 'simplify' || job.stage === 'review') next.round = job.round;
  return next;
}

export interface TransitionContext {
  artifacts: Artifact[];
  reviews: Review[];
  /** Target stage when resuming from needs-human. */
  to?: Stage | undefined;
  reason?: string | undefined;
  /**
   * `ci` complete only: GitHub reported the job's own PR merged at the worktree HEAD in the same
   * `orch gh ci` call. Only `completeCi` passes it; a stored `prState: merged` never implies it.
   */
  mergedByHuman?: boolean | undefined;
  /**
   * `rework` only: base integration needed the builder (`integrateBase`), or `reconcileCi` found
   * a base that stopped failing a shared check missing from the head; from `ci` it reworks like
   * approve and pr, spending no CI repair.
   */
  integration?: boolean | undefined;
  /**
   * The effective policy's authority (default `local`). Under `ci` the order is simplify -> pr ->
   * ci -> review -> approve -> pr -> ci -> completed: the first pr/ci pass runs before review.
   */
  authority?: Authority | undefined;
  /**
   * `ci` complete under `ci` only: the approval holds for HEAD (`requireApproved`). Without it the
   * verdict is the pre-review pass and the job goes to review instead of completing.
   */
  approved?: boolean | undefined;
  /** `escalate` only: the answers the human may pick (`parseChoices`), kept on `job.blocked`. */
  choices?: Choice[] | undefined;
  /** `escalate` only: what the session found of the ticket's boxes (`boxNotes`), kept on `job.blocked`. */
  boxes?: BoxNote[] | undefined;
  /** `escalate` only: the cause code (`core/intervention.ts`), kept on `job.blocked` when given. */
  cause?: Cause | undefined;
  /** `resume` and `cancel`: who acted (`attribution`), kept on the event. */
  source?: ActionSource | undefined;
  /** `resume` and `cancel` from a dashboard answer: the choice taken. */
  choice?: ChoiceTaken | undefined;
  /**
   * `pr` complete only: the job's acceptance items not produced for the worktree HEAD
   * (`acceptanceOf` state `missing`). `transitionJob` computes it; absent means none.
   */
  unproduced?: readonly Pick<AcceptanceEntry, 'id' | 'kind'>[] | undefined;
}

export interface TransitionResult {
  patch: Partial<Job>;
  events: { type: string; payload: Record<string, unknown> }[];
}

type JobState = Pick<
  Job,
  | 'stage'
  | 'status'
  | 'round'
  | 'maxRounds'
  | 'returnStage'
  | 'prUrl'
  | 'prState'
  | 'ciStatus'
  | 'ciHead'
  | 'ciRepairs'
  | 'maxCiRepairs'
  | 'scopeReworks'
  | 'startedAt'
> &
  // Absent means `full`, the mode of every job created before modes existed.
  Partial<Pick<Job, 'mode'>>;

/** Pure decision: throws WorkflowError when the action is illegal in the current state. */
export function transition(
  job: JobState,
  action: Action,
  ctx: TransitionContext,
): TransitionResult {
  const { stage, status } = job;
  // Explicit annotation lets TypeScript narrow after a reject() call.
  const reject: (why: string) => never = (why) => {
    throw new WorkflowError(`Cannot ${action} job in stage=${stage} status=${status}: ${why}`);
  };
  if (TERMINAL_STATUSES.includes(status) && action !== 'cancel') reject('job is finished');

  switch (action) {
    case 'start': {
      if (stage === 'needs-human') reject('resume with --to <stage> first');
      if (!['pending', 'failed', 'interrupted'].includes(status)) reject('stage is not startable');
      return {
        // The job's first start is stamped once; restarts keep it.
        patch: job.startedAt ? { status: 'running' } : { status: 'running', startedAt: now() },
        events: [{ type: 'stage.started', payload: { stage } }],
      };
    }

    case 'complete': {
      if (status !== 'running') reject('stage is not running');
      // Reviewer completeness is reported before the consolidated artifact, since it comes first.
      if (stage === 'review') verifyReviewers(currentReviews(job, ctx.reviews));
      // The simplifier's findings come before the builder's record of what was applied.
      if (stage === 'simplify') {
        const findings = simplifyReviewArtifact(job.round);
        if (!ctx.artifacts.some((a) => a.path === findings)) {
          reject(`missing required artifact ${findings}`);
        }
      }
      const required = requiredArtifact(stage, job.round);
      const artifact = required ? ctx.artifacts.find((a) => a.path === required) : undefined;
      if (required && !artifact) reject(`missing required artifact ${required}`);
      const completed = { type: 'stage.completed', payload: { stage, round: job.round } };
      const blocking = blockingCount(ctx.artifacts, job.round);
      const mode = job.mode ?? 'full';
      // A fast job has no pre-review pass: its approval (build.md) exists before pr.
      const ciFirst = ctx.authority === 'ci' && mode === 'full';
      switch (stage) {
        case 'spec': {
          const refused = scopeGapSpecRefusal(ctx.artifacts) ?? specChallengeRefusal(ctx.artifacts);
          if (refused) reject(refused);
          return { patch: { stage: 'build', status: 'pending' }, events: [completed] };
        }
        case 'build':
          // A fast job delivers its build: build.md is its approval.
          if (mode === 'fast') {
            return { patch: { stage: 'pr', status: 'pending' }, events: [completed] };
          }
          // Every build opens the next review round; its simplify pass belongs to that round.
          return {
            patch: { stage: 'simplify', status: 'pending', round: job.round + 1 },
            events: [completed],
          };
        case 'simplify':
          // Under `ci` the verified commit goes through GitHub CI before anyone reviews it.
          return {
            patch: { stage: ciFirst ? 'pr' : 'review', status: 'pending' },
            events: [completed],
          };
        case 'review':
          return completeReview(job, ctx, blocking, completed);
        case 'approve': {
          // decision.md carries DECISION: APPROVE | ESCALATE | REWORK-BUILD | REWORK-SPEC; only an
          // approval advances.
          if (artifact?.marker !== 'approve') {
            const use = scopeGapTarget(artifact?.marker) ? 'rework' : 'escalate';
            reject(`decision.md says ${(artifact?.marker ?? 'nothing').toUpperCase()}; use ${use}`);
          }
          // An approval cannot step over findings the last review round counted as blocking.
          if (blocking > 0) {
            reject(
              `round-${String(job.round)}/consolidated.md still counts ${String(blocking)} blocking finding(s); use escalate`,
            );
          }
          return { patch: { stage: 'pr', status: 'pending' }, events: [completed] };
        }
        case 'pr': {
          if (!job.prUrl) reject('record the PR first (orch job pr)');
          // Reaching pr by a human `--to pr` is allowed; finishing without an approval is not,
          // except under `ci`, whose pre-review pass has none yet (the delivery gate decides).
          if (!ciFirst && !approvalEvidence(mode, ctx.artifacts)) {
            reject(`no ${approvalName(mode)} is registered`);
          }
          // Evidence a person must accept is produced for this exact commit, or a person hears why not.
          const unproduced = ctx.unproduced ?? [];
          if (unproduced.length > 0) {
            reject(
              `acceptance item(s) ${unproduced.map((i) => `${i.id} (${i.kind})`).join(', ')} are not ` +
                'produced for HEAD: write the files of each under acceptance/<id>/ and register them ' +
                'with orch job artifact add (--replace for a file registered at an earlier commit); ' +
                'when one cannot be produced, orch job transition <job> escalate --cause acceptance-item --reason "<which item and why>"',
            );
          }
          return { patch: { stage: 'ci', status: 'pending' }, events: [completed] };
        }
        case 'ci': {
          // Only GitHub's verdict for the PR head counts; `orch gh ci` is what records it.
          if (!job.prUrl) reject('no PR is recorded');
          if (job.prState === 'closed') reject('the PR was closed without merging');
          if (!job.ciHead) {
            // `pr create` and `pr status` record the rollup without a head: not a verdict.
            reject('no CI verdict has been read for the PR head; run orch gh ci');
          }
          // A human merged the PR at the verified, approved HEAD before the checks finished.
          const merged = ctx.mergedByHuman === true;
          const preReview = ciFirst && ctx.approved !== true;
          if (merged && preReview) reject('a PR merged before review cannot complete the job');
          if (merged && job.prState !== 'merged') reject('the PR is not recorded as merged');
          if (!merged && job.ciStatus !== 'passing') {
            reject(
              `required checks are ${job.ciStatus ?? 'not observed'} for the PR head; run orch gh ci`,
            );
          }
          if (preReview) {
            // The pre-review pass: CI passed for this exact commit, so reviewers may judge it.
            return {
              patch: { stage: 'review', status: 'pending' },
              events: [{ ...completed, payload: { ...completed.payload, head: job.ciHead } }],
            };
          }
          const payload = {
            prUrl: job.prUrl,
            head: job.ciHead,
            ...(merged && {
              ciStatus: job.ciStatus,
              mergedByHuman: true,
              reason: 'merged by a human before CI finished',
            }),
          };
          return {
            patch: { stage: 'completed', status: 'completed', completedAt: now() },
            events: [completed, { type: 'job.completed', payload }],
          };
        }
        default:
          return reject('stage has no completion');
      }
    }

    case 'fail': {
      if (status !== 'running') reject('stage is not running');
      return {
        patch: { status: 'failed' },
        events: [{ type: 'stage.failed', payload: { stage, reason: ctx.reason ?? null } }],
      };
    }

    case 'escalate': {
      if (stage === 'needs-human') reject('already escalated');
      // A job's mode never changes, so a choice refused here could never be answered later.
      const unreachable = ctx.choices?.find((c) => c.to && !FAST_RESUME_TARGETS.includes(c.to));
      if (job.mode === 'fast' && unreachable) {
        reject(
          `choice "${unreachable.label}" resumes to ${String(unreachable.to)}, but a fast job ` +
            `resumes only to ${FAST_RESUME_TARGETS.join(', ')}`,
        );
      }
      const reason = ctx.reason ?? null;
      const choices = withDefaultChoice(
        ctx.choices,
        defaultChoices({ mode: job.mode, returnStage: stage }, reason),
      );
      return {
        patch: { stage: 'needs-human', status: 'blocked', returnStage: stage },
        events: [
          {
            type: 'job.blocked',
            payload: {
              from: stage,
              reason,
              choices,
              ...(ctx.boxes === undefined ? {} : { boxes: ctx.boxes }),
              ...(ctx.cause === undefined ? {} : { cause: ctx.cause }),
            },
          },
        ],
      };
    }

    case 'resume': {
      if (stage === 'needs-human') {
        const to = ctx.to ?? job.returnStage;
        // A fast job never visits spec, simplify, review, or approve; converting it is not resuming.
        if (job.mode === 'fast' && to && !FAST_RESUME_TARGETS.includes(to)) {
          reject(
            `a fast job resumes only to ${FAST_RESUME_TARGETS.join(', ')}; ` +
              'cancel the job (its ticket reopens) and run the ticket again for the full workflow',
          );
        }
        if (to === 'completed') return acceptDelivery(job, ctx);
        if (!to || to === 'needs-human') reject('specify --to <stage>');
        // Leaving a spec escalation for a later stage skips nothing: an unanswered REWORK-SPEC
        // and the challenge gate both hold, in the order `complete` from spec checks them.
        if (job.returnStage === 'spec' && to !== 'spec') {
          const refused =
            scopeGapSpecRefusal(ctx.artifacts) ?? specChallengeRefusal(ctx.artifacts, true);
          if (refused) reject(refused);
        }
        // A simplify or review requested from needs-human is a fresh round, as after a build:
        // earlier verdicts stay as that round's history instead of being shown or overwritten.
        const opensRound = to === 'review' || to === 'simplify';
        // A human sending the job to build, simplify, or review grants the round it leads to:
        // recorded as a raised maxRounds, so `round / maxRounds` stays truthful.
        const maxRounds = opensRound || to === 'build' ? { maxRounds: job.maxRounds + 1 } : {};
        return {
          patch: {
            stage: to,
            status: 'pending',
            returnStage: null,
            ...(opensRound ? { round: job.round + 1 } : {}),
            ...maxRounds,
          },
          events: [{ type: 'job.resumed', payload: { to, ...maxRounds, ...attribution(ctx) } }],
        };
      }
      if (!RESUMABLE_STATUSES.includes(status)) reject('nothing to resume');
      return {
        patch: { status: 'pending' },
        events: [{ type: 'job.resumed', payload: { stage, ...attribution(ctx) } }],
      };
    }

    case 'rework': {
      // Base integration needed the builder (conflicts or edits inside the merge), or CI failed on
      // the delivered commit: the result is new code, so it goes through build, review, and
      // approval again, then is pushed to the same PR. Approve joins pr because the base often
      // moves during approval. CI repairs are bounded per job. None of these is review-driven, so
      // the round it opens raises maxRounds instead of spending it.
      if (stage !== 'approve' && stage !== 'pr' && stage !== 'ci')
        reject('rework is only for the approve, pr and ci stages');
      const maxRounds = job.maxRounds + 1;
      // A base conflict is not a CI failure: integration reworks from ci without spending a repair.
      const integration = ctx.integration === true;
      const reworked = {
        type: 'job.reworked',
        payload: {
          from: stage,
          reason: ctx.reason ?? null,
          ciRepairs: job.ciRepairs,
          maxRounds,
          ...(integration ? { integration: true } : {}),
        },
      };
      if (stage === 'approve' && !integration) {
        // A scope gap the approver recorded: code less than the spec goes back to build, a spec
        // less than the request to spec. One automatic scope rework per job; then a human decides.
        const decision = ctx.artifacts.find((a) => a.path === 'decision.md')?.marker;
        const to = scopeGapTarget(decision);
        if (!to) {
          reject(
            `decision.md says ${(decision ?? 'nothing').toUpperCase()}; rework from approve needs DECISION: REWORK-BUILD or REWORK-SPEC`,
          );
        }
        if (job.scopeReworks >= 1) {
          return {
            patch: { stage: 'needs-human', status: 'blocked', returnStage: to },
            events: [
              {
                type: 'job.blocked',
                payload: {
                  from: stage,
                  reason: SCOPE_GAP_REASON,
                  detail: ctx.reason ?? null,
                  choices: defaultChoices({ mode: job.mode, returnStage: to }, SCOPE_GAP_REASON),
                },
              },
            ],
          };
        }
        return {
          patch: { stage: to, status: 'pending', maxRounds, scopeReworks: job.scopeReworks + 1 },
          events: [{ ...reworked, payload: { ...reworked.payload, scopeGap: to } }],
        };
      }
      if (stage !== 'ci' || integration)
        return { patch: { stage: 'build', status: 'pending', maxRounds }, events: [reworked] };
      if (job.ciRepairs >= job.maxCiRepairs) {
        return {
          patch: { stage: 'needs-human', status: 'blocked', returnStage: 'build' },
          events: [
            {
              type: 'job.blocked',
              payload: {
                from: stage,
                reason: MAX_CI_REPAIRS_REASON,
                detail: ctx.reason ?? null,
                choices: defaultChoices(
                  { mode: job.mode, returnStage: 'build' },
                  MAX_CI_REPAIRS_REASON,
                ),
              },
            },
          ],
        };
      }
      return {
        patch: { stage: 'build', status: 'pending', ciRepairs: job.ciRepairs + 1, maxRounds },
        events: [{ ...reworked, payload: { ...reworked.payload, ciRepairs: job.ciRepairs + 1 } }],
      };
    }

    case 'cancel': {
      if (status === 'cancelled') reject('already cancelled');
      if (status === 'completed') reject('job is finished');
      return {
        patch: { status: 'cancelled', completedAt: now() },
        events: [
          {
            type: 'job.cancelled',
            payload: { stage, reason: ctx.reason ?? null, ...attribution(ctx) },
          },
        ],
      };
    }
  }
}

/**
 * Why a human may not close out this job as delivered (`resume --to completed`), or null when
 * they may: only a job escalated from the ci stage, with an observed PR head, whose PR either
 * reported no checks at all or was merged outside the factory. A failing or pending CI result can
 * never be accepted this way. The dashboard lists the action from this same rule.
 */
export function cannotAcceptDelivery(
  job: Pick<JobState, 'stage' | 'returnStage' | 'prUrl' | 'ciHead' | 'ciStatus' | 'prState'>,
): string | null {
  if (job.stage !== 'needs-human' || job.returnStage !== 'ci') {
    return 'only a job escalated from the ci stage can be closed out';
  }
  if (!job.prUrl || !job.ciHead) return 'no PR head has been observed';
  if (job.prState === 'closed')
    return 'the PR was closed without merging; reopen it or cancel the job';
  if (job.ciStatus !== 'none' && job.prState !== 'merged') {
    return `required checks are ${job.ciStatus ?? 'not observed'}; fix CI and resume --to ci instead`;
  }
  return null;
}

/**
 * Why the PR's workflows may not be re-triggered from the dashboard (close and reopen, then
 * resume at ci), or null when they may: only a job escalated from the ci stage whose observed PR
 * head reported no checks at all, with the PR neither closed nor merged. `reconcileCi` offers it
 * as the `retrigger-ci` choice when GitHub dropped the head's event (decision
 * 2026-12-04-retrigger-dropped-ci-event).
 */
export function cannotRetriggerCi(
  job: Pick<JobState, 'stage' | 'returnStage' | 'prUrl' | 'ciHead' | 'ciStatus' | 'prState'>,
): string | null {
  if (job.stage !== 'needs-human' || job.returnStage !== 'ci') {
    return 'only a job escalated from the ci stage can have its CI re-triggered';
  }
  if (!job.prUrl || !job.ciHead) return 'no PR head has been observed';
  if (job.ciStatus !== 'none') {
    return `GitHub reported checks for the PR head (${job.ciStatus ?? 'not observed'}); resume --to ci instead`;
  }
  if (job.prState === 'closed' || job.prState === 'merged') return `the PR is ${job.prState}`;
  return null;
}

/**
 * How a completed job finished, from its `job.completed` event payload: GitHub's verdict for a
 * head (`ci`), a human merge of the PR at the verified head before CI finished (`merged`), a
 * human close-out (`human`), or before the ci stage existed (`legacy`). Null while the job is not
 * completed.
 */
export type Completion = 'ci' | 'merged' | 'human' | 'legacy' | null;

export function completionOf(
  stage: Stage,
  completed: Record<string, unknown> | undefined,
): Completion {
  if (stage !== 'completed') return null;
  if (completed?.['acceptedByHuman'] === true) return 'human';
  if (completed?.['mergedByHuman'] === true) return 'merged';
  return typeof completed?.['head'] === 'string' ? 'ci' : 'legacy';
}

/** Where the PR stands in delivery, from persisted fields only (never GitHub's live answer). */
export const PR_PHASES = [
  'no-pr',
  'draft',
  'ci-running',
  'ci-failing',
  'ready-to-merge',
  'ready-mark-failed',
  'merged',
  'closed',
] as const;
export type PrPhase = (typeof PR_PHASES)[number];

export function prPhase(
  job: Pick<JobState, 'prUrl' | 'prState' | 'ciStatus'>,
  completion: Completion,
  ciOutcome?: string | null,
): PrPhase {
  if (!job.prUrl) return 'no-pr';
  if (job.prState === 'merged') return 'merged';
  if (job.prState === 'closed') return 'closed';
  if (completion === 'ci' && job.prState === 'ready' && job.ciStatus === 'passing') {
    return 'ready-to-merge';
  }
  if (completion === 'ci' && job.prState === 'draft') return 'ready-mark-failed';
  // An `unconfirmed` outcome is stored as pending, but nothing is running: it reads `draft`.
  if (job.ciStatus === 'pending' && ciOutcome !== 'unconfirmed') return 'ci-running';
  if (job.ciStatus === 'failing') return 'ci-failing';
  return 'draft';
}

/**
 * Why the dashboard may not merge this job's PR, or null when it may: only a job GitHub's verdict
 * completed, whose PR orch marked ready, with that verdict passing for a recorded head. GitHub's
 * live state is checked again when the merge is requested.
 */
export function cannotMerge(
  job: Pick<Job, 'stage' | 'prUrl' | 'prState' | 'ciStatus' | 'ciHead' | 'supersededBy'>,
  completion: Completion,
): string | null {
  if (job.stage !== 'completed') return 'only a completed job can be merged';
  if (completion !== 'ci') return 'only a job completed on a passing CI verdict can be merged';
  if (!job.prUrl || !job.ciHead) return 'no PR head has been recorded';
  if (job.supersededBy) return `${job.supersededBy} superseded this job; merge that one`;
  if (job.prState !== 'ready')
    return `the PR is ${job.prState ?? 'in an unknown state'}, not ready`;
  if (job.ciStatus !== 'passing') return `CI is ${job.ciStatus ?? 'not observed'}, not passing`;
  return null;
}

/** Why a merge is refused; each is a state someone has to change before a retry can differ. */
export const MERGE_BLOCKS = [
  'no-pr',
  'not-completed',
  'wrong-completion',
  'no-ci-evidence',
  'superseded',
  'wrong-repository',
  'wrong-base',
  'wrong-head-branch',
  'pr-closed',
  'pr-draft',
  'head-changed',
  'awaiting-acceptance',
  'workflow-changed',
  'human-review-required',
  'not-authorized',
  'conflict',
  'second-conflict',
  'reland-refused',
  'base-moving',
  'reopen-refused',
  'github-refused',
] as const;
export type MergeBlock = (typeof MERGE_BLOCKS)[number];

/**
 * The merge refusals only a person can lift on this one ticket, each with the step that person
 * takes. The factory controller reports such a ticket as needs-human instead of blocked
 * (decision 2026-11-23-queue-passes-over-person-merge-blocks); whether its run goes on is
 * `endsRun`'s answer.
 */
const PERSON_MERGE_STEPS = {
  'workflow-changed': (job: string) =>
    `merge job ${job}'s PR with Merge on the dashboard (orch ui): it changes .github/workflows/, so only a human click merges it`,
  'human-review-required': (job: string, _key: string, reason = '') =>
    `merge job ${job}'s PR with Merge on the dashboard (orch ui, http://127.0.0.1:${String(DEFAULT_PORT)}/#/jobs/${job}): ` +
    `the repository's review check asked for a person. ${reason}`.trimEnd(),
  'not-authorized': (job: string, key: string) =>
    `job ${job}'s PR is ready and its CI passes; this repository leaves the merge to a person: ` +
    `Merge on the dashboard (orch ui, http://127.0.0.1:${String(DEFAULT_PORT)}/#/jobs/${job}). ` +
    `A merge made directly on GitHub is recorded with orch do ${key}. ` +
    `To let orch merge here instead: orch factory config merge enable --repo <path>, then orch do ${key}`,
  'head-changed': (job: string, key: string) =>
    `remove the commits nobody verified from job ${job}'s PR branch, then orch do ${key}`,
  'awaiting-acceptance': (job: string, key: string) =>
    `job ${job}'s PR is ready, and its acceptance items wait for a person: accept or reject each on the ` +
    `dashboard (orch ui, ${acceptancePanelUrl(job)}), or orch job accept ${job} <item> / ` +
    `orch job reject ${job} <item> --note "<why>"; then orch do ${key}`,
  'pr-closed': (job: string, key: string) =>
    `reopen job ${job}'s PR on GitHub, then orch do ${key}`,
  'pr-draft': (job: string, key: string) =>
    `mark job ${job}'s PR ready for review on GitHub, then orch do ${key}`,
  'second-conflict': (job: string, key: string) =>
    `resolve job ${job}'s conflict with its base by hand (no third job is started), merge it, then orch ticket done ${key}`,
  'base-moving': (job: string, key: string) =>
    `the base kept moving while job ${job} was verified again (no further reopen is made); merge its PR by hand once its CI passes on the current base, then orch ticket done ${key}`,
} satisfies Partial<Record<MergeBlock, (job: string, key: string, reason?: string) => string>>;

/** The dashboard address of a job's acceptance panel; the controller's step and the status mail link it. */
export function acceptancePanelUrl(jobId: string, port: number = DEFAULT_PORT): string {
  return `http://127.0.0.1:${String(port)}/#/jobs/${jobId}?panel=acceptance`;
}

/**
 * The step a person takes for a merge refused with `code`, or null when no person can lift it.
 * `reason` is the refusal's own; only `human-review-required` repeats it.
 */
export function personMergeStep(
  code: string,
  jobId: string,
  ticketKey: string,
  reason?: string,
): string | null {
  return Object.hasOwn(PERSON_MERGE_STEPS, code)
    ? PERSON_MERGE_STEPS[code as keyof typeof PERSON_MERGE_STEPS](jobId, ticketKey, reason)
    : null;
}

/**
 * The stop codes of a ticket result that hit every ticket of every repository, so the factory
 * controller's run always ends on them (decision 2026-11-30-narrowed-run-ending-outcomes):
 * - `usage-limit`: the Claude account is out of usage past the controller's wait; every launch
 *   would fail the same way (decision 2026-11-26-controller-waits-for-limits).
 * - `api-unreachable`: the Claude API did not answer past that wait; no session can run.
 * - `orch-rebuilt`: `orch` was rebuilt since the controller started; this process runs old code.
 * - `database-newer`: the database records a migration this build does not ship; every `orch`
 *   command a session runs is refused (decision 2026-12-12-newer-database-ends-the-run).
 * - `bad-config`: `factory.json` fails validation; no gate can be trusted until it loads.
 * - `claude-signed-out`: the Claude credential is signed out, revoked, or expired; nothing clears
 *   until a person signs in (decision 2026-12-07-signed-out-claude-ends-the-run).
 * All six are left for `orch resume` (decision 2026-11-25-environment-stops-are-resumable). A
 * stop request and a lost lock end the run on their own and are not ticket codes.
 */
export const RUN_ENDING_CODES: readonly string[] = [
  'usage-limit',
  'api-unreachable',
  'orch-rebuilt',
  'database-newer',
  'bad-config',
  'claude-signed-out',
];

/**
 * Codes that concern one repository: GitHub could not be read for it (`github-unreadable`), or
 * its checkout did not answer Git past the controller's wait (`checkout-timeout`). They end a
 * run over that one repository; a run over every repository suspends the repository's tickets
 * for the session and goes on with the others.
 */
export const REPO_ENDING_CODES: readonly string[] = ['github-unreadable', 'checkout-timeout'];

/**
 * Codes that concern one ticket and end the run only on a further fact:
 * - `github-refused`: only when the refusal is a transient GitHub failure (`transientGitHubError`
 *   of its reason), which the merge step returns once its backoff is spent: GitHub is down for all.
 * - `merge-no-answer`: never; that job's merge got no answer, and the ticket is passed over.
 * - `claude-failed`: only when the result that ended just before it was `claude-failed` on
 *   another ticket: twice in a row, claude cannot start at all.
 */
export const TICKET_ENDING_CODES: readonly string[] = [
  'github-refused',
  'merge-no-answer',
  'claude-failed',
];

/** What `endsRun` needs to know beside the code; the caller reads it from the session record. */
export interface RunFacts {
  /** The session runs the queue of every repository (`orch start`, no repository). */
  wholeQueue: boolean;
  /** `transientGitHubError` of the result's reason. */
  transient: boolean;
  /** The result that ended just before this one was `claude-failed` on another ticket. */
  afterClaudeFailure: boolean;
}

/**
 * Whether a ticket that ended with `code` ends the controller's run: the one place that decides.
 * No code never does, and neither does a code not named in the three lists above, including one
 * added later: it concerns only its ticket, which is reported and passed over.
 */
export function endsRun(code: string | undefined, facts: RunFacts): boolean {
  if (code === undefined) return false;
  if (RUN_ENDING_CODES.includes(code)) return true;
  if (REPO_ENDING_CODES.includes(code)) return !facts.wholeQueue;
  if (code === 'github-refused') return facts.transient;
  if (code === 'claude-failed') return facts.afterClaudeFailure;
  return false;
}

/**
 * Messages GitHub (or gh) gives when it refused, whatever else they say: merge rules, branch
 * protection, permissions, a moved head, an unmergeable PR, 401/403/404/422, and rate limits.
 */
const GITHUB_REFUSAL =
  /\brules?\b|protect|policy|prohibit|required status|permission|denied|forbidden|unauthori[sz]ed|head branch was modified|match-head-commit|head commit|not mergeable|merge conflict|\bHTTP\s*(401|403|404|422)\b|not found|rate limit/i;
/** Messages of a failure that passes: GitHub 5xx, GraphQL's internal error, timeouts, the network. */
const GITHUB_TRANSIENT =
  /\bHTTP\s*5\d\d\b|internal server error|bad gateway|service unavailable|gateway time-?out|something went wrong|timed out|timeout|connection reset|connection refused|dial tcp|no such host|error connecting to/i;

/**
 * Whether a GitHub failure looks transient, so the factory controller may try again after a
 * backoff (decision 2026-11-25-bounded-github-retry). Biased toward refusal: a message that
 * matches a refusal pattern, or no pattern at all, is not transient.
 */
export function transientGitHubError(message: string): boolean {
  return !GITHUB_REFUSAL.test(message) && GITHUB_TRANSIENT.test(message);
}

/** What GitHub says about the PR right now (a `GhPr`; restated here so this module stays pure). */
export interface LivePr {
  url: string;
  /** OPEN, MERGED, or CLOSED. */
  state: string;
  isDraft: boolean;
  /** Repository the PR belongs to, in the form of `job.repo`. */
  repo: string;
  /** The head branch lives in another repository (a fork). */
  isCrossRepository: boolean;
  baseRefName: string;
  headRefName: string;
  headSha: string | null;
  mergeable: string | null;
}

export type MergeStep =
  /** GitHub already reports the PR merged: record it. `verified` when the merged head is `ciHead`. */
  | { step: 'record'; verified: boolean; reason: string | null }
  | { step: 'merge'; head: string }
  | { step: 'wait'; reason: string }
  | { step: 'reland'; reason: string }
  /** `ciHead` does not contain the base's current tip: integrate the base and reopen the job. */
  | { step: 'base-moved'; reason: string; kind: BaseMoveKind }
  | { step: 'blocked'; code: MergeBlock; reason: string };

/**
 * What moved the base after CI passed (docs/ci-overlap.md#base-movement): `expected` when every
 * first-parent commit the base gained is a verified orch merge of the same repository, `external`
 * for anything else, including what could not be read.
 */
export type BaseMoveKind = 'expected' | 'external';

/** How many times one job is reopened for an external base move before a person takes over. */
export const MAX_BASE_REOPENS = 2;

/**
 * How many times one job is reopened for base moves that were orch's own verified merges before a
 * person takes over: larger than `MAX_BASE_REOPENS` and finite
 * (decision 2026-12-02-expected-base-moves-have-their-own-budget).
 */
export const MAX_EXPECTED_BASE_REOPENS = 6;

/** Each kind's reopen bound and how the `base-moving` reason names it. */
const BASE_MOVE_BUDGET: Record<BaseMoveKind, { bound: number; what: string }> = {
  expected: { bound: MAX_EXPECTED_BASE_REOPENS, what: "orch's own merges (expected)" },
  external: { bound: MAX_BASE_REOPENS, what: 'base moves orch did not make (external)' },
};

/** A commit the base gained, as GitHub's compare lists it: first parent first. */
export interface BaseCommit {
  sha: string;
  parents: string[];
}

/** GitHub's compare of `ciHead...base`: the commits listed and how many there are (`ahead_by`). */
export interface BaseGain {
  commits: BaseCommit[];
  aheadBy: number;
}

/**
 * The kind of a base move from what the base gained and the verified orch merge commits of the
 * job's repository. Only the first-parent chain from the base's tip counts: a merged PR's own
 * commits enter as second parents and were checked in that PR. Unread, truncated, or ambiguous
 * (no single tip) is `external`.
 */
export function baseMoveKind(
  gain: BaseGain | null,
  verifiedMerges: ReadonlySet<string>,
): BaseMoveKind {
  if (gain === null || gain.commits.length === 0 || gain.commits.length < gain.aheadBy) {
    return 'external';
  }
  const bySha = new Map(gain.commits.map((c) => [c.sha, c]));
  const parents = new Set(gain.commits.flatMap((c) => c.parents));
  const tips = gain.commits.filter((c) => !parents.has(c.sha));
  if (tips.length !== 1) return 'external';
  let steps = 0; // a malformed answer cannot loop: a chain is never longer than the list
  for (let c = tips[0]; c !== undefined; c = bySha.get(c.parents[0] ?? '')) {
    if (!verifiedMerges.has(c.sha) || ++steps > gain.commits.length) return 'external';
  }
  return 'expected';
}

/**
 * Under `ci` authority: whether the CI pass for `ciHead` carries to `head` for completing review
 * and approve. True only when `head` is the result of exactly one recorded clean base integration
 * (status `merged`, no edits inside the merge commit) that started from the CI-passed head, and
 * nothing but `up-to-date` rows followed it. A second integration, an edited merge, or a merge
 * `integrateBase` did not record leaves the gate refusing as before, so a busy base gets one carry
 * per CI pass. Delivery never uses this: it needs CI passing on the exact head
 * (decision 2026-11-26-clean-integration-carries-ci-to-approval).
 */
export function ciCarriesThroughIntegration(
  job: Pick<Job, 'ciStatus' | 'ciHead'>,
  head: string,
  integrations: readonly Pick<
    Integration,
    'id' | 'status' | 'fromHead' | 'resultHead' | 'material'
  >[],
): boolean {
  if (job.ciStatus !== 'passing' || job.ciHead === null || job.ciHead === head) return false;
  const carried = integrations.filter(
    (i) =>
      i.status === 'merged' &&
      i.fromHead === job.ciHead &&
      i.resultHead === head &&
      i.material?.length === 0,
  );
  const [one] = carried;
  if (carried.length !== 1 || !one) return false;
  return integrations.every((i) => i.id <= one.id || i.status === 'up-to-date');
}

export interface MergeFacts {
  completion: Completion;
  /** The caller may start a merge: a human at the dashboard, or a repository opted in locally. */
  authorized: boolean;
  /** This job already replaced another one, so a conflict here is the second. */
  isReland: boolean;
  /**
   * GitHub's file list for the PR touches `.github/workflows/`, or that list could not be read in
   * full. Such a PR changed what CI runs, so only a human's click merges it
   * (decision 2026-11-22-workflow-changes-need-a-human-merge).
   */
  changesWorkflows: boolean;
  /** The merge is a human's dashboard click. */
  byHuman: boolean;
  /**
   * The repository's human-review command, for the verified head: null when the policy declares
   * none. A missing answer is `required` (decision
   * 2026-12-11-repository-review-check-gates-the-merge).
   */
  humanReview: { required: boolean; reason: string } | null;
  /**
   * GitHub's compare of the base with `ciHead`: true when the head contains the base's current
   * tip, false when the base moved past it, null when GitHub gave no usable answer.
   */
  baseContained: boolean | null;
  /** How many times this job was reopened for a moved base, by kind (its `job.reopened` events). */
  baseReopens: Record<BaseMoveKind, number>;
  /** The kind of the current move; read only when `baseContained` is false. */
  baseMove: BaseMoveKind;
  /**
   * The job's acceptance items that are not `accepted` for `ciHead` (`acceptanceOf`), with their
   * states: missing, pending, rejected, or stale. Empty for a job without items.
   */
  unaccepted: readonly Pick<AcceptanceEntry, 'id' | 'state'>[];
}

/**
 * True when any of `paths` (repository-relative, `/` or `\`) is under `.github/workflows/`, or is
 * exactly `.github/workflows` or `.github`: how a symlink or gitlink that replaces either
 * directory appears in a PR's file list.
 */
export function touchesWorkflows(paths: readonly string[]): boolean {
  return paths.some((p) => {
    const n = p
      .split('\\')
      .join('/')
      .replace(/^\.\/+/, '')
      .toLowerCase();
    return n.startsWith('.github/workflows/') || n === '.github/workflows' || n === '.github';
  });
}

/** Why `pr` is not the job's own PR (repository, base, head branch, not a fork); null when it is. */
function notOwnPr(
  job: Pick<Job, 'repo' | 'baseBranch' | 'branch'>,
  pr: LivePr,
): { code: MergeBlock; reason: string } | null {
  if (pr.repo !== job.repo) {
    return {
      code: 'wrong-repository',
      reason: `${pr.url} belongs to ${pr.repo}, not the job's ${job.repo}`,
    };
  }
  if (pr.baseRefName !== job.baseBranch) {
    return {
      code: 'wrong-base',
      reason: `${pr.url} targets ${pr.baseRefName}, not the job's base ${job.baseBranch}`,
    };
  }
  if (pr.isCrossRepository || pr.headRefName !== job.branch) {
    return {
      code: 'wrong-head-branch',
      reason: `${pr.url} is from ${pr.isCrossRepository ? 'a fork, ' : ''}${pr.headRefName}, not the job's branch ${job.branch ?? '(none)'}`,
    };
  }
  return null;
}

const short = (sha: string | null) => sha?.slice(0, 7) ?? '?';

/** The head the job's own passing CI verdict completed it on; null without one. */
function verdictHead(job: Pick<Job, 'ciStatus' | 'ciHead'>, completion: Completion): string | null {
  return completion === 'ci' && job.ciStatus === 'passing' ? job.ciHead : null;
}

/** Whether a PR GitHub reports merged was merged at the verified head `evidence`, and why not. */
function mergedHead(
  pr: LivePr,
  evidence: string | null,
): { verified: boolean; reason: string | null } {
  const verified = evidence !== null && pr.headSha === evidence;
  return {
    verified,
    reason: verified
      ? null
      : evidence === null
        ? 'the PR is merged, but the job has no passing CI verdict of its own to compare with'
        : `the PR was merged at ${short(pr.headSha)}, not the verified ${short(evidence)}`,
  };
}

/**
 * The one rule for merging a job's PR, from the job row and GitHub's fresh answer; nothing stored
 * about the PR is trusted. Identity comes first, so nothing is recorded or merged for a PR that is
 * not the job's own; a PR GitHub already merged is then only recorded (no authorization needed);
 * everything after that guards a new merge of exactly `ciHead`.
 */
export function mergeDecision(
  job: Pick<
    Job,
    'stage' | 'repo' | 'baseBranch' | 'branch' | 'ciStatus' | 'ciHead' | 'supersededBy'
  >,
  pr: LivePr,
  facts: MergeFacts,
): MergeStep {
  const blocked = (code: MergeBlock, reason: string): MergeStep => ({
    step: 'blocked',
    code,
    reason,
  });
  const foreign = notOwnPr(job, pr);
  if (foreign !== null) return blocked(foreign.code, foreign.reason);
  if (job.stage !== 'completed') {
    return blocked('not-completed', `the job is in ${job.stage}; only a completed job is merged`);
  }
  const evidence = verdictHead(job, facts.completion);
  if (pr.state === 'MERGED') return { step: 'record', ...mergedHead(pr, evidence) };
  if (facts.completion !== 'ci') {
    return blocked(
      'wrong-completion',
      'the job was not completed by a passing CI verdict (a human closed it out, or merged first)',
    );
  }
  if (evidence === null) {
    return blocked(
      'no-ci-evidence',
      `no passing CI verdict is recorded for a PR head (CI is ${job.ciStatus ?? 'not observed'})`,
    );
  }
  if (job.supersededBy !== null) {
    return blocked('superseded', `${job.supersededBy} superseded this job; its PR must not merge`);
  }
  if (pr.state !== 'OPEN') return blocked('pr-closed', `GitHub reports the PR ${pr.state}`);
  if (pr.isDraft) return blocked('pr-draft', 'the PR is a draft on GitHub');
  if (pr.headSha !== evidence) {
    return blocked(
      'head-changed',
      `the PR head is ${short(pr.headSha)}, not the verified ${short(evidence)}: commits nobody verified`,
    );
  }
  // A person's acceptance is for this head's evidence; nobody merges past it, a human click included
  // (decision 2026-12-05-acceptance-items-gate-the-merge).
  if (facts.unaccepted.length > 0) {
    return blocked('awaiting-acceptance', awaitingText(facts.unaccepted));
  }
  if (facts.changesWorkflows && !facts.byHuman) {
    return blocked(
      'workflow-changed',
      'the PR changes .github/workflows/ (or that could not be checked), which decides what CI runs; ' +
        'only a human merges it (Merge on the dashboard)',
    );
  }
  if (facts.humanReview?.required && !facts.byHuman) {
    return blocked(
      'human-review-required',
      `${job.repo} asks for a person's review: ${facts.humanReview.reason}`,
    );
  }
  if (!facts.authorized) {
    return blocked(
      'not-authorized',
      `${job.repo} leaves the merge to a person (Merge on the dashboard); ` +
        `to let orch merge it: orch factory config merge enable --repo <path>`,
    );
  }
  if (pr.mergeable === 'CONFLICTING') {
    return facts.isReland
      ? blocked(
          'second-conflict',
          `the re-land conflicts with ${job.baseBranch} again; no third job is started`,
        )
      : { step: 'reland', reason: `GitHub reports the PR CONFLICTING with ${job.baseBranch}` };
  }
  if (pr.mergeable !== 'MERGEABLE') {
    return {
      step: 'wait',
      reason: `GitHub reports mergeability ${pr.mergeable ?? 'UNKNOWN'} (still computing); try again shortly`,
    };
  }
  // Without "require branches to be up to date" GitHub would merge a base and head pair no check
  // ran on (decision 2026-11-24-merge-requires-current-base).
  if (facts.baseContained === null) {
    return {
      step: 'wait',
      reason: `GitHub could not say whether ${short(evidence)} contains the current ${job.baseBranch}; try again shortly`,
    };
  }
  if (!facts.baseContained) {
    const moved = `${job.baseBranch} moved after CI passed on ${short(evidence)}`;
    const kind = facts.baseMove;
    const count = facts.baseReopens[kind];
    const { bound, what } = BASE_MOVE_BUDGET[kind];
    return count < bound
      ? { step: 'base-moved', reason: moved, kind }
      : blocked(
          'base-moving',
          `${moved}, and the job was already reopened ${String(count)} times for ${what}`,
        );
  }
  return { step: 'merge', head: evidence };
}

/**
 * `prevented`: the base branch required an up-to-date head (strict checks or a merge queue), so
 * GitHub could not merge a tree nobody checked. `detected`: nothing prevented the base from
 * moving, or that could not be read; the trees are compared after the merge.
 */
export type MergeAssurance = 'prevented' | 'detected';

/** The one rule for `MergeAssurance`, from the base branch's up-to-date requirement (null: unread). */
export function mergeAssurance(upToDate: boolean | null): MergeAssurance {
  return upToDate === true ? 'prevented' : 'detected';
}

/** A commit as GitHub reports it: its tree and its parents, first parent first. */
export interface CommitTree {
  tree: string;
  parents: string[];
}

/** What the comparison of the merged tree with the verified one found (`pr.merged` fields). */
export interface MergedTree {
  /** The merge commit's first parent: the base it was merged onto. */
  baseSha: string | null;
  verifiedTree: string | null;
  mergedTree: string | null;
  /** Null when either commit could not be read. */
  treeMatches: boolean | null;
  /** Null only on evidence recorded before this was read. */
  assurance: MergeAssurance | null;
}

/**
 * The verdict on a merge GitHub confirmed, from the head comparison `head` (`mergeDecision`'s
 * rule) and the two commits read after the merge. Verified only when the head was the verified
 * one and the merge commit's tree is the verified head's tree; an unread commit is never assumed
 * to match. Pure: the caller reads the commits and the branch rule.
 */
export function mergedTreeVerdict(
  mergeCommit: string,
  head: { verified: boolean; reason: string | null },
  verifiedCommit: CommitTree | null,
  mergedCommit: CommitTree | null,
  upToDate: boolean | null,
): MergedTree & { verified: boolean; reason: string | null } {
  const facts: MergedTree = {
    baseSha: mergedCommit?.parents[0] ?? null,
    verifiedTree: verifiedCommit?.tree ?? null,
    mergedTree: mergedCommit?.tree ?? null,
    treeMatches: verifiedCommit && mergedCommit ? verifiedCommit.tree === mergedCommit.tree : null,
    assurance: mergeAssurance(upToDate),
  };
  const next = `run the base's checks on ${mergeCommit}, or revert it`;
  const reason = !head.verified
    ? head.reason
    : facts.treeMatches === null
      ? `the ${mergedCommit === null ? `merge commit ${short(mergeCommit)}` : 'verified head'} ` +
        `could not be read from GitHub, so the merged tree was not compared with the verified one; ${next}`
      : !facts.treeMatches
        ? `merge commit ${short(mergeCommit)} has tree ${short(facts.mergedTree)}, not the verified ` +
          `head's ${short(facts.verifiedTree)}: the base moved to ${short(facts.baseSha)} before ` +
          `GitHub merged, so the merged tree was never checked; ${next}`
        : null;
  return { ...facts, verified: head.verified && facts.treeMatches === true, reason };
}

/**
 * Reopen a job completed on a passing CI verdict whose base moved before its PR merged: back to
 * pr/pending, so the merge commit `integrateBase` made is verified, pushed, and checked like any
 * delivery. The one way out of `completed`; not an `ACTIONS` entry, so `orch job transition`
 * cannot reach it (decision 2026-11-24-merge-requires-current-base).
 */
export function reopenForBase(
  job: Pick<Job, 'stage' | 'status' | 'prState' | 'supersededBy' | 'ciHead'>,
  completion: Completion,
  ctx: { reason: string; mergeHead: string; baseSha: string; kind: BaseMoveKind },
): TransitionResult {
  const reject = (why: string): never => {
    throw new WorkflowError(`Cannot reopen job for a moved base: ${why}`);
  };
  if (job.stage !== 'completed' || job.status !== 'completed') reject('the job is not completed');
  if (completion !== 'ci') reject('the job was not completed by a passing CI verdict');
  if (job.supersededBy !== null) reject(`${job.supersededBy} superseded the job`);
  if (job.prState !== 'draft' && job.prState !== 'ready') {
    reject(`the PR is ${job.prState ?? 'not recorded'}, not open`);
  }
  return {
    patch: { stage: 'pr', status: 'pending', completedAt: null },
    events: [
      {
        type: 'job.reopened',
        payload: {
          reason: ctx.reason,
          fromHead: job.ciHead,
          mergeHead: ctx.mergeHead,
          baseSha: ctx.baseSha,
          kind: ctx.kind,
        },
      },
    ],
  };
}

/**
 * Reopen a job completed on a passing CI verdict because a person rejected one of its acceptance
 * items before the merge: back to build/pending, like a rework, with a granted round. The second
 * way out of `completed`, with `reopenForBase`'s preconditions; its `job.reopened` carries
 * `kind: 'rejected'`, which no base-move budget counts.
 */
export function reopenForRejection(
  job: Pick<Job, 'stage' | 'status' | 'prState' | 'supersededBy' | 'ciHead' | 'maxRounds'>,
  completion: Completion,
  ctx: { reason: string; item: string },
): TransitionResult {
  const reject = (why: string): never => {
    throw new WorkflowError(`Cannot reopen job for a rejected acceptance item: ${why}`);
  };
  if (job.stage !== 'completed' || job.status !== 'completed') reject('the job is not completed');
  if (completion !== 'ci') reject('the job was not completed by a passing CI verdict');
  if (job.supersededBy !== null) reject(`${job.supersededBy} superseded the job`);
  if (job.prState !== 'draft' && job.prState !== 'ready') {
    reject(`the PR is ${job.prState ?? 'not recorded'}, not open`);
  }
  const maxRounds = job.maxRounds + 1;
  return {
    patch: { stage: 'build', status: 'pending', completedAt: null, maxRounds },
    events: [
      {
        type: 'job.reopened',
        payload: {
          reason: ctx.reason,
          fromHead: job.ciHead,
          kind: 'rejected',
          item: ctx.item,
          maxRounds,
        },
      },
    ],
  };
}

/**
 * Why Refresh PR may not re-read the PR from GitHub, or null when it may: a PR with no merge
 * recorded, on a finished job or one waiting in needs-human (a running ci job reads it with
 * orch gh ci). `mergeRecorded`: the job has merge evidence (a successful `pr.merged` event);
 * `prState: merged` without it is still refreshed, so the merge gets its record
 * (decision 2026-12-04-refresh-pr-records-a-merge).
 */
export function cannotRefreshPr(
  job: Pick<JobState, 'stage' | 'status' | 'prUrl'>,
  mergeRecorded: boolean,
): string | null {
  if (!job.prUrl) return 'no PR is recorded';
  if (mergeRecorded) return 'the PR is already merged';
  if (!TERMINAL_STATUSES.includes(job.status) && job.stage !== 'needs-human') {
    return 'only a finished job or one waiting in needs-human is refreshed from here';
  }
  return null;
}

/** What a refresh does with GitHub's fresh answer about the job's PR. */
export type RefreshStep =
  | { step: 'observe' }
  /** Record the merge a person made on GitHub; `verified` as `mergeDecision`'s `record` step. */
  | { step: 'record'; verified: boolean; reason: string | null };

/**
 * The one rule for a refresh (Refresh PR, `orch gh pr status --record`): record a merge only when
 * GitHub says MERGED, the job is finished (completed or cancelled), and the PR is the job's own, as
 * `mergeDecision` checks; anything else is only observed. Never a merge: there is no such step.
 */
export function refreshDecision(
  job: Pick<Job, 'status' | 'repo' | 'baseBranch' | 'branch' | 'ciStatus' | 'ciHead'>,
  pr: LivePr,
  completion: Completion,
): RefreshStep {
  if (
    pr.state !== 'MERGED' ||
    !TERMINAL_STATUSES.includes(job.status) ||
    notOwnPr(job, pr) !== null
  ) {
    return { step: 'observe' };
  }
  return { step: 'record', ...mergedHead(pr, verdictHead(job, completion)) };
}

function acceptDelivery(job: JobState, ctx: TransitionContext): TransitionResult {
  const refused = cannotAcceptDelivery(job);
  if (refused) throw new WorkflowError(`Cannot resume job to completed: ${refused}`);
  return {
    patch: { stage: 'completed', status: 'completed', returnStage: null, completedAt: now() },
    events: [
      { type: 'job.resumed', payload: { to: 'completed', ...attribution(ctx) } },
      {
        type: 'job.completed',
        payload: {
          prUrl: job.prUrl,
          head: job.ciHead,
          ciStatus: job.ciStatus,
          acceptedByHuman: true,
          reason: ctx.reason ?? null,
        },
      },
    ],
  };
}

function currentReviews(job: Pick<JobState, 'round'>, reviews: Review[]): Review[] {
  return reviews.filter((r) => r.round === job.round);
}

/** Reviewers every round needs, whatever else runs (UI reviewers join only for UI changes). */
export const REQUIRED_REVIEWERS: readonly string[] = ROLES.filter(
  (r) => r.kind === 'review' && !r.ui,
).map((r) => r.name);

function verifyReviewers(current: Review[]): void {
  if (current.length === 0) throw new WorkflowError('No reviewers recorded for this round');
  const pending = current.filter((r) => r.verdict === null).map((r) => r.reviewer);
  if (pending.length > 0) {
    throw new WorkflowError(`Reviewers still pending: ${pending.join(', ')}`);
  }
  const missing = REQUIRED_REVIEWERS.filter((name) => !current.some((r) => r.reviewer === name));
  if (missing.length > 0) {
    throw new WorkflowError(`Required reviewers not recorded this round: ${missing.join(', ')}`);
  }
  // Every verdict in a round must have been given against the same commit.
  const heads = new Set(current.map((r) => r.head));
  if (heads.size > 1) {
    const list = current.map((r) => `${r.reviewer}@${r.head?.slice(0, 7) ?? 'none'}`).join(', ');
    throw new WorkflowError(`Reviewers evaluated different commits (${list}); rerun the round`);
  }
}

/** BLOCKING count from the round's consolidated.md, 0 when there is none. */
export function blockingCount(artifacts: Artifact[], round: number): number {
  const a = artifacts.find((x) => x.path === `round-${String(round)}/consolidated.md`);
  const n = Number(a?.marker ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function completeReview(
  job: JobState,
  ctx: TransitionContext,
  blocking: number,
  completed: TransitionResult['events'][number],
): TransitionResult {
  const current = currentReviews(job, ctx.reviews);
  const changes = current.filter((r) => r.verdict === 'changes').map((r) => r.reviewer);
  const payload = { ...completed.payload, changesRequestedBy: changes, blocking };
  const atLimit = job.round >= job.maxRounds;
  // Blocking findings in the consolidation send the job back even when every verdict passed.
  // At the last allowed round, a round that asked for changes with nothing blocking goes on too:
  // the approver gets the remaining findings instead of a person (decision
  // 2026-12-07-round-limit-proceeds-without-blocking-findings).
  if (blocking === 0 && (changes.length === 0 || atLimit)) {
    return {
      patch: { stage: 'approve', status: 'pending' },
      events: [
        {
          ...completed,
          payload: changes.length > 0 ? { ...payload, proceededAtLimit: true } : payload,
        },
      ],
    };
  }
  // The last allowed round rejected: escalate instead of building again. CI repairs, base
  // rework, and human resumes raised maxRounds for the rounds they opened, so this counts
  // review-driven rounds only.
  if (atLimit) {
    return {
      patch: { stage: 'needs-human', status: 'blocked', returnStage: 'build' },
      events: [
        { ...completed, payload },
        {
          type: 'job.blocked',
          payload: {
            from: 'review',
            reason: MAX_ROUNDS_REASON,
            choices: defaultChoices({ mode: job.mode, returnStage: 'build' }, MAX_ROUNDS_REASON),
          },
        },
      ],
    };
  }
  return { patch: { stage: 'build', status: 'pending' }, events: [{ ...completed, payload }] };
}

export function now(): string {
  return new Date().toISOString();
}
