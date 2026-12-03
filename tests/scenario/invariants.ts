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
  blockReasons,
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
  now,
  type ReviewedHeadFacts,
  reviewedHeadRefusal,
  simplifyArtifact,
  TERMINAL_STATUSES,
} from '../../src/core/workflow.ts';
import { currentChoices } from '../../src/ops/actions.ts';
import type { ClaudeChild, LaunchInput } from '../../src/integrations/claude-session.ts';
import { DISCARDED_REASON, stranded } from '../../src/ops/run.ts';
import { attemptsOf, runnerSlots, slotName } from '../../src/ops/runner-state.ts';
import { listTickets } from '../../src/ops/tickets.ts';
import { findArtifact } from '../../src/storage/artifacts.ts';
import type { Store } from '../../src/storage/client.ts';
import { eventsOfTypes } from '../../src/storage/events.ts';
import { getJob, listJobs, listReviews, mergeEvidence } from '../../src/storage/jobs.ts';
import type { Integration, Job } from '../../src/storage/schema.ts';
import {
  blockFacts,
  getLinkedTicket,
  getTicket,
  listTicketEvents,
  ticketJobs,
  waitingOn,
} from '../../src/storage/tickets.ts';
import { listIntegrations } from '../../src/storage/verification.ts';
import type { OpName } from './ops.ts';

export const INVARIANTS = {
  I1: 'I1-done-ticket-has-completion-evidence',
  I2: 'I2-merged-job-has-verified-merge-evidence',
  I3: 'I3-unfinished-job-has-one-next-step',
  I4: 'I4-in-progress-ticket-is-reachable',
  I5: 'I5-one-consistent-owner',
  I6: 'I6-block-reason-is-removable',
  I7: 'I7-merged-ticket-checklist-passes-approval',
  I8: 'I8-answered-escalation-is-released',
  I9: 'I9-needs-human-only-when-a-person-must-decide',
  I10: 'I10-session-holds-at-most-two-tickets-in-flight',
  I11: 'I11-ticket-in-flight-is-not-selected-again',
  I12: 'I12-entry-leaves-only-with-its-result',
  I13: 'I13-one-claude-child-at-a-time',
} as const;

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
 * cancel). Applied to `currentChoices`; history.test.ts applies it to a pre-fix view too.
 */
export function unansweredEscalation(
  job: Job,
  choices: readonly Choice[] | null,
): Violation | null {
  if (job.stage !== 'needs-human' || choices?.some((c) => c.kind !== 'cancel')) return null;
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
export function checkInvariants(store: Store): Violation[] {
  const out: Violation[] = [];
  const bad = (invariant: Violation['invariant'], subject: string, detail: string) =>
    out.push({ invariant, subject, detail });
  // One read of every ticket view: `ready` is the flag the ready view filters on.
  const tickets = listTickets(store).tickets;
  const jobs = listJobs(store.db);
  const unfinished = jobs.filter((j) => !TERMINAL_STATUSES.includes(j.status));
  const ts = now();

  // I10 (tickets 0288, 0352): a controller session holds at most two tickets in flight, and a
  // session that finished none; one `orch stop` discarded keeps its entries on the record (they
  // have no result). I11, on the record alone: no ticket is in flight twice.
  for (const slot of runnerSlots(store.paths)) {
    const s = slot.session;
    if (s === null) continue;
    const held = s.inFlight.map((e) => ticketKey(e.ticketId)).join(', ');
    const ended = s.finished !== null && s.finished.reason !== DISCARDED_REASON;
    if (s.inFlight.length > 2 || (ended && s.inFlight.length > 0)) {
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
    if (t.status === 'in-progress' && t.activeJob === null) {
      // What `orch do` does with it (`runTicket`): a new job when it never had one, which the
      // claim allows only without block reasons; else its last job, unless that was cancelled.
      const last = ticketJobs(store.db, t.id).at(-1);
      const linked = getLinkedTicket(store.db, t.id);
      const reachable =
        last === undefined
          ? blockReasons(linked, { ...blockFacts(store.db, linked), repoProblem: null }).length ===
            0
          : last.status !== 'cancelled';
      if (!reachable) {
        bad(
          INVARIANTS.I4,
          subject,
          last === undefined
            ? 'is in progress without a job, and none can be created for it'
            : `is in progress, but its last job ${last.id} was cancelled and is never replaced`,
        );
      }
    }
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

/**
 * The invariants only a sequence of looks can see (ticket 0352), over every controller slot:
 * I11, a ticket that stays in flight is not taken again (its attempts do not grow); I12, an entry
 * leaves the list only in a write that adds its result; I13, no Claude child is launched while
 * another is alive. A scenario looks after every operation and after every step of a controller
 * pass (`RunOptions.onStep`), and launches every pass's children through `launch`.
 */
export interface SessionWatch {
  /** Everything broken so far. */
  found: Violation[];
  look(): void;
  launch(inner: Launch): Launch;
}

export function watchSessions(store: Store): SessionWatch {
  interface Seen {
    session: string;
    /** Per ticket in flight: its attempts, and when its last result ended (null: none). */
    inFlight: Map<number, { attempts: number; endedAt: string | null }>;
  }
  const last = new Map<string, Seen>();
  let live = 0;
  const watch: SessionWatch = {
    found: [],
    look: () => {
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
      if (live > 0) {
        watch.found.push({
          invariant: INVARIANTS.I13,
          subject: input.name,
          detail: 'was launched while another Claude child was alive',
        });
      }
      const child = inner(input);
      live += 1;
      void child.done.then(
        () => (live -= 1),
        () => (live -= 1),
      );
      return child;
    },
  };
  return watch;
}

/** Throw when the store breaks an invariant, naming each and the operations that led there. */
export function assertInvariants(
  store: Store,
  steps: readonly string[],
  watched: readonly Violation[] = [],
): void {
  const found = [...checkInvariants(store), ...watched];
  if (found.length === 0) return;
  throw new Error(
    [
      ...found.map((v) => `Invariant ${v.invariant} broken by ${v.subject}: it ${v.detail}`),
      'Operations that led to it:',
      ...steps,
    ].join('\n'),
  );
}
