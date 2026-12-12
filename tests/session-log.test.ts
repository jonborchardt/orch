/**
 * The controller session log (ticket 0266, decision 2026-11-29-controller-session-log): each
 * slot's `sessions.jsonl` keeps every run's start or resume and its end, a killed run is closed as
 * `interrupted` by whichever lock-taking command comes next, and `runner.*` events name the
 * controller session and build. Evidence only: nothing in `src/` but runner-state.ts reads it.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runnerPaths } from '../src/core/paths.ts';
import {
  resumeSession,
  type RunOptions,
  RUNNER_SESSION,
  runnerStatus,
  startSession,
  stopSession,
} from '../src/ops/run.ts';
import {
  acquireRunnerLock,
  appendSessionEvidence,
  appendSessionLog,
  readSession,
  readSessionEvidence,
  readSessionLog,
  type RunnerLock,
  type RunnerSession,
  type SessionEvidence,
  type SessionLogEntry,
  writeSession,
} from '../src/ops/runner-state.ts';
import { dispatchJob } from '../src/ops/dispatch.ts';
import { claimJob, releaseJob, transitionJob } from '../src/storage/jobs.ts';
import {
  type Act,
  clone,
  DEAD_PID,
  done,
  eventsOf,
  hanging,
  jobsOf,
  launcher,
  quick,
  store,
  ticket,
} from './run-fixture.ts';

const STAMP = () => 'c0ffee@1';
const log = () => readSessionLog(store.paths);
const kinds = (entries: SessionLogEntry[]) =>
  entries.map((e) => (e.kind === 'end' ? `end ${e.code ?? '?'}` : e.kind));
const queueRun = (l: { launch: NonNullable<RunOptions['launch']> }, o: RunOptions = {}) =>
  startSession(
    store,
    { mode: 'queue', repo: null },
    { launch: l.launch, ...quick, build: STAMP, ...o },
  );

/** A session that escalates and exits still holding the job. */
const escalate: Act = (job) => {
  const { token } = claimJob(store, job.id, { session: RUNNER_SESSION });
  transitionJob(store, job.id, 'start', { token });
  transitionJob(store, job.id, 'escalate', { token, reason: 'two designs are possible' });
};

const TAKE: SessionEvidence = {
  kind: 'take',
  ticket: 9999,
  how: 'next',
  pick: 'ready',
  admitted: false,
  reason: null,
  outOfOrder: null,
};
const WAIT: SessionEvidence = {
  kind: 'wait',
  phase: 'start',
  wait: 'queue',
  reason: 'a lease',
  until: '2026-12-04T00:00:00.000Z',
  ticket: null,
  job: null,
};

/**
 * What a controller killed mid-run leaves: its `start` on the log with no `end`, its lock given up
 * (no live holder), and its `runner.json` unfinished, here with one blocked result.
 */
function killedRun(id: string | undefined): void {
  const ts = new Date(Date.now() - 60_000).toISOString();
  const session: RunnerSession = {
    ...(id === undefined ? {} : { id }),
    pid: DEAD_PID,
    startedAt: ts,
    beatAt: ts,
    mode: 'queue',
    repo: null,
    ticket: null,
    inFlight: [],
    children: [],
    results: [
      {
        ticketId: 9999,
        title: 'Gone',
        repo: 'x',
        jobId: null,
        outcome: 'blocked',
        code: 'blocked',
        reason: 'earlier',
        relands: 0,
        next: null,
      },
    ],
    skipped: [],
    finished: null,
  };
  const release = acquireRunnerLock(store.paths);
  if (id !== undefined) {
    appendSessionLog(store.paths, undefined, release, { kind: 'start', session, build: 'old' });
    // What it did before it died (ticket 0368): the run is still closed as `interrupted`.
    expect(appendSessionEvidence(store.paths, undefined, release, session, TAKE)).toBe(true);
    expect(appendSessionEvidence(store.paths, undefined, release, session, WAIT)).toBe(true);
  }
  writeSession(store.paths, session);
  release();
}

