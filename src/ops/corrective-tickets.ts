/**
 * When the controller gives a job up: file one corrective ticket per intervention cause that
 * keeps recurring in the job's repository, or note the open one (decision
 * 2026-12-06-orch-files-corrective-tickets). The rule is `correctiveDecision` in
 * core/corrective-tickets.ts; this supplies its facts and applies its answer. Every evaluated
 * cause leaves one event on the job. Never throws, so it cannot change the ticket's outcome.
 */
import {
  CORRECTIVE_DAYS,
  CORRECTIVE_EVENT,
  CORRECTIVE_FAILED_EVENT,
  correctiveDecision,
  correctiveTitle,
  inWindow,
  templateOf,
} from '../core/corrective-tickets.ts';
import {
  attributeInterventions,
  type Cause,
  type Intervention,
  pendingHandoff,
  type ResolutionTally,
  tallyResolution,
} from '../core/intervention.ts';
import { ticketKey } from '../core/tickets.ts';
import type { Store } from '../storage/client.ts';
import { eventsByJob } from '../storage/events.ts';
import { type Auth, getJob, listJobs, recordEvent, verifiedMerges } from '../storage/jobs.ts';
import type { Event, Job } from '../storage/schema.ts';
import { addTicketNote, allTickets, createTicket } from '../storage/tickets.ts';
import { filingFacts } from './flaky-tickets.ts';

const ACTOR = 'orch';
const EVIDENCE_JOBS = 5;
const HOUR_MS = 3_600_000;

/** One intervention with its job's events and its root event (the first of its evidence). */
interface Incident {
  iv: Intervention;
  events: readonly Event[];
  root: Event;
}

/** The incidents of the controller-run jobs of `repo`, as `orch metrics` attributes them. */
function incidentsOf(store: Store, repo: string, controller: string): Incident[] {
  const jobs = listJobs(store.db, { repo });
  // ponytail: reads every event of the repository's jobs at each stop; narrow the query to the
  // window when that is slow.
  const all = eventsByJob(
    store.db,
    jobs.map((j) => j.id),
  );
  return jobs.flatMap((job) => {
    const events = all.get(job.id) ?? [];
    if (!events.some((e) => e.type === 'runner.session')) return [];
    return attributeInterventions(job, events, controller).flatMap((iv) => {
      const root = events.find((e) => e.id === iv.evidence[0]);
      return root === undefined ? [] : [{ iv, events, root }];
    });
  });
}

const count = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);
const lines = (m: Record<string, number>, label: (k: string) => string) =>
  Object.entries(m)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, n]) => `- ${label(k)}: ${String(n)}`);

/**
 * Whether a correction is recorded for the done ticket `id` of `repo`: a verified merge of the
 * ticket itself, or of a ticket with a `related` link to it (decision
 * 2026-12-08-closed-corrective-question-is-not-a-fix). The merges are the ones `filingFacts` reads.
 */
function fixRecorded(store: Store, repo: string, id: number): boolean {
  const merged = new Set(verifiedMerges(store.db, repo).map((m) => m.ticketId));
  return (
    merged.has(id) || allTickets(store.db).some((t) => t.related.includes(id) && merged.has(t.id))
  );
}

/** The filed ticket's body: every section the decision record lists, from recorded facts only. */
function bodyOf(
  job: Job,
  cause: Cause,
  window: readonly Incident[],
  jobs: number,
  related: number | null,
  fixed: boolean,
  nowMs: number,
): string {
  const template = templateOf(cause);
  const tally: ResolutionTally = { choices: {}, unchanged: 0, unresolved: 0 };
  const targets: Record<string, number> = {};
  let cancels = 0;
  let needsHumanMs = 0;
  for (const { iv, events, root } of window) {
    tallyResolution(tally, iv, events);
    const end = events.find((e) => e.id === iv.resolution?.id);
    if (end?.type === 'job.cancelled') cancels += 1;
    else if (iv.resolution?.resumedTo) count(targets, iv.resolution.resumedTo);
    if (root.type === 'job.blocked') {
      needsHumanMs += (end ? Date.parse(end.createdAt) : nowMs) - Date.parse(root.createdAt);
    }
  }
  // The latest incident of each job, most recent first.
  const latest = new Map<string, Incident>();
  for (const i of window) latest.set(i.iv.jobId, i);
  const shown = [...latest.values()].sort((a, b) => b.root.id - a.root.id).slice(0, EVIDENCE_JOBS);
  const tickets = [...new Set(shown.flatMap((i) => i.iv.ticketId ?? []))].filter(
    (t) => t !== related,
  );
  return [
    `orch filed this: \`${cause}\` (${window[0]?.iv.class ?? 'unknown'}) stopped ` +
      `${String(jobs)} jobs of this repository in the last ${String(CORRECTIVE_DAYS)} days, ` +
      `${String(window.length)} times in all. Triggering job: ${job.id}.`,
    ...(related === null
      ? []
      : [
          '',
          fixed
            ? `Ticket ${ticketKey(related)} covered this cause and is done; this occurrence ` +
              'came after its fix.'
            : `Ticket ${ticketKey(related)} covered this cause and was closed without a ` +
              'recorded fix.',
        ]),
    '',
    '## Jobs',
    '',
    ...shown.map(
      ({ iv, root }) =>
        `- ${iv.jobId}` +
        (iv.ticketId === null ? '' : ` (ticket ${ticketKey(iv.ticketId)})`) +
        `, ${root.createdAt}` +
        (iv.stage === null ? '' : `, stage ${iv.stage}`) +
        `, events ${iv.evidence.join(', ')}`,
    ),
    '',
    '## Resolutions',
    '',
    ...lines(tally.choices, (k) => `chose "${k}"`),
    ...lines(targets, (k) => `resumed to ${k}`),
    `- resumed with the head unchanged: ${String(tally.unchanged)}`,
    `- cancelled: ${String(cancels)}`,
    `- unresolved: ${String(tally.unresolved)}`,
    '',
    '## Impact',
    '',
    `- Jobs: ${String(jobs)}`,
    `- Stops handed to a person: ${String(window.length)}`,
    `- Hours in needs-human: ${(needsHumanMs / HOUR_MS).toFixed(1)}`,
    '',
    '## Autonomous behaviour wanted',
    '',
    template.wanted,
    '',
    '## Related tickets',
    '',
    ...(related === null
      ? []
      : [
          `- ${ticketKey(related)}: covered this cause, ` +
            (fixed ? 'done' : 'closed without a recorded fix'),
        ]),
    ...tickets.map((t) => `- ${ticketKey(t)}: the ticket of a job above`),
    ...(related === null && tickets.length === 0 ? ['None.'] : []),
    ...(template.boxes ? ['', '## Outcome', '', ...template.boxes.map((b) => `- [ ] ${b}`)] : []),
    '',
  ].join('\n');
}

