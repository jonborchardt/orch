/**
 * A refused gate is recorded on the job (ticket 0041, decision 2026-12-08-gate-refusals-on-the-job):
 * one `gate.refused` event from `src/ops/gates.ts` with the command, the stage, and the exact message.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { attributeInterventions } from '../src/core/intervention.ts';
import { recordVerdict, transitionGuarded } from '../src/ops/gates.ts';
import { eventsOfTypes, listEvents } from '../src/storage/events.ts';
import { getJob } from '../src/storage/jobs.ts';
import { add, type Ctx, go, makePolicyRepo, passSpec, start, verify } from './drive.ts';
import { commitFile, orch, tempDir, type TempStore, tempStore, writeArtifact } from './helpers.ts';

// AC6: a switch to make the event write fail as a lapsed lease would; otherwise the real one.
const fail = vi.hoisted(() => ({ event: false }));
vi.mock('../src/storage/jobs.ts', async (original) => {
  const real = await original<typeof import('../src/storage/jobs.ts')>();
  return {
    ...real,
    recordEvent: (...args: Parameters<typeof real.recordEvent>) => {
      if (fail.event) throw new Error('lease expired');
      return real.recordEvent(...args);
    },
  };
});

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makePolicyRepo());
  fail.event = false;
});
afterEach(() => {
  store.cleanup();
  for (const d of [clone, bare]) rmSync(d, { recursive: true, force: true });
});

/** Oldest first. */
const refusals = (id: string) => eventsOfTypes(store.db, id, ['gate.refused']).reverse();
const cli = (c: Ctx, ...args: string[]) =>
  orch(store.home, tempDir(), [...args, '--json'], { ORCH_TOKEN: c.token });
// The last stderr line is the error; Node may print a warning before it.
const errorOf = (err: string) =>
  (
    JSON.parse(err.trim().split('\n').pop() ?? '') as {
      error: { message: string; exitCode: number };
    }
  ).error;

/** In build, running, with one commit and a dirty worktree. */
function dirtyBuild(): Ctx {
  const c = start(store, clone);
  passSpec(store, c);
  go(store, c, 'start');
  commitFile(c.wt, 'src/export.ts', '// export\n');
  writeFileSync(join(c.wt, 'src/export.ts'), '// edited\n');
  return c;
}

describe('gate.refused', () => {
  it('AC1, AC9: a refused artifact add records the printed message; orch job events shows it', () => {
    const c = dirtyBuild();
    writeArtifact(c.dir, 'build.md');
    const r = cli(c, 'job', 'artifact', 'add', c.id, 'build.md');
    expect(r.code).toBe(1);
    const { message } = errorOf(r.err);
    expect(message).toContain('Worktree has uncommitted changes');
    const events = refusals(c.id);
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({ command: 'artifact add', stage: 'build', message });

    const json = cli(c, 'job', 'events', c.id);
    expect(json.code).toBe(0);
    const listed = (JSON.parse(json.out) as { type: string; payload: unknown }[]).find(
      (e) => e.type === 'gate.refused',
    );
    expect(listed?.payload).toEqual({ command: 'artifact add', stage: 'build', message });
    const text = orch(store.home, tempDir(), ['job', 'events', c.id]);
    expect(text.out).toContain('gate.refused');
    expect(text.out).toContain(message);
  });

  it('AC2: a refused review record records the message', () => {
    const c = dirtyBuild();
    writeArtifact(c.dir, 'round-1/review-security.md');
    let message = '';
    try {
      recordVerdict(store, c.id, { token: c.token, reviewer: 'security', verdict: 'pass' });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('a review verdict must describe a committed state');
    expect(refusals(c.id).map((e) => e.payload)).toEqual([
      { command: 'review record', stage: 'build', message },
    ]);
  });

  it('AC3: transition complete refused by a gate and by transitionJob each record one', () => {
    const c = start(store, clone);
    go(store, c, 'start');
    const missing = cli(c, 'job', 'transition', c.id, 'complete');
    expect(missing.code).toBe(1);
    const first = errorOf(missing.err).message;
    add(store, c, 'spec.md');
    add(store, c, 'spec-review-1.md');
    go(store, c, 'complete');
    go(store, c, 'start');
    commitFile(c.wt, 'src/export.ts', '// export\n');
    verify(store, c);
    add(store, c, 'build.md');
    commitFile(c.wt, 'src/later.ts', '// later\n');
    expect(() => go(store, c, 'complete')).toThrow(/HEAD is .* but/);
    const second = refusals(c.id)[1]?.payload['message'];
    expect(second).toMatch(/^HEAD is /);
    expect(refusals(c.id).map((e) => e.payload)).toEqual([
      { command: 'transition complete', stage: 'spec', message: first },
      { command: 'transition complete', stage: 'build', message: second },
    ]);
  });

  it('AC4: a wrong token or an unknown job writes nothing', () => {
    const c = dirtyBuild();
    const revision = getJob(store.db, c.id).revision;
    const r = orch(store.home, tempDir(), ['job', 'transition', c.id, 'complete'], {
      ORCH_TOKEN: 'wrong',
    });
    expect(r.code).toBe(4);
    const unknown = ['job', 'transition', 'job-00000000', 'complete'];
    expect(orch(store.home, tempDir(), unknown, { ORCH_TOKEN: c.token }).code).toBe(3);
    expect(refusals(c.id)).toEqual([]);
    expect(getJob(store.db, c.id).revision).toBe(revision);
  });

  it('AC5: success and a refused non-complete action write nothing', () => {
    const c = start(store, clone);
    passSpec(store, c);
    expect(() => go(store, c, 'complete')).toThrow();
    expect(refusals(c.id)).toHaveLength(1);
    go(store, c, 'start');
    expect(() => go(store, c, 'start')).toThrow();
    expect(refusals(c.id)).toHaveLength(1);
  });

  it('AC6: a failed event write leaves the original refusal', () => {
    const c = dirtyBuild();
    fail.event = true;
    expect(() => transitionGuarded(store, c.id, 'complete', { token: c.token })).toThrow(
      'Cannot complete job in stage=build status=running: missing required artifact build.md',
    );
    expect(refusals(c.id)).toEqual([]);
  });

  it('AC7: attribution is the same with or without the event', () => {
    const c = dirtyBuild();
    expect(() => go(store, c, 'complete')).toThrow();
    go(store, c, 'escalate', 'stuck');
    const job = getJob(store.db, c.id);
    const events = listEvents(store.db, c.id, 1000);
    expect(events.some((e) => e.type === 'gate.refused')).toBe(true);
    const without = events.filter((e) => e.type !== 'gate.refused');
    expect(attributeInterventions(job, events, 'orch-runner')).toEqual(
      attributeInterventions(job, without, 'orch-runner'),
    );
  });
});
