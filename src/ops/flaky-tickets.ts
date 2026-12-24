/**
 * After a verification run: file one `chore` ticket per recurring unreliable test, or note the open
 * one (decision 2026-12-03-orch-files-recurring-flaky-tests). The rule is `flakyDecision` in
 * core/flaky-tickets.ts; this supplies its facts and applies its answer. Never changes the run.
 */
import path from 'node:path';

import { type FailedTest, passedOnRerun } from '../core/flake.ts';
import {
  FLAKY_TICKET_DAYS,
  flakyDecision,
  type FilingMatch,
  flakyTicketTitle,
  liveMatch,
} from '../core/flaky-tickets.ts';
import { jobArtifactDir } from '../core/paths.ts';
import { findDuplicates } from '../core/ticket-duplicates.ts';
import { ticketKey } from '../core/tickets.ts';
import { tryGit } from '../git/run.ts';
import type { Store } from '../storage/client.ts';
import { eventsOfTypes } from '../storage/events.ts';
import { type Auth, recordEvent, verifiedMerges } from '../storage/jobs.ts';
import type { Job, VerificationRun } from '../storage/schema.ts';
import {
  addTicketNote,
  allTickets,
  createTicket,
  editTicket,
  ticketEventsOfTypes,
} from '../storage/tickets.ts';
import { listRuns } from '../storage/verification.ts';
import { histories, testKey } from './verify.ts';

const DAY_MS = 86_400_000;
const ACTOR = 'orch';

/** The open or in-progress ticket of `repo` that tracks each test (lowest id), or null. */
export function trackedTickets(
  store: Store,
  repo: string,
  tests: readonly FailedTest[],
): (number | null)[] {
  const own = allTickets(store.db).filter((t) => t.repo === repo);
  return tests.map((t) => {
    const ids = new Set(
      findDuplicates({ title: flakyTicketTitle(t.file, t.name ?? ''), body: null }, own).map(
        (m) => m.id,
      ),
    );
    return liveMatch(own.filter((x) => ids.has(x.id)))?.id ?? null;
  });
}

/**
 * What `filingDecision` reads, for every rule by which orch files a ticket: the tickets of `repo`
 * that `findDuplicates` matches to `title`, each `done` one with whether the sighting (at `at`,
 * on `head` in `cwd`) is after its fix, and orch's filings there in the last 24 hours.
 */
export function filingFacts(
  store: Store,
  repo: string,
  title: string,
  sighting: { at: string; cwd: string; head: string },
  nowMs: number,
): { matches: FilingMatch[]; filedToday: number } {
  const repoTickets = allTickets(store.db).filter((t) => t.repo === repo);
  const closed = new Map(
    ticketEventsOfTypes(store.db, ['ticket.completed']).map((e) => [e.ticketId, e.createdAt]),
  );
  const merges = verifiedMerges(store.db, repo);
  const matched = new Set(findDuplicates({ title, body: null }, repoTickets).map((m) => m.id));
  const matches: FilingMatch[] = repoTickets
    .filter((t) => matched.has(t.id))
    .map((t) => {
      const base = { id: t.id, status: t.status, priority: t.priority };
      if (t.status !== 'done') return { ...base, closedAt: null, postFix: false };
      const closedAt = closed.get(t.id) ?? t.updatedAt;
      const commit = merges.filter((x) => x.ticketId === t.id).at(-1)?.mergeCommit;
      const contained =
        commit === undefined ||
        tryGit(sighting.cwd, 'merge-base', '--is-ancestor', commit, sighting.head) !== undefined;
      return { ...base, closedAt, postFix: sighting.at > closedAt && contained };
    });
  const filedToday = repoTickets.filter(
    // A split's follow-up is also `orch`, but has no originating job.
    (t) => t.origin === 'orch' && t.originJob !== null && Date.parse(t.createdAt) >= nowMs - DAY_MS,
  ).length;
  return { matches, filedToday };
}

/**
 * Whether a correction is recorded for the done ticket `id` of `repo`: a verified merge of the
 * ticket itself, or of a ticket with a `related` link to it (decision
 * 2026-12-08-closed-corrective-question-is-not-a-fix). The merges are the ones `filingFacts` reads.
 */
export function fixRecorded(store: Store, repo: string, id: number): boolean {
  const merged = new Set(verifiedMerges(store.db, repo).map((m) => m.ticketId));
  return (
    merged.has(id) || allTickets(store.db).some((t) => t.related.includes(id) && merged.has(t.id))
  );
}

