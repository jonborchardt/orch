/** Small statistics over recorded times, shared by the dashboard read models and `orch metrics`. */
import type { Event, Job } from '../storage/schema.ts';

/** When a finished job finished: `completedAt`, else its newest terminal event, never the poll time. */
export function terminalAt(job: Job, events: Map<string, Event>): string | null {
  if (job.completedAt) return job.completedAt;
  const times = ['job.completed', 'job.cancelled'].flatMap((t) => events.get(t)?.createdAt ?? []);
  return times.sort().at(-1) ?? null;
}

/** Wall-clock milliseconds, or null when the end is unknown or the span is unparseable or negative. */
export function span(from: string, to: string | null): number | null {
  const ms = to === null ? NaN : Date.parse(to) - Date.parse(from);
  return Number.isNaN(ms) || ms < 0 ? null : ms;
}

/** Median of the values, or null for none. */
export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? null) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

/** Nearest-rank percentile: the `ceil(q n)`-th smallest value, or null for none. */
function nearestRank(xs: readonly number[], q: number): number | null {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.ceil(q * s.length) - 1] ?? null;
}

/** Nearest-rank 90th percentile: the `ceil(0.9 n)`-th smallest value, or null for none. */
export const p90 = (xs: readonly number[]): number | null => nearestRank(xs, 0.9);

/** Nearest-rank 70th percentile: the `ceil(0.7 n)`-th smallest value, or null for none. */
export const p70 = (xs: readonly number[]): number | null => nearestRank(xs, 0.7);
