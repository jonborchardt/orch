/**
 * `orch factory config base-merge-ci enable|disable|status` (ticket 0457): enabling is refused,
 * naming the fact, unless the base policy makes CI the authority and GitHub requires checks.
 */
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { useCiAuthority } from './drive.ts';
import { type GhShim, json, orch, type TempStore, useJobRepo } from './helpers.ts';

const REPO = 'github.com/acme/alpha';

let store: TempStore;
let clone: string;
let shim: GhShim;
useJobRepo({ shim: 'acme/alpha', policy: true }, (s) => ({ store, clone, shim } = s));

describe('orch factory config base-merge-ci (AC5)', () => {
  it('refuses enable without authority ci, then without required checks; then enables, reports, disables', () => {
    const cli = (...args: string[]) =>
      orch(store.home, tmpdir(), ['--json', 'factory', 'config', 'base-merge-ci', ...args]);
    const file = join(store.home, 'factory.json');
    const stored = (): unknown =>
      existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)['baseMergeCiRepos']
        : undefined;

    // The policy on the base branch is local.
    const local = orch(store.home, tmpdir(), [
      ...['factory', 'config', 'base-merge-ci', 'enable'],
      ...['--repo', clone],
    ]);
    expect([local.code, local.err]).toEqual([1, expect.stringContaining('authority "local"')]);
    expect(stored()).toBeUndefined();

    // Authority ci, but GitHub requires no checks on main.
    useCiAuthority(clone);
    shim.write({ protection: null });
    const unprotected = cli('enable', '--repo', clone);
    expect([unprotected.code, unprotected.err]).toEqual([
      1,
      expect.stringContaining('GitHub requires no checks on main'),
    ]);
    expect(stored()).toBeUndefined();
    expect(json(cli('status', '--repo', clone))).toMatchObject({ repo: REPO, enabled: false });

    shim.write({ protection: { contexts: ['test'] } });
    const enabled = cli('enable', '--repo', clone);
    expect(enabled.code, enabled.err).toBe(0);
    expect(json(enabled)).toMatchObject({ repo: REPO, enabled: true });
    expect(stored()).toEqual([REPO]);
    expect(json(cli('status', '--repo', clone))).toMatchObject({ repo: REPO, enabled: true });
    // It is a key of its own: the merge opt-in is untouched.
    expect(
      json(
        orch(store.home, tmpdir(), [
          '--json',
          'factory',
          'config',
          'merge',
          'status',
          '--repo',
          clone,
        ]),
      ),
    ).toMatchObject({ enabled: false });

    // Disable is always allowed, whatever GitHub says.
    shim.write({ protection: null });
    expect(json(cli('disable', '--repo', clone))).toMatchObject({ repo: REPO, enabled: false });
    expect(stored()).toEqual([]);
    expect(cli('nonsense').code).toBe(2);
  });
});
