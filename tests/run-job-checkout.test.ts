/**
 * The controller and the user's `jobCheckouts` (ticket 0731, decision
 * 2026-12-26-job-checkout-setting): `orch do` and `orch start` create a ticket's job in the
 * clone the setting names, not in the checkout the ticket was filed from.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { canonicalPath } from '../src/core/paths.ts';
import { showTicket } from '../src/ops/tickets.ts';
import { gitIn, tempDir } from './helpers.ts';
import { clone, idle, jobsOf, launcher, one, queue, store, ticket } from './run-fixture.ts';

const ORIGIN = 'git@github.com:acme/alpha.git';

/** A second clone of the fixture's bare origin, named by the setting beside the fixture's own keys. */
function dedicatedClone(): string {
  const bare = gitIn(clone, 'remote', 'get-url', 'origin');
  const dir = tempDir('orch-repo-');
  gitIn(dir, 'clone', '-q', bare, '.');
  gitIn(dir, 'remote', 'set-url', 'origin', ORIGIN);
  gitIn(dir, 'config', `url.${bare}.insteadOf`, ORIGIN);
  const file = join(store.paths.config, 'factory.json');
  const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(
    file,
    JSON.stringify({ ...config, jobCheckouts: { 'github.com/acme/alpha': dir } }),
  );
  return dir;
}

it.each([
  ['orch do', (id: number) => one(launcher(idle), id)],
  ['orch start', () => queue(launcher(idle))],
])('%s creates the job in the named clone', async (_name, run) => {
  const id = ticket('Filed from the working copy');
  const b = dedicatedClone();

  await run(id);

  const [job] = jobsOf(id);
  expect(canonicalPath(job?.repoPath ?? '')).toBe(canonicalPath(b));
  expect(job?.repo).toBe('github.com/acme/alpha');
  expect(canonicalPath(showTicket(store, id).ticket.repoPath)).toBe(canonicalPath(clone));
});
