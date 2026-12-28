/**
 * What waits for a person across every repository (ticket 0755): one read model for Home's Needs
 * you (`GET /api/home`) and `orch status`'s Waiting on you (`runnerStatus`, `GET /api/runner`).
 * Display only; every rule is an existing one in `ops/` or `core/`, and nothing here writes.
 */
import { awaitingStep, awaitingText, unaccepted } from '../core/acceptance.ts';
import { ticketKey } from '../core/tickets.ts';
import { acceptancePanelUrl, personMergeStep, TERMINAL_STATUSES } from '../core/workflow.ts';
import { BLOCKER_EVENTS, blockerOf, liveness } from '../server/status.ts';
import type { NeedsItem } from '../server/types.ts';
import type { Store } from '../storage/client.ts';
import { latestEventsByJob } from '../storage/events.ts';
import { acceptanceEntries, listJobs } from '../storage/jobs.ts';
import type { Event } from '../storage/schema.ts';
import { choiceLinks, needsHuman, policyDrift } from './actions.ts';
import {
  type CheckoutLookup,
  finishOptions,
  listTickets,
  openQuestions,
  ticketFinish,
  type TicketSummary,
} from './tickets.ts';

/** The dashboard's cached reads (decision 2026-12-13-dashboard-read-caches); `orch status` passes none. */
interface NeedsReads {
  /** A job's policy drift runs its plan (Git). */
  drift?: typeof policyDrift | undefined;
  lookup?: CheckoutLookup | undefined;
  /** Every open question, when the caller already read them (`runnerStatus`); else read here. */
  questions?: TicketSummary[] | undefined;
}

const jobHref = (id: string) => `#/jobs/${id}`;

/** The open questions of `repo` (every repository's for null); never throws, so it never stops a report. */
export function questionsOf(
  store: Store,
  repo: string | null,
  lookup?: CheckoutLookup,
): TicketSummary[] {
  try {
    return openQuestions(store, repo, { lookup });
  } catch {
    return [];
  }
}

/**
 * Everything waiting for a person, in this order, each job once: needs-human jobs with their
 * choices, completed jobs whose acceptance items wait for a person, completed jobs whose PR only
 * a person may merge, jobs waiting on an accepted policy, in-progress tickets no job is working
 * on, then open questions waiting on the person.
 */
export function needsYou(store: Store, reads: NeedsReads = {}): NeedsItem[] {
  const drift = reads.drift ?? policyDrift;
  const all = listJobs(store.db);
  const jobs = all.filter((j) => j.archivedAt === null);
  const needs: NeedsItem[] = [];
  const seen = new Set<string>();
  const item = (i: Omit<NeedsItem, 'choices' | 'finish' | 'remaining'> & Partial<NeedsItem>) => {
    if (seen.has(i.ref)) return;
    seen.add(i.ref);
    needs.push({ choices: [], finish: [], remaining: [], ...i });
  };
  const base = (j: (typeof jobs)[number]) => ({
    repo: j.repo,
    ref: j.id,
    title: j.title,
    href: jobHref(j.id),
    ticket: j.ticketId === null ? null : ticketKey(j.ticketId),
    prUrl: j.prUrl,
  });

  for (const j of jobs) {
    const view = needsHuman(store, j, undefined, drift);
    if (view === null) continue;
    const choices = choiceLinks(j.id, view).map(({ label, effect, link, command }) => ({
      label,
      effect,
      link,
      command,
    }));
    item({ kind: 'needs-human', ...base(j), text: view.needed, choices });
  }

  const completed = jobs.filter((j) => j.status === 'completed' && j.prState !== 'merged');
  // From the items' own state, so it shows whether or not a controller ever stopped on the job.
  for (const j of completed) {
    const left = unaccepted(acceptanceEntries(store.db, j, j.ciHead));
    if (left.length === 0 || j.supersededBy !== null) continue;
    // A missing item is the job's to produce, so it has nothing to accept.
    const how = left.some((e) => e.state !== 'missing')
      ? ` Accept or reject each on the dashboard (orch ui, ${acceptancePanelUrl(j.id)}), or ` +
        `orch job accept ${j.id} <item> / orch job reject ${j.id} <item> --note "<why>".`
      : '';
    item({
      kind: 'awaiting-acceptance',
      ...base(j),
      href: `${jobHref(j.id)}?panel=acceptance`,
      text: `${awaitingText(left)}: ${awaitingStep(left)}; the merge waits until then.${how}`,
    });
  }
  // The board row's blocker: a completed job is never parked, and reads only its events.
  const events = latestEventsByJob(
    store.db,
    completed.map((j) => j.id),
    BLOCKER_EVENTS,
  );
  for (const j of completed) {
    const latest = events.get(j.id) ?? new Map<string, Event>();
    const blocker = blockerOf(j, liveness(j), { events: latest, artifacts: [], latestRun: null });
    if (blocker?.kind !== 'stopped') continue;
    const { code, reason } = latest.get('runner.stopped')?.payload ?? {};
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

  for (const t of listTickets(store, { status: 'in-progress' }, { lookup: reads.lookup }).tickets) {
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
      ticket: t.key,
      prUrl: left?.prUrl ?? last?.prUrl ?? null,
      text: state,
      remaining: left?.remaining ?? [],
      finish: finish.map((o) => ({
        label: o.label,
        href: `#/tickets/${t.key}${o.finish === null ? '' : `?finish=${o.finish}`}`,
        command: o.command,
      })),
    });
  }

  const questions = reads.questions ?? questionsOf(store, null, reads.lookup);
  for (const q of questions.filter((x) => x.waits === 'person')) {
    item({
      kind: 'question',
      repo: q.repo,
      ref: q.key,
      title: q.title,
      href: `#/tickets/${q.key}`,
      ticket: q.key,
      prUrl: null,
      text:
        q.brief === null
          ? 'Its brief is missing, so nothing says what you must decide.'
          : (q.brief.needs ?? 'See the boxes waiting on you.'),
    });
  }
  return needs;
}
