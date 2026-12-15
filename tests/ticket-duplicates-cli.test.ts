/** Ticket 0285: `orch ticket add` refuses an agent's duplicate and hints a person's. */
import { beforeAll, describe, expect, it } from 'vitest';

import type { AddedTicket, TicketList } from '../src/ops/tickets.ts';
import { openStore } from '../src/storage/client.ts';
import { createJob } from '../src/storage/jobs.ts';
import { createTicket } from '../src/storage/tickets.ts';
import { homePaths, json, makeRepoWithOrigin, orch, tempDir } from './helpers.ts';

let home: string;
let alpha: string;
let beta: string;
let jobId: string;

const TITLE = 'Flaky e2e: studio-audio.spec.ts:21 Audio Lab heading not visible within 5s';

beforeAll(() => {
  home = tempDir();
  alpha = makeRepoWithOrigin('git@github.com:acme/alpha.git').clone;
  beta = makeRepoWithOrigin('git@github.com:acme/beta.git').clone;
  const store = openStore(homePaths(home));
  const repo = 'github.com/acme/alpha';
  const parent = createTicket(store, { title: 'Parent work', repo, repoPath: alpha }).id;
  jobId = createJob(store, {
    title: 'j',
    description: 'd',
    repo,
    repoPath: alpha,
    baseBranch: 'main',
    ticketId: parent,
  }).id;
  store.close();
});

const t = (env: NodeJS.ProcessEnv, ...args: string[]) =>
  orch(home, alpha, ['ticket', ...args, '--json'], env);
const person = { ORCH_JOB: '' };
/** An agent's filing carries a `## What` with an example (ticket 0510). */
const WHAT = '--body=## What\nIt flakes, for example twice a day. Wait for it, because CI is red.';
const total = () => json<TicketList>(t(person, 'list')).total;

describe('duplicate filing', () => {
  it('refuses an agent re-filing the same failing test, unless it names the ticket', () => {
    const first = t(person, 'add', TITLE);
    expect(first.code).toBe(0);
    const existing = json<AddedTicket>(first);
    expect(existing.likelyDuplicates).toEqual([]);

    const before = total();
    const refused = t(
      { ORCH_JOB: jobId },
      'add',
      'Audio lab heading flakes again',
      '--body',
      'Seen at e2e/studio-audio.spec.ts:21 in CI.',
    );
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(existing.key);
    expect(refused.err).toContain('path:line studio-audio.spec.ts:21');
    expect(refused.err).toContain(`orch ticket note ${existing.key}`);
    expect(total()).toBe(before);

    // Naming another ticket waives nothing.
    expect(t({ ORCH_JOB: jobId }, 'add', TITLE, '--not-duplicate-of', '1', WHAT).code).toBe(1);
    expect(total()).toBe(before);

    const filed = t({ ORCH_JOB: jobId }, 'add', TITLE, '--not-duplicate-of', existing.key, WHAT);
    expect(filed.code).toBe(0);
    expect(json<AddedTicket>(filed)).toMatchObject({
      origin: 'agent',
      related: [existing.id],
      likelyDuplicates: [],
    });
  });

  it('files a person duplicate and names the likely duplicates', () => {
    const r = t(
      person,
      'add',
      'Ticket 0099: flaky e2e studio-audio.spec.ts:21 audio lab heading not visible within 5s',
    );
    expect(r.code).toBe(0);
    const added = json<AddedTicket>(r);
    expect(added.origin).toBe('person');
    expect(added.likelyDuplicates.map((d) => d.key)).toEqual(['0002', '0003']);
    expect(added.likelyDuplicates[0]).toMatchObject({ matched: 'title', title: TITLE });
    expect(orch(home, alpha, ['ticket', 'add', TITLE], person).out).toContain('likelyDuplicates:');
  });

  it('compares only open and in-progress tickets of the same repository', () => {
    const closed = json<AddedTicket>(t(person, 'add', 'Old export bug at src/csv.ts:40'));
    expect(t(person, 'done', closed.key).code).toBe(0);
    expect(t({ ORCH_JOB: jobId }, 'add', 'CSV export breaks at src/csv.ts:40', WHAT).code).toBe(0);
    const inBeta = orch(
      home,
      beta,
      ['ticket', 'add', 'Beta parser fails at lib/parse.ts:9', '--json'],
      person,
    );
    expect(inBeta.code).toBe(0);
    expect(t({ ORCH_JOB: jobId }, 'add', 'Parser fails at lib/parse.ts:9', WHAT).code).toBe(0);
  });
});
