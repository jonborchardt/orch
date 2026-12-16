/**
 * The controller loop with several Claude children at once (ticket 0483,
 * docs/parallel-children.md "The child slot rule"): a child limit only a test can pass, never
 * more children than it and never two for a job, entries without a child stepped while children
 * run, and the `children` and `maxChildren` evidence on `runner.session`. The slot bound is in
 * run-n-slots.test.ts. Uses tests/n-fixture.ts.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { resumeSession, stopSession } from '../src/ops/run.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { clone, store } from './ci-fixture.ts';
import { held, needing, resumeAt, sessions, until } from './n-fixture.ts';
import {
  dispatched,
  eventsOf,
  inCi,
  interrupted,
  jobsOf,
  merges,
  overlap,
  passing,
  QUICK,
  session,
} from './two-fixture.ts';

const outcomes = (s: { tickets: { ticketId: number; code?: string | undefined }[] }) =>
  new Map(s.tickets.map((r) => [r.ticketId, r.code]));

describe('controller: several Claude children at once', () => {
  it('at a limit of 2: never a third child, never two for a job, and the entry without one is read and merged meanwhile (AC2, AC8)', async () => {
    const a = inCi();
    const [b, c, d] = [dispatched('Second'), dispatched('Third'), dispatched('Fourth')];
    interrupted([a, b, c, d]);
    stopSession(store, 'next', 0);
    const reads = () => eventsOf(a.jobId, 'ci.observed').length;
    const h = held();

    const run = resumeAt(2, h);
    await h.launched(2);
    const before = reads();
    // A's CI passes while both children run: the controller reads it and merges.
    passing(a.sha);
    await until(() => merges().length === 1, 'the merge of the entry without a child');

    expect(h.live).toEqual([b.jobId, c.jobId]);
    expect(reads()).toBeGreaterThan(before);
    expect(showTicket(store, a.ticketId).ticket.status).toBe('done');
    // The fourth needs a session too, and waits: both slots are taken.
    expect(h.calls).toEqual([b.jobId, c.jobId]);
    expect(session().children.map((x) => x.jobId)).toEqual([b.jobId, c.jobId]);

    h.exit(b.jobId);
    await h.launched(3);
    expect(h.calls[2]).toBe(d.jobId);
    expect(h.live).toEqual([c.jobId, d.jobId]);
    h.release();
    const s = await run.summary;

    expect(h.most).toBe(2);
    expect(h.twice).toBe(0);
    expect(outcomes(s)).toEqual(
      new Map([
        [a.ticketId, 'done'],
        [b.ticketId, 'no-progress'],
        [c.ticketId, 'no-progress'],
        [d.ticketId, 'no-progress'],
      ]),
    );
    expect(session()).toMatchObject({ inFlight: [], children: [] });
    // The session's live children when each started, itself included, and the run's limit.
    expect(sessions(b.jobId)[0]).toMatchObject({ children: 1, maxChildren: 2, inFlight: 4 });
    expect(sessions(c.jobId)[0]).toMatchObject({ children: 2, maxChildren: 2 });
    expect(sessions(d.jobId)[0]).toMatchObject({ children: 2, maxChildren: 2 });
    for (const e of [b, c, d]) {
      const own = sessions(e.jobId);
      expect(own).toHaveLength(2);
      // An entry `orch resume` continues has no known wait; its next session has one.
      expect(own[0]).not.toHaveProperty('childWaitMs');
      expect(typeof own[1]?.['childWaitMs']).toBe('number');
    }
  });

  it('at a limit of 3: three at once, one per job, and no ticket is admitted beside them (AC2, AC8, AC11)', async () => {
    overlap(2);
    const entries = needing(3);
    const ready = addTicket(store, { title: 'Ready, not admitted', repo: clone }).id;
    const h = held();

    const run = resumeAt(3, h);
    await h.launched(3);
    await delay(50);

    expect(h.live).toEqual(entries.map((e) => e.jobId));
    expect(h.calls).toEqual(entries.map((e) => e.jobId));
    expect(jobsOf(ready)).toEqual([]);
    stopSession(store, 'next', 0);
    h.release();
    const s = await run.summary;

    expect(h.most).toBe(3);
    expect(h.twice).toBe(0);
    expect([...outcomes(s).values()]).toEqual(['no-progress', 'no-progress', 'no-progress']);
    expect(entries.map((e) => sessions(e.jobId)[0]?.['children'])).toEqual([1, 2, 3]);
    for (const e of entries) {
      expect(sessions(e.jobId).map((p) => p['maxChildren'])).toEqual([3, 3]);
    }
    expect(jobsOf(ready)).toEqual([]);
  });
});

describe('controller: no setting reaches the child limit (AC11)', () => {
  it('with default options two entries that both need a session never have two children', async () => {
    const [a, b] = needing(2);
    stopSession(store, 'next', 0);
    const h = held();

    const running = resumeSession(store, {}, { launch: h.launch, ...QUICK });
    await h.launched(1);
    await delay(50);
    expect(h.calls).toEqual([a?.jobId]);
    expect(h.live).toEqual([a?.jobId]);
    h.release();
    await running;

    expect(h.most).toBe(1);
    expect(h.twice).toBe(0);
    for (const e of [a, b]) {
      const own = sessions(e?.jobId ?? '');
      expect(own).toHaveLength(2);
      for (const p of own) {
        expect(p).not.toHaveProperty('children');
        expect(p).not.toHaveProperty('maxChildren');
      }
    }
  });

  it('no command, route, or setting names the test-only field', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    const src = join(import.meta.dirname, '..', 'src');
    const sources = [
      ...files(join(src, 'cli')),
      ...files(join(src, 'server')),
      join(src, 'core', 'roles.ts'),
    ];
    expect(sources.length).toBeGreaterThan(10);
    expect(sources.filter((f) => readFileSync(f, 'utf8').includes('childLimit'))).toEqual([]);
    expect(readFileSync(join(src, 'ops', 'run.ts'), 'utf8')).toContain('childLimit');
  });
});
