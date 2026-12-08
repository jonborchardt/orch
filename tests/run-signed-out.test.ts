/**
 * A Claude child that ends signed out ends the run at once, resumably, without charging the
 * ticket with no-progress (decision 2026-12-07-signed-out-claude-ends-the-run). The child is a
 * real process through ORCH_CLAUDE_SHIM. Uses tests/run-fixture.ts.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { summaryExitCode } from '../src/cli/run.ts';
import { CLAUDE_SHIM_ENV } from '../src/integrations/claude-session.ts';
import { resumeSession, startSession } from '../src/ops/run.ts';
import {
  done,
  eventsOf,
  exiting,
  idle,
  jobsOf,
  lastSession,
  launcher,
  quick,
  status,
  store,
  ticket,
} from './run-fixture.ts';
import { tempDir } from './helpers.ts';

const LINE =
  'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}} · Please run /login';

let dir: string;
beforeAll(() => {
  dir = tempDir('orch-signed-out-shim-');
  const script = join(dir, 'claude-signed-out.cjs');
  writeFileSync(
    script,
    `process.stderr.write(${JSON.stringify(`${LINE}\n`)}); process.exitCode = 1;\n`,
  );
  process.env[CLAUDE_SHIM_ENV] = script;
});
afterAll(() => {
  Reflect.deleteProperty(process.env, CLAUDE_SHIM_ENV);
  rmSync(dir, { recursive: true, force: true });
});

describe('a signed-out Claude ends the run resumably (ticket 0037)', () => {
  it('stops on the first exit, keeps the ticket in flight, and orch resume continues it', async () => {
    const first = ticket('Meets a signed-out Claude', { priority: 'P1' });
    const second = ticket('Waits', { priority: 'P2' });

    const s = await startSession(
      store,
      { mode: 'queue' },
      { sleep: (ms) => delay(ms), pollMs: 20 },
    );

    expect(s.tickets).toHaveLength(1);
    const [r] = s.tickets;
    expect(r).toMatchObject({
      ticketId: first,
      outcome: 'blocked',
      code: 'claude-signed-out',
      next: 'orch resume',
    });
    expect(s.reason).toContain('Claude is signed out (Failed to authenticate.');
    expect(s.reason).toContain('claude /login');
    expect(summaryExitCode(s)).toBe(1);
    const jobId = r?.jobId ?? '';
    expect(eventsOf(jobId, 'runner.session')).toHaveLength(1);
    expect(eventsOf(jobId, 'runner.stopped').at(-1)?.payload).toMatchObject({
      code: 'claude-signed-out',
      next: 'orch resume',
    });
    // The machine's cause, `external` with no routable template: never a corrective ticket.
    expect(eventsOf(jobId, 'corrective.decision').map((ev) => ev.payload)).toEqual([
      expect.objectContaining({
        kind: 'none',
        reason: 'not-routable',
        cause: 'claude-login',
        class: 'external',
        ticket: null,
      }),
    ]);
    expect(jobsOf(second)).toHaveLength(0);
    expect(lastSession()).toMatchObject({
      finished: null,
      inFlight: [{ ticketId: first, jobId }],
    });
    expect(status(first)).toBe('in-progress');

    const l = launcher(done);
    const resumed = await resumeSession(store, {}, { launch: l.launch, ...quick });

    expect(l.calls.map((c) => c.jobId)[0]).toBe(jobId);
    expect(jobsOf(first).map((j) => j.id)).toEqual([jobId]);
    expect(resumed.tickets.map((t) => [t.ticketId, t.outcome])).toEqual([
      [first, 'done'],
      [second, 'done'],
    ]);
    const codes = [...s.tickets, ...resumed.tickets].map((t) => t.code);
    expect(codes).not.toContain('no-progress');
    expect(eventsOf(jobId, 'runner.stopped').map((ev) => ev.payload['code'])).not.toContain(
      'no-progress',
    );
  });

  it('redacts a credential in the matched line before it is cut (ticket 0046)', async () => {
    const token = `sk-ant-${'a'.repeat(40)}`;
    const id = ticket('Signed out with a key in the line');
    const l = exiting(launcher(idle), {
      code: 1,
      signal: null,
      error: null,
      stderrTail: `Invalid API key: ${token} · Please run /login\n`,
    });

    const s = await startSession(
      store,
      { mode: 'ticket', ticket: id },
      { launch: l.launch, ...quick },
    );

    expect(s.tickets[0]).toMatchObject({ outcome: 'blocked', code: 'claude-signed-out' });
    const reason = String(
      eventsOf(s.tickets[0]?.jobId ?? '', 'runner.stopped').at(-1)?.payload['reason'],
    );
    expect(reason).toContain('Claude is signed out (Invalid API key: [REDACTED]');
    expect(reason).not.toContain(token);
    expect(s.reason).not.toContain(token);
  });
});
