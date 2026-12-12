/**
 * Cross-feature invariants over a store (ticket 0260): what must hold after every operation,
 * whichever features met to produce the state. Each rule asks production's own read models
 * (`stranded`, the ticket views, `waitingOn`, `currentChoices`, `mergeEvidence`); nothing here
 * says which stage or status follows which. I7 to I9 (ticket 0297) ask production's approval,
 * review, and CI rules (`unaccountedItems`, `reviewedHeadRefusal`, `ciCarriesThroughIntegration`)
 * the same way.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { leaseExpired } from '../../src/core/ownership.ts';
import { jobArtifactDir } from '../../src/core/paths.ts';
import {
  type BlockReason,
  deferredItems,
  inapplicableItems,
  openChecklist,
  TICKET_STATUSES,
  ticketKey,
  unaccountedItems,
} from '../../src/core/tickets.ts';
import {
  type Choice,
  ciCarriesThroughIntegration,
  isDisposition,
  now,
  type ReviewedHeadFacts,
  reviewedHeadRefusal,
  simplifyArtifact,
  TERMINAL_STATUSES,
} from '../../src/core/workflow.ts';
import { currentChoices } from '../../src/ops/actions.ts';
import type { ClaudeChild, LaunchInput } from '../../src/integrations/claude-session.ts';
import type { mergeJob } from '../../src/ops/merge.ts';
import {
  DISCARDED_REASON,
  LIMIT_WAIT_REASONS,
  type StepTrace,
  stranded,
} from '../../src/ops/run.ts';
import { attemptsOf, runnerSlots, slotName } from '../../src/ops/runner-state.ts';
import { listTickets } from '../../src/ops/tickets.ts';
import { findArtifact } from '../../src/storage/artifacts.ts';
import type { Store } from '../../src/storage/client.ts';
import { eventsOfTypes } from '../../src/storage/events.ts';
import { getJob, listJobs, listReviews, mergeEvidence } from '../../src/storage/jobs.ts';
import type { Integration, Job } from '../../src/storage/schema.ts';
import { getTicket, listTicketEvents, ticketJobs, waitingOn } from '../../src/storage/tickets.ts';
import { listIntegrations } from '../../src/storage/verification.ts';
import type { OpName } from './ops.ts';

export const INVARIANTS = {
  I1: 'I1-done-ticket-has-completion-evidence',
  I2: 'I2-merged-job-has-verified-merge-evidence',
  I3: 'I3-unfinished-job-has-one-next-step',
  I5: 'I5-one-consistent-owner',
  I6: 'I6-block-reason-is-removable',
  I7: 'I7-merged-ticket-checklist-passes-approval',
  I8: 'I8-answered-escalation-is-released',
  I9: 'I9-needs-human-only-when-a-person-must-decide',
  I10: 'I10-session-holds-at-most-its-limit-in-flight',
  I11: 'I11-ticket-in-flight-is-not-selected-again',
  I12: 'I12-entry-leaves-only-with-its-result',
  I13: 'I13-children-within-the-limit-one-per-job',
  I14: 'I14-one-merge-at-a-time',
  I15: 'I15-no-launch-during-a-limit-wait',
} as const;

/**
 * A session's limits (docs/parallel-children.md, "Invariants and tests first"): tickets in flight
 * and Claude children alive. A harness input, since the session record stores neither and
 * production reads none of this; today's are the default.
 */
export interface Limits {
  inFlight: number;
  children: number;
}
export const DEFAULT_LIMITS: Limits = { inFlight: 2, children: 1 };
/** No session holds more tickets in flight than this, whatever its limit. */
export const MAX_IN_FLIGHT = 4;

export interface Violation {
  invariant: (typeof INVARIANTS)[keyof typeof INVARIANTS];
  /** The offending job id, or `ticket NNNN`. */
  subject: string;
  detail: string;
}

/**
 * The vocabulary operation that removes each kind of block reason; null when none does. A
 * repository reason is the environment's: the harness's checkouts always exist, so a ticket whose
 * checkout is gone can be freed by nothing here.
 */
