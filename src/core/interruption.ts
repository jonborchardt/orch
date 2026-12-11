/**
 * Recovery cost (docs/metrics.md "Recovery"): each interruption of a controller run with the jobs
 * it affected, the stage time redone, the jobs that duplicated a cancelled one, and what continued
 * the run. Pure, from the session log lines and job facts the caller passes. Nothing is
 * estimated: what was not recorded is null (`unknown`), never 0.
 */
import type { SlotRuns } from './liveness.ts';

export type InterruptionKind = 'stop' | 'kill' | 'rebuild' | 'limit' | 'limit-wait' | 'other';
export const INTERRUPTION_KINDS: readonly InterruptionKind[] = [
  'stop',
  'kill',
  'rebuild',
  'limit',
  'limit-wait',
  'other',
];

/** An `end` coded `finished` or `discarded` interrupts nothing; any code not listed is `other`. */
const END_KINDS: Record<string, InterruptionKind> = {
  stopped: 'stop',
  // A machine that went down is recorded exactly as a killed controller.
  interrupted: 'kill',
  'orch-rebuilt': 'rebuild',
  'usage-limit': 'limit',
  'api-unreachable': 'limit',
};
const NOT_INTERRUPTIONS = ['finished', 'discarded'];

/** Whether a stop code is a Claude limit (`END_KINDS` kind `limit`). */
export const isLimitCode = (code: unknown): boolean =>
  typeof code === 'string' && END_KINDS[code] === 'limit';
/**
 * The waits that hold a job up and are waited out by the controller itself. Not `checkout`: that
 * wait comes before the ticket has a job, so it interrupts no work (docs/metrics.md).
 */
const LIMIT_WAITS = ['limit', 'rate', 'outage', 'probe'];

export interface JobFacts {
  id: string;
  ticketId: number | null;
  createdAt: number;
  /** Null while unfinished. */
  finishedAt: number | null;
  cancelled: boolean;
  /** It has a verified merge. */
  merged: boolean;
  visits: readonly { startedAt: string; endedAt: string | null; endedBy: string | null }[];
}

export interface Interruption {
  kind: InterruptionKind;
  /** The `end` entry's code, or the wait's kind for a `limit-wait`. */
  code: string | null;
  slot: string | null;
  session: string | null;
  at: string;
  /** The affected jobs; null when the run's `take` lines are not covered. */
  jobs: string[] | null;
  /** The slot's next `start` or `resume`, `controller` for a wait it waited out; null for none yet. */
  continuedBy: 'start' | 'resume' | 'controller' | null;
  gapMs: number | null;
  /** Session log entries up to and including that opening, less `interrupted` ends. */
  commands: number | null;
  /** Jobs created after it for the ticket of an affected job that was cancelled. */
  duplicated: number | null;
  /** Stage time redone: the affected jobs' visits open at it that ended in `job.interrupted`. */
  lostMs: number | null;
}

/** The time of the visit of `job` open at `at` when it was redone, 0 when it went on; null while open. */
function lost(job: JobFacts | undefined, at: number): number | null {
  if (job === undefined) return null;
  const open = job.visits.find(
    (v) => Date.parse(v.startedAt) <= at && (v.endedAt === null || Date.parse(v.endedAt) > at),
  );
  if (open === undefined) return 0;
  if (open.endedAt === null) return null;
  return open.endedBy === 'job.interrupted' ? at - Date.parse(open.startedAt) : 0;
}

function duplicated(
  job: JobFacts | undefined,
  at: number,
  jobs: readonly JobFacts[],
): number | null {
  if (job === undefined || job.finishedAt === null) return null;
  if (job.merged || !job.cancelled || job.ticketId === null) return 0;
  return jobs.filter((j) => j.ticketId === job.ticketId && j.createdAt > at).length;
}

/** The sum of `xs`; null when any is. */
const whole = (xs: readonly (number | null)[]): number | null =>
  xs.includes(null) ? null : (xs as number[]).reduce((a, b) => a + b, 0);

