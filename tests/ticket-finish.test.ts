/**
 * Finishing a merged ticket whose boxes are not all ticked (ticket 0218): the pure box helpers,
 * `splitTicket`, `done` with `tickAll`, and the `finish` view of `showTicket`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OwnershipError, ValidationError, WorkflowError } from '../src/core/errors.ts';
import { jobArtifactDir } from '../src/core/paths.ts';
import {
  markdownSection,
  pickBoxes,
  postMergeItems,
  tickBoxes,
  unaccountedItems,
} from '../src/core/tickets.ts';
import {
  addTicket,
  finishLines,
  finishOptions,
  listTickets,
  showTicket,
  ticketAction,
  ticketHistory,
} from '../src/ops/tickets.ts';
import { home } from '../src/server/home.ts';
import { createJob } from '../src/storage/jobs.ts';
import { artifacts, jobs } from '../src/storage/schema.ts';
import { allTickets, splitTicket, ticketLifecycle } from '../src/storage/tickets.ts';
import { makeRepo, orch, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
let alpha: string;
let beta: string;

beforeAll(() => {
  store = tempStore();
  alpha = makeRepo('git@github.com:acme/alpha.git');
  beta = makeRepo('git@github.com:acme/beta.git');
});
afterAll(() => {
  store.cleanup();
});

const PR = 'https://github.com/acme/alpha/pull/7';
const BODY = '## Done when\n\n- [ ] one\n- [x] already\n- [ ] two\n* [ ] three\n';

/** An in-progress ticket whose only job completed with a merged PR. */
function merged(title: string, extra: Record<string, unknown> = {}) {
  const t = addTicket(store, {
    title,
    repo: alpha,
    area: 'web',
    priority: 'P1',
    body: BODY,
    ...extra,
  });
  const job = createJob(store, {
    title: 'j',
    description: 'd',
    repo: t.repo,
    repoPath: alpha,
    baseBranch: 'main',
    ticketId: t.id,
  });
  store.db
    .update(jobs)
    .set({ stage: 'completed', status: 'completed', prUrl: PR, prState: 'merged' })
    .where(eq(jobs.id, job.id))
    .run();
  return { id: t.id, jobId: job.id, before: showTicket(store, t.id).ticket };
}
const count = () => allTickets(store.db).length;

describe('box helpers', () => {
  it('number the unticked boxes in order and tick only the chosen ones', () => {
    expect(pickBoxes(BODY)).toEqual({ numbers: [1, 2, 3], items: ['one', 'two', 'three'] });
    expect(pickBoxes(BODY, [3, 1, 3])).toEqual({ numbers: [1, 3], items: ['one', 'three'] });
    for (const bad of [[0], [4], [1.5], []]) {
      expect(() => pickBoxes(BODY, bad)).toThrow(ValidationError);
    }
    expect(() => pickBoxes('- [x] a\n')).toThrow(/no unticked box/);
    expect(tickBoxes('- [ ] a  \r\n- [ ] a\r\n1. [ ] b\r\n', [2, 3], ' (moved to 0009)')).toBe(
      '- [ ] a  \r\n- [x] a (moved to 0009)\r\n1. [x] b (moved to 0009)\r\n',
    );
    expect(tickBoxes(BODY, 'all')).toBe(
      '## Done when\n\n- [x] one\n- [x] already\n- [x] two\n* [x] three\n',
    );
  });

  it('markdownSection reads one section and nothing else', () => {
    const md = '# Build\n\n## Known gaps\n\n- none tested on mac\n\n## Validation\nrun 1\n';
    expect(markdownSection(md, 'Known gaps')).toBe('- none tested on mac');
    expect(markdownSection(md.replace(/\n/g, '\r\n'), 'Validation')).toBe('run 1');
    expect(markdownSection(md, 'Summary')).toBeNull();
    expect(markdownSection('## Known gaps\n\n## Next\n', 'Known gaps')).toBeNull();
  });
});