const REMOVED_BY: Record<BlockReason['kind'], OpName | null> = {
  dependency: 'depRemove',
  question: 'edit',
  'active-job': 'cancel',
  repository: null,
};

/** The merge on record is of the head the job's passing CI verdict was read for, recomputed. */
function verifiedMerge(store: Store, job: Job): boolean {
  const merged = mergeEvidence(store.db, job.id);
  return (
    merged !== null &&
    job.ciStatus === 'passing' &&
    job.ciHead !== null &&
    merged['head'] === job.ciHead
  );
}

/**
 * I3 on a needs-human job's choice list: at least one answer continues the job (any kind but
 * cancel, duplicate, and the ticket decisions, which all end it). Applied to `currentChoices`; history.test.ts applies it to a pre-fix view too.
 */
export function unansweredEscalation(
  job: Job,
  choices: readonly Choice[] | null,
): Violation | null {
  if (
    job.stage !== 'needs-human' ||
    choices?.some((c) => c.kind !== 'cancel' && c.kind !== 'duplicate' && !isDisposition(c.kind))
  )
    return null;
  return {
    invariant: INVARIANTS.I3,
    subject: job.id,
    detail: 'waits for a person who is offered no choice that continues it',
  };
}

/**
 * `ReviewedHeadFacts` from the job's `integrations` rows: `reviewed` follows `built` through
 * merges `integrateBase` recorded, so no own commit lies between; `ownCommits` is undefined when
 * the rows do not lead there (the rule then refuses).
 */
export function reviewedHeadFacts(
  rows: readonly Pick<Integration, 'status' | 'fromHead' | 'resultHead' | 'material'>[],
  built: string,
  reviewed: string,
): ReviewedHeadFacts {
  const merges: { sha: string; files: readonly string[] }[] = [];
  for (let at = built; at !== reviewed;) {
    const next = rows.find((r) => r.status === 'merged' && r.fromHead === at);
    if (!next?.resultHead || merges.length >= rows.length) {
      return { ownCommits: undefined, editedMerges: [] };
    }
    merges.push({ sha: next.resultHead, files: next.material ?? [] });
    at = next.resultHead;
  }
  return { ownCommits: [], editedMerges: merges.filter((m) => m.files.length > 0) };
}

/** The outcome of the job's newest `ci.observed` event (`base-failing`, ...), if any. */
const latestCiOutcome = (store: Store, jobId: string): unknown =>
  eventsOfTypes(store.db, jobId, ['ci.observed'])[0]?.payload['outcome'];

/** The registered decision.md's text, or null when the job has none. */
function decisionText(store: Store, job: Job): string | null {
  if (findArtifact(store.db, job.id, 'decision.md') === undefined) return null;
  return readFileSync(join(jobArtifactDir(job.id, store.paths), 'decision.md'), 'utf8');
}

/**
 * I9: why a needs-human job needs no person by production's own rule, or null. From ci: the
 * newest observation says the base fails the same checks (`baseVerdict`). From review: passing
 * verdicts describe a later head than simplify.md, and `reviewedHeadRefusal` accepts it. From an
 * approve that approved: one clean integration carries the CI pass to the merged head.
 */