describe('sessions.jsonl: a durable record of every run', () => {
  it('keeps start, stop, resume, and finished across a later orch start, with one id per session (AC1)', async () => {
    const id = ticket('Logged');

    const stopped = await queueRun(hanging());
    expect(stopped.stopped).toBe(true);
    const first = readSession(store.paths)?.id;
    expect(first).toMatch(/^[0-9a-f-]{36}$/);

    const resumed = await resumeSession(
      store,
      {},
      { launch: launcher(done).launch, ...quick, build: STAMP },
    );
    expect(resumed.completed).toBe(1);
    expect(readSession(store.paths)?.id).toBe(first);

    await queueRun(launcher());
    const second = readSession(store.paths)?.id;
    expect(second).not.toBe(first);

    const entries = log();
    expect(kinds(entries)).toEqual([
      'start',
      'end stopped',
      'resume',
      'end finished',
      'start',
      'end finished',
    ]);
    expect(entries.map((e) => e.session)).toEqual([first, first, first, first, second, second]);
    for (const e of entries) {
      expect(e).toMatchObject({
        pid: process.pid,
        build: 'c0ffee',
        mode: 'queue',
        scope: null,
        ticket: null,
      });
    }
    // Counts are the session's totals at that moment.
    expect(entries[1]).toMatchObject({ attempted: 1, done: 0, passedOver: 0 });
    expect(entries[1]?.reason).toContain('stopped on request');
    expect(entries[3]).toMatchObject({ attempted: 1, done: 1, passedOver: 0 });
    for (const e of entries.filter((x) => x.kind === 'end')) {
      expect(Object.keys(e)).toEqual(
        expect.arrayContaining(['reason', 'code', 'attempted', 'done', 'passedOver', 'build']),
      );
    }
    for (const e of entries.filter((x) => x.kind !== 'end')) expect(e).not.toHaveProperty('code');

    // AC3: the job's runner.session events name the controller session and the stamp's commit.
    const job = jobsOf(id)[0]?.id ?? '';
    const runs = eventsOf(job, 'runner.session');
    expect(runs.length).toBeGreaterThan(0);
    for (const e of runs)
      expect(e.payload).toMatchObject({ controllerSession: first, buildCommit: 'c0ffee' });
  });

  it('kill then orch resume: the killed run is closed as interrupted, then the resumed run ends (AC2a)', async () => {
    killedRun('killed-1');

    await resumeSession(store, {}, { launch: launcher().launch, ...quick, build: STAMP });

    const entries = log();
    expect(kinds(entries)).toEqual(['start', 'end interrupted', 'resume', 'end finished']);
    expect(entries.map((e) => e.session)).toEqual(['killed-1', 'killed-1', 'killed-1', 'killed-1']);
    // The interrupted end keeps the killed run's identity, at its last heartbeat, with the snapshot.
    expect(entries[1]).toMatchObject({
      build: 'old',
      at: readSession(store.paths)?.startedAt,
      attempted: 1,
      done: 0,
      passedOver: 1,
    });
    expect(entries[3]).toMatchObject({ build: 'c0ffee', attempted: 1, done: 0, passedOver: 1 });
  });

  it('kill, orch stop, orch start: interrupted, then discarded, then a new session (AC2b)', async () => {
    killedRun('killed-2');

    expect(stopSession(store, 'now', 0).message).toMatch(/discarded/);
    await queueRun(launcher());

    const entries = log();
    expect(kinds(entries)).toEqual([
      'start',
      'end interrupted',
      'end discarded',
      'start',
      'end finished',
    ]);
    expect(entries.slice(0, 3).map((e) => e.session)).toEqual(['killed-2', 'killed-2', 'killed-2']);
    expect(entries[3]?.session).not.toBe('killed-2');
    expect(entries[3]?.session).toBe(entries[4]?.session);
    for (const e of [entries[1], entries[2]]) {
      expect(e).toMatchObject({ attempted: 1, done: 0, passedOver: 1 });
    }
    expect(entries[2]?.reason).toContain('discarded');
  });
});

