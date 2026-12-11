/**
 * What sent a job back, for each of its repeat visits (docs/metrics.md "Repeat visits by cause").
 * Pure, from one job's events (in id order), the repeat flags `metrics()` computed for its visits,
 * and its `integrations` rows. Send-backs open a chain that later repeats inherit; restarts (the
 * same stage started again after its visit failed or was interrupted) claim only the visit they
 * restart, unless a send-back also came before it, which they then replace as the chain's opener.
 */
import { FLAKY_EVENT } from '../core/flake.ts';
import { isLimitCode } from '../core/interruption.ts';
import type { Event, Integration } from '../storage/schema.ts';
import { RUNNER_SESSION } from './run.ts';
import { ENDS } from './usage.ts';

export const UNKNOWN_CAUSE = 'unknown';

const at = (s: string) => Date.parse(s);

/** The latest integration row started inside `[from, to]`, by timestamp, decides a base rework. */
function baseRework(rows: readonly Integration[], from: string, to: string): string {
  const row = rows.findLast((r) => at(r.startedAt) >= at(from) && at(r.startedAt) <= at(to));
  if (row?.status === 'conflict') return 'base:conflict';
  if (row?.status === 'merged' && (row.material?.length ?? 0) > 0) return 'base:material';
  return 'base:merge';
}

/** The cause `e` sends the job back for, or null when it is no send-back. */
function sendBack(
  e: Event,
  next: string | undefined,
  since: string,
  rows: readonly Integration[],
): string | null {
  const p = e.payload;
  switch (e.type) {
    case 'stage.completed': {
      if (p['stage'] !== 'review' || p['proceededAtLimit'] === true) return null;
      const by = p['changesRequestedBy'];
      if (Array.isArray(by) && by.length > 0) {
        return by.length === 1 ? `review:${String(by[0])}` : 'review:several';
      }
      if (typeof p['blocking'] === 'number' && p['blocking'] > 0) return 'review:consolidated';
      const unrecorded = by === undefined && p['blocking'] === undefined && next === 'build';
      return unrecorded ? 'review:unrecorded' : null;
    }
    case 'job.reworked':
      if (p['integration'] === true) return baseRework(rows, since, e.createdAt);
      if (p['from'] === 'approve') return 'approve:scope-gap';
      return p['from'] === 'ci' ? 'ci-repair' : UNKNOWN_CAUSE;
    case 'job.reopened': {
      const kind = p['kind'];
      if (kind === 'rejected') return 'person';
      if (kind === undefined || kind === null) return 'base:move';
      return kind === 'expected' || kind === 'external' ? `base:${kind}` : UNKNOWN_CAUSE;
    }
    case 'job.resumed':
      if (p['to'] === undefined) return null;
      return e.actor === RUNNER_SESSION ? UNKNOWN_CAUSE : 'person';
    default:
      return null;
  }
}

function stopCause(code: unknown): string {
  if (code === 'orch-rebuilt') return 'interruption:orch-rebuilt';
  return isLimitCode(code) ? 'interruption:limit' : 'interruption:stop';
}

/**
 * The visit started at `next` against the same stage's visit started at `prev`: undefined when it
 * is no restart (that visit completed or was reworked), its cause, or null for a restart no rule
 * explains. Evidence counts only inside the earlier visit, before its end.
 */
function restart(
  events: readonly Event[],
  prev: number,
  next: number,
  flaky: ReadonlySet<number>,
): string | null | undefined {
  const endIdx = events.findIndex((e, i) => i > prev && ENDS.has(e.type));
  const end = endIdx !== -1 && endIdx < next ? events[endIdx] : undefined;
  if (end?.type === 'stage.completed' || end?.type === 'job.reworked') return undefined;
  const inside = events.slice(prev + 1, end === undefined ? next : endIdx);
  const stop = inside.findLast((e) => e.type === 'runner.stopped');
  if (stop !== undefined) return stopCause(stop.payload['code']);
  if (end === undefined || end.type === 'job.interrupted') return 'interruption:other';
  if (end.type !== 'stage.failed') return null;
  const run = inside.findLast((e) => e.type === 'verification.completed');
  if (run?.payload['status'] !== 'failed') return null;
  return flaky.has(Number(run.payload['runId'])) ? 'verification:flaky' : 'verification:failed';
}

/** One entry per `stage.started` (as `visits()`): the cause of a repeat, null for any other visit. */
export function repeatCauses(
  events: readonly Event[],
  repeat: readonly boolean[],
  rows: readonly Integration[],
): (string | null)[] {
  const starts = events.flatMap((e, i) => (e.type === 'stage.started' ? [i] : []));
  const flaky = new Set(
    events.filter((e) => e.type === FLAKY_EVENT).map((e) => Number(e.payload['runId'])),
  );
  let opener: string | null = null;
  return starts.map((s, k) => {
    const named = events[s]?.payload['stage'];
    const stage = typeof named === 'string' ? named : undefined;
    const prev = starts[k - 1];
    let sent: string | null = null;
    let restarted: string | null | undefined;
    if (prev !== undefined) {
      const since = events[prev]?.createdAt ?? '';
      for (const e of events.slice(prev + 1, s)) sent = sendBack(e, stage, since, rows) ?? sent;
      if (events[prev]?.payload['stage'] === stage) restarted = restart(events, prev, s, flaky);
    }
    let cause: string;
    if (typeof restarted === 'string') {
      cause = restarted;
      if (sent !== null) opener = restarted;
    } else if (sent !== null) {
      cause = sent;
      opener = sent;
    } else {
      cause = restarted === null ? UNKNOWN_CAUSE : (opener ?? UNKNOWN_CAUSE);
    }
    return repeat[k] === true ? cause : null;
  });
}
