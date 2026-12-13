/**
 * A rebuilt `orch`, a database a newer orch migrated, or a `factory.json` that fails validation
 * ends the run resumably, never as a ticket failure (decisions
 * 2026-11-25-environment-stops-are-resumable, 2026-12-12-newer-database-ends-the-run). Uses
 * tests/run-fixture.ts.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { summaryExitCode } from '../src/cli/run.ts';
import { endsRun } from '../src/core/workflow.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { configPath } from '../src/ops/factory.ts';
import { REBUILT_REASON, resumeSession, startSession } from '../src/ops/run.ts';
import { writeSession } from '../src/ops/runner-state.ts';
import { getJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import {
  type Act,
  clone,
  DEAD_PID,
  done,
  eventsOf,
  jobsOf,
  type Launcher,
  launcher,
  quick,
  status,
  store,
  ticket,
  lastSession,
} from './run-fixture.ts';

const BAD = 'factory.json: model for "spec-writer" must be one of';

/** Make `factory.json` invalid the way the incident did; returns the undo. */
function breakConfig(): () => void {
  const file = configPath(store);
  const good = readFileSync(file, 'utf8');
  const raw = JSON.parse(good) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...raw, models: { 'spec-writer': 'gpt-9' } }));
  return () => {
    writeFileSync(file, good);
  };
}

/** A build identity that reads `v1` the first `n` times and `v2` after. */
function rebuiltAfter(n: number): () => string {
  let reads = 0;
  return () => (++reads > n ? 'v2' : 'v1');
}

const run = (l: Launcher, build?: () => string | null, repo: string | null = null) =>
  startSession(store, { mode: 'queue', repo }, { launch: l.launch, ...quick, build });

/** Run-wide in either session kind (ticket 0264): every repository, and one. */
const SCOPES: [string, () => string | null][] = [
  ['every repository', () => null],
  ['one repository', () => clone],
];

describe('a rebuilt orch stops the session resumably', () => {
  it.each(SCOPES)(
    'over %s: stops before the child launch, leaves the job untouched, and orch resume continues it',
    async (_, repo) => {
      const first = ticket('In flight', { priority: 'P1' });
      const second = ticket('Waits', { priority: 'P2' });
      const l = launcher(done);

      // Reads: drive's start, the queue's pre-ticket check, then the launch check sees v2.
      const s = await run(l, rebuiltAfter(2), repo());

      expect(l.calls).toHaveLength(0);
      expect(s.reason).toContain(REBUILT_REASON);
      expect(s.tickets).toMatchObject([
        { ticketId: first, outcome: 'blocked', code: 'orch-rebuilt', next: 'orch resume' },
      ]);
      expect(summaryExitCode(s)).toBe(1);
      const [job] = jobsOf(first);
      const jobId = job?.id ?? '';
      expect(lastSession()).toMatchObject({
        finished: null,
        inFlight: [{ ticketId: first, jobId: jobId }],
      });
      const after = getJob(store.db, jobId);
      expect([after.stage, after.status, after.round, after.ownerSession]).toEqual([
        job?.stage,
        job?.status,
        job?.round,
        null,
      ]);
      expect(jobsOf(second)).toHaveLength(0);

      const r = await resumeSession(store, {}, { launch: l.launch, ...quick });
      expect(l.calls[0]?.jobId).toBe(jobId);
      expect(jobsOf(first).map((j) => j.id)).toEqual([jobId]);
      expect(r.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
        [first, 'done'],
        [second, 'done'],
      ]);
    },
  );

  it('a rebuild seen before the next ticket dispatches nothing for it', async () => {
    const first = ticket('Runs', { priority: 'P1' });
    const second = ticket('Not started', { priority: 'P2' });
    let version = 'v1';
    const rebuildThenFinish: Act = (job, input) => {
      version = 'v2';
      done(job, input);
    };

    const s = await run(launcher(rebuildThenFinish), () => version);

    expect(s.reason).toBe(REBUILT_REASON);
    expect(s.handoff).toEqual({ repo: null });
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[first, 'done']]);
    expect(jobsOf(second)).toHaveLength(0);
    expect(lastSession()).toMatchObject({ finished: null, inFlight: [] });
    expect(s).toMatchObject({ stopped: false, interrupted: true, blocked: 0 });
    expect(summaryExitCode(s)).toBe(1);
  });

  it('no build stamp at start never stops the run', async () => {
    const id = ticket('Runs anyway');
    let reads = 0;
    const s = await run(launcher(done), () => (reads++ === 0 ? null : 'v2'));
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[id, 'done']]);
    expect(lastSession()?.finished).not.toBeNull();
  });
});