function evaluate(store: Store, job: Job, auth: Auth, controller: string, nowMs: number): void {
  const own = eventsByJob(store.db, [job.id]).get(job.id) ?? [];
  // The latest unresolved intervention of each cause, unless it already has its decision. A stop
  // whose hand-off is not decided yet is dropped first, so it never stands in for an earlier one.
  const open = new Map<Cause, Intervention>();
  for (const iv of attributeInterventions(job, own, controller)) {
    if (iv.resolution === null && !pendingHandoff(own, iv)) open.set(iv.cause, iv);
  }
  const todo = [...open.values()].filter(
    (iv) =>
      !own.some(
        (e) =>
          e.type === CORRECTIVE_EVENT &&
          e.id > (iv.evidence[0] ?? 0) &&
          e.payload['cause'] === iv.cause,
      ),
  );
  if (todo.length === 0) return;
  const incidents = incidentsOf(store, job.repo, controller);
  for (const iv of todo) {
    const { cause } = iv;
    const root = own.find((e) => e.id === iv.evidence[0]);
    const window = incidents.filter(
      (i) => i.iv.cause === cause && inWindow(i.root.createdAt, nowMs),
    );
    const jobs = new Set(window.map((i) => i.iv.jobId)).size;
    const title = correctiveTitle(cause);
    const decision = correctiveDecision({
      cause,
      class: iv.class,
      jobs,
      ...filingFacts(
        store,
        job.repo,
        title,
        {
          at: root?.createdAt ?? new Date(nowMs).toISOString(),
          cwd: job.worktreePath ?? job.repoPath,
          head: 'HEAD',
        },
        nowMs,
      ),
    });
    let ticket: number | null = null;
    switch (decision.kind) {
      case 'none':
        break;
      case 'not-filed':
        ticket = decision.ticket;
        break;
      case 'note':
        ticket = decision.ticket;
        addTicketNote(
          store,
          ticket,
          `Seen again: job ${job.id} stopped with \`${cause}\` (event ` +
            `${String(iv.evidence[0])}); ${String(jobs)} jobs in ${String(CORRECTIVE_DAYS)} days.`,
          { actor: ACTOR },
        );
        break;
      case 'file': {
        const seen =
          `\`${cause}\` (${iv.class}) stopped ${String(jobs)} jobs of this repository in the ` +
          `last ${String(CORRECTIVE_DAYS)} days.`;
        ticket = createTicket(store, {
          title,
          type: decision.as,
          area: 'core',
          priority: 'P2',
          body: bodyOf(
            job,
            cause,
            window,
            jobs,
            decision.related,
            decision.related !== null && fixRecorded(store, job.repo, decision.related),
            nowMs,
          ),
          repo: job.repo,
          repoPath: job.repoPath,
          related: decision.related === null ? undefined : [decision.related],
          actor: ACTOR,
          origin: {
            origin: 'orch',
            originJob: job.id,
            originTicket: job.ticketId,
            originCommit: null,
            originRole: null,
          },
          ...(decision.as === 'question'
            ? {
                brief: {
                  asks: seen,
                  needs:
                    'Decide what orch should do about it: retype this as a bug or a feature that ' +
                    'says what to change, or drop it if these stops are expected.',
                  waitsFor: null,
                  recordedBy: null,
                  recommend: null,
                  type: null,
                  of: null,
                },
              }
            : {}),
        }).id;
        break;
      }
    }
    recordEvent(store, job.id, auth, CORRECTIVE_EVENT, {
      kind: decision.kind,
      reason: 'reason' in decision ? decision.reason : null,
      cause,
      class: iv.class,
      jobs,
      ticket,
    });
  }
}

/**
 * Evaluate the causes of the job's unresolved interventions, as its owner (`auth`). `controller`
 * is the factory controller's actor name. An error is recorded on the job as
 * `corrective.filing-failed`, and only when that can be written.
 */
export function fileCorrectiveTickets(
  store: Store,
  jobId: string,
  auth: Auth,
  controller: string,
  nowMs = Date.now(),
): void {
  try {
    evaluate(store, getJob(store.db, jobId), auth, controller, nowMs);
  } catch (e) {
    try {
      recordEvent(store, jobId, auth, CORRECTIVE_FAILED_EVENT, {
        error: e instanceof Error ? e.message : String(e),
      });
    } catch {
      /* the stop is already recorded; nothing else to do */
    }
  }
}
