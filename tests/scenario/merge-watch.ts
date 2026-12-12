/**
 * How production's `mergeJob` reaches the session watch's `merge` wrapper (I14, ticket 0482).
 * `mergeJob` is a static import in src/ops/run.ts, so a scenario test file that checks I14 mocks
 * src/ops/merge.ts and delegates to the original:
 *
 *   vi.mock('../../src/ops/merge.ts', async (original) =>
 *     (await import('./merge-watch.ts')).watchedMerge(await original()));
 *
 * `scenario()` points `mergeWatch.wrap` at its watch. This module imports nothing from `src/`:
 * the mock's factory loads it while src/ops/merge.ts is being replaced.
 */
type Fn = (...args: never[]) => unknown;

export const mergeWatch: { wrap: (<F extends Fn>(inner: F) => F) | null } = { wrap: null };

/** The module with its `mergeJob` going through the newest scenario's watch, then the original. */
export function watchedMerge<M extends { mergeJob: Fn }>(real: M): M {
  const mergeJob = (...args: Parameters<M['mergeJob']>) =>
    (mergeWatch.wrap?.(real.mergeJob) ?? real.mergeJob)(...args);
  return { ...real, mergeJob };
}
