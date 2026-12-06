/**
 * Acceptance items from the terminal (ticket 0376): `orch ticket add|edit` refuse a malformed
 * `## Acceptance items` section naming the line, and the `orch job accept|reject|acceptance`
 * commands exit with the usual codes. Spawned from source with a temp ORCH_HOME.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import type { TicketView } from '../src/ops/tickets.ts';
import { json, makeRepoWithOrigin, orch, tempDir } from './helpers.ts';

let home: string;
let repo: string;

beforeAll(() => {
  home = tempDir();
  repo = makeRepoWithOrigin().clone;
});

const run = (...args: string[]) => orch(home, repo, [...args, '--json']);
const error = (r: ReturnType<typeof run>) =>
  (JSON.parse(r.err) as { error: { type: string; message: string } }).error;

const GOOD = [
  '## Acceptance items',
  '',
  '- screenshot: Accept the empty state',
  '- video: The export flow',
  '- document docs/guide.md: Is the wording right?',
  '- question: Opt-in by default?',
  '- artifact report.pdf: The generated report',
].join('\n');

describe('orch ticket and acceptance items', () => {
  it('adds and edits a ticket with a well-formed section, and refuses a malformed line by name', () => {
    const added = run('ticket', 'add', 'Shows a screen', '--body', GOOD);
    expect(added.code).toBe(0);
    const { key } = json<TicketView>(added);

    for (const [line, why] of [
      ['- poem: Read it', 'unknown kind "poem"'],
      ['- document: Read it', 'a document item names the repository file'],
      ['- screenshot shot.png: Look', 'a screenshot item takes no target'],
      ['- question:', 'the instruction is empty'],
      ['- [ ] screenshot: Look', 'an acceptance item is not a task box'],
    ] as const) {
      const body = `## Acceptance items\n\n${line}\n`;
      const add = run('ticket', 'add', 'Bad', '--body', body);
      expect(add.code).toBe(1);
      expect(error(add).message).toContain(`line 3 ("${line}"): ${why}`);
      const edit = run('ticket', 'edit', key, '--body', body);
      expect(edit.code).toBe(1);
      expect(error(edit).message).toContain(why);
    }
    const multi = run(
      'ticket',
      'edit',
      key,
      '--body',
      '## Acceptance items\n\n- question: a\n  b\n',
    );
    expect(multi.code).toBe(1);
    expect(error(multi).message).toContain('line 4 ("b"): an instruction is one line');
    // Nothing was written by a refusal.
    expect(json<{ ticket: TicketView }>(run('ticket', 'show', key)).ticket.body).toBe(GOOD);
    expect(run('ticket', 'edit', key, '--body', `${GOOD}\n\n## Notes\n\nmore\n`).code).toBe(0);
  });

  it('job accept, reject, and acceptance propose exit 2 on usage and 3 on an unknown job', () => {
    const none = 'job-00000000';
    expect(run('job', 'accept', none).code).toBe(2);
    expect(run('job', 'accept', none, 'a1').code).toBe(3);
    expect(run('job', 'reject', none, 'a1').code).toBe(2);
    expect(run('job', 'reject', none, 'a1', '--note', 'no').code).toBe(3);
    // Inside a factory session (the controller sets ORCH_JOB for its child): refused, exit 4.
    for (const args of [
      ['job', 'accept', none, 'a1'],
      ['job', 'reject', none, 'a1', '--note', 'no', '--force'],
    ]) {
      const refused = orch(home, repo, [...args, '--json'], { ORCH_JOB: none });
      expect(refused.code).toBe(4);
      expect(error(refused).message).toContain('decided by a person, not by a factory session');
    }
    expect(run('job', 'acceptance', 'remove', none).code).toBe(2);
    expect(
      run('job', 'acceptance', 'propose', none, '--kind', 'poem', '--instruction', 'x').code,
    ).toBe(2);
    expect(run('job', 'acceptance', 'propose', none, '--kind', 'question').code).toBe(2);
    expect(
      run(
        'job',
        'acceptance',
        'propose',
        none,
        '--kind',
        'question',
        '--instruction',
        'x',
        '--token',
        't',
      ).code,
    ).toBe(3);
  });
});
