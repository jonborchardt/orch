import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { json, makeRepo, orch, tempDir } from './helpers.ts';

let home: string;
let repo: string;

beforeAll(() => {
  home = tempDir('orch-cli-token-home-');
  repo = makeRepo('git@github.com:acme/alpha.git');
});
afterAll(() => {
  for (const d of [home, repo]) rmSync(d, { recursive: true, force: true });
});

interface Summary {
  jobId: string;
  token?: string;
  job: { ownerToken: string | null };
}

function create(title: string): string {
  const r = orch(home, tmpdir(), [
    '--json',
    'job',
    'create',
    '--description',
    'A request',
    '--title',
    title,
    '--repo',
    repo,
  ]);
  return json<Summary>(r).jobId;
}

/** Text output that is free of the lease secret: neither its key nor its value. */
function clean(out: string, token: string): void {
  expect(out).not.toContain('ownerToken');
  expect(out).not.toContain(token);
}

describe('orch CLI: the lease token in text output', () => {
  it('job show and job transition text never print the lease token (ticket 0462)', () => {
    const id = create('Held job');

    // Nobody holds it yet: no `ownerToken  null` line either.
    const unheld = orch(home, tmpdir(), ['job', 'show', id]);
    expect(unheld.code).toBe(0);
    expect(unheld.out).not.toContain('ownerToken');

    const claim = json<Summary>(orch(home, repo, ['--json', 'job', 'claim', id, '--session', 's']));
    const token = claim.token ?? '';
    expect(token).toMatch(/^[0-9a-f]{32}$/);

    const show = orch(home, tmpdir(), ['job', 'show', id]);
    expect(show.code).toBe(0);
    expect(show.out).toContain(id);
    expect(show.out).toContain('ownerSession');
    clean(show.out, token);

    const start = orch(home, tmpdir(), ['job', 'transition', id, 'start'], { ORCH_TOKEN: token });
    expect(start.code).toBe(0);
    expect(start.out).toContain('ownerSession');
    clean(start.out, token);

    const list = orch(home, tmpdir(), ['job', 'list']);
    expect(list.code).toBe(0);
    expect(list.out).toContain('Held job');
    clean(list.out, token);

    // `--json` is unchanged: the row still carries the token.
    const shown = json<Summary>(orch(home, tmpdir(), ['--json', 'job', 'show', id]));
    expect(shown.job.ownerToken).toBe(token);

    // Released: the row's token is null, and still no line for it.
    const released = orch(home, tmpdir(), ['job', 'release', id], { ORCH_TOKEN: token });
    expect(released.code).toBe(0);
    expect(released.out).not.toContain('ownerToken');
    expect(orch(home, tmpdir(), ['job', 'show', id]).out).not.toContain('ownerToken');
  });

  it('job claim text still prints its token line, and no ownerToken line', () => {
    const id = create('Claimed in text');
    const claim = orch(home, repo, ['job', 'claim', id, '--session', 's']);
    expect(claim.code).toBe(0);
    const token = /^token\s+([0-9a-f]{32})$/m.exec(claim.out)?.[1] ?? '';
    expect(token).not.toBe('');
    expect(claim.out).not.toContain('ownerToken');
    // The one place the token appears is the line that issues it.
    expect(claim.out.split(token)).toHaveLength(2);
    expect(json<Summary>(orch(home, tmpdir(), ['--json', 'job', 'show', id])).job.ownerToken).toBe(
      token,
    );
  });
});
