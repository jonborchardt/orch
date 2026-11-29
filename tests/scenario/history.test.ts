/**
 * The ten stranded states that happened (ticket 0297): for each ticket, the state its defect left,
 * built in a store of its own from vocabulary operations plus the one write production no longer
 * makes, is reported by `checkInvariants` (invariant and subject); then the same sequence on
 * current code, every operation checked by `scenario()`, ends with no violation. The per-ticket
 * regression tests that drive the real gates stay where they are; each scenario names its own.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { OwnershipError } from '../../src/core/errors.ts';
import { ticketKey } from '../../src/core/tickets.ts';
import { ciCarriesThroughIntegration, reviewedHeadRefusal } from '../../src/core/workflow.ts';
import { currentChoices } from '../../src/ops/actions.ts';
import { RUNNER_SESSION, stranded } from '../../src/ops/run.ts';
import { listTickets, showTicket } from '../../src/ops/tickets.ts';
import { appendEvent } from '../../src/storage/events.ts';
import { claimJob, getJob, resumeJob } from '../../src/storage/jobs.ts';
import { tickets } from '../../src/storage/schema.ts';
import { listIntegrations } from '../../src/storage/verification.ts';
import { type TempStore, tempStore } from '../helpers.ts';
import { clone, OTHER, SHA, status, store } from '../run-fixture.ts';
import {
  checkInvariants,
  INVARIANTS,
  reviewedHeadFacts,
  unansweredEscalation,
} from './invariants.ts';
import { type Scenario, scenario } from './ops.ts';
import { approve, CI, ci, merge, passReview, pr, stage, toApprove, toSimplified } from './steps.ts';

const subject = (ticket: number) => `ticket ${ticketKey(ticket)}`;
const job = (id: string) => getJob(store.db, id);
const body = (ticket: number) => showTicket(store, ticket).ticket.body;
const now = () => new Date().toISOString();

/**
 * The pre-fix state, in a store of its own: `build` runs the sequence, makes the write the fix
 * removed (or the move the session made before it), and returns the subject it expects reported.
 */
function preFix(build: (s: Scenario, other: TempStore) => string): {
  subject: string;
  found: string[][];
} {
  const other = tempStore();
  try {
    const subject = build(scenario(other, clone), other);
    return { subject, found: checkInvariants(other).map((v) => [v.invariant, v.subject]) };
  } finally {
    other.cleanup();
  }
}

/** The harness names the broken invariant and its subject at the operation that broke it. */
function breaks(invariant: string, subject: string, op: () => unknown): string {
  expect(op).toThrow(`Invariant ${invariant} broken by ${subject}: it`);
  return subject;
}

/** A checklist ticket's full job to its verified merge; `account` runs before approval. */
function checklistMerge(
  s: Scenario,
  t: number,
  lines: string[],
  account: () => void = () => undefined,
) {
  const id = s.createJob(t);
  s.claim(id);
  toApprove(s, id, SHA);
  account();
  approve(s, id, ...lines);
  pr(s, id);
  ci(s, id, SHA);
  return merge(s, id, SHA);
}

/** A ci-authority job through simplify, the pre-review pr/ci pass for `head`, into review. */
function ciFirstToReview(s: Scenario, t: number, built: string, head = built) {
  const id = s.createJob(t);
  s.claim(id);
  toSimplified(s, id, built, CI);
  pr(s, id, CI);
  s.start(id);
  // The base moved while the job waited: `integrateBase` merged it cleanly.
  if (head !== built) s.integrate(id, built, head);
  s.recordCi(id, 'passing', head);
  s.complete(id, CI);
  return id;
}

/** A fast job in ci whose newest CI observation is `detail`'s. */
function fastInCi(s: Scenario, t: number, detail: Record<string, unknown>) {
  const id = s.createJob(t, 'fast');
  s.claim(id);
  stage(s, id, 'build.md');
  pr(s, id);
  s.start(id);
  s.recordCi(id, 'failing', SHA, detail);
  return id;
}

