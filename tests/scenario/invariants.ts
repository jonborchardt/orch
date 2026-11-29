/**
 * Cross-feature invariants over a store (ticket 0260): what must hold after every operation,
 * whichever features met to produce the state. Each rule asks production's own read models
 * (`stranded`, the ticket views, `waitingOn`, `currentChoices`, `mergeEvidence`); nothing here
 * says which stage or status follows which.
 */
import { existsSync } from 'node:fs';

import { leaseExpired } from '../../src/core/ownership.ts';
import { type BlockReason, blockReasons, ticketKey } from '../../src/core/tickets.ts';
import { now, TERMINAL_STATUSES } from '../../src/core/workflow.ts';
import { currentChoices } from '../../src/ops/actions.ts';
import { stranded } from '../../src/ops/run.ts';
import { listTickets } from '../../src/ops/tickets.ts';
import type { Store } from '../../src/storage/client.ts';
import { eventsOfTypes } from '../../src/storage/events.ts';
import { getJob, listJobs, mergeEvidence } from '../../src/storage/jobs.ts';
import type { Job } from '../../src/storage/schema.ts';
import {
  blockFacts,
  getLinkedTicket,
  listTicketEvents,
  ticketJobs,
  waitingOn,
} from '../../src/storage/tickets.ts';
import type { OpName } from './ops.ts';

export const INVARIANTS = {
  I1: 'I1-done-ticket-has-completion-evidence',
  I2: 'I2-merged-job-has-verified-merge-evidence',
  I3: 'I3-unfinished-job-has-one-next-step',
  I4: 'I4-in-progress-ticket-is-reachable',
  I5: 'I5-one-consistent-owner',
  I6: 'I6-block-reason-is-removable',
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

  for (const t of tickets) {
    const subject = `ticket ${t.key}`;
    if (t.status === 'done') {
      // Every status change says where it went (`to`); the newest one must be the completion.
      const last = listTicketEvents(store.db, t.id).findLast(
        (e) => typeof e.payload['to'] === 'string',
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
    if (j.stage === 'needs-human' && !choices?.length) {
      bad(INVARIANTS.I3, j.id, 'waits for a person who is offered no choice');
      continue;
    }
    const ticket = tickets.find((t) => t.id === j.ticketId);
    const pickable = stranded(store, j.id) || ticket?.ready === true;
    const on = waitingOn(store.db, j);
    // In ci, a job the queue would not take still waits on something named: GitHub's verdict, or
    // a base branch that fails the same checks.
    const observed = eventsOfTypes(store.db, j.id, ['ci.observed'])[0]?.payload['outcome'];
    const waitsOnCi =
      j.stage === 'ci' &&
      !pickable &&
      (j.ciStatus === null || j.ciStatus === 'pending' || observed === 'base-failing');
    const states = [
      pickable ? 'pickable' : null,
      on.length > 0 || waitsOnCi ? 'waiting' : null,
      choices === null ? null : 'needs-human',
    ].filter((s) => s !== null);
    // A session with a live lease is working on it; what it leaves behind is checked then.
    const held = j.ownerSession !== null && !leaseExpired(j, ts);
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

/** Throw when the store breaks an invariant, naming each and the operations that led there. */
export function assertInvariants(store: Store, steps: readonly string[]): void {
  const found = checkInvariants(store);
  if (found.length === 0) return;
  throw new Error(
    [
      ...found.map((v) => `Invariant ${v.invariant} broken by ${v.subject}: it ${v.detail}`),
      'Operations that led to it:',
      ...steps,
    ].join('\n'),
  );
}
