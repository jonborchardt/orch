/**
 * Ticket 0369: a restored data directory is workable. A job interrupted in the ci stage is backed
 * up, restored into an empty data directory, resumed there at the same stage with the same PR,
 * and its existing PR is reconciled and merged through GitHub (the gh shim). Uses
 * tests/ci-fixture.ts; the worktree is the original one, since a restore never recreates it.
 */
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createBackup, restoreBackup } from '../src/ops/backup.ts';
import { resumeFactoryJob } from '../src/ops/factory.ts';
import { reconcileCi } from '../src/ops/github.ts';
import { mergeJob } from '../src/ops/merge.ts';
import { openStore } from '../src/storage/client.ts';
import { getJob, mergeEvidence } from '../src/storage/jobs.ts';
import { checks, clone, ghCalls, reconcile, run, store } from './ci-fixture.ts';
import { go, head, start, toCi } from './drive.ts';
import { homePaths, tempDir } from './helpers.ts';

describe('a restored database', () => {
  it('resumes an interrupted ci-stage job and reconciles its existing PR', () => {
    const c = start(store, clone);
    toCi(store, c);
    const sha = head(c.wt);
    checks(sha, [run('test', null, 'queued')]);
    expect(reconcile(c).action).toBe('wait');
    const prUrl = getJob(store.db, c.id).prUrl;
    expect(prUrl).toBe('https://github.com/acme/alpha/pull/1');

    // The session dies here. Back up, and restore into an empty data directory.
    const file = join(tempDir(), 'orch.tar.gz');
    createBackup(store.paths, file);
    const dest = tempDir();
    restoreBackup(file, homePaths(dest));
    const restored = openStore(homePaths(dest));
    try {
      expect(getJob(restored.db, c.id)).toMatchObject({ stage: 'ci', prUrl, worktreePath: c.wt });

      // (a) Another session takes the job over where it stopped.
      const r = resumeFactoryJob(restored, c.id, {
        source: 'cli',
        session: 'claude-restored-0001',
        force: true,
      });
      expect(r.tookOver).toBe(true);
      expect(r.plan.stage).toBe('ci');
      expect(r.plan.pr.url).toBe(prUrl);
      const c2 = { ...c, token: r.token, dir: r.plan.artifactDir };
      go(restored, c2, 'start');

      // (b) GitHub's state for the existing PR is read afresh, then the PR is merged.
      checks(sha, [run('test', 'success')]);
      expect(reconcileCi(restored, c.id, { token: r.token })).toMatchObject({
        action: 'complete',
        head: sha,
      });
      expect(getJob(restored.db, c.id).stage).toBe('completed');
      const merged = mergeJob(restored, c.id, { session: 'merger', mode: 'dashboard' });
      expect(merged).toMatchObject({ outcome: 'merged', verified: true });
      expect(getJob(restored.db, c.id).prState).toBe('merged');
      expect(mergeEvidence(restored.db, c.id)).not.toBeNull();

      expect(ghCalls('create')).toHaveLength(1);
      expect(ghCalls('merge')).toHaveLength(1);
      // The original data directory saw none of it.
      expect(getJob(store.db, c.id).stage).toBe('ci');
    } finally {
      restored.close();
    }
  });
});
