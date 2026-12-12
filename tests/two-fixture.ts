/**
 * Shared setup for the tests of a controller session with two tickets in flight (ticket 0352,
 * docs/ci-overlap.md). A test either writes the interrupted session record itself and resumes,
 * stops, or reads it, or sets `maxJobsInFlight` to 2 (`overlap`, ticket 0289) and lets the
 * controller admit the second ticket. Ticket A's job is a real fast job waiting
 * in `ci` with a PR; ticket B's is a dispatched job that needs a Claude session. Built on
 * tests/ci-fixture.ts, whose state is per test file.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import type { ChildExit, ClaudeChild, LaunchInput } from '../src/integrations/claude-session.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { configPath, resumeFactoryJob } from '../src/ops/factory.ts';
import { setMergeAuthorization } from '../src/ops/merge.ts';
import { runnerScope } from '../src/ops/repo.ts';
import { resumeSession, type RunOptions, RUNNER_SESSION } from '../src/ops/run.ts';
import {
  readSession,
  readSessionEvidence,
  type RunnerSession,
  type SessionEvidenceEntry,
  writeSession,
} from '../src/ops/runner-state.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { listEvents } from '../src/storage/events.ts';
import { getJob, releaseJob } from '../src/storage/jobs.ts';
import { ticketJobs } from '../src/storage/tickets.ts';
import { checks, clone, run, shim, store } from './ci-fixture.ts';
import {
  type Ctx,
  deliverPr,
  fastBuild,
  go,
  head,
  SESSION,
  startFast,
  toReview,
  useCiAuthority,
} from './drive.ts';

export const DEAD_PID = 2 ** 31 - 1;

/** The user's `maxJobsInFlight` for the repository, in the user's factory.json; other keys are kept. */
export function overlap(n: 1 | 2 = 2): void {
  const file = configPath(store);
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as object) : {};
  const maxJobsInFlight = { [runnerScope(clone).name]: n };
  writeFileSync(file, `${JSON.stringify({ ...raw, maxJobsInFlight }, null, 2)}\n`);
}
/** The slot of the repository's queue (`orch start --repo`). */
export const slot = (): string => runnerScope(clone).key;
export const session = (): RunnerSession => {
  const s = readSession(store.paths, slot());
  if (s === null) throw new Error('no session record');
  return s;
};
/** The `kind` lines of the repository slot's session log (ticket 0368), oldest first. */
export const evidence = <K extends SessionEvidenceEntry['kind']>(kind: K) =>
  readSessionEvidence(store.paths, slot()).filter(
    (e): e is Extract<SessionEvidenceEntry, { kind: K }> => e.kind === kind,
  );
export const job = (id: string) => getJob(store.db, id);
export const eventsOf = (jobId: string, ...types: string[]) =>
  listEvents(store.db, jobId, 1000).filter((e) => types.includes(e.type));
/** The job's claims and releases, oldest first. */
export const leases = (jobId: string) =>
  eventsOf(jobId, 'job.claimed', 'job.released').map((e) => e.type);
export const merges = () => shim.read().calls.filter((c) => c[0] === 'pr' && c[1] === 'merge');
export const pending = (sha: string) => {
  checks(sha, [run('test', null, 'queued')]);
};
export const passing = (sha: string) => {
  checks(sha, [run('test', 'success')]);
};
/** Not an Actions job, so nothing is re-run: the job is reworked to build and needs a session. */
export const failing = (sha: string) => {
  checks(sha, [run('test', 'failure', 'completed', 'other-ci')]);
};

/** Ticket A: a fast job delivered and waiting in `ci` with a PR, its checks pending, nobody holding it. */
export function inCi(title = 'Waits for CI'): { ticketId: number; jobId: string; sha: string } {
  setMergeAuthorization(store, clone, true);
  const ticketId = addTicket(store, { title, repo: clone }).id;
  const c: Ctx = startFast(store, clone, ticketId);
  fastBuild(store, c);
  go(store, c, 'start');
  deliverPr(store, c);
  go(store, c, 'start');
  const sha = head(c.wt);
  pending(sha);
  releaseJob(store, c.id, { token: c.token });
  return { ticketId, jobId: c.id, sha };
}

/**
 * Ticket A under `verification.authority: "ci"` (ticket 0353): a full job built and simplified,
 * waiting in its pre-review `ci` with a draft PR and no approval, its checks pending, nobody
 * holding it.
 */