function needlessEscalation(store: Store, j: Job): string | null {
  if (j.returnStage === 'ci') {
    const observed = latestCiOutcome(store, j.id);
    return observed === 'base-failing'
      ? 'escalated from ci, but its newest CI observation says the base fails the same checks: it waits in ci'
      : null;
  }
  const rows = listIntegrations(store.db, j.id);
  if (j.returnStage === 'review') {
    const reviews = listReviews(store.db, j.id).filter((r) => r.round === j.round);
    const reviewed = reviews[0]?.head;
    const agreed = reviews.every((r) => r.verdict === 'pass' && r.head === reviewed);
    const source =
      findArtifact(store.db, j.id, simplifyArtifact(j.round)) ??
      findArtifact(store.db, j.id, 'build.md');
    const built = source?.head ?? null;
    if (!reviewed || !agreed || built === null || built === reviewed) return null;
    const what = source?.path ?? 'build.md';
    const facts = reviewedHeadFacts(rows, built, reviewed);
    return reviewedHeadRefusal(j.round, what, built, reviewed, facts) === null
      ? `escalated from review, but review may complete for ${reviewed.slice(0, 7)}: ${what} describes ${built.slice(0, 7)}, followed only by clean base merges`
      : null;
  }
  if (j.returnStage === 'approve') {
    const head = rows.find((r) => r.status === 'merged')?.resultHead;
    const approved = findArtifact(store.db, j.id, 'decision.md')?.marker === 'approve';
    return approved && head && ciCarriesThroughIntegration(j, head, rows)
      ? `escalated from approve, but its CI pass for ${String(j.ciHead).slice(0, 7)} carries through the clean integration to ${head.slice(0, 7)}`
      : null;
  }
  return null;
}

