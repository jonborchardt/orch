/**
 * The overlap record of a delivered job (ticket 0290, docs/ci-overlap.md step 6): what it cost a
 * job that other jobs of its repository merged while it was under way. Pure: `mergeJob` reads the
 * store and Git and `recordMerge` writes the result as a `job.overlap` event. Evidence only;
 * nothing decides from it.
 */

/** A verified merge of another job of the same repository, with when it was recorded. */
export interface OtherMerge {
  jobId: string;
  ticketId: number | null;
  mergeCommit: string;
  at: string;
}

const OVERLAP_INTEGRATIONS = ['none', 'clean', 'material', 'conflict'] as const;
export type OverlapIntegration = (typeof OVERLAP_INTEGRATIONS)[number];

export interface OverlapRecord {
  /** The merges recorded under the job, oldest first. */
  merges: Omit<OtherMerge, 'at'>[];
  /** Files both this job and those merges changed; null when Git could not say. */
  files: string[] | null;
  /** The worst outcome of the job's base integrations after the first of those merges. */
  integration: OverlapIntegration;
  /** A stage was repeated after it: a rework for a material base merge, or a reopen. */
  repeated: boolean;
}

export interface OverlapFacts {
  job: { id: string; createdAt: string };
  /** Verified merges of the job's repository (its own are ignored). */
  merges: readonly OtherMerge[];
  integrations: readonly {
    startedAt: string;
    status: string;
    material: readonly string[] | null;
  }[];
  events: readonly { type: string; createdAt: string; payload: Record<string, unknown> }[];
}

/** The other jobs' merges recorded after the job was created, oldest first. */
export function mergedUnder(f: Pick<OverlapFacts, 'job' | 'merges'>): OtherMerge[] {
  return f.merges
    .filter((m) => m.jobId !== f.job.id && m.at > f.job.createdAt)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** The files in `mine` that any of `theirs` also names; null when any list is unreadable. */
export function sharedFiles(
  mine: readonly string[] | null,
  theirs: readonly (readonly string[] | null)[],
): string[] | null {
  if (mine === null || theirs.includes(null)) return null;
  const other = new Set(theirs.flat());
  return mine.filter((f) => other.has(f)).sort();
}

/**
 * The record for a job being delivered now, given the file lists read from Git; null when no
 * other job merged under it. Timestamps are the store's ISO strings, compared as text.
 */
export function overlapRecord(
  f: OverlapFacts,
  mine: readonly string[] | null,
  theirs: readonly (readonly string[] | null)[],
): OverlapRecord | null {
  const under = mergedUnder(f);
  const [first] = under;
  if (first === undefined) return null;
  const rank = (i: OverlapFacts['integrations'][number]): number =>
    i.startedAt < first.at
      ? 0
      : i.status === 'conflict'
        ? 3
        : i.status !== 'merged'
          ? 0
          : (i.material ?? []).length > 0
            ? 2
            : 1;
  return {
    merges: under.map(({ jobId, ticketId, mergeCommit }) => ({ jobId, ticketId, mergeCommit })),
    files: sharedFiles(mine, theirs),
    integration: OVERLAP_INTEGRATIONS[Math.max(0, ...f.integrations.map(rank))] ?? 'none',
    repeated: f.events.some(
      (e) =>
        e.createdAt >= first.at &&
        // A reopen for a rejected acceptance item is a person's call, not a base move.
        ((e.type === 'job.reopened' && e.payload['kind'] !== 'rejected') ||
          (e.type === 'job.reworked' && e.payload['integration'] === true)),
    ),
  };
}
