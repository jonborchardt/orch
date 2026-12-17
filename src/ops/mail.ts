/**
 * Job status mail (decision 2026-11-17-mail-reports-built-in-smtp-client). After an operation, every
 * job that gained reported events gets one mail summarising them, in the job's own thread. Sends
 * are at most once: the batch is claimed before sending and never retried. Mail never fails, blocks,
 * or rolls back the operation: `reportJobMail` never throws.
 */
import {
  type Needed,
  type Receipt,
  REPORTED_EVENTS,
  reportBody,
  reportSubject,
} from '../core/mail-report.ts';
import { DEFAULT_PORT } from '../core/paths.ts';
import { ticketKey } from '../core/tickets.ts';
import {
  acceptancePanelUrl,
  type SpecChallengeState,
  specChallengeState,
} from '../core/workflow.ts';
import { type MailConfig, mailConfig, sendReport } from '../integrations/mail.ts';
import { BLOCKER_EVENTS, blockerOf, ciView, liveness, resumeOf } from '../server/status.ts';
import { listArtifacts } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import {
  eventsAfter,
  jobsWithEventsAfter,
  latestEventsByJob,
  maxEventId,
} from '../storage/events.ts';
import {
  claimMailCursor,
  getJob,
  type MailOutcome,
  mergeRecordedFor,
  recordMailOutcome,
} from '../storage/jobs.ts';
import type { Event, Job } from '../storage/schema.ts';
import { waitingOn } from '../storage/tickets.ts';
import { latestRun } from '../storage/verification.ts';
import { acceptanceMailLines, acceptanceView } from './acceptance.ts';
import { allowedActions, briefLines, needsHuman } from './actions.ts';
import { planJob } from './factory.ts';
import type { RunSummary } from './run.ts';
import { costLine, formatSummary, runSubject } from './run-report.ts';
import { finishLines, jobFinish, listTickets, questionLines } from './tickets.ts';
import { jobSeconds, jobTokens } from './token-usage.ts';

export interface JobMailOutcome {
  jobId: string;
  messageId: string | null;
  /** Why the mail was not sent; never contains credentials. */
  error: string | null;
}

/** Take before an operation; pass to `reportJobMail` after it. */
export function mailWatermark(store: Store): number {
  return maxEventId(store.db);
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * What the job needs now, from the dashboard's own derivations (as `jobDetail` in server/api.ts
 * calls them), or null when it needs nothing (running, completed). A needs-human job leads with
 * `needsHuman`: what is needed, then the brief (`briefLines`), each choice with its `?choose=` link.
 */
function neededOf(store: Store, job: Job): Needed | null {
  let plan = null;
  try {
    plan = planJob(store, job.id);
  } catch {
    /* no plan: no policy drift and no worktree head, as on the board */
  }
  const evidence = {
    events:
      latestEventsByJob(store.db, [job.id], BLOCKER_EVENTS).get(job.id) ?? new Map<string, Event>(),
    artifacts: listArtifacts(store.db, job.id),
    latestRun: latestRun(store.db, job.id)?.run ?? null,
    waitingOn: waitingOn(store.db, job),
  };
  const ci = ciView(job, evidence.events, plan?.worktree?.head ?? undefined);
  const state = liveness(job);
  const blocker = blockerOf(job, state, evidence);
  // Items a person has not accepted: one line that opens the job page at its acceptance panel,
  // then each item with its text evidence.
  const view = acceptanceView(store, job);
  const accept =
    view !== null && view.open && view.waiting !== null
      ? [
          `Acceptance: ${view.waiting}. Look at each and accept or reject it: ${acceptancePanelUrl(job.id)}` +
            ` (run orch ui first; or orch job accept ${job.id} <item>)`,
          ...acceptanceMailLines(store, view),
        ]
      : [];
  if (!blocker) {
    return (
      finishNeeded(store, job) ??
      (accept.length === 0
        ? null
        : { summary: 'The merge waits for a person', detail: null, next: accept })
    );
  }
  // A stopped job's recorded person step (`personMergeStep`) comes first.
  const next: string[] = [...(blocker.next ? [blocker.next] : []), ...accept];
  let lead: string[] | undefined;
  if (state === 'blocked') {
    const actions = allowedActions(
      job,
      plan?.verification?.policy.authorization === 'required',
      ci.completion,
      null,
      true,
      mergeRecordedFor(store.db, [job.id]).has(job.id),
    );
    const view = needsHuman(
      store,
      job,
      actions,
      undefined,
      plan?.verification?.policy.candidateError ?? null,
    );
    if (view) lead = [view.needed, ...briefLines(job.id, view)];
    next.push(
      `Dashboard: run orch ui, then open http://127.0.0.1:${String(DEFAULT_PORT)}/#/jobs/${job.id}`,
    );
  } else if (state !== 'cancelled') {
    const resume = resumeOf(job, state);
    if (resume?.command) next.push(`Resume: ${resume.command}`);
    else if (resume?.heldBy) {
      const until = resume.heldBy.leaseExpiresAt ? ` until ${resume.heldBy.leaseExpiresAt}` : '';
      next.push(`Resume: held by session ${resume.heldBy.session}${until}`);
    }
  }
  if (blocker.kind === 'ci') next.push(ci.guidance);
  return { summary: blocker.summary, detail: blocker.detail, next, lead };
}

