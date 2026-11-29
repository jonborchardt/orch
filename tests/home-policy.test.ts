/**
 * Home's Needs you (ticket 0258 AC2 c): a job whose factory.json changed waits for a person to
 * accept the policy, and a job that fits two kinds is listed once.
 */
import { describe, expect, it } from 'vitest';

import { home } from '../src/server/home.ts';
import { go, start } from './drive.ts';
import { commitFile } from './helpers.ts';
import { clone, inBuild, policyWith, store } from './verify-fixture.ts';

describe('Home: accept-policy', () => {
  it('lists a job whose policy drifted, and an escalated one only as needs-human', () => {
    const c = start(store, clone);
    inBuild(c);
    expect(home(store, false).needs).toEqual([]);
    commitFile(
      c.wt,
      'factory.json',
      policyWith([
        { id: 'check', command: 'node', args: ['check.js'] },
        { id: 'extra', command: 'node', args: ['-e', '0'] },
      ]),
    );
    expect(home(store, false).needs.map((n) => [n.kind, n.ref])).toEqual([['accept-policy', c.id]]);
    go(store, c, 'escalate', 'policy');
    const needs = home(store, false).needs;
    expect(needs.map((n) => [n.kind, n.ref])).toEqual([['needs-human', c.id]]);
    expect(needs[0]?.choices.map((x) => x.label).join(' ')).not.toBe('');
  });
});