/**
 * Evaluate the run's sightings: the tests a failed run failed on, or the tests this job's earlier
 * failed runs at a passed run's tree and policy failed on.
 */
export function fileFlakyTickets(
  store: Store,
  job: Job,
  auth: Auth,
  run: VerificationRun,
  nowMs = Date.now(),
): void {
  const runIds = new Set(
    run.status === 'failed'
      ? [run.id]
      : listRuns(store.db, job.id)
          .filter((r) => passedOnRerun(r, run))
          .map((r) => r.id),
  );
  if (runIds.size === 0) return;
  const { rows, tests } = histories(store, FLAKY_TICKET_DAYS, nowMs);
  const from = nowMs - FLAKY_TICKET_DAYS * DAY_MS;
  const keys = new Set(rows.filter((r) => runIds.has(r.runId)).map(testKey));
  const runAt = run.completedAt ?? new Date(nowMs).toISOString();
  const logOf = (r: { jobId: string; runId: number; check: string }) =>
    path.join(
      jobArtifactDir(r.jobId, store.paths),
      'verification',
      String(r.runId),
      `${r.check}.log`,
    );
  for (const key of keys) {
    const test = tests.get(key);
    if (!test) continue;
    const window = rows.filter((r) => testKey(r) === key && Date.parse(r.at) >= from);
    const firstAt = new Map<string, string>();
    for (const r of window) {
      const seen = firstAt.get(r.jobId);
      if (seen === undefined || r.at < seen) firstAt.set(r.jobId, r.at);
    }
    const needsHuman = [...firstAt].some(([j, at]) =>
      eventsOfTypes(store.db, j, ['job.blocked']).some((e) => e.createdAt >= at),
    );
    const title = flakyTicketTitle(test.file, test.name);
    const { matches, filedToday } = filingFacts(
      store,
      test.repo,
      title,
      { at: runAt, cwd: job.worktreePath ?? job.repoPath, head: run.head },
      nowMs,
    );
    const decision = flakyDecision({
      class: test.class,
      jobs: test.jobs,
      needsHuman,
      matches,
      filedToday,
    });
    const named = test.name ? `${test.file} > ${test.name}` : test.file;
    const latest = window.filter((r) => runIds.has(r.runId)).at(-1) ?? window.at(-1);
    switch (decision.kind) {
      case 'none':
        break;
      case 'note':
        addTicketNote(
          store,
          decision.ticket,
          `Seen again: run ${String(run.id)} of job ${job.id} (\`${named}\`, ${test.class}, ` +
            `${String(test.jobs)} jobs in ${String(FLAKY_TICKET_DAYS)} days); log ` +
            (latest ? logOf(latest) : 'none'),
          { actor: ACTOR },
        );
        if (decision.raise)
          editTicket(store, decision.ticket, { priority: 'P1' }, { actor: ACTOR });
        break;
      case 'not-filed':
        recordEvent(store, job.id, { token: auth.token }, 'flaky.not-filed', {
          test: named,
          check: test.check,
          reason: decision.reason,
          run: run.id,
          ticket: decision.ticket,
        });
        break;
      case 'file':
        createTicket(store, {
          title,
          // A chore: the bug-fix regression gate cannot be met by an intermittent failure
          // (decision 2026-12-23-flaky-filings-are-chores).
          type: 'chore',
          area: 'tests',
          priority: decision.priority,
          body: [
            `orch filed this: \`${named}\` (check ${test.check}) failed as ${test.class} in ` +
              `${String(test.jobs)} jobs in the last ${String(FLAKY_TICKET_DAYS)} days. ` +
              `Triggering run: ${String(run.id)} of job ${job.id}.`,
            ...(decision.related === null
              ? []
              : [
                  '',
                  fixRecorded(store, test.repo, decision.related)
                    ? `Ticket ${ticketKey(decision.related)} covered this test and is done; ` +
                      'this sighting came after its fix.'
                    : `Ticket ${ticketKey(decision.related)} covered this test and was closed ` +
                      'without a recorded fix.',
                ]),
            '',
            '## Failing runs',
            '',
            ...window.map((r) => `- run ${String(r.runId)}, ${r.at}, ${r.jobId}, ${logOf(r)}`),
            '',
          ].join('\n'),
          repo: job.repo,
          repoPath: job.repoPath,
          related: decision.related === null ? undefined : [decision.related],
          actor: ACTOR,
          origin: {
            origin: 'orch',
            originJob: job.id,
            originTicket: job.ticketId,
            originCommit: run.head,
            originRole: null,
          },
          run: run.id,
        });
        break;
    }
  }
}
