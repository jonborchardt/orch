/**
 * The repository's `humanReview` command gates the merge (ticket 0469, decision
 * 2026-12-11-repository-review-check-gates-the-merge): in a repository opted in to `mergeRepos`,
 * a job whose command exits 1 is reported as needs-human with the command's reason, the
 * controller goes on to the next ticket, and the dashboard's Merge merges it. Uses
 * tests/run-fixture.ts; the command really runs, through `orch verify`'s own operation.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { mergeJob } from '../src/ops/merge.ts';
import { getJob } from '../src/storage/jobs.ts';
import { POLICY, verify } from './drive.ts';
import { commitFile, gitIn } from './helpers.ts';
import {
  type Act,
  clone,
  eventsOf,
  finish,
  jobsOf,
  launcher,
  merges,
  queue,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const REASON = 'Guarded paths: infra/x';
/** Asks for a person when the change adds infra/x. */
const REVIEW_JS =
  "if (require('node:fs').existsSync('infra/x')) {\n" +
  `  console.log('${REASON}');\n` +
  '  process.exit(1);\n' +
  '}\n' +
  "console.log('nothing guarded');\n";

beforeAll(() => {
  commitFile(clone, 'review.js', REVIEW_JS);
  const policy = { ...POLICY, humanReview: { command: 'node', args: ['review.js'] } };
  commitFile(clone, 'factory.json', JSON.stringify(policy, null, 2) + '\n', 'review check');
  gitIn(clone, 'push', '-q', 'origin', 'main');
});

/** A session that commits `file`, verifies (which runs the review command), and completes the job. */
const building =
  (file: string): Act =>
  (job) => {
    const wt = job.worktreePath ?? '';
    const head = commitFile(wt, file, 'x\n');
    const r = verify(store, { id: job.id, token: job.ownerToken ?? '', dir: '', wt });
    expect(r.status).toBe('passed');
    finish(job, {}, head);
  };

describe('a merge the repository review check leaves to a person', () => {
  it('orch start reports it with the reason, runs the next ticket, and the dashboard merges it', async () => {
    const guarded = ticket('Touches infra', { priority: 'P1' });
    const plain = ticket('Plain', { priority: 'P2' });

    const s = await queue(launcher(building('infra/x'), building('src/b.ts')));

    const jobId = jobsOf(guarded)[0]?.id ?? '';
    const [human, merged] = s.tickets;
    expect(human).toMatchObject({
      ticketId: guarded,
      outcome: 'needs-human',
      code: 'human-review-required',
      jobId,
    });
    expect(human?.reason).toContain(REASON);
    expect(human?.next).toContain('Merge on the dashboard');
    expect(human?.next).toContain(`#/jobs/${jobId}`);
    expect(human?.next).toContain(REASON);
    expect(eventsOf(jobId, 'runner.stopped').at(-1)?.payload).toMatchObject({
      outcome: 'needs-human',
      code: 'human-review-required',
    });
    // The other ticket's command exited 0, so orch merged it on its own.
    expect(merged).toMatchObject({ ticketId: plain, outcome: 'done' });
    expect(status(plain)).toBe('done');
    expect(status(guarded)).toBe('in-progress');
    expect(merges()).toHaveLength(1);
    expect(getJob(store.db, jobId).prState).not.toBe('merged');

    expect(mergeJob(store, jobId, { session: 'dashboard', mode: 'dashboard' })).toMatchObject({
      outcome: 'merged',
      verified: true,
    });
    expect(status(guarded)).toBe('done');
  });
});
