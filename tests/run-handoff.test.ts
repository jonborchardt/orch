/**
 * A controller that halts on a rebuilt `orch` hands its session to the new build's `orch resume`
 * as one foreground child (decision 2026-11-26-rebuilt-controller-hands-off). The child is a fake
 * launcher here; where it matters it runs `resumeSession` in-process the way the real child would.
 * Uses tests/run-fixture.ts.
 */
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { summaryExitCode } from '../src/cli/run.ts';
import { attributeInterventions } from '../src/core/intervention.ts';
import { installRoot } from '../src/core/paths.ts';
import { runnerScope } from '../src/ops/repo.ts';
import {
  handOff,
  HANDOFF_ENV,
  type HandoffLaunch,
  HANDOFF_REFUSAL_MS,
  resumeSession,
  RUNNER_SESSION,
  type RunSummary,
  startSession,
} from '../src/ops/run.ts';
import { requestStop, runnerSlots, writeSession } from '../src/ops/runner-state.ts';
import { listEvents } from '../src/storage/events.ts';
import { getJob } from '../src/storage/jobs.ts';
import {
  type Act,
  beta,
  clone,
  DEAD_PID,
  done,
  hanging,
  jobsOf,
  lastSession,
  launcher,
  quick,
  store,
  ticket,
} from './run-fixture.ts';

/** A build identity that reads `v1` the first `n` times and `v2` after. */
function rebuiltAfter(n: number): () => string {
  let reads = 0;
  return () => (++reads > n ? 'v2' : 'v1');
}

/** Drive start, the queue's pre-ticket check, then the launch check sees the rebuild. */
const rebuilt = (repo: string | null = null): Promise<RunSummary> =>
  startSession(
    store,
    { mode: 'queue', repo },
    { launch: launcher(done).launch, ...quick, build: rebuiltAfter(2) },
  );

/** A fake child launcher: records each call and answers with `child`. */
function child(run: (args: readonly string[], env: NodeJS.ProcessEnv) => Promise<number | null>) {
  const calls: { exe: string; args: readonly string[] }[] = [];
  const launch: HandoffLaunch = (exe, args, env) => {
    calls.push({ exe, args });
    return run(args, env);
  };
  return { calls, launch };
}

function handoffOf(s: RunSummary): NonNullable<RunSummary['handoff']> {
  if (s.handoff === undefined) throw new Error('no handoff');
  return s.handoff;
}

/**
 * The new build's `orch resume`, in-process: the slot `--repo` names, else the only one; a
 * hand-off when the child's environment carries the mark, as `cli/run.ts` reads it.
 */
const resumeAs = (
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  opts: Parameters<typeof resumeSession>[2],
) => {
  const at = args.indexOf('--repo');
  const handoff = env[HANDOFF_ENV] === '1';
  return resumeSession(store, { ...(at < 0 ? {} : { repo: args[at + 1] }), handoff }, opts);
};

/** A fake child running `resumeAs`; `r` is its summary once it ran. */
function resuming(opts: Parameters<typeof resumeSession>[2]) {
  const out: { r: RunSummary | null } & ReturnType<typeof child> = {
    r: null,
    ...child(async (args, env) => {
      out.r = await resumeAs(args, env, opts);
      return summaryExitCode(out.r);
    }),
  };
  return out;
}

