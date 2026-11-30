/**
 * The controller on a merge whose tree is not the verified one (ticket 0276): GitHub merged the
 * verified head, but the merge commit's tree differs, so the outcome is the existing
 * `unverified-merge`, naming the merge commit and the person's next step. Uses tests/run-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { dispatchJob } from '../src/ops/dispatch.ts';
import {
  clone,
  eventsOf,
  finish,
  idle,
  launcher,
  one,
  shim,
  status,
  store,
  ticket,
} from './run-fixture.ts';

const MERGE = 'c'.repeat(40);

describe('the controller on a merged tree nobody checked', () => {
  it('reports unverified-merge with the merge commit and the next step, and leaves the ticket open (AC2)', async () => {
    const id = ticket('Base moved in the window');
    const job = dispatchJob(store, { ticket: id, session: 'earlier', cwd: clone }).job;
    finish(job);
    shim.write({
      api: {
        [`repos/acme/alpha/git/commits/${MERGE}`]: {
          sha: MERGE,
          tree: { sha: 'e'.repeat(40) },
          parents: [{ sha: 'd'.repeat(40) }],
        },
      },
    });

    const s = await one(launcher(idle), id);

    const [t] = s.tickets;
    expect(t).toMatchObject({ outcome: 'blocked' });
    expect(t?.reason).toContain('unverified merge');
    expect(t?.reason).toContain(`run the base's checks on ${MERGE}, or revert it`);
    expect(eventsOf(job.id, 'runner.stopped').map((e) => e.payload)).toMatchObject([
      { outcome: 'blocked', code: 'unverified-merge' },
    ]);
    expect(eventsOf(job.id, 'pr.merged').map((e) => e.payload)).toMatchObject([
      { ok: true, verified: false, treeMatches: false, baseSha: 'd'.repeat(40) },
    ]);
    expect(status(id)).toBe('in-progress');
  });
});
