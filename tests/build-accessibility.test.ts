/**
 * build.md carries the accessibility checks when the plan runs the accessibility reviewer
 * (ticket 0480): the gate in src/ops/gates.ts asks for the heading on a full job whose committed
 * diff renders UI, through the same reviewer rule `planJob` uses.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ACCESSIBILITY_HEADING } from '../src/core/artifact-rules.ts';
import { ValidationError } from '../src/core/errors.ts';
import { planJob } from '../src/ops/factory.ts';
import { add, type Ctx, go, makePolicyRepo, passSpec, start, startFast, verify } from './drive.ts';
import {
  commitFile,
  fixture,
  orch,
  tempDir,
  type TempStore,
  tempStore,
  writeArtifact,
} from './helpers.ts';

let store: TempStore;
let clone: string;
let bare: string;
const dirs: string[] = [];
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makePolicyRepo());
});
afterEach(() => {
  store.cleanup();
  for (const d of [clone, bare, ...dirs.splice(0)]) rmSync(d, { recursive: true, force: true });
});

const WITH_CHECKS = `${fixture('build.md')}\n### accessibility CHECKS\n\n- Scan: none exists\n`;

/** A full job in build, running, with `files` committed and verified. */
function built(files: string[]): Ctx {
  const c = start(store, clone);
  passSpec(store, c);
  go(store, c, 'start');
  for (const f of files) commitFile(c.wt, f, `// ${f}\n`);
  verify(store, c);
  return c;
}

describe('build.md accessibility checks gate', () => {
  it('refuses build.md without the heading on a full job with a UI diff, accepts it with', () => {
    const c = built(['src/Header.tsx']);
    expect(planJob(store, c.id).ui).toBe(true);
    expect(() => add(store, c, 'build.md')).toThrow(ValidationError);
    writeArtifact(c.dir, 'build.md', fixture('build.md'));
    const cwd = tempDir();
    dirs.push(cwd);
    const r = orch(store.home, cwd, ['job', 'artifact', 'add', c.id, 'build.md'], {
      ORCH_TOKEN: c.token,
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain(ACCESSIBILITY_HEADING);
    expect(r.err).toContain('4.5:1');
    add(store, c, 'build.md', WITH_CHECKS);
  });

  it('accepts build.md without the heading for a non-UI diff, a UI test file, and a fast job', () => {
    add(store, built(['src/export.ts']), 'build.md');
    add(store, built(['web/src/App.test.tsx']), 'build.md');
    const f = startFast(store, clone);
    go(store, f, 'start');
    commitFile(f.wt, 'src/Header.tsx', '// header\n');
    verify(store, f);
    add(store, f, 'build.md');
  });

  it('follows the user uiPatterns together with plan.ui', () => {
    mkdirSync(store.paths.config, { recursive: true });
    writeFileSync(
      join(store.paths.config, 'factory.json'),
      JSON.stringify({ uiPatterns: ['\\.ts$'] }),
    );
    const c = built(['src/export.ts']);
    expect(planJob(store, c.id).ui).toBe(true);
    expect(() => add(store, c, 'build.md')).toThrow(/Accessibility checks/);
    add(store, c, 'build.md', WITH_CHECKS);
  });
});