describe('runner.* events name the controller session and build (AC3)', () => {
  it('carries controllerSession and a null buildCommit without a stamp, on runner.session and runner.stopped', async () => {
    const id = ticket('Escalates');

    const s = await startSession(
      store,
      { mode: 'ticket', ticket: id },
      { launch: launcher(escalate).launch, ...quick, build: () => null },
    );

    expect(s.tickets[0]?.outcome).toBe('needs-human');
    const controller = doSessionId();
    const job = jobsOf(id)[0]?.id ?? '';
    const events = [...eventsOf(job, 'runner.session'), ...eventsOf(job, 'runner.stopped')];
    expect(eventsOf(job, 'runner.stopped')).toHaveLength(1);
    for (const e of events) {
      expect(e.payload).toMatchObject({ controllerSession: controller, buildCommit: null });
    }
  });
});

/** The id of the one `orch do` session: it lives in its ticket's repository slot. */
function doSessionId(): string | undefined {
  const root = runnerPaths(store.paths).root;
  const [key] = readdirSync(root);
  return readSession(store.paths, key)?.id;
}

describe('the controller resumes a job as source controller (AC5)', () => {
  it('records source controller on the job.resumed its own resume causes', async () => {
    const id = ticket('Failed earlier');
    const job = dispatchJob(store, { ticket: id, session: RUNNER_SESSION, cwd: clone }).job;
    const { token } = claimJob(store, job.id, { session: 'earlier' });
    transitionJob(store, job.id, 'start', { token });
    transitionJob(store, job.id, 'fail', { token, reason: 'crashed' });
    releaseJob(store, job.id, { token });

    await startSession(
      store,
      { mode: 'ticket', ticket: id },
      { launch: launcher(done).launch, ...quick, build: STAMP },
    );

    const resumed = eventsOf(job.id, 'job.resumed');
    expect(resumed.length).toBeGreaterThan(0);
    expect(resumed[0]?.payload).toMatchObject({ source: 'controller' });
    expect(resumed[0]?.payload).not.toHaveProperty('choice');
  });
});

describe('older records and a damaged log (AC7)', () => {
  it('reads, shows, and resumes a runner.json without an id; resume assigns one and logs it', async () => {
    killedRun(undefined);
    expect(readSession(store.paths)?.id).toBeUndefined();
    expect(runnerStatus(store).controllers).toHaveLength(1);

    await resumeSession(store, {}, { launch: launcher().launch, ...quick, build: STAMP });

    const assigned = readSession(store.paths)?.id;
    expect(assigned).toMatch(/^[0-9a-f-]{36}$/);
    expect(kinds(log())).toEqual(['resume', 'end finished']);
    expect(log().map((e) => e.session)).toEqual([assigned, assigned]);
  });

  it('reads a missing log as empty and skips a malformed line', () => {
    expect(readSessionLog(store.paths, 'no-such-slot')).toEqual([]);
    const file = runnerPaths(store.paths).log;
    mkdirSync(join(file, '..'), { recursive: true });
    const good = {
      kind: 'start',
      session: 's',
      at: 'x',
      pid: 1,
      build: null,
      mode: 'queue',
      scope: null,
      ticket: null,
    };
    writeFileSync(file, JSON.stringify(good) + '\n{"kind": "end", trunc\nnull\n42\n');
    appendFileSync(file, JSON.stringify({ ...good, kind: 'other' }) + '\n');
    expect(readSessionLog(store.paths)).toEqual([good]);
  });
});