export function inPreReviewCi(title = 'Waits for pre-review CI'): {
  ticketId: number;
  jobId: string;
  sha: string;
} {
  setMergeAuthorization(store, clone, true);
  useCiAuthority(clone);
  const ticketId = addTicket(store, { title, repo: clone }).id;
  const { id } = dispatchJob(store, { ticket: ticketId, session: SESSION, cwd: clone }).job;
  const r = resumeFactoryJob(store, id, { source: 'cli', session: SESSION });
  const c: Ctx = { id, token: r.token, dir: r.plan.artifactDir, wt: r.job.worktreePath ?? '' };
  toReview(store, c);
  go(store, c, 'start');
  deliverPr(store, c);
  go(store, c, 'start');
  const sha = head(c.wt);
  pending(sha);
  releaseJob(store, id, { token: c.token });
  return { ticketId, jobId: id, sha };
}

/** Ticket B: its job dispatched and held by nobody; it needs a Claude session. */
export function dispatched(title = 'Needs a session'): { ticketId: number; jobId: string } {
  const ticketId = addTicket(store, { title, repo: clone }).id;
  const created = dispatchJob(store, { ticket: ticketId, session: RUNNER_SESSION, cwd: clone }).job;
  if (created.ownerToken !== null) releaseJob(store, created.id, { token: created.ownerToken });
  return { ticketId, jobId: created.id };
}

/**
 * The interrupted queue session of the repository with `entries` in flight, in that order, as a
 * controller that died would have left it: one attempt each, no child unless `over` names one.
 */
export function interrupted(
  entries: { ticketId: number; jobId: string | null }[],
  over: Partial<RunnerSession> = {},
): RunnerSession {
  const ts = new Date().toISOString();
  const s: RunnerSession = {
    id: 'session-two',
    pid: DEAD_PID,
    startedAt: ts,
    beatAt: ts,
    mode: 'queue',
    repo: clone,
    scope: runnerScope(clone).name,
    ticket: null,
    inFlight: entries.map((e) => ({ ...e, pick: 'ready' as const })),
    children: [],
    results: [],
    attempts: Object.fromEntries(entries.map((e) => [String(e.ticketId), 1])),
    skipped: [],
    finished: null,
    ...over,
  };
  writeSession(store.paths, s, slot());
  return s;
}

/** A killed controller: the record it left names a process that is gone. */
export function killed(): RunnerSession {
  const s = { ...session(), pid: DEAD_PID };
  writeSession(store.paths, s, slot());
  return s;
}

const EXIT: ChildExit = { code: 0, signal: null, error: null };
/** What one scripted launch does: exit at once (nothing), or run until `done` or a kill. */
type Act = (
  jobId: string,
  input: LaunchInput,
) => { done?: Promise<ChildExit>; hang?: boolean } | undefined;

export interface Children {
  launch: (input: LaunchInput) => ClaudeChild;
  /** The job of each launch, in order. */
  calls: string[];
  /** Launches made while an earlier child's `done` was unresolved: always 0 in a sound run. */
  overlaps: number;
  killed: number;
  /** Children whose `done` has not resolved. */
  live: number;
}

/** A stand-in for the Claude child that counts live children: the n-th launch runs the n-th act (the last repeats). */
export function children(...acts: Act[]): Children {
  const c: Children = {
    calls: [],
    overlaps: 0,
    killed: 0,
    live: 0,
    launch: (input) => {
      const jobId = /job-[0-9a-f]{8}/.exec(input.prompt)?.[0] ?? '';
      if (c.live > 0) c.overlaps += 1;
      c.calls.push(jobId);
      c.live += 1;
      const act = acts[Math.min(c.calls.length, acts.length) - 1]?.(jobId, input);
      const stop = Promise.withResolvers<ChildExit>();
      const done = act?.hang
        ? stop.promise
        : Promise.race([act?.done ?? Promise.resolve(EXIT), stop.promise]);
      void done.then(() => (c.live -= 1));
      return {
        pid: DEAD_PID,
        startedAt: new Date().toISOString(),
        done,
        kill: () => {
          c.killed += 1;
          stop.resolve({ code: null, signal: 'SIGTERM', error: null });
        },
      };
    },
  };
  return c;
}

/**
 * No real waits: a zero-length timer per pause (so a child's exit is seen between polls), and a
 * poll of a minute, so one poll of a running child makes a job that waits for CI due again.
 */
export const QUICK: RunOptions = {
  sleep: () => delay(0),
  pollMs: 60_000,
  githubBackoff: [0, 0, 0, 0, 0],
  queueWaits: { boundSeconds: 0 },
};
export const resume = (c: Children, opts: RunOptions = {}) =>
  resumeSession(store, {}, { launch: c.launch, ...QUICK, ...opts });
export const jobsOf = (ticketId: number) => ticketJobs(store.db, ticketId);
