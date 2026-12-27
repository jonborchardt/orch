/**
 * One `orch verify` runs checks at a time per runtime home. The CLI is one-shot, so the lock is a
 * file created exclusively (`wx`) holding the holder's PID and job; a waiter polls with a
 * synchronous sleep inside its own command, and takes over a lock whose holder is no longer
 * running. While it waits, a waiter keeps a queue entry (`<queueDir>/<job>.<pid>.json`) so other
 * processes can show it as queued, and waiters are served in the order of their entries: `since`,
 * then `pid` (decision 2026-12-26-verify-lock-serves-waiters-in-order).
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

export interface LockHolder {
  pid: number;
  /** When the holder took the lock (an older orch wrote its request time here). */
  startedAt: string;
  /** The job verifying; null in a lock written before the job was recorded. */
  jobId: string | null;
}

/** A waiting or running verification, read from the lock file and the queue entries. */
export interface VerifyQueueState {
  state: 'running' | 'queued';
  /** When the run took the lock (running) or began waiting (queued). */
  since: string;
  /** The job holding the lock, when known (this job when running). */
  holderJobId: string | null;
  /** Live waiters served before this one (earlier `since`, ties by `pid`); 0 when running. */
  ahead: number;
}

export interface LockOptions {
  /** Recorded in the lock, and in the queue entry while waiting. */
  jobId?: string | undefined;
  /** Where a waiter records its queue entry; none is written without it. */
  queueDir?: string | undefined;
  /**
   * Called once, when this process starts waiting: the lock is held by a live process (`holder`),
   * or it is free and an earlier live waiter goes first. `ahead` is its place: the live waiters
   * served before it.
   */
  onWait?: ((holder: LockHolder | undefined, ahead: number) => void) | undefined;
  /** Called on every poll while waiting. */
  onPoll?: (() => void) | undefined;
  pollMs?: number | undefined;
}

/** An unreadable lock this old was left by a holder that died while writing it. */
const UNPARSEABLE_GRACE_MS = 10_000;

/**
 * A queue entry not touched for this long has no waiter behind it, whatever its PID says (a dead
 * waiter's PID may be another process by now). A waiter touches its entry on every poll.
 */
const WAITER_GRACE_MS = 60_000;

/** Block this thread for `ms` milliseconds (the CLI is one-shot; nothing else needs the loop). */
export function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Whether a process with this PID is running (EPERM: it exists under another user). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'; // exists, owned by someone else
  }
}

function read(file: string): { text: string; holder: LockHolder | undefined } | undefined {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return undefined; // released between our create attempt and this read
  }
  try {
    const h = JSON.parse(text) as Partial<LockHolder>;
    if (typeof h.pid === 'number' && Number.isInteger(h.pid) && h.pid > 0) {
      const jobId = typeof h.jobId === 'string' ? h.jobId : null;
      return { text, holder: { pid: h.pid, startedAt: String(h.startedAt), jobId } };
    }
  } catch {
    /* partly written or corrupt */
  }
  return { text, holder: undefined };
}

function stale(file: string, holder: LockHolder | undefined): boolean {
  if (holder) return !alive(holder.pid);
  try {
    return Date.now() - statSync(file).mtimeMs > UNPARSEABLE_GRACE_MS;
  } catch {
    return false;
  }
}

/**
 * The release function of a held verify lock, with how the wait went (evidence only):
 * `waiters` counts other processes' live queue entries when the lock was taken.
 */
export type VerifyLock = (() => void) & {
  requestedAt: string;
  acquiredAt: string;
  waitedMs: number;
  waiters: number;
};

/**
 * Block until this process holds the lock at `file`; returns the release function. Release only
 * removes the file while it is still ours. The queue entry, if one was written, is removed once
 * the lock is taken and on every other exit.
 */