describe('a rebuilt controller hands its session to the new build', () => {
  it('leaves the session resumable and unlocked, then launches exactly one orch resume', async () => {
    const id = ticket('In flight');
    const s = await rebuilt();
    const [job] = jobsOf(id);
    let atLaunch: unknown = null;
    const c = child(() => {
      atLaunch = {
        session: lastSession(),
        owner: getJob(store.db, job?.id ?? '').ownerSession,
        live: runnerSlots(store.paths).filter((x) => x.pid !== null).length,
      };
      return Promise.resolve(0);
    });

    expect(s.handoff).toEqual({ repo: null });
    const code = await handOff(handoffOf(s), { log: () => undefined, launch: c.launch });

    expect(c.calls).toHaveLength(1);
    expect(c.calls[0]?.exe).toBe(process.execPath);
    expect(c.calls[0]?.args).toEqual([join(installRoot(), 'dist', 'cli', 'main.js'), 'resume']);
    expect(atLaunch).toMatchObject({
      session: { finished: null, inFlight: [{ ticketId: id, jobId: job?.id }] },
      owner: null,
      live: 0,
    });
    expect(code).toBe(0);
  });

  it("exits with the child's code: a late failure as it is, a signal as 1, --json passed on", async () => {
    ticket('In flight');
    const h = handoffOf(await rebuilt());
    let t = 0;
    const clock = () => (t += HANDOFF_REFUSAL_MS); // every child "ran" past the refusal window
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    const late = child(() => Promise.resolve(3));
    const killed = child(() => Promise.resolve(null));

    expect(await handOff(h, { log, clock, launch: late.launch, json: true })).toBe(3);
    expect(late.calls[0]?.args.slice(1)).toEqual(['resume', '--json']);
    expect(await handOff(h, { log, clock, launch: killed.launch })).toBe(1);
    expect(lines.some((l) => l.includes('refused'))).toBe(false);
  });

  it('a child that fails at once is reported and not retried; the session stays resumable', async () => {
    const id = ticket('In flight');
    const s = await rebuilt();
    const lines: string[] = [];
    const c = child(() => Promise.resolve(1));

    const code = await handOff(handoffOf(s), { log: (l) => lines.push(l), launch: c.launch });

    expect(c.calls).toHaveLength(1);
    expect(code).toBe(1);
    expect(lines.find((l) => l.includes('Handoff refused'))).toContain('orch resume');
    expect(lastSession()).toMatchObject({ finished: null, inFlight: [{ ticketId: id }] });
  });

  it('a child whose own run halts on a rebuild is its own decision: the parent hands off once', async () => {
    const id = ticket('In flight');
    const s = await rebuilt();
    const c = resuming({ launch: launcher(done).launch, ...quick, build: rebuiltAfter(1) });

    const code = await handOff(handoffOf(s), { log: () => undefined, launch: c.launch });

    expect(c.calls).toHaveLength(1);
    expect(code).toBe(1);
    expect(lastSession()).toMatchObject({ finished: null, inFlight: [{ ticketId: id }] });
  });
});

describe('after the handoff the child owns the slot', () => {
  it('names a scoped slot with --repo, and orch stop reaches the child', async () => {
    ticket('Hangs until stopped');
    const s = await rebuilt(clone);
    const l = hanging(); // its launch asks the live controller, the child, to stop now
    const c = resuming({ launch: l.launch, ...quick });

    expect(s.handoff).toEqual({ repo: clone });
    const code = await handOff(handoffOf(s), { log: () => undefined, launch: c.launch });

    expect(c.calls[0]?.args.slice(1)).toEqual(['resume', '--repo', clone]);
    expect(l.killed).toBe(1);
    expect(c.r).toMatchObject({ stopped: true });
    expect(code).toBe(0);
    expect(lastSession()).toMatchObject({ finished: null, pid: process.pid });
  });

  it('orch stop next written during the child run ends it after its ticket', async () => {
    const first = ticket('Finishes', { priority: 'P1' });
    const second = ticket('Never started', { priority: 'P2' });
    const key = runnerScope(clone).key;
    const s = await rebuilt(clone);
    const stopNext: Act = (job, input) => {
      requestStop(store.paths, 'next', key);
      done(job, input);
    };
    const c = resuming({ launch: launcher(stopNext).launch, ...quick });

    await handOff(handoffOf(s), { log: () => undefined, launch: c.launch });

    expect(c.r?.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[first, 'done']]);
    expect(jobsOf(second)).toHaveLength(0);
  });

  it('with two interrupted slots the child resumes the parent one', async () => {
    const id = ticket('Alpha');
    const s = await rebuilt(clone);
    const ts = new Date().toISOString();
    const betaKey = runnerScope(beta.clone).key;
    writeSession(
      store.paths,
      {
        pid: DEAD_PID,
        startedAt: ts,
        beatAt: ts,
        mode: 'queue',
        repo: beta.clone,
        ticket: null,
        inFlight: [],
        children: [],
        results: [],
        skipped: [],
        finished: null,
      },
      betaKey,
    );
    const c = resuming({ launch: launcher(done).launch, ...quick });

    const code = await handOff(handoffOf(s), { log: () => undefined, launch: c.launch });

    expect(code).toBe(0);
    expect(c.r?.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[id, 'done']]);
    const other = runnerSlots(store.paths).find((x) => x.key === betaKey);
    expect(other?.session?.finished).toBeNull();
  });
});