/** Every broken invariant in the store; empty when it is sound. */
export function checkInvariants(store: Store, limits: Limits = DEFAULT_LIMITS): Violation[] {
  const out: Violation[] = [];
  const bad = (invariant: Violation['invariant'], subject: string, detail: string) =>
    out.push({ invariant, subject, detail });
  // One read of every ticket view: `ready` is the flag the ready view filters on.
  const tickets = listTickets(store).tickets;
  const jobs = listJobs(store.db);
  const unfinished = jobs.filter((j) => !TERMINAL_STATUSES.includes(j.status));
  const ts = now();

  // I10 (tickets 0288, 0352, 0482): a controller session holds at most its limit of tickets in
  // flight, never more than `MAX_IN_FLIGHT`, and a session that finished none; one `orch stop` discarded keeps its entries on the record (they
  // have no result). I11, on the record alone: no ticket is in flight twice.
  for (const slot of runnerSlots(store.paths)) {
    const s = slot.session;
    if (s === null) continue;
    const held = s.inFlight.map((e) => ticketKey(e.ticketId)).join(', ');
    const ended = s.finished !== null && s.finished.reason !== DISCARDED_REASON;
    const most = Math.min(limits.inFlight, MAX_IN_FLIGHT);
    if (s.inFlight.length > most || (ended && s.inFlight.length > 0)) {
      bad(
        INVARIANTS.I10,
        `session ${slotName(slot)}`,
        `${s.finished === null ? 'is unfinished' : 'finished'} with ${held} in flight`,
      );
    }
    if (new Set(s.inFlight.map((e) => e.ticketId)).size < s.inFlight.length) {
      bad(INVARIANTS.I11, `session ${slotName(slot)}`, `holds a ticket in flight twice: ${held}`);
    }
  }

  for (const t of tickets) {
    const subject = `ticket ${t.key}`;
    if (t.status === 'done') {
      // Every status change says where it went (`to`); the newest one must be the completion.
      // (A priority change has a `to` as well: a priority, never a status.)
      const last = listTicketEvents(store.db, t.id).findLast((e) =>
        (TICKET_STATUSES as readonly unknown[]).includes(e.payload['to']),
      );
      const job = last?.payload['job'];
      if (last?.type !== 'ticket.completed' || last.payload['to'] !== 'done') {
        bad(INVARIANTS.I1, subject, 'is done, but no ticket.completed event closed it');
      } else if (typeof job === 'string' && !verifiedMerge(store, getJob(store.db, job))) {
        bad(INVARIANTS.I1, subject, `was closed by the merge of ${job}, which is not verified`);
      }
    }
    // In progress without a job: `begin` takes it like a jobless one, I6 checks its blocks (0316).
    const working = unfinished.filter((j) => j.ticketId === t.id).map((j) => j.id);
    if (working.length > 1) {
      bad(
        INVARIANTS.I5,
        subject,
        `has ${String(working.length)} unfinished jobs: ${working.join(', ')}`,
      );
    }
    for (const r of t.blockedBy) {
      // A slow Git answer also reads as a repository reason; only a missing checkout strands.
      const removable = r.kind === 'repository' ? existsSync(t.repoPath) : REMOVED_BY[r.kind];
      if (!removable) {
        bad(INVARIANTS.I6, subject, `is blocked by something no operation removes: ${r.detail}`);
      }
    }
  }

  for (const j of jobs) {
    // I7: after the merge of the ticket's newest job, its open boxes still pass the checklist
    // rule approval applies (`requireChecklistAccounted` in ops/gates.ts), or the merge never
    // closes the ticket: each box accounted for, and no deferred or inapplicable box left in.
    const text = j.prState === 'merged' ? decisionText(store, j) : null;
    const newest = j.ticketId !== null && ticketJobs(store.db, j.ticketId).at(-1)?.id === j.id;
    if (text !== null && j.ticketId !== null && newest) {
      const ticket = getTicket(store.db, j.ticketId);
      const open = openChecklist(ticket);
      const gone = new Set([...deferredItems(text), ...inapplicableItems(text)].map((x) => x.item));
      const stuck =
        open.length === 0
          ? []
          : [...unaccountedItems(ticket.body, text), ...open.filter((i) => gone.has(i))];
      if (stuck.length > 0) {
        bad(
          INVARIANTS.I7,
          `ticket ${ticketKey(j.ticketId)}`,
          `was merged by ${j.id}, but approval's checklist rule refuses ${stuck.map((i) => `"${i}"`).join(', ')} against its decision.md`,
        );
      }
    }
    if (j.prState === 'merged' && !verifiedMerge(store, j)) {
      bad(
        INVARIANTS.I2,
        j.id,
        `is merged without a pr.merged event for its passing CI head ${String(j.ciHead)}`,
      );
    }
    const lease = [j.ownerSession, j.ownerToken, j.leaseExpiresAt].filter((v) => v !== null);
    if (lease.length !== 0 && lease.length !== 3) {
      bad(
        INVARIANTS.I5,
        j.id,
        `has a partial lease: session ${String(j.ownerSession)}, token ${j.ownerToken === null ? 'null' : 'set'}, expires ${String(j.leaseExpiresAt)}`,
      );
    }
  }

  for (const j of unfinished) {
    const choices = currentChoices(store, j);
    // A session with a live lease is working on it; what it leaves behind is checked then.
    const held = j.ownerSession !== null && !leaseExpired(j, ts);
    // I8: a person's decision (a policy acceptance, a resume from the dashboard or a terminal)
    // takes the job out of needs-human and releases it. A session's own resume records no source.
    const decided = eventsOfTypes(store.db, j.id, [
      'job.blocked',
      'job.resumed',
      'job.claimed',
      'job.released',
      'policy.authorized',
    ]);
    const blockedAt = decided.find((e) => e.type === 'job.blocked')?.id ?? 0;
    const accepted = decided.find((e) => e.type === 'policy.authorized');
    // A spec escalation keeps its own steps after a policy acceptance (`runAction` in actions.ts).
    if (
      j.stage === 'needs-human' &&
      j.returnStage !== 'spec' &&
      accepted !== undefined &&
      accepted.id > blockedAt &&
      choices?.some((c) => c.kind === 'accept-policy')
    ) {
      bad(INVARIANTS.I8, j.id, 'still waits in needs-human for a policy a person accepted');
    }
    const last = decided[0];
    const by = last?.payload['source'];
    const to = last?.payload['to'];
    if (
      held &&
      last?.type === 'job.resumed' &&
      typeof to === 'string' &&
      (by === 'dashboard' || by === 'cli')
    ) {
      bad(
        INVARIANTS.I8,
        j.id,
        `was sent on to ${to} by a person (${by}), but that resume still holds it for ${String(j.ownerSession)}, so the controller is refused`,
      );
    }
    const needless = j.stage === 'needs-human' ? needlessEscalation(store, j) : null;
    if (needless !== null) bad(INVARIANTS.I9, j.id, needless);
    const unanswered = unansweredEscalation(j, choices);
    if (unanswered !== null) {
      out.push(unanswered);
      continue;
    }
    const ticket = tickets.find((t) => t.id === j.ticketId);
    const pickable = stranded(store, j.id) || ticket?.ready === true;
    const on = waitingOn(store.db, j);
    // In ci, a job the queue would not take still waits on something named: GitHub's verdict, or
    // a base branch that fails the same checks.
    const observed = latestCiOutcome(store, j.id);
    const waitsOnCi =
      j.stage === 'ci' &&
      !pickable &&
      (j.ciStatus === null || j.ciStatus === 'pending' || observed === 'base-failing');
    const states = [
      pickable ? 'pickable' : null,
      on.length > 0 || waitsOnCi ? 'waiting' : null,
      choices === null ? null : 'needs-human',
    ].filter((s) => s !== null);
    if (states.length > 1 || (states.length === 0 && !held)) {
      bad(
        INVARIANTS.I3,
        j.id,
        `is ${j.stage}/${j.status} for ticket ${j.ticketId === null ? 'none' : ticketKey(j.ticketId)} and ` +
          (states.length === 0
            ? 'nobody holds it, nothing picks it up, it waits on nothing named, and no person is asked'
            : `is at once ${states.join(' and ')}`),
      );
    }
  }
  return out;
}