/** The interruptions of the slots' runs at an instant in `[lo, hi)`, oldest first. */
export function interruptions(
  slots: readonly SlotRuns[],
  jobs: readonly JobFacts[],
  lo: number,
  hi: number,
): Interruption[] {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const cost = (ids: string[] | null, at: number) => ({
    jobs: ids,
    lostMs: ids === null ? null : whole(ids.map((id) => lost(byId.get(id), at))),
    duplicated: ids === null ? null : whole(ids.map((id) => duplicated(byId.get(id), at, jobs))),
  });
  const inWindow = (at: number) => at >= lo && at < hi;
  const out: Interruption[] = [];
  for (const { slot, entries, runs } of slots) {
    for (const run of runs) {
      const session = run.open.session;
      for (const l of run.evidence) {
        if (l.kind !== 'wait' || l.phase !== 'end' || l.outcome !== 'elapsed') continue;
        if (!LIMIT_WAITS.includes(l.wait ?? '')) continue;
        const at = Date.parse(l.startedAt ?? l.at);
        if (!inWindow(at)) continue;
        out.push({
          kind: 'limit-wait',
          code: l.wait ?? null,
          slot,
          session,
          at: new Date(at).toISOString(),
          ...cost(typeof l.job === 'string' ? [l.job] : [], at),
          continuedBy: 'controller',
          gapMs: Date.parse(l.at) - at,
          commands: 0,
        });
      }

      const { end, endIndex } = run;
      if (end === null || endIndex === null || NOT_INTERRUPTIONS.includes(end.code ?? '')) continue;
      const at = Date.parse(end.at);
      if (!inWindow(at)) continue;
      const taken = new Set(
        run.evidence.flatMap((l) =>
          l.kind === 'take' && typeof l.ticket === 'number' ? [l.ticket] : [],
        ),
      );
      const affected = jobs
        .filter(
          (j) =>
            j.ticketId !== null &&
            taken.has(j.ticketId) &&
            j.createdAt <= at &&
            (j.finishedAt === null || j.finishedAt > at),
        )
        .map((j) => j.id)
        .sort();
      const after = entries.slice(endIndex + 1);
      const opening = after.findIndex((e) => e.kind !== 'end');
      const next = after[opening];
      out.push({
        kind: END_KINDS[end.code ?? ''] ?? 'other',
        code: end.code ?? null,
        slot,
        session,
        at: end.at,
        ...cost(run.covered ? affected : null, at),
        continuedBy: next?.kind === 'start' || next?.kind === 'resume' ? next.kind : null,
        gapMs: next === undefined ? null : Date.parse(next.at) - at,
        commands:
          next === undefined
            ? null
            : after.slice(0, opening + 1).filter((e) => e.code !== 'interrupted').length,
      });
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export interface RecoveryTotals {
  count: number;
  byKind: Partial<Record<InterruptionKind, number>>;
  /** The sum over the `n` of `of` interruptions whose lost work is known; null when `n` is 0. */
  lost: { ms: number | null; n: number; of: number };
  duplicated: { jobs: number | null; n: number; of: number };
  /** Over the interruptions something continued; null when nothing did. */
  maxCommands: number | null;
}

export function recoveryTotals(rows: readonly Interruption[]): RecoveryTotals {
  const byKind: RecoveryTotals['byKind'] = {};
  for (const r of rows) byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
  const known = (xs: readonly (number | null)[]) => xs.filter((x) => x !== null);
  const sum = (xs: readonly number[]) => (xs.length === 0 ? null : whole(xs));
  const lostMs = known(rows.map((r) => r.lostMs));
  const dup = known(rows.map((r) => r.duplicated));
  const commands = known(rows.map((r) => r.commands));
  return {
    count: rows.length,
    byKind,
    lost: { ms: sum(lostMs), n: lostMs.length, of: rows.length },
    duplicated: { jobs: sum(dup), n: dup.length, of: rows.length },
    maxCommands: commands.length === 0 ? null : Math.max(...commands),
  };
}