describe('a bad factory.json stops the session resumably', () => {
  it.each(SCOPES)(
    'over %s: is bad-config, not error, and the ticket is continued on resume',
    async (_, repo) => {
      expect(
        ['bad-config', 'orch-rebuilt'].map((c) =>
          endsRun(c, { wholeQueue: true, transient: false, afterClaudeFailure: false }),
        ),
      ).toEqual([true, true]);
      const first = ticket('Breaks the config', { priority: 'P1' });
      const second = ticket('Waits', { priority: 'P2' });
      let undo: () => void = () => undefined;
      // The job finishes, then the merge's config read fails: runTicket's catch.
      const breaks: Act = (job, input) => {
        undo = breakConfig();
        done(job, input);
      };
      const l = launcher(breaks, done);

      const s = await run(l, undefined, repo());

      expect(s.reason).toContain(BAD);
      expect(s.handoff).toBeUndefined(); // never handed to a new build: not a rebuild
      expect(s.tickets).toMatchObject([
        { ticketId: first, outcome: 'blocked', code: 'bad-config', next: 'orch resume' },
      ]);
      expect(lastSession()).toMatchObject({ finished: null, inFlight: [{ ticketId: first }] });
      expect(jobsOf(second)).toHaveLength(0);

      undo();
      const r = await resumeSession(store, {}, { launch: l.launch, ...quick });
      expect(r.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
        [first, 'done'],
        [second, 'done'],
      ]);
      expect(status(first)).toBe('done');
    },
  );

  it('after a stop before any ticket, orch resume continues the stranded ticket first', async () => {
    const stranded = ticket('Stranded', { priority: 'P3' });
    const job = dispatchJob(store, { ticket: stranded, session: 'earlier', cwd: clone }).job;
    store.db
      .update(jobs)
      .set({ stage: 'build', status: 'pending', ownerSession: null, ownerToken: null })
      .where(eq(jobs.id, job.id))
      .run();
    const ready = ticket('Ready', { priority: 'P1' });
    const undo = breakConfig();
    const l = launcher(done);

    const s = await run(l);

    expect(s.reason).toContain(BAD);
    expect(s.handoff).toBeUndefined();
    expect(s.tickets).toHaveLength(0);
    expect(l.calls).toHaveLength(0);
    expect(lastSession()).toMatchObject({ finished: null, inFlight: [] });
    expect(s).toMatchObject({ stopped: false, interrupted: true });
    expect(summaryExitCode(s)).toBe(1);

    // A run-wide result on record does not pass the ticket over either.
    const session = lastSession();
    if (session === null) throw new Error('no session');
    const ts = new Date().toISOString();
    writeSession(store.paths, {
      ...session,
      pid: DEAD_PID,
      beatAt: ts,
      results: [
        {
          ticketId: stranded,
          title: 'Stranded',
          repo: 'x',
          jobId: job.id,
          outcome: 'blocked',
          code: 'bad-config',
          reason: 'earlier',
          relands: 0,
          next: 'orch resume',
        },
      ],
    });
    undo();
    const r = await resumeSession(store, {}, { launch: l.launch, ...quick });

    expect(l.calls[0]?.jobId).toBe(job.id);
    expect(jobsOf(stranded).map((j) => j.id)).toEqual([job.id]);
    expect(r.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [stranded, 'done'],
      [ready, 'done'],
    ]);
  });
});

