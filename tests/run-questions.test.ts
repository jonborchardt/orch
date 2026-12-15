/**
 * Ticket 0375: `orch status` and the end-of-session report list the open question tickets, those
 * waiting on the person apart from those waiting on an event. `orch status` reads every
 * repository's from the ticket store; a repository-scoped session reports only its own.
 */
import { describe, expect, it } from 'vitest';

import { formatStatus } from '../src/cli/run.ts';
import { runnerStatus } from '../src/ops/run.ts';
import { formatSummary } from '../src/ops/run-report.ts';
import { addTicket, showTicket, ticketAction } from '../src/ops/tickets.ts';
import { beta, clone, idle, launcher, one, queue, store, ticket } from './run-fixture.ts';

/** A question in alpha waiting on the person, one in beta waiting on an event, one in beta with no brief. */
function seed() {
  const you = ticket('Ship the beta?', {
    type: 'question',
    body: '- [ ] measure it\n- [ ] sign off\n',
    asks: 'Whether the beta ships, for example on Friday',
    needs: 'say yes or no',
    box: ['1:met=p95 is 80 ms', '2:person=yours to give'],
  });
  const event = addTicket(store, {
    title: 'Adopt the runner?',
    type: 'question',
    repo: beta.clone,
    asks: 'Whether to adopt it, for example on 2.0',
    waitsFor: 'the vendor ships 2.0',
    recordedBy: 'the next session',
  }).id;
  const bare = addTicket(store, { title: 'No brief?', type: 'question', repo: beta.clone }).id;
  return { you, event, bare };
}
const key = (id: number) => showTicket(store, id).ticket.key;

describe('questions in orch status and the session report (AC6)', () => {
  it('orch status lists the questions of every repository in two sections, with no controller', () => {
    const { you, event, bare } = seed();
    const status = runnerStatus(store);
    expect(status.controllers).toEqual([]);
    expect(status.questions.map((q) => [q.id, q.waits])).toEqual([
      [you, 'person'],
      [event, 'event'],
      [bare, 'person'],
    ]);
    // What --json and GET /api/runner carry: the ticket row, with its brief and options.
    expect(status.questions[0]).toMatchObject({
      brief: { asks: 'Whether the beta ships, for example on Friday', needs: 'say yes or no' },
      questionOptions: showTicket(store, you).ticket.questionOptions,
    });

    const text = formatStatus(status).split('\n');
    const at = text.indexOf('Questions waiting on you (2)');
    const then = text.indexOf('Questions waiting on an event (1)');
    expect(at).toBeGreaterThan(0);
    expect(then).toBeGreaterThan(at);
    const mine = text.slice(at + 1, then - 1);
    expect(mine.slice(0, 7)).toEqual([
      `${key(you)} Ship the beta? (github.com/acme/alpha)`,
      `     Asked: ticket ${key(you)} Whether the beta ships, for example on Friday`,
      '     Needs: say yes or no',
      '     Boxes:',
      '       [met] measure it: p95 is 80 ms',
      '       [waiting on you] sign off: yours to give',
      '     Options:',
    ]);
    expect(mine.filter((l) => l.includes('(recommended)'))).toHaveLength(2);
    expect(mine.join('\n')).toContain(`?finish=split-met (or orch ticket split ${key(you)}`);
    expect(mine.join('\n')).toContain(
      `Write it: orch ticket brief ${key(bare)} --asks <text> --needs <text>`,
    );
    expect(text.slice(then + 1)).toEqual([
      `${key(event)} Adopt the runner? (github.com/acme/beta): waits for the vendor ships 2.0; evidence recorded by: the next session`,
    ]);

    // An answered question leaves the list: it is read from the store, not from a session.
    ticketAction(store, you, { action: 'edit', type: 'chore' });
    ticketAction(store, bare, { action: 'drop' });
    const after = formatStatus(runnerStatus(store));
    expect(after).not.toContain('Questions waiting on you');
    expect(after).toContain('Questions waiting on an event (1)');
  });

  it('with no open question, status and the report say nothing of questions', async () => {
    expect(runnerStatus(store).questions).toEqual([]);
    expect(formatStatus(runnerStatus(store))).not.toContain('Questions');
    expect(formatSummary(await queue(launcher(idle)))).not.toContain('Questions');
  });

  it('a whole-queue or one-ticket session reports every question; a repository session only its own', async () => {
    const { you, event, bare } = seed();
    const ids = (s: Awaited<ReturnType<typeof queue>>) => s.questions.map((q) => q.id);

    const whole = await queue(launcher(idle));
    expect(ids(whole)).toEqual([you, event, bare]);
    const text = formatSummary(whole);
    expect(text).toContain('\nQuestions waiting on you (2)\n');
    expect(text).toContain(
      `     Asked: ticket ${key(you)} Whether the beta ships, for example on Friday`,
    );
    expect(text).toContain(
      `\nQuestions waiting on an event (1)\n${key(event)} Adopt the runner? (github.com/acme/beta): waits for the vendor ships 2.0; evidence recorded by: the next session`,
    );

    const scoped = await queue(launcher(idle), clone);
    expect(ids(scoped)).toEqual([you]);
    const own = formatSummary(scoped);
    expect(own).toContain('Questions waiting on you (1)');
    expect(own).not.toContain('Adopt the runner?');
    expect(own).not.toContain('Questions waiting on an event');
    expect(ids(await queue(launcher(idle), beta.clone))).toEqual([event, bare]);

    // `orch do` on a question is refused work, and its report still names every question.
    expect(ids(await one(launcher(idle), you))).toEqual([you, event, bare]);
  });
});
