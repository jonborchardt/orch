/**
 * Ticket 0621, box 2: any other rework round runs as today. Each round-level condition of the
 * carry rule failing on a driven job: `review record --carry` is refused and writes no row, the
 * plan carries nobody and runs every reviewer (AC4).
 */
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { planJob } from '../src/ops/factory.ts';
import { appendEvent } from '../src/storage/events.ts';
import { listReviews } from '../src/storage/jobs.ts';
import type { Ctx } from './drive.ts';
import { commitFile, orch, type TempStore, useJobRepo } from './helpers.ts';
import { carry, FILE, toRound2 } from './review-carry-fixture.ts';

let store: TempStore;
let clone: string;
useJobRepo({ shim: null, policy: true }, (s) => ({ store, clone } = s));

const ALL = ['security', 'correctness', 'code-quality'];

/** Nobody is carried: the plan runs every reviewer and `--carry` is refused with `why`. */
function runsAsToday(c: Ctx, why: RegExp): void {
  const plan = planJob(store, c.id);
  expect(plan.carried).toEqual([]);
  expect(plan.agents.map((a) => a.role)).toEqual(ALL);
  expect(plan.commands.filter((x) => x.includes('--carry'))).toEqual([]);
  expect(plan.commands.filter((x) => x.includes('--verdict'))).toHaveLength(3);
  for (const reviewer of ['security', 'correctness']) {
    expect(() => carry(store, c, reviewer)).toThrow(ValidationError);
    expect(() => carry(store, c, reviewer)).toThrow(why);
  }
  expect(listReviews(store.db, c.id).filter((r) => r.round === 2)).toEqual([]);
}

describe('a rework round the carry rule does not cover runs every reviewer', () => {
  it('two reviewers asked for changes', () => {
    runsAsToday(toRound2(store, clone, { security: 'CHANGES' }), /not exactly one/);
  });

  it('a blocking finding names another reviewer', () => {
    runsAsToday(
      toRound2(store, clone, { tag: 'code-quality, security' }),
      /names security, not code-quality alone/,
    );
  });

  it('the fix touches a sensitive path, then a file the review did not name', () => {
    const names = [FILE, 'go.mod'];
    const c = toRound2(store, clone, { names, fix: names });
    runsAsToday(c, /sensitive go\.mod/);
    commitFile(c.wt, 'src/other.ts', '// not named\n');
    runsAsToday(c, /touches src\/other\.ts, which round-1\/review-code-quality\.md does not name/);
  });

  it('spec.md was registered again after the verdicts; the CLI exits 1, and 2 on --carry with --verdict', () => {
    const c = toRound2(store, clone);
    expect(planJob(store, c.id).carried).toHaveLength(2);
    appendEvent(
      store.db,
      c.id,
      'artifact.replaced',
      { path: 'spec.md', stage: 'spec' },
      null,
      new Date().toISOString(),
    );
    runsAsToday(c, /spec\.md was registered after round 1's verdicts/);

    const record = (...more: string[]) =>
      orch(store.home, tmpdir(), [
        ...['job', 'review', 'record', c.id, '--reviewer', 'security', '--carry'],
        ...['--token', c.token, ...more],
      ]);
    const refused = record();
    expect([refused.code, refused.err]).toEqual([1, expect.stringContaining('Cannot carry')]);
    const usage = record('--verdict', 'pass');
    expect([usage.code, usage.err]).toEqual([2, expect.stringContaining('--carry takes neither')]);
    expect(record('--summary', 'x').code).toBe(2);
    expect(listReviews(store.db, c.id).filter((r) => r.round === 2)).toEqual([]);
  });
});
