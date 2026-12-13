/**
 * Reads the overlap record of a job being delivered (ticket 0290, core/overlap.ts) from the store
 * and the job's worktree, for `mergeJob` to hand to `recordMerge`. Local Git is evidence here and
 * has no say in whether a PR merges, which is why this is not in merge.ts.
 */
import { mergedUnder, type OverlapRecord, overlapRecord } from '../core/overlap.ts';
import { baseRef } from '../git/repo.ts';
import { tryGit } from '../git/run.ts';
import { namesBetween } from '../git/worktree.ts';
import type { Store } from '../storage/client.ts';
import { eventsOfTypes } from '../storage/events.ts';
import { type ConfirmedMerge, verifiedMerges } from '../storage/jobs.ts';
import type { Job } from '../storage/schema.ts';
import { listIntegrations } from '../storage/verification.ts';

/**
 * The job's overlap record (core/overlap.ts) when other jobs of its repository merged under it,
 * read before the record and the worktree's removal: its files are `merge-base(head, base)..head`
 * and each other merge's are `mergeCommit^1..mergeCommit`, read in the job's worktree. Never fails
 * a merge: a Git read that fails leaves `files` null, and any other failure leaves no record.
 */
export function overlapOf(store: Store, job: Job, m: ConfirmedMerge): OverlapRecord | null {
  const head = m.head;
  if (!m.verified || head === null) return null;
  try {
    const facts = {
      job,
      merges: verifiedMerges(store.db, job.repo),
      integrations: listIntegrations(store.db, job.id),
      events: eventsOfTypes(store.db, job.id, ['job.reworked', 'job.reopened']),
    };
    const under = mergedUnder(facts);
    if (under.length === 0) return null;
    const cwd = job.worktreePath ?? job.repoPath;
    const names = (from: string | undefined, to: string): string[] | null =>
      from === undefined ? null : namesBetween(cwd, from, to);
    // The base's tip as GitHub merged onto it, which a later fetch cannot move; else the base ref.
    const base =
      (m.baseSha === null ? undefined : tryGit(cwd, 'merge-base', head, m.baseSha)) ??
      forkPoint(cwd, job.baseBranch, head);
    return overlapRecord(
      facts,
      names(base, head),
      under.map((u) => names(`${u.mergeCommit}^1`, u.mergeCommit)),
    );
  } catch {
    return null;
  }
}

/** Where `head` left the base branch (`origin/<branch>`, else the local one); undefined when Git cannot say. */
function forkPoint(cwd: string, baseBranch: string, head: string): string | undefined {
  const ref = baseRef(cwd, baseBranch);
  return ref === undefined ? undefined : tryGit(cwd, 'merge-base', head, ref);
}

/**
 * The repository paths a job in flight has changed so far: `merge-base(HEAD, base)..HEAD` in its
 * worktree, the read `overlapOf` makes at delivery. For the admission preference only
 * (`preferIndependent`): never throws, and a job without a worktree or a read that fails names
 * no file.
 */
export function changedFiles(job: Pick<Job, 'worktreePath' | 'baseBranch'>): string[] {
  const cwd = job.worktreePath;
  if (cwd === null) return [];
  try {
    const base = forkPoint(cwd, job.baseBranch, 'HEAD');
    return (base === undefined ? null : namesBetween(cwd, base, 'HEAD')) ?? [];
  } catch {
    return [];
  }
}