describe('the historical stranded states are reported, and current code passes', () => {
  it('0137: a cancelled job left its ticket in progress with no job (I4)', () => {
    const cancelled = (s: Scenario) => {
      const t = s.addTicket('Cancelled under it');
      const id = s.createJob(t);
      s.claim(id);
      s.cancel(id, 'not needed');
      return t;
    };
    const pre = preFix((s, other) => {
      const t = cancelled(s);
      // Before the fix the cancel did not touch the ticket.
      other.db.update(tickets).set({ status: 'in-progress' }).where(eq(tickets.id, t)).run();
      return subject(t);
    });
    expect(pre.found).toEqual([[INVARIANTS.I4, pre.subject]]);

    const t = cancelled(scenario(store, clone));
    expect(status(t)).toBe('open');
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0132: an escalation that recorded no choices offered nothing that continues it (I3)', () => {
    const s = scenario(store, clone);
    const id = s.createJob(s.addTicket('Resume to build'));
    s.claim(id);
    s.start(id);
    s.escalate(id, 'Resume to build to re-run build/simplify');
    s.release(id);
    const blocked = job(id);
    // Pre-fix, the dashboard showed the choices the session recorded: none.
    expect(unansweredEscalation(blocked, [])).toMatchObject({
      invariant: INVARIANTS.I3,
      subject: id,
    });
    // Now `currentChoices` always leads with a resume (`withDefaultChoice`).
    const choices = currentChoices(store, blocked);
    expect(choices?.[0]).toMatchObject({ kind: 'resume', to: 'build' });
    expect(unansweredEscalation(blocked, choices)).toBeNull();
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0114: a merge left the boxes it delivered unticked, so the ticket stayed in progress (I7)', () => {
    const add = (s: Scenario) => s.addTicket('Checklist', { body: '- [ ] one\n- [ ] two\n' });
    const pre = preFix((s) => {
      const t = add(s);
      return breaks(INVARIANTS.I7, subject(t), () => checklistMerge(s, t, []));
    });
    expect(pre.found).toEqual([[INVARIANTS.I7, pre.subject]]);

    // Approval now accounts for every box (tests/ticket-checklist.test.ts drives the gate): ticked.
    const s = scenario(store, clone);
    const t = add(s);
    checklistMerge(s, t, [], () => s.edit(t, { body: '- [x] one\n- [x] two\n' }));
    expect(status(t)).toBe('done');
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0117: a box deferred to a follow-up kept the original open and deadlocked both (I7)', () => {
    const add = (s: Scenario) => {
      const t = s.addTicket('Original', { body: '- [ ] shipped\n- [ ] later\n' });
      const next = s.addTicket('Follow-up', { body: '- [ ] later\n' });
      s.depAdd(next, t);
      return [t, next] as const;
    };
    const deferred = (next: number) => `- [ ] later — deferred to ${ticketKey(next)}`;
    const pre = preFix((s) => {
      const [t, next] = add(s);
      const tick = () => s.edit(t, { body: '- [x] shipped\n- [ ] later\n' });
      return breaks(INVARIANTS.I7, subject(t), () => checklistMerge(s, t, [deferred(next)], tick));
    });
    expect(pre.found).toEqual([[INVARIANTS.I7, pre.subject]]);

    const s = scenario(store, clone);
    const [t, next] = add(s);
    checklistMerge(s, t, [deferred(next)], () => {
      s.edit(t, { body: '- [x] shipped\n' });
      s.note(t, `later: deferred to ${ticketKey(next)}`);
    });
    expect(status(t)).toBe('done');
    expect(listTickets(store, { view: 'ready' }).tickets.map((x) => x.id)).toContain(next);
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0128: a box that does not apply kept a merged ticket open (I7)', () => {
    const add = (s: Scenario) =>
      s.addTicket('Either or', {
        body: '- [ ] if accidental: fix it\n- [ ] if intended: document it\n',
      });
    const moot = '- [ ] if intended: document it — does not apply: it was accidental';
    const pre = preFix((s) => {
      const t = add(s);
      const tick = () =>
        s.edit(t, { body: '- [x] if accidental: fix it\n- [ ] if intended: document it\n' });
      return breaks(INVARIANTS.I7, subject(t), () => checklistMerge(s, t, [moot], tick));
    });
    expect(pre.found).toEqual([[INVARIANTS.I7, pre.subject]]);

    const s = scenario(store, clone);
    const t = add(s);
    checklistMerge(s, t, [moot], () => {
      s.edit(t, { body: '- [x] if accidental: fix it\n' });
      s.note(t, 'if intended: document it: does not apply: it was accidental');
    });
    expect(status(t)).toBe('done');
    expect(body(t)).not.toContain('- [ ]');
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0121: an accepted policy left the job in needs-human, so orch do repeated the reason (I8)', () => {
    const reason = 'the verification policy changed; a human accepts factory.json';
    const pre = preFix((s, other) => {
      const id = s.createJob(s.addTicket('Policy'), 'fast');
      s.claim(id);
      s.start(id);
      s.escalate(id, reason);
      s.release(id);
      // The acceptance as the dashboard recorded it, without the resume the fix added.
      const accepted = { head: SHA, fingerprint: 'f', source: 'dashboard' };
      appendEvent(other.db, id, 'policy.authorized', accepted, null, now());
      return id;
    });
    expect(pre.found).toEqual([[INVARIANTS.I8, pre.subject]]);

    const s = scenario(store, clone);
    const id = s.createJob(s.addTicket('Policy'), 'fast');
    s.claim(id);
    s.worktree(id);
    s.start(id);
    s.escalate(id, reason);
    s.release(id);
    s.dashboard(id, 'accept-policy');
    expect(job(id)).toMatchObject({ stage: 'build', status: 'pending', ownerSession: null });
    expect(stranded(store, id)).toBe(true);
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0107: orch factory resume kept its lease, so the orch do after it was refused (I8)', () => {
    const escalated = (s: Scenario) => {
      const id = s.createJob(s.addTicket('Spec challenged twice'));
      s.claim(id);
      s.start(id);
      s.escalate(id, 'the spec was challenged twice; edit spec.md, then resume');
      s.release(id);
      return id;
    };
    const pre = preFix((s, other) => {
      const id = escalated(s);
      // The terminal's resume before the fix: a 30-minute lease and no release.
      resumeJob(other, id, { session: 'terminal', to: 'spec', source: 'cli' });
      expect(() => claimJob(other, id, { session: RUNNER_SESSION })).toThrow(OwnershipError);
      return id;
    });
    expect(pre.found).toEqual([[INVARIANTS.I8, pre.subject]]);

    const s = scenario(store, clone);
    const id = escalated(s);
    s.factoryResume(id, 'spec');
    expect(job(id)).toMatchObject({ stage: 'spec', status: 'pending', ownerSession: null });
    s.claim(id, RUNNER_SESSION);
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0131: a clean base merge between simplify and review sent a ci-authority job to a person (I9)', () => {
    const pre = preFix((s) => {
      const id = ciFirstToReview(s, s.addTicket('Base moved in pr'), SHA, OTHER);
      s.start(id);
      s.review(id, 'security', OTHER);
      s.artifact(id, 'round-1/consolidated.md');
      // Before the fix the review gate refused the head mismatch; the session's only move.
      return breaks(INVARIANTS.I9, id, () =>
        s.escalate(id, 'verdicts describe the merge, simplify.md the pre-merge head'),
      );
    });
    expect(pre.found).toEqual([[INVARIANTS.I9, pre.subject]]);

    // tests/ci-first-base-move.test.ts drives the same with the review gate in Git.
    const s = scenario(store, clone);
    const id = ciFirstToReview(s, s.addTicket('Base moved in pr'), SHA, OTHER);
    const facts = reviewedHeadFacts(listIntegrations(store.db, id), SHA, OTHER);
    expect(reviewedHeadRefusal(1, 'round-1/simplify.md', SHA, OTHER, facts)).toBeNull();
    expect(passReview(s, id, OTHER, CI)).toMatchObject({ stage: 'approve' });
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0173: a clean integration in approve waited for a person to run pr/ci (I9)', () => {
    const toApproved = (s: Scenario) => {
      const id = ciFirstToReview(s, s.addTicket('Base moved in approve'), SHA);
      passReview(s, id, SHA, CI);
      s.start(id);
      s.artifact(id, 'decision.md');
      s.integrate(id, SHA, OTHER);
      return id;
    };
    const pre = preFix((s) => {
      const id = toApproved(s);
      return breaks(INVARIANTS.I9, id, () =>
        s.escalate(id, `CI passed for ${SHA.slice(0, 7)} only; a human runs a pr/ci pass`),
      );
    });
    expect(pre.found).toEqual([[INVARIANTS.I9, pre.subject]]);

    // tests/ci-first-approve-integration.test.ts drives the same with the gates in Git.
    const s = scenario(store, clone);
    const id = toApproved(s);
    expect(ciCarriesThroughIntegration(job(id), OTHER, listIntegrations(store.db, id))).toBe(true);
    s.complete(id, CI);
    pr(s, id, CI);
    expect(ci(s, id, OTHER, { ...CI, approved: true })).toMatchObject({ stage: 'completed' });
    expect(checkInvariants(store)).toEqual([]);
  });

  it('0228: a CI failure the base shares escalated the job to a person (I9)', () => {
    const shared = { outcome: 'base-failing', base: { branch: 'main', verdict: 'failing' } };
    const pre = preFix((s) => {
      const id = fastInCi(s, s.addTicket('Flake on main'), shared);
      return breaks(INVARIANTS.I9, id, () =>
        s.escalate(id, 'Needs a human CI re-run (rerun budget used) or a decision'),
      );
    });
    expect(pre.found).toEqual([[INVARIANTS.I9, pre.subject]]);

    // tests/ci-base.test.ts drives `orch gh ci` itself: the job waits in ci, spending nothing.
    const s = scenario(store, clone);
    const id = fastInCi(s, s.addTicket('Flake on main'), shared);
    s.release(id);
    expect(job(id)).toMatchObject({ stage: 'ci', ciStatus: 'failing' });
    expect(checkInvariants(store)).toEqual([]);
  });
});