describe('only an orch-rebuilt halt hands off', () => {
  it('a finished run and a requested stop carry no handoff', async () => {
    ticket('Runs');
    const finished = await startSession(
      store,
      { mode: 'queue' },
      { launch: launcher(done).launch, ...quick },
    );
    expect(finished.handoff).toBeUndefined();
    ticket('Stopped');
    const stopped = await startSession(
      store,
      { mode: 'queue' },
      { launch: hanging().launch, ...quick },
    );
    expect(stopped).toMatchObject({ stopped: true });
    expect(stopped.handoff).toBeUndefined();
  });
});

describe('the hand-off is recorded on the job by the child that drives (ticket 0415)', () => {
  const eventsOf = (jobId: string) => listEvents(store.db, jobId, 1000);
  const rebuiltCauses = (jobId: string) =>
    attributeInterventions(getJob(store.db, jobId), eventsOf(jobId), RUNNER_SESSION).filter(
      (iv) => iv.cause === 'orch-rebuilt',
    );
  const handoffs = (jobId: string) => eventsOf(jobId).filter((e) => e.type === 'runner.handoff');
  const stops = (jobId: string) =>
    eventsOf(jobId).filter(
      (e) => e.type === 'runner.stopped' && e.payload['code'] === 'orch-rebuilt',
    );

  it('a child that resumes as a hand-off and drives names the stop; it is no intervention (AC5)', async () => {
    const id = ticket('In flight');
    const s = await rebuilt();
    const jobId = jobsOf(id)[0]?.id ?? '';
    expect(stops(jobId)).toHaveLength(1);
    expect(rebuiltCauses(jobId)).toHaveLength(1);
    const c = resuming({ launch: launcher(done).launch, ...quick });

    expect(await handOff(handoffOf(s), { log: () => undefined, launch: c.launch })).toBe(0);

    const [mark, ...more] = handoffs(jobId);
    expect(more).toEqual([]);
    expect(mark?.actor).toBe(RUNNER_SESSION);
    expect(mark?.payload).toMatchObject({
      stopped: stops(jobId)[0]?.id,
      controllerSession: lastSession()?.id,
    });
    expect(rebuiltCauses(jobId)).toEqual([]);
  });

  it('a refused child, then a person’s orch resume, leave none: the stop counts (AC6)', async () => {
    const id = ticket('In flight');
    const s = await rebuilt();
    const jobId = jobsOf(id)[0]?.id ?? '';
    const refused = child(() => Promise.resolve(1));

    expect(await handOff(handoffOf(s), { log: () => undefined, launch: refused.launch })).toBe(1);
    expect(handoffs(jobId)).toEqual([]);

    const r = await resumeSession(store, {}, { launch: launcher(done).launch, ...quick });
    expect(r.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([[id, 'done']]);
    expect(handoffs(jobId)).toEqual([]);
    expect(rebuiltCauses(jobId)).toHaveLength(1);
  });

  it('a marked child that halts again before driving records none (AC6)', async () => {
    const id = ticket('In flight');
    const s = await rebuilt();
    const jobId = jobsOf(id)[0]?.id ?? '';
    const c = resuming({ launch: launcher(done).launch, ...quick, build: rebuiltAfter(1) });

    expect(await handOff(handoffOf(s), { log: () => undefined, launch: c.launch })).toBe(1);

    expect(c.r).toMatchObject({ interrupted: true });
    expect(handoffs(jobId)).toEqual([]);
    expect(rebuiltCauses(jobId)).toHaveLength(1);
  });
});
