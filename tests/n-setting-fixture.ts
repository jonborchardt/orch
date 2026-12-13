/**
 * Shared setup for the tests that reach several Claude children through the user's settings
 * (ticket 0485, docs/parallel-children.md "The setting"): the two limits written into the user's
 * `factory.json`, and stand-in children that run until the test releases them. Nothing here names
 * a store or a repository of its own: a test passes its fixture's.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { afterEach } from 'vitest';

import type { ChildExit, ClaudeChild, LaunchInput } from '../src/integrations/claude-session.ts';
import { configPath } from '../src/ops/factory.ts';
import { runnerScope } from '../src/ops/repo.ts';
import type { RunOptions } from '../src/ops/run.ts';
import type { Store } from '../src/storage/client.ts';

/** The user's `maxJobsInFlight` and `maxChildren` for `repo`, in the user's factory.json; other keys are kept. */
export function limits(store: Store, repo: string, inFlight: number, children: number): void {
  const file = configPath(store);
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as object) : {};
  const id = runnerScope(repo).name;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ ...raw, maxJobsInFlight: { [id]: inFlight }, maxChildren: { [id]: children } }, null, 2)}\n`,
  );
}

/**
 * No real waits, and a timer per pause so the test runs between the controller's polls; a poll
 * of a minute, so one poll makes a waiting entry due again.
 */
export const QUICK: RunOptions = {
  sleep: () => delay(0),
  pollMs: 60_000,
  githubBackoff: [0, 0, 0, 0, 0],
  queueWaits: { boundSeconds: 0 },
};

/** Wait until `ok`, looking between the controller's polls; a test that never gets there fails. */
export async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; !ok(); i++) {
    if (i > 5000) throw new Error(`never happened: ${what}`);
    await delay(2);
  }
}

const EXIT: ChildExit = { code: 0, signal: null, error: null };
const releases: (() => void)[] = [];
// Every stand-in child ends with its test, on a failure too.
afterEach(() => {
  for (const release of releases.splice(0)) release();
});

/**
 * Stand-in Claude children that run, moving nothing, until `release`; from then on every launch
 * exits at once. Each reports this process's PID, so `orch status` reads it as alive.
 */
export function holding() {
  const ends = new Set<() => void>();
  let released = false;
  let most = 0;
  const h = {
    /** The job of each launch, in order. */
    calls: [] as string[],
    /** Called at each launch, after it was counted and before the child exists. */
    onLaunch: (() => undefined) as (jobId: string) => void,
    live: () => ends.size,
    /** The most children alive at once. */
    most: () => most,
    launch: (input: LaunchInput): ClaudeChild => {
      const jobId = /job-[0-9a-f]{8}/.exec(input.prompt)?.[0] ?? '';
      h.calls.push(jobId);
      h.onLaunch(jobId);
      const done = Promise.withResolvers<ChildExit>();
      const end = () => {
        ends.delete(end);
        done.resolve(EXIT);
      };
      ends.add(end);
      most = Math.max(most, ends.size);
      if (released) end();
      return {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        done: done.promise,
        kill: end,
      };
    },
    release: () => {
      released = true;
      for (const end of [...ends]) end();
    },
  };
  releases.push(h.release);
  return h;
}
