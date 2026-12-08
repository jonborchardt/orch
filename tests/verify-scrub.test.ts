/**
 * Ticket 0038: a check that prints secrets, and whose configured arguments carry one, leaves a
 * scrubbed log, and the dashboard serves that file.
 */
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { artifactContent } from '../src/server/api.ts';
import { go, makePolicyRepo, passSpec, start, verify } from './drive.ts';
import { commitFile, gitIn, type TempStore, tempStore } from './helpers.ts';

// Assembled from parts so they are obviously fake.
const GH = 'ghp_' + 'Fake0'.repeat(8);
const AWS = 'AKIA' + 'FAKE0FAKE0FAKE00';
const ARG = 'Fake0' + 'y'.repeat(20);

const POLICY = {
  verification: {
    commands: [{ id: 'leak', command: 'node', args: ['leak.js', `--api_key=${ARG}`] }],
  },
};

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makePolicyRepo(undefined, POLICY));
  commitFile(
    clone,
    'leak.js',
    `console.log('token ${GH} in use');\nconsole.error('key ${AWS} read');\n`,
  );
  gitIn(clone, 'push', '-q', 'origin', 'main');
});
afterEach(() => {
  store.cleanup();
  for (const d of [clone, bare]) rmSync(d, { recursive: true, force: true });
});

it('writes and serves the check log with its secrets redacted', () => {
  const c = start(store, clone, 'Leaky check');
  passSpec(store, c);
  go(store, c, 'start');
  const r = verify(store, c);
  expect(r.status).toBe('passed');

  const rel = r.checks[0]?.outputPath ?? '';
  const saved = readFileSync(join(jobArtifactDir(c.id, store.paths), ...rel.split('/')), 'utf8');
  for (const text of [saved, artifactContent(store, c.id, rel)]) {
    for (const secret of [GH, AWS, ARG]) expect(text).not.toContain(secret);
    expect(text).toContain('--api_key=[REDACTED]');
    expect(text).toContain('token [REDACTED] in use');
    expect(text).toContain('key [REDACTED] read');
  }
});
