/**
 * A `no-progress` ending says how many commits the job's branch is ahead of its base (ticket
 * 0042), read from the real job worktree, and the `runner.stopped` event carries the same reason.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type Act, eventsOf, idle, jobsOf, launcher, one, ticket } from './run-fixture.ts';
import { gitIn } from './helpers.ts';

const commitOne: Act = (job) => {
  const wt = job.worktreePath ?? '';
  writeFileSync(join(wt, 'work.txt'), 'unsubmitted\n');
  gitIn(wt, 'add', 'work.txt');
  gitIn(wt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'work');
};
const removeWorktree: Act = (job) => {
  rmSync(job.worktreePath ?? '', { recursive: true, force: true });
};

async function stuck(...acts: Act[]): Promise<string> {
  const id = ticket('Stuck');
  const s = await one(launcher(...acts), id);
  const r = s.tickets[0];
  expect(r).toMatchObject({ outcome: 'blocked', code: 'no-progress' });
  const reason = r?.reason ?? '';
  expect(reason).toMatch(/ended 2 times without moving the job \(still spec\/\w+\)/);
  const jobId = jobsOf(id)[0]?.id ?? '';
  expect(eventsOf(jobId, 'runner.stopped').map((e) => e.payload)).toMatchObject([
    { code: 'no-progress', reason },
  ]);
  return reason;
}

describe('no-progress reason: commits ahead of the base', () => {
  it('says 0 commits when the sessions never committed', async () => {
    expect(await stuck(idle)).toMatch(/0 commits ahead of origin\/main/);
  });

  it('says 1 commit when a session committed and never moved the job', async () => {
    expect(await stuck(commitOne, idle)).toMatch(/1 commit ahead of origin\/main/);
  });

  it('says the count could not be read when the worktree is gone', async () => {
    expect(await stuck(removeWorktree)).toMatch(/commits ahead of \S+ could not be read/);
  });
});
