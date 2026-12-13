/**
 * A usage limit or an unreachable API met by one Claude child while another runs (ticket 0483,
 * docs/parallel-children.md "A limit or an outage met by one child"): the wait is the run's, it
 * kills no child and launches none, entries without a child go on, a second limit adds no second
 * wait, and only a child launched after the wait that ends without a limit starts the count
 * again. The polls are a minute each and take no time; a test acts on a given poll of the wait.
 * Uses tests/n-fixture.ts.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { configPath } from '../src/ops/factory.ts';
import { stopSession } from '../src/ops/run.ts';
import { showTicket } from '../src/ops/tickets.ts';
import { advanceBase, behind, store } from './ci-fixture.ts';
import { EXITED, held, limitUntil, needing, OUTAGE, resumeAt, until } from './n-fixture.ts';
import {
  dispatched,
  eventsOf,
  evidence,
  inCi,
  interrupted,
  merges,
  passing,
  session,
} from './two-fixture.ts';

/**
 * A sleep that looks at the record on every poll: `seen` holds each distinct wait with the
 * seconds it had left when first seen, and `during` runs on every poll of a wait with its number.
 */
function waits(during: (poll: number) => void = () => undefined) {
  const seen: { reason: string; until: string; seconds: number }[] = [];
  let poll = 0;
  const sleep = () => {
    const w = session().wait ?? null;
    if (w !== null) {
      if (seen.at(-1)?.until !== w.until) {
        seen.push({ ...w, seconds: Math.round((Date.parse(w.until) - Date.now()) / 1000) });
      }
      poll += 1;
      during(poll);
    }
    return delay(0);
  };
  return { seen, sleep };
}
const waitLines = () =>
  evidence('wait').map(
    (e) => `${e.wait} ${e.phase === 'end' ? `end ${e.outcome ?? '?'}` : 'start'}`,
  );

