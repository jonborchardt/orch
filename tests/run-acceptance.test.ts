/**
 * The controller and acceptance items (ticket 0376, decision
 * 2026-12-05-acceptance-items-gate-the-merge): a completed job whose items a person has not
 * accepted ends its ticket `needs-human` / `awaiting-acceptance`, with a step that names the
 * panel and `orch job accept`, and the run goes on. Uses tests/run-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { summaryExitCode } from '../src/cli/run.ts';
import { ticketKey } from '../src/core/tickets.ts';
import { jobArtifactDir } from '../src/core/paths.ts';
import { acceptItem } from '../src/ops/acceptance.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { startSession } from '../src/ops/run.ts';
import { claimJob, getJob, registerArtifact } from '../src/storage/jobs.ts';
import { writeArtifact } from './helpers.ts';
import {
  clone,
  done,
  eventsOf,
  evidence,
  finish,
  jobsOf,
  launcher,
  merges,
  one,
  queue,
  quick,
  SHA,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const BODY = '## Acceptance items\n\n- screenshot: Accept the empty state\n';

describe('a merge that waits for a person to accept', () => {
  it('orch start reports it as needs-human / awaiting-acceptance and runs the next ticket', async () => {
    const first = ticket('Shows a screen', { priority: 'P1', body: BODY });
    const second = ticket('Plain', { priority: 'P2' });

    const s = await queue(launcher(done));

    const jobId = jobsOf(first)[0]?.id ?? '';
    const [human, merged] = s.tickets;
    expect(human).toMatchObject({
      ticketId: first,
      outcome: 'needs-human',
      code: 'awaiting-acceptance',
      jobId,
    });
    expect(human?.reason).toContain('1 item awaits acceptance (a1 missing)');
    expect(human?.next).toContain(`/#/jobs/${jobId}?panel=acceptance`);
    expect(human?.next).toContain(`orch job accept ${jobId} <item>`);
    expect(human?.next).toContain(`orch do ${ticketKey(first)}`);
    // The run went on: the next ticket merged, and only the first one's merge was never tried.
    expect(merged).toMatchObject({ ticketId: second, outcome: 'done' });
    expect(status(second)).toBe('done');
    expect(status(first)).toBe('in-progress');
    expect(merges()).toHaveLength(1);
    expect(s.reason).toBe('no ready ticket is left (1 waits for a person)');
    expect(getJob(store.db, jobId)).toMatchObject({ stage: 'completed', ownerSession: null });
    expect(eventsOf(jobId, 'runner.stopped').at(-1)?.payload).toMatchObject({
      outcome: 'needs-human',
      code: 'awaiting-acceptance',
      next: human?.next,
    });
    expect(summaryExitCode(s)).toBe(1);
  });

  it('orch do ends at that ticket with the same code and step, merging nothing', async () => {
    const id = ticket('Shows a screen', { priority: 'P1', body: BODY });
    const job = dispatchJob(store, { ticket: id, session: 'earlier', cwd: clone }).job;
    finish(job);
    const l = launcher(done);

    const s = await one(l, id);

    expect(s.tickets).toHaveLength(1);
    expect(s.tickets[0]).toMatchObject({
      outcome: 'needs-human',
      code: 'awaiting-acceptance',
      jobId: job.id,
    });
    expect(s.tickets[0]?.next).toContain('?panel=acceptance');
    expect(l.calls).toHaveLength(0);
    expect(merges()).toHaveLength(0);
  });
});

/**
 * What an ended session left (ticket 0398): a job completed on an open PR, its `items` produced
 * for the verified head, released, and no session record that passed its ticket over.
 */
function completedWithEvidence(id: number, items: string[]): string {
  const jobId = dispatchJob(store, { ticket: id, session: 'earlier', cwd: clone }).job.id;
  const { token } = claimJob(store, jobId, { session: 'earlier' });
  for (const item of items) {
    const rel = `acceptance/${item}/light.png`;
    writeArtifact(jobArtifactDir(jobId, store.paths), rel, 'PNG');
    registerArtifact(store, jobId, rel, { token, head: SHA });
  }
  finish(getJob(store.db, jobId));
  return jobId;
}
const accept = (jobId: string, item: string) =>
  acceptItem(store, jobId, { item, session: 'a person', source: 'dashboard' });

describe('a new session and a ticket whose acceptance items were decided meanwhile (ticket 0398)', () => {
  it('takes the ticket once every item is accepted, as a resume, and merges without a session', async () => {
    const id = ticket('Shows a screen', { priority: 'P1', body: BODY });
    const jobId = completedWithEvidence(id, ['a1']);
    accept(jobId, 'a1');
    const l = launcher(done);
    const lines: string[] = [];

    const s = await startSession(
      store,
      { mode: 'queue', repo: null },
      { launch: l.launch, ...quick, log: (line: string) => lines.push(line) },
    );

    expect(s.tickets).toMatchObject([{ ticketId: id, outcome: 'done', jobId }]);
    expect(status(id)).toBe('done');
    expect(merges()).toHaveLength(1);
    expect(l.calls).toHaveLength(0);
    // Taken as a resume. `runner.session` records a Claude process that ended (its outcome, exit
    // code, pid, seconds; metrics count each as a child), and none ran here, so the job carries
    // none: the pick is on the session log's `take` line.
    expect(evidence().filter((e) => e.kind === 'take')).toMatchObject([
      { ticket: id, how: 'next', pick: 'resume' },
    ]);
    expect(eventsOf(jobId, 'runner.session')).toEqual([]);
    expect(lines.join(' ')).toContain(`resuming in-progress job ${jobId}`);
  });

  it('leaves the ticket alone while one item is not accepted', async () => {
    const id = ticket('Shows two screens', {
      priority: 'P1',
      body: `${BODY}- screenshot: Accept the full state\n`,
    });
    const jobId = completedWithEvidence(id, ['a1', 'a2']);
    accept(jobId, 'a1');

    const s = await queue(launcher(done));

    expect(s.tickets).toEqual([]);
    expect(status(id)).toBe('in-progress');
    expect(merges()).toHaveLength(0);
    expect(eventsOf(jobId, 'runner.session')).toEqual([]);
    expect(eventsOf(jobId, 'runner.stopped')).toEqual([]);
  });
});