type Launch = (input: LaunchInput) => ClaudeChild;
type Merge = typeof mergeJob;
/** The job a launch is for, from its prompt or its name (`factory <job>`). */
const launchedJob = (input: LaunchInput): string =>
  /job-[0-9a-f]{8}/.exec(`${input.prompt} ${input.name}`)?.[0] ?? '';
/** What a limit or outage wait says on the record: production's own texts. */
const LIMIT_WAITS: readonly string[] = Object.values(LIMIT_WAIT_REASONS);

/**
 * The invariants only a sequence of looks can see (tickets 0352, 0482), over every controller
 * slot: I11, a ticket that stays in flight is not taken again (its attempts do not grow); I12, an
 * entry leaves the list only in a write that adds its result; I13, a Claude child is launched
 * only within the child limit, one per job, for a job in flight; I14, no two merge calls overlap
 * and a controller pass merges only in its step; I15, no child is launched during a limit or
 * outage wait. A scenario looks after every operation, hands every step of a controller pass to
 * `step` (`RunOptions.onStep`), launches every pass's children through `launch`, and, in a test
 * file that mocks src/ops/merge.ts (./merge-watch.ts), merges through `merge`.
 */
export interface SessionWatch {
  /** Everything broken so far. */
  found: Violation[];
  look(): void;
  launch(inner: Launch): Launch;
  merge: (inner: Merge) => Merge;
  /** One step of a controller pass: its trace accounts for the step's one merge call; then a look. */
  step(trace: StepTrace): void;
}

