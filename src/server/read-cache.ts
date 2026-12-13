/**
 * The dashboard's read caches (ticket 0488, decision 2026-12-13-dashboard-read-caches): one set
 * per `orch ui` server, so a polled GET does not start Git (or `gh`) on every request. Each is
 * filled by a request, never by a timer, and only the GET handlers in `src/server/` read it: every
 * POST, gate, merge, and controller decision asks Git fresh. A one-shot CLI command never has one.
 */
import { type Memo, ttlMemo } from '../core/memo.ts';
import { acceptanceDiff } from '../ops/acceptance.ts';
import { policyDrift } from '../ops/actions.ts';
import { installRoot } from '../core/paths.ts';
import { buildStamp, type InstallBuild, installBuild } from '../ops/install-build.ts';
import { buildReceipt } from '../ops/receipt.ts';
import { repoSlots } from '../ops/repo.ts';
import { type CheckoutLookup, checkoutLookupCache } from '../ops/tickets.ts';
import { acceptanceEntries, getJob } from '../storage/jobs.ts';
import type { Job } from '../storage/schema.ts';

/** The header's build line: the install checkout changes only on a pull or a rebuild. */
export const INSTALL_BUILD_TTL_MS = 60_000;
/** A job's Git reads (worktree, conflicts, review policy, merge history, acceptance diff). */
export const JOB_READ_TTL_MS = 10_000;
/** A repository's Git and GitHub reads (Repos tab checkout and readiness, Merge dialog grade). */
export const REPO_READ_TTL_MS = 30_000;
/** Keys per cache; the oldest is dropped first. */
export const READ_CACHE_MAX = 256;
/**
 * The board's database reads, pinned by the database's version (`Store.dataVersion`), so no
 * lifetime: a key per board filter (all jobs, or one repository), the oldest dropped first.
 */
export const BOARD_READ_MAX = 8;

export interface ReadCaches {
  /** `commonGitDirWithin` remembering a found checkout (`checkoutLookupCache`). */
  lookup: CheckoutLookup;
  /** `installBuild`, until `INSTALL_BUILD_TTL_MS` passes or `buildStamp` changes. */
  installBuild: (root?: string) => InstallBuild | null;
  /** `repoSlots` for `metrics`, per set of identities. */
  repoSlots: typeof repoSlots;
  /** `buildReceipt` for a ticket page, per job row. */
  receipt: typeof buildReceipt;
  /** `policyDrift` (the job's plan, from Git) for Home and the runner's waiting jobs, per job row. */
  drift: typeof policyDrift;
  /** An acceptance document's diff against the merge base, per job, item, and registered head. */
  acceptanceDiff: typeof acceptanceDiff;
  /** `board`'s database reads, per filter and database version. */
  board: Memo;
  /** Per-job reads, keyed by the job row's id, revision, and update time. */
  job: Memo;
  /**
   * Per-repository reads. The metrics' slots are keyed by identities only: a checkout recorded
   * since is shown within `REPO_READ_TTL_MS`.
   */
  repo: Memo;
}

/** The key of a job's cached reads: any change to its row is a miss. */
export const jobKey = (kind: string, job: Pick<Job, 'id' | 'revision' | 'updatedAt'>): string =>
  `${kind}\0${job.id}\0${String(job.revision)}\0${job.updatedAt}`;

export function readCaches(now: () => number = Date.now): ReadCaches {
  const build = ttlMemo(INSTALL_BUILD_TTL_MS, READ_CACHE_MAX, now);
  const job = ttlMemo(JOB_READ_TTL_MS, READ_CACHE_MAX, now);
  const repo = ttlMemo(REPO_READ_TTL_MS, READ_CACHE_MAX, now);
  return {
    lookup: checkoutLookupCache(now),
    // The stamp is a file read, no Git: a rebuild changes the key, so it is a miss at once.
    installBuild: (root = installRoot()) =>
      build.get(`${root}\0${buildStamp(root) ?? ''}`, () => installBuild(root)),
    repoSlots: (rows, identities) =>
      repo.get(`slots\0${identities.join('\0')}`, () => repoSlots(rows, identities)),
    receipt: (store, j) => job.get(jobKey('receipt', j), () => buildReceipt(store, j)),
    drift: (store, j) => job.get(jobKey('drift', j), () => policyDrift(store, j)),
    acceptanceDiff: (store, id, item) => {
      // A document registered again at a new head is a miss: its diff is the new head's.
      const head = acceptanceEntries(store.db, getJob(store.db, id)).find((e) => e.id === item)
        ?.files[0]?.head;
      return job.get(`acceptance-diff\0${id}\0${item}\0${head ?? ''}`, () =>
        acceptanceDiff(store, id, item),
      );
    },
    board: ttlMemo(Infinity, BOARD_READ_MAX, now),
    job,
    repo,
  };
}
