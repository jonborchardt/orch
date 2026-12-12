/**
 * The harness-membership rule (ticket 0261, CLAUDE.md `## Tests`): every stage action and every
 * controller outcome names the vocabulary operations that produce it, each one a walk can offer,
 * or is exempt with a reason and a ticket, or stays outside with a reason and the test file that
 * covers it. Checked over the runtime lists, so a new entry fails
 * here until `COVERAGE` in ./walk.ts names it.
 */
import { describe, expect, it } from 'vitest';

import { CORRECTIVE_OUTCOMES } from '../../src/core/corrective-tickets.ts';
import {
  ACTIONS,
  REPO_ENDING_CODES,
  RUN_ENDING_CODES,
  TICKET_ENDING_CODES,
} from '../../src/core/workflow.ts';
import { TICKET_OUTCOMES } from '../../src/ops/runner-state.ts';
import { OP_NAMES } from './ops.ts';
import {
  type Covered,
  COVERAGE,
  coverageProblems,
  N_IN_FLIGHT,
  POOL,
  TWO_IN_FLIGHT,
} from './walk.ts';

const LISTS: [string, readonly string[], Record<string, Covered>][] = [
  ['ACTIONS', ACTIONS, COVERAGE.actions],
  ['TICKET_OUTCOMES', TICKET_OUTCOMES, COVERAGE.ticketOutcomes],
  ['RUN_ENDING_CODES', RUN_ENDING_CODES, COVERAGE.runEndingCodes],
  ['REPO_ENDING_CODES', REPO_ENDING_CODES, COVERAGE.repoEndingCodes],
  ['TICKET_ENDING_CODES', TICKET_ENDING_CODES, COVERAGE.ticketEndingCodes],
  ['TWO_IN_FLIGHT', TWO_IN_FLIGHT, COVERAGE.twoInFlight],
  ['N_IN_FLIGHT', N_IN_FLIGHT, COVERAGE.nInFlight],
  ['CORRECTIVE_OUTCOMES', CORRECTIVE_OUTCOMES, COVERAGE.correctiveOutcomes],
];

describe('harness membership', () => {
  it.each(LISTS)(
    'every entry of %s has operations a walk offers, or an exemption',
    (_, list, d) => {
      expect(list.length).toBeGreaterThan(0);
      expect(coverageProblems(list, d)).toEqual([]);
      // Nothing is declared for an entry the list no longer has.
      expect(Object.keys(d).filter((k) => !list.includes(k))).toEqual([]);
    },
  );

  it('reports by name an entry with neither, a wrong operation, and a bad exemption', () => {
    const declared = {
      ...COVERAGE.actions,
      typo: { ops: ['nope' as never] },
      unoffered: { ops: ['recordMerge' as const] },
      empty: { ops: [] },
      both: { ops: ['start' as const], exempt: 'x', ticket: '0001' },
      unexplained: { exempt: ' ', ticket: '0317' },
      unticketed: { exempt: 'no such operation yet', ticket: '' },
    };
    expect(coverageProblems(['brand-new', ...Object.keys(declared)], declared)).toEqual([
      'brand-new: no operation and no exemption',
      'typo: nope is not an operation',
      'unoffered: recordMerge is never offered by a walk',
      'empty: no operation named',
      'both: both declared and exempt',
      'unexplained: an exemption needs a reason and a ticket key',
      'unticketed: an exemption needs a reason and a ticket key',
    ]);
  });

  it('reports by name an outside entry with no reason, no such file, and a file that never names it', () => {
    const test = 'tests/run.test.ts';
    const declared = {
      claimed: { outside: 'needs a second process', test },
      blocked: { outside: ' ', test },
      'no-file': { outside: 'needs a second process', test: 'tests/no-such.test.ts' },
      'never-named-anywhere': { outside: 'needs a second process', test },
    };
    expect(coverageProblems(Object.keys(declared), declared)).toEqual([
      'blocked: staying outside the harness needs a reason',
      'no-file: tests/no-such.test.ts does not exist',
      'never-named-anywhere: tests/run.test.ts does not mention it',
    ]);
  });

  it('the pool leaves out an operation of the vocabulary', () => {
    expect(OP_NAMES).toContain('recordMerge');
    expect(POOL).not.toContain('recordMerge');
  });
});
