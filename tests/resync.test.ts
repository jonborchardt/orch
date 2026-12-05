/**
 * Ticket 0364: a pr.md edited after registration is never published as the PR body, and
 * `orch job artifact resync` repairs a drifted row on a finished job so backups work again.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { createBackup } from '../src/ops/backup.ts';
import { findArtifact } from '../src/storage/artifacts.ts';
import { eventsOfTypes } from '../src/storage/events.ts';
import { checks, clone, eventTypes, ghCalls, job, reconcile, run, store } from './ci-fixture.ts';
import { add, type Ctx, go, head, start, toCi } from './drive.ts';
import { fixture, json, orch, tempDir } from './helpers.ts';

const resync = (id: string, rel: string) =>
  orch(store.home, tempDir(), ['--json', 'job', 'artifact', 'resync', id, rel]);
const resynced = (c: Ctx) => eventTypes(c).filter((t) => t === 'artifact.resynced').length;

describe('artifact drift on a finished job', () => {
  it('keeps a drifted pr.md off the PR, fails the backup with a hint, and resync repairs it', () => {
    const c = start(store, clone);
    toCi(store, c);
    checks(head(c.wt), [run('test', 'success')]);
    const file = join(c.dir, 'pr.md');
    const before = findArtifact(store.db, c.id, 'pr.md');
    const edited = readFileSync(file, 'utf8') + '\n## Review\nPassed after CI.\n';
    writeFileSync(file, edited);

    // The receipt write refuses the drifted file: no gh pr edit, the completion stands.
    const r = reconcile(c);
    expect(r).toMatchObject({ action: 'complete', receipt: 'failed' });
    expect(r.receiptError).toContain('pr.md changed on disk since it was registered');
    expect(r.receiptError).toContain(`orch job artifact resync ${c.id} pr.md`);
    expect(ghCalls('edit')).toEqual([]);
    expect(job(c)).toMatchObject({ stage: 'completed', status: 'completed', ownerToken: null });

    const archive = join(tempDir('orch-backup-out-'), 'b.tar.gz');
    expect(() => createBackup(store.paths, archive)).toThrow(
      new RegExp(
        `job ${c.id}: pr[.]md is changed since it was registered.*orch job artifact resync <id> <path> on a finished job`,
      ),
    );

    const ok = resync(c.id, 'pr.md');
    expect(ok.code).toBe(0);
    expect(json<{ artifact: { sha256: string } }>(ok).artifact.sha256).not.toBe(before?.sha256);
    const after = findArtifact(store.db, c.id, 'pr.md');
    expect(after).toMatchObject({
      bytes: Buffer.byteLength(edited),
      head: before?.head,
      stage: before?.stage,
      marker: before?.marker,
      round: before?.round,
    });
    expect(after?.sha256).not.toBe(before?.sha256);
    const events = eventsOfTypes(store.db, c.id, ['artifact.resynced']);
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({
      path: 'pr.md',
      sha256: after?.sha256,
      previousSha256: before?.sha256,
    });
    expect(job(c)).toMatchObject({ stage: 'completed', status: 'completed', ownerToken: null });

    // Unchanged file: a no-op, no event, not even a claim.
    const types = eventTypes(c);
    expect(resync(c.id, 'pr.md').code).toBe(0);
    expect(eventTypes(c)).toEqual(types);

    expect(createBackup(store.paths, archive).validated).toBe(true);

    // Refusals leave the row as it is.
    const missing = resync(c.id, 'notes.md');
    expect(missing.code).toBe(3);
    writeFileSync(file, '# PR\n\nno sections\n');
    const invalid = resync(c.id, 'pr.md');
    expect(invalid.code).toBe(1);
    expect(findArtifact(store.db, c.id, 'pr.md')).toEqual(after);
    const decision = findArtifact(store.db, c.id, 'decision.md');
    writeFileSync(join(c.dir, 'decision.md'), fixture('decision.md', 'ESCALATE'));
    const marker = resync(c.id, 'decision.md');
    expect(marker.code).toBe(1);
    expect(marker.err).toContain('now reads escalate');
    expect(findArtifact(store.db, c.id, 'decision.md')).toEqual(decision);
    expect(resynced(c)).toBe(1);
  });

  it('refuses a job that is not finished and points to --replace', () => {
    const c = start(store, clone);
    go(store, c, 'start');
    add(store, c, 'spec.md');
    writeFileSync(join(c.dir, 'spec.md'), fixture('spec.md') + '\n## Notes\nlater\n');
    const r = resync(c.id, 'spec.md');
    expect(r.code).toBe(1);
    expect(r.err).toContain('--replace');
    expect(resynced(c)).toBe(0);
    expect(orch(store.home, tempDir(), ['job', '--help']).out).toContain(
      'artifact resync <id> <relative-path>',
    );
  });
});
