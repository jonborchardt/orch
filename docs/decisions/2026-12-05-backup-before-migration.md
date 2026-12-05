# A schema upgrade backs the database up first, and a newer database is refused

Ticket 0369. Builds on [2026-11-22-local-backup-archive](2026-11-22-local-backup-archive.md).

`openStore` applied pending migrations on every open with no copy of the database taken first,
and only `orch backup restore` refused a database newer than the build. A migration that went
wrong, or an older build run against an upgraded database, could damage the one file everything
lives in.

Two rules now:

- **Newer schema is refused on open.** `openStore` (`src/storage/client.ts`) reads the migration
  names in `__drizzle_migrations` before it sets the journal mode or migrates. A name the build's
  `drizzle/` folder does not ship fails the open with exit 1 (`requireKnownMigrations` in
  `src/core/backup.ts`, the rule restore already used). Nothing is written. Rows with a NULL
  name are ignored, as in restore.
- **A backup precedes a migration.** `openStoreWithBackup` (`src/ops/backup.ts`) is how the CLI
  opens the database (`cli/main.ts`, `cli/recover.ts`, `cli/run.ts`, `cli/ui.ts`). When an
  existing database lacks a shipped migration it runs `createBackup` into
  `<data>/backups/pre-migration-<UTC time>-<pid>.tar.gz` (`preMigrationBackupPath` in
  `src/core/paths.ts`) through `openStore`'s `beforeMigrate` callback, so `src/storage/` imports
  nothing from `src/ops/`. If the backup fails the open fails with exit 1 and no migration is
  applied; the message names the cause, the database, and the intended archive.

A new database and one with nothing pending take no backup. Restore's staging open takes none:
the archive being restored is the backup. `orch backup create <file>` still refuses a path inside
the data directory; only the internal caller may write under `backups/`, which archives exclude.

Consequences accepted:

- The full archive is used, not only a SQLite snapshot, so a registered artifact that is missing
  or was edited after registration blocks the upgrade. `orch job artifact resync` on the new
  build would open the store and hit the same backup, so the way out is to put the file back or
  run the resync with the previous build. The error says so.
- Processes that upgrade at the same moment may each write an archive (the process id keeps the
  names apart). Wasteful, safe.
- Nothing prunes `backups/`. Each upgrade adds one archive of the database, artifacts, and
  assets; delete old ones by hand.

Not done: down migrations, automatic restore, a flag that skips the backup, pruning. Rolling
back is manual: install the older build and `orch backup restore` the pre-migration archive into
an empty data directory.
