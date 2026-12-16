/**
 * The status mail of a job the controller stopped at `human-review-required` says the person
 * step the stop recorded (`personMergeStep`), through `reportJobMail` and the fake SMTP server
 * (ticket 0472).
 */
import { rmSync } from 'node:fs';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { now, personMergeStep } from '../src/core/workflow.ts';
import { reportJobMail } from '../src/ops/mail.ts';
import { appendEvent, maxEventId } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { commitFile, makeRepoWithOrigin, type TempStore, tempStore } from './helpers.ts';
import { CERT, type FakeSmtp, fakeSmtp } from './mail-server.ts';

let smtp: FakeSmtp;
let store: TempStore;
const dirs: string[] = [];

beforeAll(async () => {
  smtp = await fakeSmtp();
  setDefaultCACertificates([...getCACertificates('default'), CERT]);
  store = tempStore();
}, 120_000);
afterAll(async () => {
  await smtp.close();
  store.cleanup();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

it('lists the recorded person step in what the job needs', async () => {
  const repo = makeRepoWithOrigin();
  dirs.push(repo.clone, repo.bare);
  const head = commitFile(repo.clone, 'README.md', '# Export\n');
  const id = createJob(store, {
    title: 'Export',
    description: 'export',
    repo: 'github.com/acme/alpha',
    repoPath: repo.clone,
    baseBranch: 'main',
  }).id;
  store.db
    .update(jobs)
    .set({
      stage: 'completed',
      status: 'completed',
      branch: 'factory/job',
      prUrl: 'https://github.com/acme/alpha/pull/1',
      prState: 'ready',
      ciStatus: 'passing',
      ciHead: head,
      completedAt: now(),
    })
    .where(eq(jobs.id, id))
    .run();
  appendEvent(store.db, id, 'job.completed', { head, prUrl: 'x' }, null, now());
  const mark = maxEventId(store.db);
  const reason = "github.com/acme/alpha asks for a person's review: Guarded paths: infra/x";
  const next = personMergeStep('human-review-required', id, '0001', reason);
  appendEvent(
    store.db,
    id,
    'runner.stopped',
    {
      outcome: 'needs-human',
      code: 'human-review-required',
      stage: 'completed',
      status: 'completed',
      reason,
      next,
    },
    null,
    now(),
  );
  const out = await reportJobMail(store, mark, smtp.env());
  expect(out).toEqual([expect.objectContaining({ jobId: id, error: null })]);
  const body = smtp.messages.at(-1)?.body.replace(/\r\n/g, '\n') ?? '';
  const needs = body.slice(0, body.indexOf('Job:')).split('\n');
  expect(next).not.toBeNull();
  expect(needs).toContain('Factory controller stopped it: human-review-required');
  // The mail's own text, written out here rather than rebuilt from `personMergeStep`.
  const step = needs.find((l) => l.includes('Merge on the dashboard'));
  expect(step).toContain(`merge job ${id}'s PR with Merge on the dashboard`);
  expect(step).toContain(`review check asked for a person. ${reason}`);
}, 120_000);
