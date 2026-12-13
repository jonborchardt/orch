/**
 * A read-through memo for the dashboard's read paths (decision
 * 2026-12-13-dashboard-read-caches): a value computed on a request is reused for `ttlMs`, at most
 * `max` keys at a time (the oldest is dropped first). Filled only by `get`, never by a timer; a
 * compute that throws stores nothing, and `keep` decides which values may be stored at all.
 */
export interface Memo {
  get<V>(key: string, compute: () => V): V;
}

/** `compute` through `memo` when the caller passed one (only the dashboard does), else fresh. */
export function through<V>(memo: Memo | undefined, key: string, compute: () => V): V {
  return memo === undefined ? compute() : memo.get(key, compute);
}

export function ttlMemo(
  ttlMs: number,
  max: number,
  now: () => number = Date.now,
  keep: (value: unknown) => boolean = () => true,
): Memo {
  const entries = new Map<string, { until: number; value: unknown }>();
  return {
    get<V>(key: string, compute: () => V): V {
      const hit = entries.get(key);
      if (hit !== undefined && now() < hit.until) return hit.value as V;
      entries.delete(key);
      const value = compute();
      if (keep(value)) {
        entries.set(key, { until: now() + ttlMs, value });
        const oldest = entries.keys().next().value;
        if (entries.size > max && oldest !== undefined) entries.delete(oldest);
      }
      return value;
    },
  };
}
