/**
 * Filesystem conventions for the orchestrator.
 *
 * - Install root: where this package lives (read-only; code, skills, agents).
 * - Runtime root: per-user mutable state (config, data, logs, tmp). Never inside the package.
 * - Project root: the Git repository the CLI was invoked from, if any.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { whichSync } from './exec.ts';

export const APP_NAME = 'orch';
/** Set this to redirect all runtime state (dev, tests, side-by-side installs). */
export const HOME_ENV = 'ORCH_HOME';
/** `orch ui`'s loopback port unless `--port` overrides it. */
export const DEFAULT_PORT = 4777;

export interface RuntimePaths {
  /** User-editable configuration. */
  config: string;
  /** Shared database, job records, artifacts. */
  data: string;
  logs: string;
  tmp: string;
}

type Env = Record<string, string | undefined>;

/** Resolve mutable runtime directories. Pure: pass env/platform/home for testing. */
export function runtimePaths(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): RuntimePaths {
  const override = env[HOME_ENV];
  if (override) {
    return {
      config: override,
      data: override,
      logs: join(override, 'logs'),
      tmp: join(override, 'tmp'),
    };
  }

  let config: string;
  let data: string;
  if (platform === 'win32') {
    config = join(env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), APP_NAME);
    data = join(env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), APP_NAME);
  } else if (platform === 'darwin') {
    config = join(home, 'Library', 'Application Support', APP_NAME);
    data = config;
  } else {
    config = join(env['XDG_CONFIG_HOME'] ?? join(home, '.config'), APP_NAME);
    data = join(env['XDG_DATA_HOME'] ?? join(home, '.local', 'share'), APP_NAME);
  }
  return { config, data, logs: join(data, 'logs'), tmp: join(data, 'tmp') };
}

/**
 * Absolute real path, lower-cased on Windows, so two spellings of one location compare equal
 * (`e:\x` versus `E:\x`, a junction versus its target). A path that does not exist is only
 * resolved and normalized.
 */
export function canonicalPath(p: string): string {
  let real = resolve(p);
  try {
    real = realpathSync.native(real);
  } catch {
    /* keep unresolved */
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

/**
 * A path as a person sees it: `/` separators on Windows, so a printed path or command pasted
 * into Git Bash keeps its separators (Windows accepts `/` too). Elsewhere unchanged, since `\` is
 * a legal file-name character there. Display only: never store, compare, or hand on the result
 * (decision 2026-12-10-display-paths-with-forward-slashes).
 */
export function displayPath(p: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? p.replaceAll('\\', '/') : p;
}

/** A whole string that is an absolute Windows path: `C:\...`, `C:/...`, or `\\host\...`. */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)[^\r\n]*$/;

/**
 * Output data with each string that is, as a whole, an absolute Windows path in display form
 * (`displayPath`); text that merely contains a path is left as it is. A copy: the input is never
 * changed. Identity elsewhere than on Windows.
 */
export function displayPaths<T>(value: T, platform: NodeJS.Platform = process.platform): T {
  if (platform !== 'win32') return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return WINDOWS_PATH.test(v) ? displayPath(v, platform) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== 'object' || v === null) return v;
    const proto: unknown = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    // A loop rather than `fromEntries(entries().map())`: no arrays per key, a third of the time
    // on the dashboard's 870 KB board (ticket 0491). `defineProperty` keeps an own `__proto__` key.
    const out: Record<string, unknown> = {};
    const from = v as Record<string, unknown>;
    for (const k of Object.keys(from)) {
      const value = walk(from[k]);
      if (k === '__proto__') {
        Object.defineProperty(out, k, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[k] = value;
      }
    }
    return out;
  };
  return walk(value) as T;
}

/** Root of this package checkout/installation (parent of `src/` or `dist/`). */
export function installRoot(): string {
  return fileURLToPath(new URL('../..', import.meta.url));
}

export function packageInfo(): { name: string; version: string } {
  const raw = readFileSync(join(installRoot(), 'package.json'), 'utf8');
  return JSON.parse(raw) as { name: string; version: string };
}

/**
 * Top-level directory of the Git repository containing `cwd`, or undefined if none (or no Git on
 * PATH). Git is spawned by absolute path so a `git.exe` planted in `cwd` never runs.
 */
