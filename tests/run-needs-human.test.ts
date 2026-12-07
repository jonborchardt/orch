/**
 * A ticket whose job waits in needs-human (ticket 0174): the controller's stop line, the session
 * summary, and `orch status` lead with what is needed and give one `?choose=<n>` link per
 * available choice, in `currentChoices` order; the recorded reason is unchanged and follows.
 * Ticket 0374: each prints the same brief (`briefLines`), and so does the status mail.
 */
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

import { describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { ticketKey } from '../src/core/tickets.ts';
import { briefLines, choiceLinks, currentChoices, needsHuman } from '../src/ops/actions.ts';
import { reportJobMail } from '../src/ops/mail.ts';
import { RUNNER_SESSION, runnerStatus, startSession } from '../src/ops/run.ts';
import { formatSummary } from '../src/ops/run-report.ts';
import { claimJob, getJob, transitionJob } from '../src/storage/jobs.ts';
import type { Job } from '../src/storage/schema.ts';
import { CERT, fakeSmtp } from './mail-server.ts';
import { eventsOf, jobsOf, launcher, quick, store, ticket } from './run-fixture.ts';

const escalate = (job: Job): void => {
  const { token } = claimJob(store, job.id, { session: RUNNER_SESSION });
  transitionJob(store, job.id, 'start', { token });
  transitionJob(store, job.id, 'escalate', {
    token,
    reason: 'two designs are possible',
    choices: [
      { kind: 'resume', to: 'spec', label: 'Rewrite the spec' },
      { kind: 'cancel', label: 'Drop the job' },
    ],
  });
};

describe('a needs-human stop', () => {
  it('prints what is needed, then the brief with a link per choice, then the recorded reason; the summary, orch status, and the mail do the same', async () => {
    const id = ticket('Two designs');
    const log: string[] = [];

    const s = await startSession(
      store,
      { mode: 'ticket', ticket: id },
      { launch: launcher(escalate).launch, log: (line) => log.push(line), ...quick },
    );

    const jobId = jobsOf(id)[0]?.id ?? '';
    const key = ticketKey(id);
    const labels = (currentChoices(store, getJob(store.db, jobId)) ?? []).map((c) => c.label);
    // The recorded choices first, at their indexes; then the ticket decisions (ticket 0374).
    expect(labels).toEqual([
      'Rewrite the spec',
      'Drop the job',
      `Close ticket ${key} as done`,
      `Drop ticket ${key}`,
      `Make ticket ${key} a question for a person`,
    ]);
    const links = labels.map((_, n) => `http://127.0.0.1:4777/#/jobs/${jobId}?choose=${String(n)}`);
    const result = s.tickets[0];
    const reason = result?.reason ?? '';
    expect(reason).toBe(`job ${jobId} waits for a person at spec: two designs are possible`);

    const view = needsHuman(store, getJob(store.db, jobId));
    if (view === null) throw new Error('the job does not wait in needs-human');
    const needed = `The spec needs a decision from a person: pick "Rewrite the spec" or "Drop the job", or decide ticket ${key}.`;
    expect(view.needed).toBe(needed);
    // The brief: asked, why, then each choice: the first recommended, a ticket decision with its command.
    const brief = briefLines(jobId, view);
    expect(brief).toHaveLength(8);
    expect(brief.slice(0, 5)).toEqual([
      `Asked: ticket ${key} Two designs`,
      'Why: two designs are possible',
      'Choices:',
      `  Rewrite the spec (recommended): the job goes back to spec and carries on from there. ${links[0] ?? ''}`,
      `  Drop the job: the job ends for good; its branch and worktree are kept. ${links[1] ?? ''}`,
    ]);
    expect(brief[5]).toBe(
      `  Close ticket ${key} as done: the job ends for good and ticket ${key} is closed as done, ` +
        `with the boxes recorded as met ticked. ${links[2] ?? ''} (or orch job answer ${jobId} 2)`,
    );

    // The stop line: what is needed, the brief indented, then the recorded reason.
    const at = log.findIndex((l) => l.startsWith(`  ticket ${key}: needs-human: `));
    expect(log.slice(at, at + 2 + brief.length)).toEqual([
      `  ticket ${key}: needs-human: ${needed}`,
      ...brief.map((l) => `    ${l}`),
      `    reason: ${reason}`,
    ]);
    // Only what is printed changed: the result and the runner.stopped event keep the reason.
    expect(eventsOf(jobId, 'runner.stopped').map((e) => e.payload['reason'])).toEqual([reason]);
    // The stop is where orch looks for a recurring cause (ticket 0384): one decision, here `none`.
    expect(eventsOf(jobId, 'corrective.decision').map((e) => e.payload)).toEqual([
      {
        kind: 'none',
        reason: 'below-threshold',
        cause: 'unknown',
        class: 'unknown',
        jobs: 1,
        ticket: null,
      },
    ]);

    // The summary prints the same brief, before the reason.
    const text = formatSummary(s);
    expect(text).toContain(`${key} needs-human: ${needed}`);
    expect(text).toContain(brief.map((l) => `     ${l}`).join('\n'));
    expect(text.indexOf(`     reason: ${reason}`)).toBeGreaterThan(
      text.indexOf(links.at(-1) ?? '?'),
    );

    // orch status: the recorded session's waiting job, in JSON and in text.
    const status = runnerStatus(store);
    expect(status.waiting).toEqual([
      { ticketId: id, jobId, needed, choices: choiceLinks(jobId, view), brief },
    ]);
    expect(status.waiting[0]?.choices[0]).toEqual({
      label: 'Rewrite the spec',
      effect: 'the job goes back to spec and carries on from there',
      link: links[0],
      recommended: true,
      command: null,
    });
    const lines = formatStatus(status).split('\n');
    expect(lines[0]).toBe(`needs you   ${key}: ${needed}`);
    const shown = lines.slice(1, 1 + brief.length);
    expect(shown).toEqual(brief.map((l) => `              ${l}`));

    // The status mail holds the same brief lines as orch status, in the same order (0374 AC10).
    const smtp = await fakeSmtp();
    try {
      setDefaultCACertificates([...getCACertificates('default'), CERT]);
      await reportJobMail(store, 0, smtp.env());
      const mail = smtp.messages.find((m) => (m.headers['subject'] ?? '').includes(jobId));
      const body = (mail?.body ?? '').replace(/\r\n/g, '\n').split('\n');
      const from = body.indexOf(needed);
      expect(from).toBeGreaterThan(-1);
      const mailed = body.slice(from + 1, from + 1 + brief.length);
      expect(mailed).toEqual(brief);
      expect(shown.map((l) => l.trimStart())).toEqual(mailed.map((l) => l.trimStart()));
    } finally {
      await smtp.close();
    }

    // Once a person answered, nothing is listed as waiting any more.
    const { token } = claimJob(store, jobId, { session: 'human' });
    transitionJob(store, jobId, 'resume', { token, to: 'spec' });
    expect(runnerStatus(store).waiting).toEqual([]);
    expect(formatStatus(runnerStatus(store))).not.toContain('needs you');
  });
});