/** A merged job whose ticket stays in-progress: the unticked boxes, then one link per way to finish it. */
function finishNeeded(store: Store, job: Job): Needed | null {
  const finish = jobFinish(store, job);
  if (finish === null || job.ticketId === null) return null;
  const key = ticketKey(job.ticketId);
  return {
    lead: [
      `Merged, but ticket ${key} stays in-progress: ${String(finish.remaining.length)} unticked box(es) remain:`,
      ...finish.remaining.map((b) => `  - [ ] ${b}`),
      'Options:',
      ...finishLines(job.ticketId, finish).map((l) => `  ${l}`),
    ],
    summary: `Ticket ${key} needs a person to finish it (run orch ui for the links above)`,
    detail: null,
    next: [],
  };
}

/**
 * The open questions this job left for a person, each with its brief and options
 * (`questionLines`): its own ticket turned into one, and those naming the job or its ticket as
 * their origin (a held follow-up, a filing held as a question).
 */
function questionsOf(store: Store, job: Job): { waits: string[]; lines: string[] } {
  const mine = listTickets(store, { status: 'open', type: 'question' }).tickets.filter(
    (t) =>
      t.originJob === job.id ||
      (job.ticketId !== null && (t.id === job.ticketId || t.originTicket === job.ticketId)),
  );
  // Who each waits on, as its brief says (`t.waits`): never "a person" for one waiting on an event.
  const who = (t: (typeof mine)[number]) =>
    t.waits === 'event'
      ? `${t.key} waits for an event: ${t.brief?.waitsFor ?? ''}`
      : `${t.key} waits for a person`;
  return {
    waits: mine.map(who),
    lines: mine.flatMap((t) => [`Question ${who(t)}:`, ...questionLines(t)]),
  };
}

/** The block is help, not a requirement: a failure to derive it never stops the mail. */
function safeNeededOf(store: Store, job: Job): Needed | null {
  let needed: Needed | null = null;
  try {
    needed = neededOf(store, job);
    const asked = questionsOf(store, job);
    if (asked.waits.length === 0) return needed;
    return {
      summary: needed?.summary ?? `Question ticket ${asked.waits.join('; ')}`,
      detail: needed?.detail ?? null,
      next: needed?.next ?? [],
      lead: [...(needed?.lead ?? []), ...asked.lines],
    };
  } catch {
    return needed;
  }
}

/** Only GitHub's confirmed merge is mailed; a refused attempt (`ok: false`) is not. */
const mailed = (e: Event) => e.type !== 'pr.merged' || e.payload['ok'] === true;