export function findProjectRoot(cwd: string = process.cwd()): string | undefined {
  const git = whichSync('git');
  if (!git) return undefined;
  try {
    const out = execFileSync(git, ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return resolve(out.trim()); // git prints forward slashes even on Windows
  } catch {
    return undefined;
  }
}

/** Shared SQLite database for all repositories. */
export function databasePath(paths: RuntimePaths = runtimePaths()): string {
  return join(paths.data, 'orch.sqlite');
}

/**
 * Archive `openStoreWithBackup` (ops/backup.ts) writes before a schema migration. The process id
 * keeps processes that upgrade at the same moment from colliding.
 */
export function preMigrationBackupPath(
  paths: RuntimePaths = runtimePaths(),
  now: Date = new Date(),
  pid: number = process.pid,
): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return join(paths.data, 'backups', `pre-migration-${stamp}-${String(pid)}.tar.gz`);
}

/** Lock held by the one `orch verify` running checks for this runtime home. */
export function verifyLockPath(paths: RuntimePaths = runtimePaths()): string {
  return join(paths.data, 'verify.lock');
}

/** Queue entries of `orch verify` runs waiting for the verify lock, one file per waiter. */
export function verifyQueueDir(paths: RuntimePaths = runtimePaths()): string {
  return join(paths.data, 'verify-queue');
}

/** The opt-in recovery worker's PID file, last-pass status, and log (`orch recover`). */
export function recoveryPaths(paths: RuntimePaths = runtimePaths()): {
  pid: string;
  status: string;
  log: string;
} {
  return {
    pid: join(paths.data, 'recovery.pid'),
    status: join(paths.data, 'recovery-status.json'),
    log: join(paths.logs, 'recovery.log'),
  };
}

/**
 * The foreground factory controller's files (`orch start`) for one slot: the directory of lock
 * generations (the live controller holds the highest), the session record only that controller
 * writes, the two stop requests only `orch stop` creates, and the scope record its starter
 * writes. One writer per file, so no update is ever lost to another process.
 *
 * Without `key` this is the unscoped slot ("every repository"), the files at the data root. A
 * repository's slot (`runnerScope` in ops/repo.ts gives its key) keeps the same files under
 * `<data>/runners/<key>/`; `root` is the directory whose entries are those keys.
 */
export function runnerPaths(
  paths: RuntimePaths = runtimePaths(),
  key?: string,
): {
  root: string;
  lock: string;
  state: string;
  stopNext: string;
  stopNow: string;
  scope: string;
  /** The slot's append-only controller session log (`appendSessionLog`). */
  log: string;
} {
  const root = join(paths.data, 'runners');
  const dir = key === undefined ? paths.data : join(root, key);
  return {
    root,
    lock: join(dir, 'runner-lock'),
    state: join(dir, 'runner.json'),
    stopNext: join(dir, 'runner.stop-next'),
    stopNow: join(dir, 'runner.stop-now'),
    scope: join(dir, 'scope.json'),
    log: join(dir, 'sessions.jsonl'),
  };
}

/** Per-job artifact directory (spec.md, build.md, round-N/...). Distinct from any worktree. */
export function jobArtifactDir(jobId: string, paths: RuntimePaths = runtimePaths()): string {
  return join(paths.data, 'jobs', jobId, 'artifacts');
}

/** Screenshots and attachments of one ticket. Private runtime state, never in a repository. */
export function ticketAssetDir(ticketId: number, paths: RuntimePaths = runtimePaths()): string {
  return join(paths.data, 'tickets', String(ticketId).padStart(4, '0'), 'assets');
}

/** Filesystem-safe form of a repository identity, e.g. github.com/o/r -> github.com-o-r. */
export function repoSlug(identity: string): string {
  return identity.replace(/[^a-z0-9._]+/gi, '-').replace(/^-+|-+$/g, '') || 'repo';
}

/** Managed worktree location for a job. Under the data dir, never inside the project. */
export function jobWorktreeDir(
  jobId: string,
  repoIdentity: string,
  paths: RuntimePaths = runtimePaths(),
): string {
  return join(paths.data, 'worktrees', repoSlug(repoIdentity), jobId);
}

/** Built dashboard assets shipped with this installation. */
export function webDistDir(): string {
  return join(installRoot(), 'web', 'dist');
}

/** Directory of Drizzle migrations shipped with this installation. */
export function migrationsDir(): string {
  return join(installRoot(), 'drizzle');
}

/** Names of the migrations a migrations folder ships: one directory each. */
export function shippedMigrations(dir: string = migrationsDir()): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

/** The user's global Claude Code configuration directory. */
export function claudeHome(env: Env = process.env, home: string = homedir()): string {
  return env['CLAUDE_CONFIG_DIR'] ?? join(home, '.claude');
}
