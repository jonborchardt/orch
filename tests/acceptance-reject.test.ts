/**
 * Acceptance items after a decision (ticket 0376): a rejection sends the job back to build (a
 * completed one is reopened), a new head asks again unless the evidence is byte-identical, a
 * session may propose items but never remove one, and `orch job accept|reject` do what the
 * dashboard does. Fast jobs on a real repository, SQLite store, and the `gh` shim.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runJob } from '../src/cli/job.ts';
import { MAX_PROPOSALS } from '../src/core/acceptance.ts';
import { NotFoundError, OwnershipError, UsageError, ValidationError } from '../src/core/errors.ts';
import { dashboardAction } from '../src/ops/actions.ts';
import { planJob, resumeFactoryJob } from '../src/ops/factory.ts';
import { addArtifact } from '../src/ops/gates.ts';
import { ensureDraftPr, pushBranch } from '../src/ops/github.ts';
import { mergeJob, setMergeAuthorization } from '../src/ops/merge.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { detail } from '../src/server/api.ts';
import { listEvents } from '../src/storage/events.ts';
import { acceptanceItems, baseReopens } from '../src/storage/jobs.ts';
import { add, type Ctx, fastBuild, go, head, prBody, prFile, SESSION, startFast } from './drive.ts';
import { checks, clone, job, reconcile, run, store } from './ci-fixture.ts';
import { writeArtifact } from './helpers.ts';

const answer = (text: string) => `## Proposed answer\n\n${text}\n\n## Evidence\n\nThe survey.\n`;
const events = (c: Ctx, type: string) =>
  listEvents(store.db, c.id, 1000).filter((e) => e.type === type);
const states = (c: Ctx) =>
  Object.fromEntries((detail(store, c.id).acceptance?.items ?? []).map((i) => [i.id, i.state]));
const digest = (c: Ctx, item: string) =>
  detail(store, c.id).acceptance?.items.find((i) => i.id === item)?.digest ?? '';

function produce(c: Ctx, rel: string, bytes: string, replace = false) {
  mkdirSync(join(c.dir, rel, '..'), { recursive: true });
  writeFileSync(join(c.dir, rel), bytes);
  return addArtifact(store, c.id, rel, { token: c.token, replace });
}

/** The pr stage up to its completion: started, pushed, the draft PR and pr.md in place. */
function deliver(c: Ctx): void {
  go(store, c, 'start');
  pushBranch(store, c.id, { token: c.token });
  writeArtifact(c.dir, 'pr.md', prBody(store, c));
  ensureDraftPr(store, c.id, { token: c.token, bodyFile: prFile(c) });
  add(store, c, 'pr.md', prBody(store, c), true);
}

function inPr(body: string): { c: Ctx; ticketId: number } {
  setMergeAuthorization(store, clone, true);
  const ticketId = addTicket(store, { title: 'Export CSV', repo: clone, body }).id;
  const c = startFast(store, clone, ticketId);
  fastBuild(store, c);
  deliver(c);
  return { c, ticketId };
}

function passCi(c: Ctx): string {
  go(store, c, 'complete');
  go(store, c, 'start');
  const sha = head(c.wt);
  checks(sha, [run('test', 'success')]);
  expect(reconcile(c)).toMatchObject({ action: 'complete' });
  return sha;
}

/** The session that takes the job again after a person sent it back. */
function resumed(c: Ctx): Ctx {
  const r = resumeFactoryJob(store, c.id, { source: 'cli', session: SESSION, force: true });
  return { ...c, token: r.token };
}

const merge = (c: Ctx) => mergeJob(store, c.id, { session: 'orch-merge-test' });

