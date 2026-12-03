/**
 * The machine load a verification run ran under (decision 2026-11-29-verification-wait-and-load):
 * evidence on `verification.completed`, read from Node's `os` and the controller slots. Nothing
 * may decide from it.
 */
import { cpus, freemem } from 'node:os';

import type { RuntimePaths } from '../core/paths.ts';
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

function point(paths: RuntimePaths, jobId: string, a: Times, b: Times): LoadPoint {
  const slots = runnerSlots(paths);
  return {
    busy: busy(a, b),
    freeMem: freemem(),
    claudeChildren: slots.filter((s) => s.session?.child && alive(s.session.child.pid)).length,
    otherControllers: slots.filter(
      (s) => s.pid !== null && !s.session?.inFlight.some((e) => e.jobId === jobId),
    ).length,
  };
}

/**
 * Sample the start: sleep `sampleMs` once (the only delay this adds). The returned `end()` takes
 * the busy fraction from the end of that sample to now, without sleeping again.
 */
export function startLoad(
  paths: RuntimePaths,
  jobId: string,
  sampleMs: number,
): { end(): RunLoad } {
  const t0 = times();
  if (sampleMs > 0) sleep(sampleMs);
  const t1 = times();
  const start = point(paths, jobId, t0, t1);
  return {
    end: () => ({
      cpus: Math.max(1, cpus().length),
      start,
      end: point(paths, jobId, t1, times()),
    }),
  };
}
