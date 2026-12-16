/**
 * Ticket 0375: the status mail of a job whose ticket a person turned into a question, or that
 * left a held question behind, carries that question's brief and options (`questionLines`).
 */
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseBoxes, parseChoices } from '../src/core/workflow.ts';
import { currentChoices, dashboardAction } from '../src/ops/actions.ts';
import { reportJobMail } from '../src/ops/mail.ts';
import {
  addTicket,
  listTickets,
  questionLines,
  showTicket,
  ticketAction,
} from '../src/ops/tickets.ts';
import { claimJob, createJob, getJob, transitionJob } from '../src/storage/jobs.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { makeRepo, type TempStore, tempStore } from './helpers.ts';
import { CERT, type FakeSmtp, fakeSmtp } from './mail-server.ts';

let smtp: FakeSmtp;
let store: TempStore;
let REPO: { repo: string; repoPath: string };
beforeAll(async () => {
  smtp = await fakeSmtp();
  setDefaultCACertificates([...getCACertificates('default'), CERT]);
  store = tempStore();
  REPO = { repo: 'github.com/acme/alpha', repoPath: makeRepo() };
});
afterAll(async () => {
  store.cleanup();
  await smtp.close();
});

const BODY = '- [ ] measure it\n- [ ] decide the name\n';
/** A job on a new ticket, escalated with one box met and one the factory cannot do. */
function escalated(title: string) {
  const ticketId = createTicket(store, { title, type: 'chore', body: BODY, ...REPO }).id;
  const base = { title: `Job for ${title}`, description: 'd', baseBranch: 'main', ...REPO };
  const id = createJob(store, { ...base, ticketId }).id;
  const { token } = claimJob(store, id, { session: 's' });
  transitionJob(store, id, 'start', { token });
  transitionJob(store, id, 'escalate', {
    token,
    reason: "the name is a person's call",
    choices: parseChoices([]),
    boxes: parseBoxes(['1:met=ran it', '2:cannot=a person must choose']),
  });
  return { id, ticketId };
}
function answer(job: string, kind: string) {
  const choice = (currentChoices(store, getJob(store.db, job)) ?? []).findIndex(
    (c) => c.kind === kind,
  );
  dashboardAction(store, job, { action: 'answer', choice, force: true });
}
/** The newest mail of job `id`, with LF line ends. */
function mail(id: string): string {
  const m = smtp.messages.findLast((x) => (x.headers['subject'] ?? '').includes(`${id}:`));
  return (m?.body ?? '').replace(/\r\n/g, '\n');
}
const lines = (ticketId: number) => questionLines(showTicket(store, ticketId).ticket);

describe('question briefs in the job status mail (AC7)', () => {
  it('a job whose ticket was made a question mails that question, brief and options', async () => {
    const { id, ticketId } = escalated('Rename the flag');
    answer(id, 'question');
    const out = await reportJobMail(store, 0, smtp.env());
    expect(out.find((o) => o.jobId === id)?.error).toBeNull();

    const text = lines(ticketId);
    expect(text.slice(0, 5)).toEqual([
      'Asked: ticket 0001 Rename the flag',
      "Needs: the name is a person's call",
      'Boxes:',
      '  [met] measure it: ran it',
      '  [waiting on you] decide the name: a person must choose',
    ]);
    expect(text.filter((l) => l.includes('(recommended)'))).toHaveLength(1);
    expect(mail(id)).toContain(['Question 0001 waits for a person:', ...text].join('\n'));
    expect(mail(id)).toContain('?finish=retype (or orch ticket edit 0001 --type chore');
  });

  it('a job that left a held follow-up, or filed a ticket orch held, mails those questions', async () => {
    const mark = (await reportJobMail(store, 0, smtp.env())).length;
    expect(mark).toBe(0);
    const { id, ticketId } = escalated('Tune the cache');
    // An agent's feature is held as a question naming this job as its origin.
    const held = addTicket(store, {
      title: 'Add a cache dashboard',
      type: 'feature',
      fromJob: id,
      repo: REPO.repoPath,
      body: '## What\nThe cache hit rate is hidden, for example 40% on Monday. Show it, because tuning is blind.',
    });
    answer(id, 'split:hold');
    const followUp = listTickets(store, { type: 'question' }).tickets.find(
      (t) => t.origin === 'orch' && t.originTicket === ticketId,
    );
    expect(followUp).toBeDefined();
    const out = await reportJobMail(store, 0, smtp.env());
    expect(out.find((o) => o.jobId === id)?.error).toBeNull();

    const body = mail(id);
    for (const q of [held.id, followUp?.id ?? 0]) {
      const text = lines(q);
      expect(text.length).toBeGreaterThan(4);
      expect(body, String(q)).toContain(text.join('\n'));
    }
    expect(body).toContain(
      `Asked: ticket ${followUp?.key ?? ''} Follow-up of 0002: Tune the cache`,
    );
    expect(body).toContain("Needs: the name is a person's call");
    // The first job's question is not this job's.
    expect(body).not.toContain('Rename the flag');
  });

  it('a question whose brief waits on an event is mailed as waiting for that event, not a person', async () => {
    await reportJobMail(store, 0, smtp.env());
    const { id, ticketId } = escalated('Pick the vendor');
    answer(id, 'question');
    const key = showTicket(store, ticketId).ticket.key;
    ticketAction(store, ticketId, {
      action: 'brief',
      asks: 'Which vendor we adopt, for example Acme',
      waitsFor: 'the vendor ships 2.0',
      recordedBy: 'the next session',
    });
    const out = await reportJobMail(store, 0, smtp.env());
    expect(out.find((o) => o.jobId === id)?.error).toBeNull();

    const text = lines(ticketId);
    expect(text.slice(0, 3)).toEqual([
      `Asked: ticket ${key} Which vendor we adopt, for example Acme`,
      'Needs: nothing yet: waits for the vendor ships 2.0',
      'Evidence recorded by: the next session',
    ]);
    const body = mail(id);
    expect(body).toContain(
      [`Question ${key} waits for an event: the vendor ships 2.0:`, ...text].join('\n'),
    );
    expect(body).not.toContain('waits for a person');
    // Nothing recommends closing a question whose event has not happened.
    expect(text.find((l) => l.includes('(recommended)'))).toContain('?finish=retype');
  });
});