export function acquireVerifyLock(file: string, opts: LockOptions = {}): VerifyLock {
  mkdirSync(dirname(file), { recursive: true });
  const requested = Date.now();
  const requestedAt = new Date(requested).toISOString();
  const entry =
    opts.queueDir && opts.jobId
      ? join(opts.queueDir, `${opts.jobId}.${String(process.pid)}.json`)
      : undefined;
  const name = entry ? basename(entry) : '';
  let notified = false;
  /** When this process joined the queue; undefined until its entry is written. */
  let since: string | undefined;
  const write = (path: string, at: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ pid: process.pid, jobId: opts.jobId, since: at }));
  };
  /**
   * Live waiters served before this process, removing entries nobody keeps. Without an entry of
   * its own yet, every live waiter is before it: it asked earlier.
   */
  const ahead = (): number => {
    if (!opts.queueDir) return 0;
    const others = liveEntries(opts.queueDir, true).filter((e) => e.name !== name);
    if (!entry) return 0; // no place in the queue to order by
    const me = since === undefined ? undefined : { since, pid: process.pid };
    return others.filter((e) => me === undefined || before(e, me)).length;
  };
  try {
    for (;;) {
      if (entry && since !== undefined) {
        // Heartbeat: touching keeps the content whole for a reader; a deleted entry is restored.
        try {
          const t = new Date();
          utimesSync(entry, t, t);
        } catch {
          write(entry, since);
        }
      }
      const place = ahead();
      const acquired = Date.now();
      const acquiredAt = new Date(acquired).toISOString();
      // `startedAt` is the acquisition time, so the text differs per attempt: release compares
      // against the text this attempt wrote.
      const mine = JSON.stringify({
        pid: process.pid,
        startedAt: acquiredAt,
        requestedAt,
        jobId: opts.jobId ?? null,
      });
      // Only the first in order creates the lock; anyone may clear a dead holder's.
      if (place === 0) {
        try {
          writeFileSync(file, mine, { flag: 'wx' });
          const waiters = opts.queueDir
            ? liveEntries(opts.queueDir).filter((e) => e.pid !== process.pid).length
            : 0;
          const release = () => {
            if (read(file)?.text === mine) unlinkSync(file);
          };
          return Object.assign(release, {
            requestedAt,
            acquiredAt,
            waitedMs: Math.max(0, acquired - requested),
            waiters,
          });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        }
      }
      const found = read(file);
      if (found === undefined && place === 0) continue;
      if (found && stale(file, found.holder)) {
        // ponytail: re-read then unlink leaves a tiny window in which two waiters both judge one
        // dead holder stale and the second removes the first's fresh lock; the cost is two runs at
        // once, never wrong evidence. A reused PID keeps a dead holder looking alive: delete the file.
        if (read(file)?.text === found.text) {
          try {
            unlinkSync(file);
          } catch {
            /* another waiter removed it */
          }
        }
        continue;
      }
      if (!notified) {
        notified = true;
        if (entry) {
          since = new Date().toISOString();
          write(entry, since);
        }
        opts.onWait?.(found?.holder, ahead());
      }
      opts.onPoll?.();
      sleep(opts.pollMs ?? 1000);
    }
  } finally {
    if (entry) rmSync(entry, { force: true });
  }
}

interface QueueEntry {
  name: string;
  pid: number;
  jobId: string;
  since: string;
}

/** The one order of the queue: who asked first (`since`), ties by `pid`. */
function before(a: { since: string; pid: number }, b: { since: string; pid: number }): boolean {
  return a.since < b.since || (a.since === b.since && a.pid < b.pid);
}

/**
 * Live queue entries: the PID is running and the waiter touched the file within the grace. With
 * `remove`, the files of the others are deleted (a fresh file that does not parse is being
 * written, and is left alone).
 */
function liveEntries(queueDir: string, remove = false): QueueEntry[] {
  let names: string[];
  try {
    names = readdirSync(queueDir);
  } catch {
    return [];
  }
  const out: QueueEntry[] = [];
  for (const name of names) {
    const path = join(queueDir, name);
    let fresh: boolean;
    try {
      fresh = Date.now() - statSync(path).mtimeMs <= WAITER_GRACE_MS;
    } catch {
      continue; // removed meanwhile
    }
    let e: QueueEntry | undefined;
    try {
      const { pid, jobId, since } = JSON.parse(readFileSync(path, 'utf8')) as Record<
        string,
        unknown
      >;
      if (typeof pid === 'number' && typeof jobId === 'string' && typeof since === 'string') {
        e = { name, pid, jobId, since };
      }
    } catch {
      /* removed meanwhile, or partly written */
    }
    if (e && fresh && alive(e.pid)) out.push(e);
    else if (remove && (e || !fresh)) {
      try {
        rmSync(path, { force: true });
      } catch {
        /* held open by another process; the next poll removes it */
      }
    }
  }
  return out;
}

/** The live process holding the lock at `file`, or undefined. Read-only. */
export function verifyLockHolder(file: string): LockHolder | undefined {
  const holder = read(file)?.holder;
  return holder && alive(holder.pid) ? holder : undefined;
}

/** Whether `jobId` holds the live lock (running) or has a live queue entry (queued). Read-only. */
export function verifyQueueState(
  file: string,
  queueDir: string,
  jobId: string,
): VerifyQueueState | null {
  const found = read(file);
  const holder = found?.holder && alive(found.holder.pid) ? found.holder : undefined;
  if (holder?.jobId === jobId) {
    return { state: 'running', since: holder.startedAt, holderJobId: jobId, ahead: 0 };
  }
  const entries = liveEntries(queueDir);
  const mine = entries.filter((e) => e.jobId === jobId).sort((a, b) => (before(a, b) ? -1 : 1))[0];
  if (!mine) return null;
  return {
    state: 'queued',
    since: mine.since,
    holderJobId: holder?.jobId ?? null,
    ahead: entries.filter((e) => before(e, mine)).length,
  };
}