describe('a database migrated by a newer orch stops the session resumably (ticket 0489)', () => {
  const FUTURE = '29990101000000_future';
  /** What a newer orch's migration leaves: a recorded migration this build does not ship. */
  const migrateAhead = () => {
    store.db.run(
      sql`INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES ('x', 0, ${FUTURE})`,
    );
  };
  const migrateBack = () => {
    store.db.run(sql`DELETE FROM __drizzle_migrations WHERE name = ${FUTURE}`);
  };
  /** A ticket whose job waits in `review`, unowned, as job-402cac7c did. */
  const inReview = () => {
    const id = ticket('In review');
    const job = dispatchJob(store, { ticket: id, session: 'earlier', cwd: clone }).job;
    store.db
      .update(jobs)
      .set({ stage: 'review', status: 'pending', ownerSession: null, ownerToken: null })
      .where(eq(jobs.id, job.id))
      .run();
    return { id, jobId: job.id };
  };

  it('migrated under a session: one launch, database-newer instead of no-progress, and resume continues', async () => {
    expect(
      endsRun('database-newer', { wholeQueue: false, transient: false, afterClaudeFailure: false }),
    ).toBe(true);
    const { id, jobId } = inReview();
    // The session's orch commands are all refused: it registers nothing and exits.
    const l = launcher(migrateAhead, done);

    const s = await run(l);

    expect(l.calls.map((c) => c.jobId)).toEqual([jobId]);
    const stops = eventsOf(jobId, 'runner.stopped').map((e) => e.payload);
    expect(stops.at(-1)).toMatchObject({ code: 'database-newer', next: 'orch resume' });
    expect(String(stops.at(-1)?.['reason'])).toContain(FUTURE);
    expect(stops.map((p) => p['code'])).not.toContain('no-progress');
    const after = getJob(store.db, jobId);
    expect([after.stage, after.ownerSession]).toEqual(['review', null]);
    expect(s.reason).toContain(FUTURE);
    expect(s.handoff).toBeUndefined(); // this build cannot hand off to one it does not know
    expect(s.tickets).toMatchObject([
      { ticketId: id, outcome: 'blocked', code: 'database-newer', next: 'orch resume' },
    ]);
    expect(s).toMatchObject({ stopped: false, interrupted: true });
    expect(summaryExitCode(s)).toBe(1);
    expect(lastSession()).toMatchObject({ finished: null, inFlight: [{ ticketId: id, jobId }] });

    migrateBack();
    const r = await resumeSession(store, {}, { launch: l.launch, ...quick });
    expect(l.calls.map((c) => c.jobId)).toEqual([jobId, jobId]);
    expect(r.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[id, 'done']]);
  });

  it('already newer before the first ticket: no session is launched', async () => {
    const { jobId } = inReview();
    migrateAhead();
    const l = launcher(done);

    const s = await run(l);

    expect(l.calls).toHaveLength(0);
    expect(s.reason).toContain(FUTURE);
    expect(s.tickets).toHaveLength(0);
    expect(s).toMatchObject({ stopped: false, interrupted: true });
    expect(summaryExitCode(s)).toBe(1);
    expect(lastSession()).toMatchObject({ finished: null, inFlight: [] });
    expect(getJob(store.db, jobId).stage).toBe('review');
  });

  it('a rebuilt orch wins over a newer database: the new build knows the migration', async () => {
    ticket('Waits');
    migrateAhead();
    const l = launcher(done);

    // Reads: drive's start is v1, the queue's pre-ticket check sees v2.
    const s = await run(l, rebuiltAfter(1));

    expect(l.calls).toHaveLength(0);
    expect(s.reason).toBe(REBUILT_REASON);
    expect(s.handoff).toEqual({ repo: null });
  });
});