describe('splitTicket', () => {
  it('moves the chosen boxes to a follow-up, marks them on the original, and closes it (AC1)', () => {
    const t = merged('Export CSV');
    const { ticket, followUp } = splitTicket(store, t.id, {
      boxes: [1, 3],
      expectRevision: t.before.revision,
      actor: 'me',
    });
    expect(followUp).toMatchObject({
      title: 'Follow-up of 0001: Export CSV',
      status: 'open',
      type: 'feature',
      repo: t.before.repo,
      repoPath: alpha,
      area: 'web',
      priority: 'P1',
      related: [t.id],
    });
    expect(followUp.body).toContain(`ticket 0001 (Export CSV), merged as ${PR}`);
    expect(followUp.body.match(/^- \[ \] .*$/gm)).toEqual(['- [ ] one', '- [ ] three']);
    const key = String(followUp.id).padStart(4, '0');
    expect(ticket.status).toBe('done');
    expect(ticket.body).toBe(
      `## Done when\n\n- [x] one (moved to ${key})\n- [x] already\n- [ ] two\n* [x] three (moved to ${key})\n`,
    );
    expect(ticket.revision).toBe(t.before.revision + 1);
    const last = ticketHistory(store, t.id).at(-1);
    expect(last).toMatchObject({
      type: 'ticket.completed',
      actor: 'me',
      payload: { from: 'in-progress', to: 'done', followUp: followUp.id, prUrl: PR },
    });
    expect(last?.payload['note']).toBe(
      `merged ${PR}; 2 unticked box(es) moved to follow-up ${key}`,
    );
    expect(ticketHistory(store, followUp.id).map((e) => e.type)).toEqual(['ticket.created']);
  });

  it('with hold files a question no controller picks up; without boxes moves every one (AC2)', () => {
    const t = merged('Held');
    const view = ticketAction(store, t.id, {
      action: 'split',
      hold: true,
      repo: beta,
      area: 'docs',
      priority: 'p4',
      note: 'ask Sam',
      revision: t.before.revision,
    });
    expect(view).toMatchObject({ status: 'done' });
    const followUp = showTicket(store, view.followUp ?? 0).ticket;
    expect(followUp).toMatchObject({
      type: 'question',
      repoPath: beta,
      area: 'docs',
      priority: 'P4',
      ready: false,
    });
    expect(followUp.body.match(/^- \[ \] /gm)).toHaveLength(3);
    expect(listTickets(store, { view: 'ready' }).tickets.map((x) => x.id)).not.toContain(
      followUp.id,
    );
    expect(ticketHistory(store, t.id).at(-1)?.payload['note']).toMatch(/^ask Sam; merged /);
  });

  it('is all or nothing: a refusal leaves no new ticket and the original untouched (AC3)', () => {
    const t = merged('Refused');
    const n = count();
    const same = () => {
      expect(count()).toBe(n);
      expect(showTicket(store, t.id).ticket).toEqual(t.before);
    };
    expect(() => splitTicket(store, t.id, { expectRevision: t.before.revision - 1 })).toThrow(
      OwnershipError,
    );
    same();
    expect(() => splitTicket(store, t.id, { area: 'no-such-area' })).toThrow(ValidationError);
    same();
    expect(() => splitTicket(store, t.id, { boxes: [4] })).toThrow(/boxes must name/);
    same();
    expect(() => ticketAction(store, t.id, { action: 'split', boxes: 'x' })).toThrow(
      ValidationError,
    );
    same();

    const busy = addTicket(store, { title: 'Busy', repo: alpha, body: BODY });
    createJob(store, {
      title: 'j',
      description: 'd',
      repo: busy.repo,
      repoPath: alpha,
      baseBranch: 'main',
      ticketId: busy.id,
    });
    const before = showTicket(store, busy.id).ticket;
    const m = count();
    expect(() => splitTicket(store, busy.id)).toThrow(WorkflowError);
    expect(count()).toBe(m);
    expect(showTicket(store, busy.id).ticket).toEqual(before);

    // A closed ticket, and one with nothing unticked, are refused too.
    const closed = addTicket(store, { title: 'Closed', repo: alpha, body: BODY });
    ticketAction(store, closed.id, { action: 'drop' });
    expect(() => splitTicket(store, closed.id)).toThrow(WorkflowError);
    const ticked = addTicket(store, { title: 'Ticked', repo: alpha, body: '- [x] a\n' });
    expect(() => splitTicket(store, ticked.id)).toThrow(/no unticked box/);
    expect(count()).toBe(m + 2);
  });
});

describe('done with tickAll', () => {
  it('ticks every box and closes in one write; a stale revision changes nothing (AC4)', () => {
    const t = merged('Close me');
    expect(() =>
      ticketLifecycle(store, t.id, 'done', {
        tickAll: true,
        expectRevision: t.before.revision + 5,
      }),
    ).toThrow(OwnershipError);
    expect(showTicket(store, t.id).ticket).toEqual(t.before);
    expect(() => ticketAction(store, t.id, { action: 'drop', tickAll: true })).toThrow(
      /tickAll goes with done only/,
    );
    expect(showTicket(store, t.id).ticket).toEqual(t.before);

    const done = ticketAction(store, t.id, {
      action: 'done',
      tickAll: true,
      revision: t.before.revision,
    });
    expect(done).toMatchObject({ status: 'done', revision: t.before.revision + 1 });
    expect(done.body).toBe('## Done when\n\n- [x] one\n- [x] already\n- [x] two\n* [x] three\n');
    expect(ticketHistory(store, t.id).at(-1)?.type).toBe('ticket.completed');
  });
});

