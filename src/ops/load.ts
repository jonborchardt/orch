/**
 * The machine load a verification run ran under (decision 2026-11-29-verification-wait-and-load):
 * evidence on `verification.completed`, read from Node's `os` and the controller slots. One
 * thing decides from it: `orch verify` reruns a failed run once when `busyReason` in
 * `core/verification.ts` calls its load busy (decision 2026-12-10-verify-reruns-once-under-load).
 * No gate, hint, or flake rule may read it. `otherChildRepos` is the same kind of evidence, also
 * on `runner.session` (decision 2026-12-10-company-of-other-children-is-evidence).
 */
import { cpus, freemem } from 'node:os';

import type { Store } from '../storage/client.ts';
import { getJob } from '../storage/jobs.ts';
import { runnerSlots } from './runner-state.ts';
import { alive, sleep } from './verify-lock.ts';

export interface LoadPoint {
  /** Busy fraction of all logical CPUs over the sampled span, 0..1. */
  busy: number;
  freeMem: number;
  /** Controller-launched Claude children alive, over every runner slot. */
  claudeChildren: number;
  /** Live controllers whose session is not working on this job. */
  otherControllers: number;
  /** The repository of each other live child (`otherChildRepos`); null for one whose job is unknown. */
  otherChildRepos: (string | null)[];
}

export interface RunLoad {
  cpus: number;
  start: LoadPoint;
  end: LoadPoint;
}

interface Times {
  idle: number;
  total: number;
}

function times(): Times {
  let idle = 0;
  let total = 0;
  for (const c of cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function busy(a: Times, b: Times): number {
  const total = b.total - a.total;
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, 1 - (b.idle - a.idle) / total));
}

/**
 * The `repo` of the job of each controller child alive in any runner slot, except a child of
 * `jobId` itself; null for a child whose job row cannot be read. Evidence only.
 */
export function otherChildRepos(
  store: Store,
  jobId: string,
  slots = runnerSlots(store.paths),
): (string | null)[] {
  return slots
    .flatMap((s) => s.session?.children ?? [])
    .filter((child) => alive(child.pid) && child.jobId !== jobId)
    .map((child) => {
      try {
        return getJob(store.db, child.jobId).repo;
      } catch {
        return null;
      }
    });
}

function point(store: Store, jobId: string, a: Times, b: Times): LoadPoint {
  const slots = runnerSlots(store.paths);
  return {
    busy: busy(a, b),
    freeMem: freemem(),
    claudeChildren: slots
      .flatMap((s) => s.session?.children ?? [])
      .filter((child) => alive(child.pid)).length,
    otherControllers: slots.filter(
      (s) => s.pid !== null && !s.session?.inFlight.some((e) => e.jobId === jobId),
    ).length,
    otherChildRepos: otherChildRepos(store, jobId, slots),
  };
}

/**
 * Sample the start: sleep `sampleMs` once (the only delay this adds). The returned `end()` takes
 * the busy fraction from the end of that sample to now, without sleeping again.
 */
export function startLoad(store: Store, jobId: string, sampleMs: number): { end(): RunLoad } {
  const t0 = times();
  if (sampleMs > 0) sleep(sampleMs);
  const t1 = times();
  const start = point(store, jobId, t0, t1);
  return {
    end: () => ({
      cpus: Math.max(1, cpus().length),
      start,
      end: point(store, jobId, t1, times()),
    }),
  };
}