export function watchSessions(store: Store, limits: Limits = DEFAULT_LIMITS): SessionWatch {
  interface Seen {
    session: string;
    /** Per ticket in flight: its attempts, and when its last result ended (null: none). */
    inFlight: Map<number, { attempts: number; endedAt: string | null }>;
  }
  const last = new Map<string, Seen>();
  /** The job of every live child. */
  const live: string[] = [];
  let merging = 0;
  /** Merge calls made while a controller ran that no step's trace has accounted for yet. */
  const unmatched: string[] = [];
  const controllerRuns = () => runnerSlots(store.paths).some((s) => s.pid !== null);
  const outsideAStep = () => {
    for (const job of unmatched.splice(0)) {
      watch.found.push({
        invariant: INVARIANTS.I14,
        subject: job,
        detail: 'was merged during a controller pass by a call that is not the one of a step',
      });
    }
  };
  const watch: SessionWatch = {
    found: [],
    look: () => {
      // A pass that ended leaves no merge call for a later step to account for.
      if (!controllerRuns()) outsideAStep();
      for (const slot of runnerSlots(store.paths)) {
        const s = slot.session;
        const key = slot.key ?? '';
        if (s === null) {
          last.delete(key);
          continue;
        }
        const subject = `session ${slotName(slot)}`;
        const ended = (t: number) => s.results.find((r) => r.ticketId === t)?.endedAt ?? null;
        const before = last.get(key);
        // A record another session replaced is a new history.
        for (const [t, was] of before?.session === (s.id ?? s.startedAt) ? before.inFlight : []) {
          const still = s.inFlight.some((e) => e.ticketId === t);
          if (still && attemptsOf(s, t) > was.attempts) {
            watch.found.push({
              invariant: INVARIANTS.I11,
              subject,
              detail: `took ticket ${ticketKey(t)} again while it was in flight`,
            });
          }
          if (!still && (ended(t) === null || ended(t) === was.endedAt)) {
            watch.found.push({
              invariant: INVARIANTS.I12,
              subject,
              detail: `dropped ticket ${ticketKey(t)} from the tickets in flight without a result`,
            });
          }
        }
        last.set(key, {
          session: s.id ?? s.startedAt,
          inFlight: new Map(
            s.inFlight.map((e) => [
              e.ticketId,
              { attempts: attemptsOf(s, e.ticketId), endedAt: ended(e.ticketId) },
            ]),
          ),
        });
      }
    },
    launch: (inner) => (input) => {
      const jobId = launchedJob(input);
      const open = runnerSlots(store.paths).flatMap((slot) =>
        slot.session !== null && slot.session.finished === null ? [slot.session] : [],
      );
      // In flight by its job, or by its ticket: an entry's job id is saved after its dispatch.
      const ticketId = listJobs(store.db).find((j) => j.id === jobId)?.ticketId ?? null;
      const inFlight = open.some((s) =>
        s.inFlight.some((e) => e.jobId === jobId || (ticketId !== null && e.ticketId === ticketId)),
      );
      const why = [
        live.length < limits.children
          ? null
          : live.length === 1
            ? 'was launched while another Claude child was alive'
            : `was launched while ${String(live.length)} Claude children were alive`,
        live.includes(jobId) ? 'was launched while its job already had a live Claude child' : null,
        inFlight ? null : 'was launched for a job that is not in flight in an open session',
      ].filter((w) => w !== null);
      if (why.length > 0) {
        watch.found.push({
          invariant: INVARIANTS.I13,
          subject: input.name,
          detail: why.join('; '),
        });
      }
      const wait = open
        .map((s) => s.wait?.reason)
        .find((r) => r !== undefined && LIMIT_WAITS.includes(r));
      if (wait !== undefined) {
        watch.found.push({
          invariant: INVARIANTS.I15,
          subject: input.name,
          detail: `was launched while its session waited for ${wait}`,
        });
      }
      const child = inner(input);
      live.push(jobId);
      const exited = () => void live.splice(live.indexOf(jobId), 1);
      void child.done.then(exited, exited);
      return child;
    },
    merge:
      (inner) =>
      (...args) => {
        const [, jobId] = args;
        if (merging > 0) {
          watch.found.push({
            invariant: INVARIANTS.I14,
            subject: jobId,
            detail: 'was merged while another merge call had not returned',
          });
        }
        if (controllerRuns()) unmatched.push(jobId);
        merging += 1;
        try {
          return inner(...args);
        } finally {
          merging -= 1;
        }
      },
    step: (trace) => {
      if (trace.op === 'merge') unmatched.shift();
      outsideAStep();
      watch.look();
    },
  };
  return watch;
}

/** Throw when the store breaks an invariant, naming each and the operations that led there. */
export function assertInvariants(
  store: Store,
  steps: readonly string[],
  watched: readonly Violation[] = [],
  limits: Limits = DEFAULT_LIMITS,
): void {
  const found = [...checkInvariants(store, limits), ...watched];
  if (found.length === 0) return;
  throw new Error(
    [
      ...found.map((v) => `Invariant ${v.invariant} broken by ${v.subject}: it ${v.detail}`),
      'Operations that led to it:',
      ...steps,
    ].join('\n'),
  );
}
