/**
 * Ticket 0369: a schema upgrade backs the database up first (`openStoreWithBackup`), a failed
 * backup applies no migration, and a database newer than the build is refused untouched.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { OrchError } from '../src/core/errors.ts';
import { databasePath, migrationsDir } from '../src/core/paths.ts';
import { openStoreWithBackup, readArchive, restoreBackup } from '../src/ops/backup.ts';
import { openStore } from '../src/storage/client.ts';
import { homePaths, orch, orchAsync, tempDir } from './helpers.ts';

const shipped = readdirSync(migrationsDir(), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const [FIRST = ''] = shipped;
const FUTURE = '29990101000000_future';

function raw<T>(home: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(databasePath(homePaths(home)));
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
const recorded = (home: string) =>
  raw(home, (db) =>
    db
      .prepare('SELECT name FROM __drizzle_migrations ORDER BY id')
      .all()
      .map((r) => String(r['name'])),
  );
const jobColumns = (home: string) =>
  raw(home, (db) =>
    db
      .prepare('PRAGMA table_info(jobs)')
      .all()
      .map((c) => String(c['name'])),
  );
const backups = (home: string) =>
  existsSync(join(home, 'backups')) ? readdirSync(join(home, 'backups')) : [];

/** A data directory an older installation made: only the first migration, one job row. */
function oldHome(): string {
  const home = tempDir();
  const old = join(tempDir(), 'old-migrations');
  mkdirSync(old);
  cpSync(join(migrationsDir(), FIRST), join(old, FIRST), { recursive: true });
  openStore(homePaths(home), databasePath(homePaths(home)), old).close();
  raw(home, (db) => {
    db.prepare(
      `INSERT INTO jobs (id, title, repo, repoPath, baseBranch, stage, status, createdAt, updatedAt)
       VALUES ('job-old', 'legacy', 'r', '/r', 'main', 'spec', 'pending', 't', 't')`,
    ).run();
  });
  return home;
}

/** A current database that also records a migration this build does not ship. */
function newerHome(): string {
  const home = tempDir();
  openStore(homePaths(home)).close();
  raw(home, (db) => {
    db.prepare(
      `INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES ('x', 0, '${FUTURE}')`,
    ).run();
  });
  return home;
}

describe('opening a database that needs a schema upgrade', () => {
  it('writes one validated archive of the old database, then migrates; it restores (AC1, AC2)', () => {
    const home = oldHome();
    expect(shipped.length).toBeGreaterThan(1);
    openStoreWithBackup(homePaths(home)).close();

    const files = backups(home);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^pre-migration-.*-\d+\.tar\.gz$/);
    const file = join(home, 'backups', files[0] ?? '');
    const archive = readArchive(file);
    expect(archive.manifest.schema.migrations).toEqual([FIRST]);
    const snap = join(tempDir(), 'snap.sqlite');
    writeFileSync(snap, archive.database);
    const db = new DatabaseSync(snap);
    try {
      expect(db.prepare("SELECT title FROM jobs WHERE id = 'job-old'").get()?.['title']).toBe(
        'legacy',
      );
    } finally {
      db.close();
    }
    expect(recorded(home).sort()).toEqual(shipped);

    const dest = tempDir();
    const r = restoreBackup(file, homePaths(dest));
    expect(r.migrationsApplied).toBe(shipped.length - 1);
    expect(recorded(dest).sort()).toEqual(shipped);
    expect(
      raw(dest, (d) => d.prepare("SELECT title FROM jobs WHERE id = 'job-old'").get()?.['title']),
    ).toBe('legacy');
    expect(backups(dest)).toEqual([]); // the staging open of a restore takes no backup
  });

  it('takes no backup for a new data directory or with nothing pending (AC3)', () => {
    const home = tempDir();
    openStoreWithBackup(homePaths(home)).close();
    openStoreWithBackup(homePaths(home)).close();
    expect(backups(home)).toEqual([]);
    expect(recorded(home).sort()).toEqual(shipped);
  });

  it('a failed backup fails the open and applies no migration (AC4)', () => {
    const home = oldHome();
    const paths = homePaths(home);
    const columns = jobColumns(home);
    let thrown: unknown;
    try {
      openStoreWithBackup(paths, migrationsDir(), {
        afterSnapshot: () => {
          throw new Error('disk on fire.');
        },
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(OrchError);
    const err = thrown as OrchError;
    expect(err.exitCode).toBe(1);
    expect(err.message).toContain('disk on fire');
    expect(err.message).toContain(databasePath(paths));
    expect(err.message).toContain(join(home, 'backups', 'pre-migration-'));
    expect(err.message).toContain('No migration was applied');
    expect(err.message).toContain('previous orch build');
    expect(recorded(home)).toEqual([FIRST]);
    expect(jobColumns(home)).toEqual(columns);
    expect(backups(home)).toEqual([]);

    // The cause gone, the same open upgrades.
    openStoreWithBackup(paths).close();
    expect(recorded(home).sort()).toEqual(shipped);
    expect(backups(home)).toHaveLength(1);
  });

  it('the CLI upgrades an out-of-date database and leaves one archive (AC6)', () => {
    const home = oldHome();
    const r = orch(home, tmpdir(), ['--json', 'job', 'list']);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(backups(home)).toHaveLength(1);
    expect(recorded(home).sort()).toEqual(shipped);
  });

  it('several processes upgrading at once all succeed (AC7)', async () => {
    const home = oldHome();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => orchAsync(home, tmpdir(), ['--json', 'job', 'list'])),
    );
    expect(results.map((r) => r.err)).toEqual(['', '', '', '']);
    expect(results.map((r) => r.code)).toEqual([0, 0, 0, 0]);
    expect(recorded(home).sort()).toEqual(shipped);
    const files = backups(home);
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files.every((f) => f.endsWith('.tar.gz'))).toBe(true); // no temp file left behind
  });
});

describe('opening a database newer than the build', () => {
  it('is refused before anything is written (AC5)', () => {
    const home = newerHome();
    const paths = homePaths(home);
    const file = databasePath(paths);
    const bytes = readFileSync(file);
    const rows = recorded(home);
    for (const open of [() => openStore(paths), () => openStoreWithBackup(paths)]) {
      let thrown: unknown;
      try {
        open();
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(OrchError);
      const err = thrown as OrchError;
      expect(err.exitCode).toBe(1);
      expect(err.message).toContain(FUTURE);
      expect(err.message).toContain(file);
      expect(err.message).toMatch(/Upgrade orch, or restore a pre-migration backup/);
    }
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(recorded(home)).toEqual(rows);
    expect(backups(home)).toEqual([]);
  });

  it('the CLI exits 1 with that message (AC6)', () => {
    const home = newerHome();
    const r = orch(home, tmpdir(), ['job', 'list']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('created by a newer orch');
    expect(r.err).toContain(FUTURE);
    expect(backups(home)).toEqual([]);
  });
});
