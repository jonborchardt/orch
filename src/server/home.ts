/**
 * Read models for Home and the Repos tab (ticket 0258): what waits for a person across every
 * repository, and one row per known repository. Display only; every rule is an existing one in
 * `ops/` or `core/`, and nothing here writes.
 */
import { through } from '../core/memo.ts';
import { loadConfig } from '../ops/factory.ts';
import { checkReadiness } from '../ops/init.ts';
import { needsYou } from '../ops/needs.ts';
import { mergeAuthorized } from '../ops/merge.ts';
import {
  jobCheckoutStatuses,
  jobRepository,
  repoCheckout,
  repoScope,
  scopesOverlap,
} from '../ops/repo.ts';
import { runnerSlots } from '../ops/runner-state.ts';
import { listTickets, REPO_CHECK_BUDGET_MS } from '../ops/tickets.ts';
import type { Store } from '../storage/client.ts';
import { eventsByJob } from '../storage/events.ts';
import { listJobs } from '../storage/jobs.ts';
import { pausedRepos } from '../storage/tickets.ts';
import { listRuns } from '../storage/verification.ts';
import { board } from './api.ts';
import type { ReadCaches } from './read-cache.ts';
import type { HomeView, RepoRow, ReposOverview } from './types.ts';

/** Home: what waits for a person (`needsYou`, the same list `orch status` prints). */
export function home(store: Store, dashboardStale: boolean, caches?: ReadCaches): HomeView {
  // A job's policy drift runs its plan (Git): reused for JOB_READ_TTL_MS with the server's caches.
  return {
    needs: needsYou(store, { drift: caches?.drift, lookup: caches?.lookup }),
    dashboardStale,
  };
}

const WEEK_MS = 7 * 86_400_000;

/** A checkout's readiness for the factory, as dispatch judges it. */
const readinessOf = (repo: { root: string; currentBranch: string }) =>
  checkReadiness(repo.root, undefined, repo.currentBranch, repo.root, repo.currentBranch);

/**
 * One row's checkout, controller scope, and readiness. Without a `jobCheckouts` entry the
 * readiness is the recorded checkout's, reusing what `repoCheckout` resolved. With one it is the
 * job checkout's, since ticket jobs are created there: null when the entry is refused, never the
 * recorded checkout's. A checkout that stops answering Git makes only its own row say so; the
 * other rows are still read.
 */
function readCheckout(
  recorded: Parameters<typeof repoCheckout>[0],
  identity: string,
  jobCheckout: string | undefined,
) {
  const own = jobCheckout === undefined;
  const row = recordedCheckout(recorded, identity, own);
  if (own) return { ...row, jobCheckout: null };
  const [status] = jobCheckoutStatuses({ [identity]: jobCheckout }, REPO_CHECK_BUDGET_MS);
  const shown = { path: jobCheckout, refused: status?.refused ?? null };
  if (shown.refused !== null) return { ...row, jobCheckout: shown };
  try {
    return { ...row, jobCheckout: shown, readiness: readinessOf(jobRepository(jobCheckout).repo) };
  } catch (err) {
    const refused = `did not answer Git: ${err instanceof Error ? err.message : String(err)}`;
    return { ...row, jobCheckout: { ...shown, refused } };
  }
}

/** The recorded checkout and its scope; its readiness only when `withReadiness`, else null. */
function recordedCheckout(
  recorded: Parameters<typeof repoCheckout>[0],
  identity: string,
  withReadiness: boolean,
) {
  try {
    const { checkout, reason, repo, scope } = repoCheckout(recorded, identity);
    return {
      checkout,
      reason,
      scope,
      readiness: repo === null || !withReadiness ? null : readinessOf(repo),
    };
  } catch (err) {
    return {
      checkout: null,
      reason: `its checkout did not answer Git: ${err instanceof Error ? err.message : String(err)}`,
      scope: repoScope(identity, null),
      readiness: null,
    };
  }
}

/**
 * The Repos tab: one row per repository identity among tickets, jobs, `mergeRepos`,
 * `jobCheckouts`, and paused repositories (so a paused one can always be resumed). Runs Git
 * for each repository (checkout, scope, readiness), so it is read on demand, never polled.
 */
export function reposOverview(store: Store, at = Date.now(), caches?: ReadCaches): ReposOverview {
  const config = loadConfig(store);
  const tickets = listTickets(store, {}, { lookup: caches?.lookup }).tickets;
  const jobs = listJobs(store.db);
  const recorded = [...tickets, ...jobs];
  const paused = pausedRepos(store.db);
  const identities = [
    ...new Set([
      ...tickets.map((t) => t.repo),
      ...jobs.map((j) => j.repo),
      ...config.mergeRepos,
      ...Object.keys(config.jobCheckouts),
      ...paused,
    ]),
  ].sort();
  const boardRows = board(store, {}, caches);
  const slots = runnerSlots(store.paths).flatMap((s) =>
    s.key === undefined ? [] : [{ key: s.key, commonDir: s.commonDir }],
  );
  const cutoff = at - WEEK_MS;
  // Runs and flaky events are filtered by their own time: a stalled job's still count.
  const flakyOf = eventsByJob(
    store.db,
    jobs.map((j) => j.id),
    ['verification.flaky'],
  );

  const rows = identities.map((identity): RepoRow => {
    // Each checkout's Git reads are reused for REPO_READ_TTL_MS with the server's caches.
    const { checkout, reason, scope, readiness, jobCheckout } = through(
      caches?.repo,
      `checkout:${identity}`,
      () => readCheckout(recorded, identity, config.jobCheckouts[identity]),
    );
    const slotKeys =
      scope === null
        ? []
        : [
            ...new Set([
              scope.key,
              ...slots.filter((s) => scopesOverlap(scope, s)).map((s) => s.key),
            ]),
          ];
    const mine = tickets.filter((t) => t.repo === identity);
    let flaky = 0;
    let runs = 0;
    for (const j of jobs.filter((x) => x.repo === identity)) {
      flaky += (flakyOf.get(j.id) ?? []).filter((e) => Date.parse(e.createdAt) >= cutoff).length;
      runs += listRuns(store.db, j.id).filter(
        (r) => r.completedAt !== null && Date.parse(r.completedAt) >= cutoff,
      ).length;
    }
    return {
      identity,
      checkout,
      checkoutReason: reason,
      jobCheckout,
      slotKeys,
      tickets: {
        ready: mine.filter((t) => t.ready).length,
        inProgress: mine.filter((t) => t.status === 'in-progress').length,
        blocked: mine.filter((t) => t.status === 'open' && !t.ready).length,
      },
      prs: boardRows
        .filter(
          (r) =>
            r.repo === identity &&
            r.archivedAt === null &&
            r.pr.phase !== 'no-pr' &&
            r.pr.state !== 'merged' &&
            r.pr.state !== 'closed',
        )
        .map((r) => ({ jobId: r.id, title: r.title, url: r.pr.url, phase: r.pr.phase, ci: r.ci })),
      readiness:
        readiness === null
          ? null
          : {
              status: readiness.status,
              ready: readiness.ready,
              detail: readiness.detail,
              next: readiness.next,
            },
      autoMerge: mergeAuthorized(store, identity),
      paused: paused.has(identity),
      flake: { flaky, runs },
    };
  });
  return { rows };
}