describe('controller: a limit or an outage met by one of several children', () => {
  it('the other child runs on, nothing is launched, and the entry without a child is merged during the one wait (AC6)', async () => {
    const a = inCi();
    const [b, c] = [dispatched('Second'), dispatched('Third')];
    interrupted([a, b, c]);
    const h = held();
    const inWait = { launches: new Set<number>(), live: new Set<string>(), merged: 0 };
    const { seen, sleep } = waits((poll) => {
      // A's CI passes during the wait: it is read and merged while the wait lasts.
      if (poll === 1) passing(a.sha);
      inWait.launches.add(h.calls.length);
      inWait.live.add(h.live.join());
      inWait.merged = merges().length;
    });

    const run = resumeAt(2, h, { sleep, limitWaits: { backoffSeconds: [600] } });
    await h.launched(2);
    h.exit(b.jobId, OUTAGE);
    // The wait ran out: B is launched again beside C, which was never ended.
    await h.launched(3);

    expect(seen).toMatchObject([{ reason: 'the next try at reaching the Claude API' }]);
    expect(seen[0]?.seconds).toBeGreaterThan(590);
    expect([...inWait.launches]).toEqual([2]);
    expect([...inWait.live]).toEqual([c.jobId]);
    expect(inWait.merged).toBe(1);
    expect(showTicket(store, a.ticketId).ticket.status).toBe('done');
    expect(h.killed).toEqual([]);
    expect(h.calls).toEqual([b.jobId, c.jobId, b.jobId]);
    expect(waitLines()).toEqual(['outage start', 'outage end elapsed']);
    expect(session().wait ?? null).toBeNull();
    // `orch stop next` would end a wait too: asked for only now, it ends the run.
    stopSession(store, 'next', 0);
    h.release();
    await run.summary;
    expect(h.most).toBe(2);
  });

  it('a second and a third limit during the wait add none: only a later known reset extends it, and it counts once (AC6)', async () => {
    const [b, c, d] = needing(3).map((e) => e.jobId);
    const h = held();
    const reset = Date.now() + 3600_000;
    const { seen, sleep } = waits((poll) => {
      // No known reset: the wait stays as it is. A reset after its end: it lasts until then.
      if (poll === 2) h.exit(c ?? '', OUTAGE);
      if (poll === 4) h.exit(d ?? '', limitUntil(reset));
    });

    const run = resumeAt(3, h, { sleep, limitWaits: { backoffSeconds: [600, 120, 60] } });
    await h.launched(3);
    h.exit(b ?? '', OUTAGE);
    await h.launched(6);

    // One wait on the record and on the log, whose end moved once.
    expect(seen.map((w) => w.reason)).toEqual(
      Array(2).fill('the next try at reaching the Claude API'),
    );
    expect(seen[0]?.seconds).toBeGreaterThan(590);
    expect(seen[0]?.seconds).toBeLessThanOrEqual(600);
    expect(Date.parse(seen[1]?.until ?? '')).toBe(Math.floor(reset / 1000) * 1000 + 60_000);
    expect(waitLines()).toEqual(['outage start', 'outage end elapsed']);
    expect(h.killed).toEqual([]);
    // Counted once: the next outage waits by the second step of the backoff, not the third.
    h.exit(b ?? '', OUTAGE);
    await until(() => seen.length === 3, 'the second wait');
    expect(seen[2]?.seconds).toBeGreaterThan(110);
    expect(seen[2]?.seconds).toBeLessThanOrEqual(120);
    stopSession(store, 'next', 0);
    h.release();
    await run.summary;
    expect(h.most).toBe(3);
  });

  it('a child from before the wait that exits, and an entry re-entered during it, reset nothing: the bound ends the run resumably (AC6)', async () => {
    const a = inCi();
    const [b, c] = [dispatched('Second'), dispatched('Third')];
    interrupted([a, b, c]);
    const h = held();
    const { seen, sleep } = waits((poll) => {
      if (poll !== 1) return;
      // C's child, launched before the wait, exits on its own during it; and A's base moves
      // while its CI passes, so its merge reopens it (`enter`) during the wait.
      h.exit(c.jobId);
      advanceBase();
      behind(a.sha, 1);
      passing(a.sha);
    });

    const run = resumeAt(2, h, {
      sleep,
      limitWaits: { backoffSeconds: [300], boundSeconds: 500 },
    });
    await h.launched(2);
    h.exit(b.jobId, OUTAGE);
    // After the wait A (reopened) and C get the two slots.
    await h.launched(4);
    expect(eventsOf(a.jobId, 'job.reopened')).toHaveLength(1);
    expect(h.calls.slice(2)).toEqual([a.jobId, c.jobId]);

    // 300 seconds were waited and still count: 300 more would pass the bound of 500.
    h.exit(c.jobId, OUTAGE);
    await until(() => eventsOf(c.jobId, 'runner.stopped').length === 1, 'the stop past the bound');
    await delay(50);
    // The run ends resumably, once A's child reached its own exit.
    expect(run.ended).toBe(false);
    expect(h.killed).toEqual([]);
    h.exit(a.jobId);
    const s = await run.summary;

    expect(seen).toHaveLength(1);
    expect(s.tickets.find((r) => r.jobId === c.jobId)).toMatchObject({
      outcome: 'blocked',
      code: 'api-unreachable',
      next: 'orch resume',
    });
    expect(s.reason).toContain("Can't reach the API server");
    expect(session()).toMatchObject({ finished: null, children: [] });
    expect(session().inFlight.map((e) => e.jobId)).toEqual([a.jobId, b.jobId, c.jobId]);
    expect(h.calls).toHaveLength(4);
    expect(h.killed).toEqual([]);
  });

  it('a child launched after the wait that ends without a limit starts the count again (AC6)', async () => {
    const [b] = needing(1).map((e) => e.jobId);
    const h = held();
    const { seen, sleep } = waits();

    const run = resumeAt(2, h, { sleep, limitWaits: { backoffSeconds: [120, 600] } });
    // A wait, a session that ends without a limit, then two waits in a row.
    for (const [n, exit] of [OUTAGE, EXITED, OUTAGE, OUTAGE].entries()) {
      await h.launched(n + 1);
      h.exit(b ?? '', exit);
    }
    await h.launched(5);
    stopSession(store, 'next', 0);
    h.release();
    await run.summary;

    // The third exit begins a fresh streak (the first step of the backoff again); the fourth is
    // its second wait.
    const near = (seconds: number | undefined, of: number) =>
      seconds !== undefined && seconds > of - 10 && seconds <= of;
    expect(seen.map((w) => w.seconds)).toSatisfy(
      (s: number[]) => s.length === 3 && near(s[0], 120) && near(s[1], 120) && near(s[2], 600),
    );
    expect(waitLines()).toEqual([
      'outage start',
      'outage end elapsed',
      'outage start',
      'outage end elapsed',
      'outage start',
      'outage end elapsed',
    ]);
  });

  it('a per-model limit with another model in the pool falls back on that job only, with no wait (AC6)', async () => {
    const file = configPath(store);
    const models = (m: Record<string, unknown>) => {
      const rest = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as object) : {};
      writeFileSync(file, JSON.stringify({ ...rest, models: m }));
    };
    // Both jobs drew fable; afterwards each role has another model in its pool.
    models({ 'spec-writer': 'fable', builder: 'fable' });
    const [b, c] = needing(2).map((e) => e.jobId);
    models({ 'spec-writer': ['fable', 'opus'], builder: ['fable', 'opus'] });
    stopSession(store, 'next', 0);
    const h = held();
    const { seen, sleep } = waits();

    const run = resumeAt(2, h, { sleep });
    await h.launched(2);
    h.exit(b ?? '', { code: 1, signal: null, error: null, stderrTail: 'Fable limit reached\n' });
    // B is launched again at once, beside C.
    await h.launched(3);

    expect(h.calls).toEqual([b, c, b]);
    expect(h.live).toEqual([c, b]);
    expect(eventsOf(b ?? '', 'models.fallback').length).toBeGreaterThan(0);
    expect(eventsOf(c ?? '', 'models.fallback')).toEqual([]);
    expect(seen).toEqual([]);
    expect(waitLines()).toEqual([]);
    h.release();
    await run.summary;
    expect(h.killed).toEqual([]);
  });
});