/** The receipt of a batch holding the confirmed merge: its merge commit and the summary's cost line. */
function receiptOf(store: Store, job: Job, batch: readonly Event[]): Receipt | null {
  const merge = batch.find((e) => e.type === 'pr.merged');
  if (!merge) return null;
  const commit = merge.payload['mergeCommit'];
  let cost: string;
  try {
    cost = costLine({
      jobId: job.id,
      seconds: jobSeconds(store, job.id),
      tokens: jobTokens(store, job.id),
    });
  } catch {
    cost = costLine({ jobId: job.id, seconds: null, tokens: null });
  }
  return { mergeCommit: typeof commit === 'string' ? commit : null, cost };
}

/** The spec challenge line under `spec`, from the artifact rows; never stops the mail. */
function challengeOf(store: Store, job: Job): SpecChallengeState | null {
  try {
    return specChallengeState(listArtifacts(store.db, job.id), job);
  } catch {
    return null;
  }
}

async function deliver(
  cfg: MailConfig | string,
  job: Job,
  batch: readonly Event[],
  needed: Needed | null,
  receipt: Receipt | null,
  challenge: SpecChallengeState | null,
): Promise<MailOutcome> {
  if (typeof cfg === 'string') return { sent: false, error: cfg };
  const subject = job.mailSubject ?? reportSubject(job);
  const thread = job.mailThreadId;
  const last = job.mailLastId ?? thread;
  try {
    const { messageId } = await sendReport(cfg, {
      subject,
      text: reportBody(job, batch, needed, receipt, challenge),
      inReplyTo: last ?? undefined,
      references: thread && last ? [...new Set([thread, last])] : undefined,
    });
    return { sent: true, messageId, subject, inReplyTo: last };
  } catch (err) {
    return { sent: false, error: message(err) };
  }
}

/**
 * Mail each job with reported events after `sinceEventId` (and after its own cursor): claim,
 * compose, send as a reply in the job's thread, record `mail.sent` or `mail.failed`. Returns at
 * once, touching nothing, when mail is not configured. A configuration error is a failed outcome.
 */
export async function reportJobMail(
  store: Store,
  sinceEventId: number,
  env: Record<string, string | undefined> = process.env,
): Promise<JobMailOutcome[]> {
  let cfg: MailConfig | string;
  try {
    const c = mailConfig(env, store.paths.config);
    if (c === null) return [];
    cfg = c;
  } catch (err) {
    cfg = message(err);
  }
  const out: JobMailOutcome[] = [];
  try {
    for (const id of jobsWithEventsAfter(store.db, sinceEventId, REPORTED_EVENTS)) {
      try {
        const job = getJob(store.db, id);
        const since = Math.max(job.mailCursor ?? 0, sinceEventId);
        const batch = eventsAfter(store.db, id, since, REPORTED_EVENTS).filter(mailed);
        const last = batch.at(-1);
        if (!last || !claimMailCursor(store, id, job.mailCursor, last.id)) continue;
        const needed = typeof cfg === 'string' ? null : safeNeededOf(store, job);
        const receipt = typeof cfg === 'string' ? null : receiptOf(store, job, batch);
        const challenge = typeof cfg === 'string' ? null : challengeOf(store, job);
        const outcome = await deliver(cfg, job, batch, needed, receipt, challenge);
        recordMailOutcome(store, id, outcome);
        out.push(
          outcome.sent
            ? { jobId: id, messageId: outcome.messageId, error: null }
            : { jobId: id, messageId: null, error: outcome.error },
        );
      } catch (err) {
        out.push({ jobId: id, messageId: null, error: message(err) });
      }
    }
  } catch (err) {
    out.push({ jobId: '(all)', messageId: null, error: message(err) });
  }
  return out;
}

/**
 * The end-of-session mail: the controller's report (`formatSummary`) sent once, unthreaded, when
 * mail is configured. Nothing is recorded and nothing retried; a configuration error or a failed
 * send is one `log` line. Never throws.
 */
export async function reportRunMail(
  store: Store,
  summary: RunSummary,
  log: (line: string) => void,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  try {
    const cfg = mailConfig(env, store.paths.config);
    if (cfg === null) return;
    await sendReport(cfg, { subject: runSubject(summary), text: formatSummary(summary) });
  } catch (err) {
    log(`session mail not sent: ${message(err)}`);
  }
}