describe('finish view', () => {
  it('is set only for an in-progress ticket whose newest job merged with boxes left', () => {
    const t = merged('Needs a person');
    expect(showTicket(store, t.id).finish).toEqual({
      jobId: t.jobId,
      prUrl: PR,
      remaining: ['one', 'two', 'three'],
      knownGaps: null,
      steps: [null, null, null],
    });

    // Known gaps come from the registered build.md only.
    const dir = jobArtifactDir(t.jobId, store.paths);
    mkdirSync(dir, { recursive: true });
    const build = '# Build\n\n## Known gaps\n\nnot run on Windows\n\n## Validation\nok\n';
    writeFileSync(join(dir, 'build.md'), build);
    expect(showTicket(store, t.id).finish?.knownGaps).toBeNull();
    const row = { jobId: t.jobId, stage: 'build' as const, path: 'build.md', bytes: build.length };
    store.db
      .insert(artifacts)
      .values({ ...row, createdAt: new Date().toISOString() })
      .run();
    expect(showTicket(store, t.id).finish?.knownGaps).toBe('not run on Windows');

    // Rework: back to open, nothing left to finish here.
    expect(ticketAction(store, t.id, { action: 'reopen', note: 'rework' }).status).toBe('open');
    expect(showTicket(store, t.id).finish).toBeNull();

    const open = addTicket(store, { title: 'Open', repo: alpha, body: BODY });
    expect(showTicket(store, open.id).finish).toBeNull();
    createJob(store, {
      title: 'j',
      description: 'd',
      repo: open.repo,
      repoPath: alpha,
      baseBranch: 'main',
      ticketId: open.id,
    });
    expect(showTicket(store, open.id).finish).toBeNull();
    const none = merged('No boxes', { body: '- [x] a\n' });
    expect(showTicket(store, none.id).finish).toBeNull();
    const closed = merged('Closed');
    ticketAction(store, closed.id, { action: 'done', tickAll: true });
    expect(showTicket(store, closed.id).finish).toBeNull();
  });

  it('finishLines gives what each option leads to, one confirm link, and one command', () => {
    expect(finishLines(218)).toEqual([
      'Move to a follow-up and close: The unticked boxes move to a new open follow-up ticket, and this one closes. http://127.0.0.1:4777/#/tickets/0218?finish=split (or orch ticket split 0218)',
      'They are done, close: Every box is ticked and the ticket closes as done. http://127.0.0.1:4777/#/tickets/0218?finish=close (or orch ticket done 0218 --tick-all)',
      'Rework: The ticket reopens and the controller works it again. http://127.0.0.1:4777/#/tickets/0218?finish=rework (or orch ticket reopen 0218)',
    ]);
  });

  it('orch ticket show leads a merged ticket with its finish options and outcomes (ticket 0510)', () => {
    const t = merged('Shown');
    const out = orch(store.home, tmpdir(), ['ticket', 'show', String(t.id)]);
    expect(out.code, out.err).toBe(0);
    const lines = out.out.split('\n');
    expect(lines.slice(0, 4)).toEqual([
      'Finish:',
      ...finishLines(t.id, showTicket(store, t.id).finish).map((l) => `  ${l}`),
    ]);
    expect(lines[1]).toContain('move to a new open follow-up ticket');
    expect(showTicket(store, t.id).finishOptions.every((o) => (o.outcome ?? '') !== '')).toBe(true);
    // The split-and-hold button's outcome comes from the server too, on the split option only.
    expect(showTicket(store, t.id).finishOptions.map((o) => o.holdOutcome)).toEqual([
      'The unticked boxes move to a follow-up held as a question for a person, and this one closes.',
      undefined,
      undefined,
    ]);
  });
});

