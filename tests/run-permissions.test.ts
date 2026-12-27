/**
 * The controller passes the job's repository its own permission arguments (ticket 0200):
 * `runnerArgsFor` with the job's identity, then the job's artifact directory as `--add-dir`
 * (ticket 0693). Uses tests/run-fixture.ts; nothing reaches the network.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { allowedToolsOf, DEFAULT_RUNNER_CLAUDE_ARGS } from '../src/core/roles.ts';
import { configPath } from '../src/ops/factory.ts';
import { type Act, done, launcher, one, store, ticket } from './run-fixture.ts';

function setConfig(patch: Record<string, unknown>): void {
  const file = configPath(store);
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...raw, ...patch }));
}

describe('session permissions', () => {
  it('adds the rules scoped to the job repository and none scoped to another', async () => {
    setConfig({
      extraAllowedTools: ['Bash(make *)'],
      repoAllowedTools: {
        'github.com/acme/alpha': ['Bash(pnpm *)'],
        'github.com/acme/beta': ['Bash(cargo *)'],
      },
    });
    const l = launcher(done);
    await one(l, ticket('Needs pnpm'));
    const call = l.calls[0];
    expect(call?.args).toEqual([
      ...DEFAULT_RUNNER_CLAUDE_ARGS,
      'Bash(make *)',
      'Bash(pnpm *)',
      '--add-dir',
      jobArtifactDir(call?.jobId ?? '', store.paths),
    ]);
    expect(call?.args).not.toContain('Bash(cargo *)');
    expect(allowedToolsOf(call?.args ?? [])).toEqual([
      ...allowedToolsOf(DEFAULT_RUNNER_CLAUDE_ARGS),
      'Bash(make *)',
      'Bash(pnpm *)',
    ]);
  });

  it('adds the job artifact directory last, which exists at launch, under overridden args', async () => {
    setConfig({
      runnerClaudeArgs: ['--permission-mode', 'auto'],
      extraAllowedTools: [],
      repoAllowedTools: {},
    });
    let existed = false;
    const seen: Act = (job, input) => {
      existed = existsSync(jobArtifactDir(job.id, store.paths));
      done(job, input);
    };
    const l = launcher(seen);
    await one(l, ticket('Writes its review'));
    const call = l.calls[0];
    expect(call?.args).toEqual([
      '--permission-mode',
      'auto',
      '--add-dir',
      jobArtifactDir(call?.jobId ?? '', store.paths),
    ]);
    expect(existed).toBe(true);
  });
});
