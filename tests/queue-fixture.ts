/**
 * Seeds for the queue liveness and recovery metrics (ticket 0386): tickets, jobs, and session
 * log lines at chosen minutes, on a temporary store. State is per test file.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { eq } from 'drizzle-orm';

import { runnerPaths } from '../src/core/paths.ts';
import { repoScope } from '../src/ops/repo.ts';
import { appendEvent } from '../src/storage/events.ts';
import { createJob } from '../src/storage/jobs.ts';
import { jobs, ticketEvents } from '../src/storage/schema.ts';
import { appendTicketEvent, createTicket } from '../src/storage/tickets.ts';
import type { TempStore } from './helpers.ts';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const T0 = Math.floor((Date.now() - 300 * HOUR) / HOUR) * HOUR;
export const at = (min: number) => new Date(T0 + min * MIN).toISOString();
export const ALPHA = 'github.com/acme/alpha';
export const BETA = 'github.com/acme/beta';
export const GAMMA = 'github.com/acme/gamma';

const pathOf = (repo: string) => `/repos/${repo.split('/').at(-1) ?? ''}`;

export type TicketEv = [min: number, type: string, payload?: Record<string, unknown>];

/** A ticket of `repo` created at `min`, with later events at theirs. */
export function ticket(
  store: TempStore,
  repo: string,
  min: number,
  o: { type?: string; dependsOn?: number[]; events?: TicketEv[] } = {},
): number {
  const { id } = createTicket(store, {
    title: 'T',
    type: o.type ?? 'chore',
    body: 'b',
    repo,
    repoPath: pathOf(repo),
    dependsOn: o.dependsOn,
  });
  store.db
    .update(ticketEvents)
    .set({ createdAt: at(min) })
    .where(eq(ticketEvents.ticketId, id))
    .run();
  for (const [m, type, payload] of o.events ?? []) ticketEvent(store, id, m, type, payload);
  return id;
}

export function ticketEvent(
  store: TempStore,
  id: number,
  min: number,
  type: string,
  payload: Record<string, unknown> = {},
): void {
  appendTicketEvent(store.db, id, { type, payload }, null, at(min));
}

export type JobEv = [min: number, type: string, payload?: Record<string, unknown>];

/** A job created at `min` with the row fields `over` and events at their minutes. */
export function job(
  store: TempStore,
  repo: string,
  min: number,
  over: Partial<typeof jobs.$inferInsert>,
  evs: JobEv[] = [],
): string {
  const { id } = createJob(store, {
    title: 'Job',
    description: 'Seeded',
    repo,
    repoPath: pathOf(repo),
    baseBranch: 'main',
  });
  store.db
    .update(jobs)
    .set({ createdAt: at(min), ...over })
    .where(eq(jobs.id, id))
    .run();
  for (const [m, type, payload] of evs) appendEvent(store.db, id, type, payload ?? {}, 'x', at(m));
  return id;
}

/** One session log line: `at` in minutes, everything else as written. */
export type Line = { kind: string; session: string; min: number } & Record<string, unknown>;

export const open = (kind: 'start' | 'resume', session: string, min: number): Line => ({
  kind,
  session,
  min,
});
export const end = (session: string, min: number, code: string): Line => ({
  kind: 'end',
  session,
  min,
  code,
  reason: `${code} reason`,
});
export const take = (session: string, min: number, ticket: number): Line => ({
  kind: 'take',
  session,
  min,
  ticket,
  how: 'next',
  pick: 'ready',
  admitted: false,
  reason: null,
  outOfOrder: null,
});
/** The `start` and `end` lines of one wait from `from` to `to`. */
export const wait = (
  session: string,
  from: number,
  to: number,
  what = 'queue',
  outcome = 'bound',
  jobId: string | null = null,
): Line[] => {
  const line = { kind: 'wait', session, wait: what, reason: 'r', until: at(to), ticket: null };
  return [
    { ...line, min: from, phase: 'start', job: jobId },
    { ...line, min: to, phase: 'end', job: jobId, startedAt: at(from), outcome },
  ];
};

/** Write `lines` as the session log of `identity`'s slot (the unscoped one for null); its key. */
export function sessionLog(
  store: TempStore,
  identity: string | null,
  lines: Line[],
): string | null {
  const key = identity === null ? undefined : (repoScope(identity, null)?.key ?? '');
  const file = runnerPaths(store.paths, key).log;
  mkdirSync(dirname(file), { recursive: true });
  const text = lines.map(({ min, ...l }) =>
    JSON.stringify({ ...l, at: at(min), pid: 1, build: 'aaa111', mode: 'queue', scope: identity }),
  );
  writeFileSync(file, text.join('\n') + '\n');
  return key ?? null;
}