describe('a box that is a step after the merge (ticket 0374)', () => {
  const DECISION =
    '# Decision\n\n## Ticket checklist\n\n' +
    '- [ ] one — post-merge step: run `orch install`\n' +
    '- [ ] two — post-merge step:   \n' +
    '- [ ] three — not built: out of scope\n\n## Rationale\n\n- [ ] four — post-merge step: no\n';
  const GAPS = '# Build\n\n## Known gaps\n\n- [ ] two — post-merge step: mail support\n';
  /** Register `path` for the merged job with `text`, as `orch job artifact add` leaves it. */
  const register = (jobId: string, path: string, text: string) => {
    const dir = jobArtifactDir(jobId, store.paths);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, path), text);
    store.db
      .insert(artifacts)
      .values({
        jobId,
        stage: 'build',
        path,
        bytes: text.length,
        createdAt: new Date().toISOString(),
      })
      .run();
  };

  it('postMergeItems reads the marked lines of one section; they still account for their box (AC13)', () => {
    expect(postMergeItems(DECISION)).toEqual([{ item: 'one', step: 'run `orch install`' }]);
    expect(postMergeItems(GAPS, 'Known gaps')).toEqual([{ item: 'two', step: 'mail support' }]);
    expect(postMergeItems(GAPS)).toEqual([]);
    // Approval's checklist gate takes the marker as a not-delivered reason like any other.
    expect(unaccountedItems('- [ ] one\n- [ ] three\n', DECISION)).toEqual([]);
    expect(unaccountedItems('- [ ] four\n', DECISION)).toEqual(['four']);
  });

  it('asks one question when every remaining box is marked, the generic three otherwise (AC14)', () => {
    const t = merged('Steps left', { body: '- [ ] one\n- [x] code\n- [ ] two\n' });
    const generic = finishLines(t.id);
    register(t.jobId, 'decision.md', DECISION);
    // Box two is not marked yet: nothing changes.
    expect(showTicket(store, t.id).finish?.steps).toEqual(['run `orch install`', null]);
    expect(finishLines(t.id, showTicket(store, t.id).finish)).toEqual(generic);
    expect(showTicket(store, t.id).finishOptions.map((o) => o.label)).toEqual([
      'Move to a follow-up and close',
      'They are done, close',
      'Rework',
    ]);

    register(t.jobId, 'build.md', GAPS);
    const detail = showTicket(store, t.id);
    expect(detail.finish).toMatchObject({
      remaining: ['one', 'two'],
      steps: ['run `orch install`', 'mail support'],
      knownGaps: '- [ ] two — post-merge step: mail support',
    });
    expect(detail.finishOptions).toEqual(finishOptions(t.id, detail.finish));
    expect(detail.finishOptions).toEqual([
      {
        finish: null,
        label: 'Do: run `orch install`, then tick box 1 and close',
        command: null,
        item: 'one',
        recommended: false,
      },
      {
        finish: null,
        label: 'Do: mail support, then tick box 2 and close',
        command: null,
        item: 'two',
        recommended: false,
      },
      {
        finish: 'close',
        label: 'Done: tick boxes 1, 2 and close',
        command: `orch ticket done ${showTicket(store, t.id).ticket.key} --tick-all`,
        item: null,
        recommended: true,
        outcome: 'Every box is ticked and the ticket closes as done.',
      },
      expect.objectContaining({ finish: 'split', label: 'Move to a follow-up and close' }),
      expect.objectContaining({ finish: 'rework', label: 'Rework' }),
    ]);
    const key = detail.ticket.key;
    expect(finishLines(t.id, detail.finish)).toEqual([
      'Do: run `orch install`, then tick box 1 and close (box: "one")',
      'Do: mail support, then tick box 2 and close (box: "two")',
      `Done: tick boxes 1, 2 and close (recommended): Every box is ticked and the ticket closes as done. http://127.0.0.1:4777/#/tickets/${key}?finish=close (or orch ticket done ${key} --tick-all)`,
      ...generic.filter((l) => !l.startsWith('They are done')),
    ]);
    // Home's Needs you takes the same list.
    const item = home(store, false).needs.find((n) => n.ref === key);
    expect(item?.finish.map((f) => [f.label, f.href])).toEqual([
      ['Do: run `orch install`, then tick box 1 and close', `#/tickets/${key}`],
      ['Do: mail support, then tick box 2 and close', `#/tickets/${key}`],
      ['Done: tick boxes 1, 2 and close', `#/tickets/${key}?finish=close`],
      ['Move to a follow-up and close', `#/tickets/${key}?finish=split`],
      ['Rework', `#/tickets/${key}?finish=rework`],
    ]);

    // One box: the singular. The existing `close` finish does the ticking.
    const one = merged('One step', { body: '- [ ] one\n' });
    register(one.jobId, 'decision.md', DECISION);
    expect(showTicket(store, one.id).finishOptions[1]?.label).toBe('Done: tick box 1 and close');
    expect(ticketAction(store, one.id, { action: 'done', tickAll: true }).status).toBe('done');
  });

  it('a fast job marks nothing: its boxes keep the generic options', () => {
    const t = merged('Fast', { body: '- [ ] two\n' });
    store.db.update(jobs).set({ mode: 'fast' }).where(eq(jobs.id, t.jobId)).run();
    register(t.jobId, 'build.md', GAPS);
    const detail = showTicket(store, t.id);
    expect(detail.finish?.steps).toEqual([null]);
    expect(finishLines(t.id, detail.finish)).toEqual(finishLines(t.id));
  });
});
