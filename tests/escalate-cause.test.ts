/** Ticket 0382: `orch job transition <job> escalate --cause <code>` (AC5). */
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { JOB_HELP } from '../src/cli/job.ts';
import { attributeInterventions, CAUSES } from '../src/core/intervention.ts';
import { eventsOfTypes, listEvents } from '../src/storage/events.ts';
import { claimJob, createJob, getJob, transitionJob } from '../src/storage/jobs.ts';
import { makeRepo, orch, type TempStore, tempStore } from './helpers.ts';

let store: TempStore;
beforeEach(() => {
  store = tempStore();
});
afterEach(() => {
  store.cleanup();
});

function started() {
  const id = createJob(store, {
    title: 'Job title',
    description: 'd',
    baseBranch: 'main',
    repo: 'github.com/acme/alpha',
    repoPath: makeRepo(),
  }).id;
  const { token } = claimJob(store, id, { session: 's' });
  transitionJob(store, id, 'start', { token });
  return { id, token };
}
const cli = (...args: string[]) => orch(store.home, tmpdir(), args);
const blocked = (id: string) => eventsOfTypes(store.db, id, ['job.blocked']);

describe('escalate --cause', () => {
  it.each([
    'product-decision',
    'regression-not-deterministic',
    'already-delivered',
    'artifact-write-denied',
  ])('records the cause %s on job.blocked', (cause) => {
    const { id, token } = started();
    const r = cli(
      'job',
      'transition',
      id,
      'escalate',
      '--cause',
      cause,
      '--reason',
      'x',
      '--token',
      token,
    );
    expect(r.code, r.err).toBe(0);
    expect(blocked(id)[0]?.payload).toMatchObject({ cause, reason: 'x' });
  });

  it('refuses an unknown code or another action, writing nothing', () => {
    const { id, token } = started();
    const revision = getJob(store.db, id).revision;
    const bad = cli('job', 'transition', id, 'escalate', '--cause', 'nonsense', '--token', token);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('product-decision');
    const other = cli('job', 'transition', id, 'complete', '--cause', 'github', '--token', token);
    expect(other.code).toBe(2);
    expect(other.err).toContain('--cause is only for the escalate action');
    expect(getJob(store.db, id).revision).toBe(revision);
    expect(blocked(id)).toEqual([]);
  });

  it('without --cause the payload has none and the attribution is unknown', () => {
    const { id, token } = started();
    const r = cli('job', 'transition', id, 'escalate', '--reason', 'x', '--token', token);
    expect(r.code, r.err).toBe(0);
    const payload = blocked(id)[0]?.payload ?? {};
    expect(Object.hasOwn(payload, 'cause')).toBe(false);
    const job = getJob(store.db, id);
    const out = attributeInterventions(job, listEvents(store.db, id, 1000), 'orch-runner');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ cause: 'unknown', class: 'unknown', stage: 'spec' });
  });

  it('the help documents --cause and every code', () => {
    expect(JOB_HELP).toContain('--cause');
    for (const c of CAUSES) expect(JOB_HELP).toContain(c);
  });
});
