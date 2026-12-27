/**
 * Read models for Home and the Repos tab (ticket 0258): what waits for a person across every
 * repository, and one row per known repository. Display only; every rule is an existing one in
 * `ops/` or `core/`, and nothing here writes.
 */
import { awaitingStep, awaitingText, unaccepted } from '../core/acceptance.ts';
import { through } from '../core/memo.ts';
import { ticketKey } from '../core/tickets.ts';
import { personMergeStep, TERMINAL_STATUSES } from '../core/workflow.ts';
import { choiceLinks, needsHuman, policyDrift } from '../ops/actions.ts';
import { loadConfig } from '../ops/factory.ts';
import { checkReadiness } from '../ops/init.ts';
import { mergeAuthorized } from '../ops/merge.ts';
import {
  jobCheckoutStatuses,
  jobRepository,
  repoCheckout,
  repoScope,
  scopesOverlap,
} from '../ops/repo.ts';
import { runnerSlots } from '../ops/runner-state.ts';
import { finishOptions, listTickets, REPO_CHECK_BUDGET_MS, ticketFinish } from '../ops/tickets.ts';
import type { Store } from '../storage/client.ts';
import { eventsByJob, latestEventsByJob } from '../storage/events.ts';
import { acceptanceEntries, listJobs } from '../storage/jobs.ts';
import { pausedRepos } from '../storage/tickets.ts';
import { listRuns } from '../storage/verification.ts';
import { board } from './api.ts';
import type { ReadCaches } from './read-cache.ts';
import type { HomeView, NeedsItem, RepoRow, ReposOverview } from './types.ts';

const jobHref = (id: string) => `#/jobs/${id}`;

/**
 * Home's Needs you list, in this order, each job once: needs-human jobs with their choices,
 * completed jobs whose acceptance items wait for a person, completed jobs whose PR only a person may merge, jobs waiting on an accepted policy, then
 * in-progress tickets no job is working on.
 */
export function home(store: Store, dashboardStale: boolean, caches?: ReadCaches): HomeView {
  // A job's policy drift runs its plan (Git): reused for JOB_READ_TTL_MS with the server's caches.
  const drift = caches?.drift ?? policyDrift;
  const all = listJobs(store.db);
  const jobs = all.filter((j) => j.archivedAt === null);
  const needs: NeedsItem[] = [];
  const seen = new Set<string>();
  const item = (i: Omit<NeedsItem, 'choices' | 'finish'> & Partial<NeedsItem>) => {
    if (seen.has(i.ref)) return;
    seen.add(i.ref);
    needs.push({ choices: [], finish: [], ...i });
  };
  const base = (j: (typeof jobs)[number]) => ({
    repo: j.repo,
    ref: j.id,
    title: j.title,
    href: jobHref(j.id),
  });

  for (const j of jobs) {
    const view = needsHuman(store, j, undefined, drift);
    if (view === null) continue;
    item({ kind: 'needs-human', ...base(j), text: view.needed, choices: choiceLinks(j.id, view) });
  }

  const rows = new Map(board(store, {}, caches).map((r) => [r.id, r]));
  const completed = jobs.filter((j) => j.status === 'completed' && j.prState !== 'merged');
  // From the items' own state, so it shows whether or not a controller ever stopped on the job.
  for (const j of completed) {
    const left = unaccepted(acceptanceEntries(store.db, j, j.ciHead));
    if (left.length === 0 || j.supersededBy !== null) continue;
    item({
      kind: 'awaiting-acceptance',
      ...base(j),
      href: `${jobHref(j.id)}?panel=acceptance`,
      text: `${awaitingText(left)}: ${awaitingStep(left)}; the merge waits until then.`,
    });
  }
  const stops = latestEventsByJob(
    store.db,
    completed.map((j) => j.id),
    ['runner.stopped'],
  );
  for (const j of completed) {
    if (rows.get(j.id)?.blocker?.kind !== 'stopped') continue;
    const { code, reason } = stops.get(j.id)?.get('runner.stopped')?.payload ?? {};
    // That stop is stale once every item is accepted (the card above shows the ones still left).
    if (code === 'awaiting-acceptance') continue;
    const key = j.ticketId === null ? '?' : ticketKey(j.ticketId);
    const step =
      typeof code === 'string'
        ? personMergeStep(code, j.id, key, typeof reason === 'string' ? reason : undefined)
        : null;
    if (step !== null) item({ kind: 'person-merge', ...base(j), text: step });
  }

  for (const j of jobs) {
    if (TERMINAL_STATUSES.includes(j.status) || seen.has(j.id) || !drift(store, j).required)
      continue;
    item({
      kind: 'accept-policy',
      ...base(j),
      text: 'Its factory.json changed: accept the new verification policy, or rework the job.',
    });
  }

  for (const t of listTickets(store, { status: 'in-progress' }, { lookup: caches?.lookup })
    .tickets) {
    if (t.activeJob !== null) continue;
    const last = all.find((j) => j.ticketId === t.id);
    const state =
      last?.prState === 'merged'
        ? 'merged, not closed'
        : last?.status === 'completed'
          ? 'awaiting integration'
          : 'in progress';
    const left = ticketFinish(store, t.id);
    const finish = left === null ? [] : finishOptions(t.id, left);
    item({
      kind: 'ticket',
      repo: t.repo,
      ref: t.key,
      title: t.title,
      href: `#/tickets/${t.key}`,
      text: state,
      finish: finish.map((o) => ({
        label: o.label,
        href: `#/tickets/${t.key}${o.finish === null ? '' : `?finish=${o.finish}`}`,
      })),
    });
  }
  return { needs, dashboardStale };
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
