/**
 * After a wait on another ticket ends (ticket 0238): the plan integrates base before the stage's
 * verify, so the next verification runs on a head that contains the blocker's merge, and stops
 * asking once that integration happened. Uses tests/integration-fixture.ts.
 */
import { describe, expect, it } from 'vitest';

import { planJob, resumeFactoryJob, startJob } from '../src/ops/factory.ts';
import { addTicket, ticketAction } from '../src/ops/tickets.ts';
import { integrateBase } from '../src/ops/worktree.ts';
import { waitJob } from '../src/storage/jobs.ts';
import { listIntegrations } from '../src/storage/verification.ts';
import { go, head, passSpec, SESSION } from './drive.ts';
import { commitFile, gitIn, json, orch, tempDir } from './helpers.ts';
import { advanceBase, clone, store } from './integration-fixture.ts';

describe('integrate after a wait', () => {
  it('puts orch worktree integrate before orch verify once the waited ticket is done and the base moved (AC6)', () => {
    const a = addTicket(store, { title: 'Blocked by a flake', repo: clone }).id;
    const b = addTicket(store, { title: 'Fix the flake', repo: clone }).id;
    const started = startJob(store, { session: SESSION, cwd: clone, ticket: a });
    const c = {
      id: started.job.id,
      token: started.token,
      dir: started.plan.artifactDir,
      wt: started.job.worktreePath ?? '',
    };
    passSpec(store, c);
    go(store, c, 'start');
    commitFile(c.wt, 'src/feature.ts', 'export const x = 1;\n');
    waitJob(store, c.id, { token: c.token }, { on: [b], reason: 'fix the flake first (0002)' });

    // The blocker lands: done, and its merge is on the base after the wait.
    ticketAction(store, b, { action: 'done' });
    const baseSha = advanceBase('docs/flake-fix.md', 'fixed\n');
    const token = resumeFactoryJob(store, c.id, { source: 'cli', session: SESSION }).token;

    const plan = json<{ commands: string[]; reason: string; stage: string }>(
      orch(store.home, tempDir(), ['factory', 'next', c.id, '--json']),
    );
    expect(plan.stage).toBe('build');
    const integrate = plan.commands.findIndex((x) =>
      x.startsWith(`orch worktree integrate ${c.id}`),
    );
    const verify = plan.commands.findIndex((x) => x.startsWith(`orch verify ${c.id}`));
    expect(integrate).toBeGreaterThanOrEqual(0);
    expect(integrate).toBeLessThan(verify);
    expect(plan.reason).toContain(String(b).padStart(4, '0'));

    const r = integrateBase(store, c.id, { token });
    expect(r.integration.status).toBe('merged');
    expect(listIntegrations(store.db, c.id)[0]?.status).toBe('merged');
    // The next verification run is on a head that contains the base commit.
    expect(gitIn(c.wt, 'merge-base', '--is-ancestor', baseSha, 'HEAD')).toBe('');
    expect(head(c.wt)).toBe(r.integration.resultHead);

    expect(planJob(store, c.id).commands.some((x) => x.includes('worktree integrate'))).toBe(false);
  });
});