describe('rejecting an acceptance item', () => {
  it('reopens a completed job to build, and the new head is accepted again before the merge', () => {
    const body =
      '## Acceptance items\n\n- screenshot: Look at it\n- question: Opt-in by default?\n';
    let { c } = inPr(body);
    const { ticketId } = { ticketId: job(c).ticketId ?? 0 };
    produce(c, 'acceptance/a1/light.png', 'PNG-1');
    produce(c, 'acceptance/a2/answer.md', answer('Yes.'));
    const h1 = passCi(c);
    expect(merge(c)).toMatchObject({ code: 'awaiting-acceptance' });

    // `orch job accept`: the same event as the dashboard's, from the terminal.
    const accepted = runJob(store, ['accept', c.id, 'a1'], { note: 'fine' }) as {
      message: string;
    };
    expect(accepted.message).toContain('1 item awaits acceptance (a2 pending)');
    expect(events(c, 'acceptance.decided').at(-1)).toMatchObject({
      // No --session: the OS account, not an invented name.
      actor: `cli:${userInfo().username}`,
      payload: { item: 'a1', decision: 'accept', head: h1, note: 'fine', source: 'cli' },
    });
    // A factory session is not the person: inside the controller's child (ORCH_JOB, whatever job
    // it names) both commands are refused (exit 4) and nothing is recorded.
    const decisions = events(c, 'acceptance.decided').length;
    const revision = job(c).revision;
    for (const env of [{ ORCH_JOB: c.id }, { ORCH_JOB: 'job-00000000', ORCH_SESSION: 'x' }]) {
      expect(() => runJob(store, ['accept', c.id, 'a2'], {}, env)).toThrow(OwnershipError);
      expect(() => runJob(store, ['reject', c.id, 'a2'], { note: 'no', force: true }, env)).toThrow(
        /decided by a person, not by a factory session/,
      );
    }
    expect(events(c, 'acceptance.decided')).toHaveLength(decisions);
    expect(job(c)).toMatchObject({ revision, stage: 'completed' });
    expect(states(c)).toEqual({ a1: 'accepted', a2: 'pending' });
    // Usage 2, unknown item 3, refusal 1.
    expect(() => runJob(store, ['accept', c.id], {})).toThrow(UsageError);
    expect(() => runJob(store, ['accept', c.id, 'a9'], {})).toThrow(NotFoundError);
    expect(() => runJob(store, ['accept', c.id, 'a1'], { digest: 'f'.repeat(64) })).toThrow(
      ValidationError,
    );
    expect(() => runJob(store, ['reject', c.id, 'a2'], {})).toThrow(UsageError);
    expect(() => runJob(store, ['reject', c.id, 'a9'], { note: 'no' })).toThrow(NotFoundError);
    expect(() => runJob(store, ['reject', c.id, 'a1'], { answer: 'mine' })).toThrow(
      /Only a question item takes an answer/,
    );

    // Reject the question with the person's own answer: decision and reopen in one write.
    const before = job(c).revision;
    const shown = digest(c, 'a2');
    expect(() =>
      dashboardAction(store, c.id, { action: 'reject-item', item: 'a2', digest: shown }),
    ).toThrow(/Rejecting needs a note/);
    expect(job(c).revision).toBe(before);
    const r = dashboardAction(store, c.id, {
      action: 'reject-item',
      item: 'a2',
      digest: shown,
      answer: 'No: opt-out',
    });
    expect(r.message).toContain('the job returned to build (pending)');
    expect(job(c)).toMatchObject({
      stage: 'build',
      status: 'pending',
      completedAt: null,
      ownerSession: null,
    });
    const reason = "acceptance item a2 rejected by a person; the person's own answer: No: opt-out";
    expect(events(c, 'acceptance.decided').at(-1)?.payload).toMatchObject({
      item: 'a2',
      decision: 'reject',
      digest: shown,
      head: h1,
      note: null,
      answer: 'No: opt-out',
      source: 'dashboard',
    });
    expect(events(c, 'job.reopened').map((e) => e.payload)).toEqual([
      { reason, fromHead: h1, kind: 'rejected', item: 'a2', maxRounds: job(c).maxRounds },
    ]);
    // Not a base move: no budget is spent, and the ticket keeps its one job.
    expect(baseReopens(store.db, c.id)).toEqual({ expected: 0, external: 0 });
    expect(showTicket(store, ticketId).ticket).toMatchObject({
      status: 'in-progress',
      activeJob: c.id,
    });
    expect(
      planJob(store, c.id)
        .notices.map((n) => n.text)
        .join('\n'),
    ).toContain(`Human: ${reason} (question: Opt-in by default?)`);

    // Rework: a new head. Nothing is registered for it yet, so pr does not complete.
    c = resumed(c);
    fastBuild(store, c, 'src/repair.ts', true);
    deliver(c);
    expect(states(c)).toEqual({ a1: 'accepted', a2: 'rejected' });
    expect(planJob(store, c.id).acceptance.map((i) => i.state)).toEqual(['missing', 'missing']);
    expect(() => go(store, c, 'complete')).toThrow(
      /a1 \(screenshot\), a2 \(question\) are not produced for HEAD/,
    );
    // Byte-identical evidence registered for the new head keeps its decision, either way.
    produce(c, 'acceptance/a1/light.png', 'PNG-1', true);
    produce(c, 'acceptance/a2/answer.md', answer('Yes.'), true);
    expect(states(c)).toEqual({ a1: 'accepted', a2: 'rejected' });
    // New evidence after the rejection waits for a first look.
    produce(c, 'acceptance/a2/answer.md', answer('No: opt-out, as the person said.'), true);
    expect(states(c)).toEqual({ a1: 'accepted', a2: 'pending' });
    const h2 = passCi(c);
    expect(h2).not.toBe(h1);
    expect(merge(c)).toMatchObject({
      code: 'awaiting-acceptance',
      reason: '1 item awaits acceptance (a2 pending)',
    });
    runJob(store, ['accept', c.id, 'a2'], {});
    expect(merge(c)).toMatchObject({ outcome: 'merged', verified: true });
    expect(showTicket(store, ticketId).ticket.status).toBe('done');
    // Merged: a rejection changes nothing any more.
    expect(() => runJob(store, ['reject', c.id, 'a1'], { note: 'late' })).toThrow(
      /has a merged PR/,
    );
  });

  it('a new head makes an acceptance stale; an unfinished job reworks; proposals only add', () => {
    let { c } = inPr('## Acceptance items\n\n- screenshot: Look at it\n');
    produce(c, 'acceptance/a1/light.png', 'PNG-1');
    // The session that holds the job cannot decide its own evidence, by name or from its environment.
    for (const [o, env] of [
      [{ session: SESSION }, {}],
      [{}, { ORCH_SESSION: SESSION }],
    ] as const) {
      expect(() => runJob(store, ['accept', c.id, 'a1'], o, env)).toThrow(OwnershipError);
      expect(() => runJob(store, ['reject', c.id, 'a1'], { ...o, note: 'no' }, env)).toThrow(
        /the session that holds/,
      );
    }
    expect(events(c, 'acceptance.decided')).toEqual([]);
    expect(job(c).stage).toBe('pr');
    // A person may decide while the job is still being delivered.
    runJob(store, ['accept', c.id, 'a1'], {});
    expect(states(c)).toEqual({ a1: 'accepted' });

    // The session proposes an item the ticket did not declare: it gates like a declared one.
    const propose = (o: Record<string, string>) =>
      runJob(store, ['acceptance', 'propose', c.id], { token: c.token, ...o });
    expect(() => propose({ kind: 'poem', instruction: 'x' })).toThrow(UsageError);
    expect(() => propose({ kind: 'document', instruction: 'x' })).toThrow(
      /a document item names the repository file/,
    );
    expect(() =>
      runJob(store, ['acceptance', 'propose', c.id], {
        kind: 'question',
        instruction: 'x',
        token: 'bad',
      }),
    ).toThrow(OwnershipError);
    propose({ kind: 'question', instruction: 'Is the new empty state wording right?' });
    expect(acceptanceItems(store.db, c.id)).toEqual([
      { id: 'a1', kind: 'screenshot', target: null, instruction: 'Look at it', source: 'ticket' },
      {
        id: 'a2',
        kind: 'question',
        target: null,
        instruction: 'Is the new empty state wording right?',
        source: 'agent',
      },
    ]);
    expect(() => go(store, c, 'complete')).toThrow(/a2 \(question\) are not produced for HEAD/);
    produce(c, 'acceptance/a2/answer.md', answer('Yes.'));

    // Reject on an unfinished job a live session holds: refused without a takeover (exit 4 from
    // a terminal), then the rework a human requests: escalate, resume to build.
    const shown = digest(c, 'a2');
    expect(() =>
      dashboardAction(store, c.id, {
        action: 'reject-item',
        item: 'a2',
        digest: shown,
        reason: 'no',
      }),
    ).toThrow(/holds a live lease/);
    expect(() => runJob(store, ['reject', c.id, 'a2'], { note: 'no', session: 'other' })).toThrow(
      OwnershipError,
    );
    expect(job(c).stage).toBe('pr');
    runJob(store, ['reject', c.id, 'a2'], { note: 'say why', session: 'other', force: true });
    expect(job(c)).toMatchObject({ stage: 'build', status: 'pending', returnStage: null });
    const reason = 'acceptance item a2 rejected by a person; note: say why';
    expect(events(c, 'job.blocked').at(-1)?.payload).toMatchObject({ from: 'pr', reason });
    expect(events(c, 'job.resumed').at(-1)?.payload).toMatchObject({ to: 'build', source: 'cli' });
    expect(events(c, 'job.reopened')).toEqual([]);
    expect(
      planJob(store, c.id)
        .notices.map((n) => n.text)
        .join('\n'),
    ).toContain(reason);

    // The rework's head: a1 with other bytes is stale, though it was accepted before.
    c = resumed(c);
    fastBuild(store, c, 'src/repair.ts', true);
    deliver(c);
    expect(planJob(store, c.id).acceptance.map((i) => i.state)).toEqual(['missing', 'missing']);
    produce(c, 'acceptance/a1/light.png', 'PNG-2', true);
    produce(c, 'acceptance/a2/answer.md', answer('Yes, because the survey says so.'), true);
    expect(states(c)).toEqual({ a1: 'stale', a2: 'pending' });
    passCi(c);
    expect(merge(c)).toMatchObject({
      code: 'awaiting-acceptance',
      reason: '2 items await acceptance (a1 stale, a2 pending)',
    });
    expect(detail(store, c.id).acceptance?.items[1]).toMatchObject({ source: 'agent' });

    // Proposals are bounded, and nothing they do touches the declared item.
    const d = inPr('## Acceptance items\n\n- screenshot: Look at it\n').c;
    for (let i = 0; i < MAX_PROPOSALS; i++) {
      runJob(store, ['acceptance', 'propose', d.id], {
        token: d.token,
        kind: 'question',
        instruction: `Question ${String(i)}?`,
      });
    }
    expect(() =>
      runJob(store, ['acceptance', 'propose', d.id], {
        token: d.token,
        kind: 'question',
        instruction: 'One too many?',
      }),
    ).toThrow(/already has 10 proposed acceptance items/);
    const all = acceptanceItems(store.db, d.id);
    expect(all).toHaveLength(MAX_PROPOSALS + 1);
    expect(all[0]).toEqual({
      id: 'a1',
      kind: 'screenshot',
      target: null,
      instruction: 'Look at it',
      source: 'ticket',
    });
    expect(all.at(-1)?.id).toBe('a11');
    expect(events(d, 'acceptance.declared')).toHaveLength(1);
  });
});