describe('the log never changes an outcome (AC8)', () => {
  it('a failed append is logged and the run goes on', async () => {
    mkdirSync(runnerPaths(store.paths).log, { recursive: true }); // appending to a directory fails
    const lines: string[] = [];

    const s = await queueRun(launcher(), { log: (l: string) => lines.push(l) });

    expect(s.stopped).toBe(false);
    expect(readSession(store.paths)?.finished).not.toBeNull();
    expect(lines.filter((l) => l.includes('session log: not appended'))).toHaveLength(2);
  });

  it('a failed evidence append is said once and changes no outcome (ticket 0368)', async () => {
    const a = ticket('First');
    const b = ticket('Second');
    mkdirSync(runnerPaths(store.paths).log, { recursive: true });
    const lines: string[] = [];

    const s = await queueRun(launcher(done), { log: (l: string) => lines.push(l) });

    // Two takes failed to append; the run says so once and finishes both tickets.
    expect(lines.filter((l) => l.includes('evidence lines are not being appended'))).toHaveLength(
      1,
    );
    expect(s.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [a, 'done'],
      [b, 'done'],
    ]);
    expect(readSessionEvidence(store.paths)).toEqual([]);
  });

  it('keeps run boundaries and evidence lines apart, and appends none after the lock is lost', async () => {
    const id = ticket('Taken once');

    await queueRun(launcher(done));

    // `readSessionLog` still returns run boundaries only; the take is the other reader's.
    expect(kinds(log())).toEqual(['start', 'end finished']);
    const taken = readSessionEvidence(store.paths);
    expect(taken).toMatchObject([{ kind: 'take', ticket: id, session: log()[0]?.session }]);
    const lost = Object.assign(() => undefined, { owned: () => false }) as RunnerLock;
    const session = { id: 'x' } as unknown as RunnerSession;
    expect(appendSessionEvidence(store.paths, undefined, lost, session, TAKE)).toBe(true);
    expect(readSessionEvidence(store.paths)).toEqual(taken);
  });

  it('appends nothing after the lock is lost', () => {
    const lost = Object.assign(() => undefined, { owned: () => false }) as RunnerLock;
    const session = {
      id: 'x',
      mode: 'queue',
      scope: undefined,
      ticket: null,
      results: [],
      skipped: [],
      beatAt: '',
    } as unknown as RunnerSession;
    appendSessionLog(store.paths, undefined, lost, { kind: 'start', session, build: null });
    expect(log()).toEqual([]);
  });
});

describe('nothing decides from the log (AC6)', () => {
  // server/transcript.ts has its own `readSessionLog` (a Claude transcript): what is refused is
  // taking runner-state's, by name or through a namespace import of the module.
  const imports = (text: string) =>
    [...text.matchAll(/import\s+([^;]*?)\s+from\s+'[^']*runner-state\.ts'/g)].map(
      (m) => m[1] ?? '',
    );

  // The one report that reads it (ticket 0298): `orch metrics`, which the controller never imports.
  it('no src/ module but runner-state.ts and ops/metrics.ts takes readSessionLog, and run.ts imports the writer', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) =>
      /\.tsx?$/.test(f),
    );
    expect(files.length).toBeGreaterThan(50);
    const readers = files.filter((f) =>
      imports(readFileSync(join(src, f), 'utf8')).some(
        (names) =>
          names.includes('readSessionLog') ||
          names.includes('readSessionEvidence') ||
          names.includes('*'),
      ),
    );
    expect(readers).toEqual([join('ops', 'metrics.ts')]);
    const runText = readFileSync(join(src, 'ops', 'run.ts'), 'utf8');
    const run = imports(runText);
    expect(run.join()).toContain('appendSessionLog');
    expect(run.join()).not.toContain('readSessionLog');
    expect(run.join()).toContain('appendSessionEvidence');
    expect(run.join()).not.toContain('readSessionEvidence');
    const importsMetrics = (text: string) => /from\s+'[^']*metrics\.ts'/.test(text);
    expect(importsMetrics(runText)).toBe(false);
    expect(importsMetrics("import { metrics } from './metrics.ts';")).toBe(true);
    // The check itself sees a reader.
    expect(imports("import { readSessionLog } from './runner-state.ts';")).toEqual([
      '{ readSessionLog }',
    ]);
  });
});
