/**
 * Shared setup for the tests of a controller run with several Claude children at once (ticket
 * 0483, docs/parallel-children.md): stand-in children that run until the test ends each one, and
 * a record of dispatched tickets in flight to resume at a child limit only a test can pass
 * (`RunOptions.childLimit`). Built on tests/two-fixture.ts and tests/ci-fixture.ts, whose state
 * is per test file.
 */
import { setTimeout as delay } from 'node:timers/promises';

import { afterEach } from 'vitest';

import type { ChildExit, ClaudeChild, LaunchInput } from '../src/integrations/claude-session.ts';
import { resumeSession, type RunOptions, type RunSummary } from '../src/ops/run.ts';
import type { RunnerSession } from '../src/ops/runner-state.ts';
import { store } from './ci-fixture.ts';
import { DEAD_PID, dispatched, eventsOf, interrupted, QUICK } from './two-fixture.ts';

export const EXITED: ChildExit = { code: 0, signal: null, error: null };
/** An exit on an unreachable API: the controller waits, by `LIMIT_WAITS.backoffSeconds`. */
export const OUTAGE: ChildExit = {
  code: 1,
  signal: null,
  error: null,
  stderrTail: "API Error: Can't reach the API server at api.anthropic.com (ENOTFOUND)\n",
};
/** An exit on a usage limit that resets at `at`: the controller waits until then and a margin. */
export const limitUntil = (at: number): ChildExit => ({
  code: 1,
  signal: null,
  error: null,
  stderrTail: `Claude AI usage limit reached|${String(Math.floor(at / 1000))}\n`,
});

export interface Held {
  launch: (input: LaunchInput) => ClaudeChild;
  /** The job of each launch, in order. */
  calls: string[];
  /** The jobs whose child has not exited, in launch order. */
  live: string[];
  /** The most children alive at once. */
  most: number;
  /** Launches for a job whose child was alive: always 0 in a sound run. */
  twice: number;
  /** The jobs whose child the controller killed. */
  killed: string[];
  /** The PID the next launches report; a test names a live one for an orphan. */
  pid: number;
  /** Called at each launch, before the child exists. */
  onLaunch: (jobId: string) => void;
  /** Resolves once `n` launches were made. */
  launched(n: number): Promise<void>;
  /** End the live child of `jobId` as the process would. */
  exit(jobId: string, exit?: ChildExit): void;
  /** From here on every child exits at once, the live ones too. */
  release(exit?: ChildExit): void;
}

const all: Held[] = [];
// Every stand-in child ends with its test, on a failure too.
afterEach(() => {
  for (const h of all.splice(0)) h.release();
});

/** Wait until `ok`, looking between the controller's polls; a test that never gets there fails. */
export async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; !ok(); i++) {
    if (i > 5000) throw new Error(`never happened: ${what}`);
    await delay(2);
  }
}

/** Stand-in Claude children that run until the test ends each one (`exit`, `release`) or a kill. */
export function held(): Held {
  const ends = new Map<string, (exit: ChildExit) => void>();
  let released: ChildExit | null = null;
  const h: Held = {
    calls: [],
    live: [],
    most: 0,
    twice: 0,
    killed: [],
    pid: DEAD_PID,
    onLaunch: () => undefined,
    launch: (input) => {
      const jobId = /job-[0-9a-f]{8}/.exec(input.prompt)?.[0] ?? '';
      h.onLaunch(jobId);
      if (h.live.includes(jobId)) h.twice += 1;
      h.calls.push(jobId);
      h.live.push(jobId);
      h.most = Math.max(h.most, h.live.length);
      const done = Promise.withResolvers<ChildExit>();
      const end = (exit: ChildExit) => {
        if (ends.get(jobId) !== end) return;
        ends.delete(jobId);
        h.live.splice(h.live.indexOf(jobId), 1);
        done.resolve(exit);
      };
      ends.set(jobId, end);
      if (released !== null) end(released);
      return {
        pid: h.pid,
        startedAt: new Date().toISOString(),
        done: done.promise,
        kill: () => {
          if (ends.get(jobId) === end) h.killed.push(jobId);
          end({ code: null, signal: 'SIGTERM', error: null });
        },
      };
    },
    launched: (n) => until(() => h.calls.length >= n, `${String(n)} launches`),
    exit: (jobId, exit = EXITED) => {
      const end = ends.get(jobId);
      if (end === undefined) throw new Error(`no live child of ${jobId}`);
      end(exit);
    },
    release: (exit = EXITED) => {
      released = exit;
      for (const end of [...ends.values()]) end(exit);
    },
  };
  all.push(h);
  return h;
}

export interface InFlightJob {
  ticketId: number;
  jobId: string;
}

/** An interrupted session with `n` dispatched tickets in flight: each job needs a Claude session. */
export function needing(n: number, over: Partial<RunnerSession> = {}): InFlightJob[] {
  const entries = Array.from({ length: n }, (_, i) => dispatched(`Needs a session ${String(i)}`));
  interrupted(entries, over);
  return entries;
}

/** `orch resume` at a child limit, and whether it has returned. */
export function resumeAt(childLimit: number, h: Held, opts: RunOptions = {}) {
  const run: { ended: boolean; summary: Promise<RunSummary> } = {
    ended: false,
    summary: resumeSession(store, {}, { launch: h.launch, ...QUICK, childLimit, ...opts }),
  };
  // The test awaits `summary` itself; this only notes the end, whichever way it came.
  const note = () => void (run.ended = true);
  run.summary.then(note, note);
  return run;
}

/** The job's `runner.session` payloads, oldest first. */
export const sessions = (jobId: string) => eventsOf(jobId, 'runner.session').map((e) => e.payload);
