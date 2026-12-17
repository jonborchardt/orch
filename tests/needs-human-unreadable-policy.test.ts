/**
 * A worktree factory.json the installed orch cannot parse (ticket 0526): Accept policy can never
 * succeed, so the needs-human view says so up front and offers that choice as not available.
 */
import { describe, expect, it } from 'vitest';

import { needsHuman } from '../src/ops/actions.ts';
import { detail } from '../src/server/api.ts';
import { getJob } from '../src/storage/jobs.ts';
import { go, start } from './drive.ts';
import { commitFile } from './helpers.ts';
import { clone, inBuild, store } from './verify-fixture.ts';

// A key no orch knows, as `preReviewChecks` was to the installed build in the ticket.
const UNREADABLE = JSON.stringify({ verification: { commands: [], notAKey: true } });

describe('needs-human with a factory.json the installed orch cannot parse', () => {
  it('names the parse error up front and makes Accept policy unavailable, on every view', () => {
    const c = start(store, clone);
    inBuild(c);
    commitFile(c.wt, 'factory.json', UNREADABLE);
    go(store, c, 'escalate', 'verification policy needs human acceptance');

    const view = needsHuman(store, getJob(store.db, c.id));
    expect(view?.choices.map((x) => [x.kind, x.available])).toEqual([
      ['resume', true],
      ['accept-policy', false],
      ['cancel', true],
    ]);
    expect(view?.needed).toMatch(
      /^The installed orch cannot read the worktree's factory\.json \(.*unknown key.*\)/,
    );
    expect(view?.needed).not.toContain('"Accept policy"');

    // The job page holds its own plan and passes `actions`: the same answer (AC2).
    const page = detail(store, c.id);
    expect(page.choices?.find((x) => x.kind === 'accept-policy')?.available).toBe(false);
    expect(page.needed).toBe(view?.needed);
  });
});
