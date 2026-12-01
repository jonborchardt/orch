import { describe, expect, it } from 'vitest';

import { changedOf, classify, type FailureFact } from '../src/core/flake-history.ts';

const fact = (f: Partial<FailureFact> = {}): FailureFact => ({
  changed: null,
  base: false,
  passedOnTree: false,
  ...f,
});

describe('classify', () => {
  it('baseline: a failure in a job with no commits', () => {
    expect(classify([fact({ base: true, changed: false })])).toBe('baseline');
  });

  it('intermittent: failed where the job did not change it, and the same tree passed', () => {
    expect(classify([fact({ changed: false, passedOnTree: true })])).toBe('intermittent');
  });

  it('regression-candidate: every failure is in a job that changed the file or its subject', () => {
    expect(classify([fact({ changed: true }), fact({ changed: true, passedOnTree: true })])).toBe(
      'regression-candidate',
    );
  });

  it('unknown: anything else', () => {
    expect(classify([])).toBe('unknown');
    expect(classify([fact()])).toBe('unknown');
    // Unchanged in many jobs but never rerun on the same tree: not intermittent by definition.
    expect(classify([fact({ changed: false }), fact({ changed: false })])).toBe('unknown');
    expect(classify([fact({ changed: true }), fact({ changed: false })])).toBe('unknown');
    // A pass on the tree of a job that changed the test says nothing about the test alone.
    expect(classify([fact({ changed: null, passedOnTree: true })])).toBe('unknown');
  });

  it('precedence: baseline, then intermittent, then regression-candidate', () => {
    const intermittent = fact({ changed: false, passedOnTree: true });
    const candidate = fact({ changed: true });
    expect(classify([candidate, intermittent, fact({ base: true })])).toBe('baseline');
    expect(classify([candidate, intermittent])).toBe('intermittent');
    expect(classify([candidate])).toBe('regression-candidate');
  });
});

describe('changedOf', () => {
  it('changed when the job changed the test file or a file with the same stem (its subject)', () => {
    expect(changedOf('.', 'tests/flake.test.ts', ['tests/flake.test.ts'])).toEqual({
      file: 'tests/flake.test.ts',
      changed: true,
    });
    expect(changedOf('.', 'tests/flake.test.ts', ['src/core/flake.ts']).changed).toBe(true);
    expect(changedOf('.', 'e2e/board.spec.ts', ['web/src/board.tsx']).changed).toBe(true);
    expect(changedOf('.', 'tests/flake.test.ts', ['src/core/flake-history.ts']).changed).toBe(
      false,
    );
    expect(changedOf('.', 'tests/flake.test.ts', []).changed).toBe(false);
  });

  it('stores the path worktree-relative, through the check cwd', () => {
    expect(changedOf('web', 'src\\App.test.tsx', ['web/src/App.tsx'])).toEqual({
      file: 'web/src/App.test.tsx',
      changed: true,
    });
  });

  it('not known: a path outside the worktree is kept as printed, or the changes are unknown', () => {
    expect(changedOf('.', 'C:/w/tests/a.test.ts', ['tests/a.test.ts'])).toEqual({
      file: 'C:/w/tests/a.test.ts',
      changed: null,
    });
    expect(changedOf('.', '../a.test.ts', []).changed).toBeNull();
    expect(changedOf('.', 'tests/a.test.ts', null)).toEqual({
      file: 'tests/a.test.ts',
      changed: null,
    });
  });
});
