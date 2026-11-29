/**
 * A driven fast job (decision 2026-11-23-fast-mode): build -> pr -> ci -> completed with the same
 * worktree, lease, verification, push, PR, CI reconciliation, ticket claim, and events as a full
 * job; the fast build gate; and escalation. Delivery under `ci` authority and CI repairs are in
 * fast-delivery.test.ts, base integration in fast-integration.test.ts.
 */
import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { planJob, resumeFactoryJob } from '../src/ops/factory.ts';
import { completeCi } from '../src/ops/gates.ts';
import { pushBranch } from '../src/ops/github.ts';
import { addTicket, showTicket } from '../src/ops/tickets.ts';
import { jobUsage } from '../src/ops/usage.ts';
import { listArtifacts } from '../src/storage/artifacts.ts';
import { listEvents } from '../src/storage/events.ts';
import {
  add,
  CHECK_JS,
  deliverPr,
  go,
  head,
  passSpec,
  POLICY,
  start,
  startFast,
  verify,
} from './drive.ts';
import { commitFile, fixture, gitIn } from './helpers.ts';
import { checks, clone, job, reconcile, run, store } from './ci-fixture.ts';

describe('a fast job', () => {
  it('goes build -> pr -> ci -> completed through the full workflow gates, with one agent', () => {
    const t = addTicket(store, { title: 'Fix the typo', repo: clone }).id;
    const c = startFast(store, clone, t);
    expect(job(c)).toMatchObject({ mode: 'fast', stage: 'build', status: 'pending', ticketId: t });
    expect(showTicket(store, t).ticket).toMatchObject({ status: 'in-progress', activeJob: c.id });
    const created = listEvents(store.db, c.id, 1000).find((e) => e.type === 'job.created');
    expect(created?.payload).toMatchObject({ mode: 'fast' });

    // One agent, and the build needs a passing verification run for HEAD.
    const plan = planJob(store, c.id);
    expect(plan.agents.map((a) => a.agent)).toEqual(['factory-fast-builder']);
    go(store, c, 'start');
    commitFile(c.wt, 'docs/typo.md', 'fixed\n');
    add(store, c, 'build.md');
    expect(() => go(store, c, 'complete')).toThrow(/No valid verification run for HEAD/);
    expect(verify(store, c).status).toBe('passed');
    expect(go(store, c, 'complete')).toMatchObject({ stage: 'pr', status: 'pending', round: 0 });

    go(store, c, 'start');
    const pr = planJob(store, c.id);
    expect(pr.agents).toEqual([]);
    expect(pr.reason).toContain('Fast job: pr.md is concise');
    deliverPr(store, c);
    expect(job(c).stage).toBe('ci');
    go(store, c, 'start');
    expect(planJob(store, c.id).agents).toEqual([]);
    checks(head(c.wt), [run('test', 'success')]);
    reconcile(c);
    expect(job(c)).toMatchObject({ stage: 'completed', status: 'completed', ciHead: head(c.wt) });

    // No stage a fast job skips was ever entered, and no approval artifact exists.
    const started = listEvents(store.db, c.id, 1000)
      .filter((e) => e.type === 'stage.started')
      .map((e) => e.payload['stage']);
    expect(new Set(started)).toEqual(new Set(['build', 'pr', 'ci']));
    expect(listArtifacts(store.db, c.id).map((a) => a.path)).not.toContain('decision.md');

    // The usage report measures the fast route.
    const u = jobUsage(store, c.id);
    expect(u.mode).toBe('fast');
    expect(u.stages.map((v) => v.stage)).toEqual(['build', 'pr', 'ci']);
    expect(u.stages.every((v) => v.durationMs !== null)).toBe(true);
    expect(u.wallMs).toBeGreaterThanOrEqual(0);
    // The ticket closes only through a verified merge (mergeJob), not here.
    expect(showTicket(store, t).ticket.status).toBe('in-progress');
  });

  it('a build that changes what the checks run or see is refused with escalate; a full build is not', () => {
    commitFile(clone, 'tests/a.test.ts', "it('a', () => {});\nit('b', () => {});\n");
    commitFile(clone, 'vitest.config.ts', 'export default { test: {} };\n');
    gitIn(clone, 'push', '-q', 'origin', 'main');
    const c = startFast(store, clone);
    go(store, c, 'start');
    const write = (file: string, body: string) => () =>
      commitFile(c.wt, file, body, `risky ${file}`);
    // A rename out of the classification is seen at its old path.
    const mv = (from: string, to: string) => () => {
      gitIn(c.wt, 'mv', from, to);
      gitIn(c.wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', `mv ${from}`);
    };
    // A test file turned into a symlink (a typechange), written into the index as mode 120000 so
    // it works without symlink privilege on Windows; checkout then materializes it per platform.
    const symlink = (file: string) => () => {
      writeFileSync(join(c.wt, file), 'target');
      const sha = gitIn(c.wt, 'hash-object', '-w', '--', file);
      gitIn(c.wt, 'update-index', '--cacheinfo', `120000,${sha},${file}`);
      gitIn(c.wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', `link ${file}`);
      gitIn(c.wt, 'checkout', '--', file);
    };
    const risky: [() => unknown, RegExp][] = [
      [write('package.json', '{ "name": "x" }\n'), /package\.json \(deps/],
      [write('.github/workflows/ci.yml', 'on: push\n'), /ci\.yml \(ci/],
      [write('vitest.config.ts', 'export default {};\n'), /vitest\.config\.ts \(test-config/],
      [write('check.js', `${CHECK_JS}// edited\n`), /check\.js \(policy/],
      [write('tests/a.test.ts', "it.skip('a', () => {});\nit('b', () => {});\n"), /disabled test/],
      [write('tests/a.test.ts', "it('a', () => {});\n"), /test\(s\) removed/],
      [write('factory.json', `${JSON.stringify(POLICY)}\n`), /factory\.json \(policy/],
      [mv('tests/a.test.ts', 'a.ts'), /tests\/a\.test\.ts \(tests, deleted/],
      [mv('vitest.config.ts', 'vitest.config.bak'), /vitest\.config\.ts \(test-config, deleted/],
      [symlink('tests/a.test.ts'), /tests\/a\.test\.ts: 2 test\(s\) removed/],
    ];
    let replace = false;
    for (const [act, why] of risky) {
      act();
      expect(verify(store, c).status).toBe('passed');
      add(store, c, 'build.md', fixture('build.md'), replace);
      replace = true;
      expect(() => go(store, c, 'complete')).toThrow(ValidationError);
      expect(() => go(store, c, 'complete')).toThrow(why);
      expect(() => go(store, c, 'complete')).toThrow(/Escalate/);
      expect(job(c).stage).toBe('build');
      gitIn(c.wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'revert', '--no-edit', 'HEAD');
    }

    // The same kind of diff in a full job is the reviewers' to judge, not this rule's.
    const full = start(store, clone, 'Bump a dependency');
    passSpec(store, full);
    go(store, full, 'start');
    commitFile(full.wt, 'package.json', '{ "name": "x" }\n');
    verify(store, full);
    add(store, full, 'build.md');
    expect(go(store, full, 'complete').stage).toBe('simplify');
  });

  it('a build whose fast-scope diff Git cannot read is refused (fails closed)', () => {
    const c = startFast(store, clone);
    go(store, c, 'start');
    commitFile(c.wt, 'scope-probe/x.md', 'x\n');
    expect(verify(store, c).status).toBe('passed');
    add(store, c, 'build.md');
    // Drop the tree object only HEAD has: `git diff --name-status base...HEAD` now fails, while
    // status, merge-base, and the policy read still work. Restored afterwards for later tests.
    const tree = gitIn(c.wt, 'rev-parse', 'HEAD:scope-probe');
    const objects = resolve(c.wt, gitIn(c.wt, 'rev-parse', '--git-path', 'objects'));
    const file = join(objects, tree.slice(0, 2), tree.slice(2));
    const bytes = readFileSync(file);
    chmodSync(file, 0o644);
    unlinkSync(file);
    try {
      expect(() => go(store, c, 'complete')).toThrow(ValidationError);
      expect(() => go(store, c, 'complete')).toThrow(/fast-scope diff .* could not be read/);
      expect(job(c).stage).toBe('build');
    } finally {
      writeFileSync(file, bytes);
    }
    expect(go(store, c, 'complete').stage).toBe('pr');
  });

  it('a refused build resumed past the build gate is still refused at delivery', () => {
    const c = startFast(store, clone);
    go(store, c, 'start');
    commitFile(c.wt, 'package.json', '{ "name": "y" }\n');
    expect(verify(store, c).status).toBe('passed');
    add(store, c, 'build.md');
    expect(() => go(store, c, 'complete')).toThrow(/package\.json \(deps/);
    go(store, c, 'escalate', 'refused');
    for (const to of ['pr', 'ci'] as const) {
      const r = resumeFactoryJob(store, c.id, { source: 'cli', session: 'human', to, force: true });
      expect(r.job.stage).toBe(to);
      const token = r.token;
      if (to === 'pr') {
        expect(() => pushBranch(store, c.id, { token })).toThrow(
          /delivering \(fast job\) is refused: .*package\.json \(deps/,
        );
        expect(() => go(store, { ...c, token }, 'complete')).toThrow(/package\.json \(deps/);
      } else {
        expect(() => completeCi(store, c.id, { token })).toThrow(/package\.json \(deps/);
      }
      go(store, { ...c, token }, 'escalate', 'still refused');
    }
    expect(gitIn(clone, 'ls-remote', 'origin', job(c).branch ?? '')).toBe('');
  });

  it('escalating keeps the worktree, branch, and commits; resume is limited to fast stages', () => {
    const c = startFast(store, clone);
    go(store, c, 'start');
    const sha = commitFile(c.wt, 'src/half.ts', '// half done\n');
    go(store, c, 'escalate', 'broader than the ticket');
    const branch = job(c).branch ?? '';
    expect(job(c)).toMatchObject({ stage: 'needs-human', returnStage: 'build', mode: 'fast' });
    const blocked = listEvents(store.db, c.id, 1000).find((e) => e.type === 'job.blocked');
    expect(blocked?.payload).toMatchObject({ from: 'build', reason: 'broader than the ticket' });
    expect(existsSync(c.wt)).toBe(true);
    expect(head(c.wt)).toBe(sha);
    expect(gitIn(clone, 'branch', '--list', branch)).toContain(branch);

    for (const to of ['spec', 'simplify', 'review', 'approve'] as const) {
      expect(() =>
        resumeFactoryJob(store, c.id, { source: 'cli', session: 'human', to, force: true }),
      ).toThrow(
        /cancel the job \(its ticket reopens\) and run the ticket again for the full workflow/,
      );
    }
    expect(job(c)).toMatchObject({ stage: 'needs-human', mode: 'fast' });
    const r = resumeFactoryJob(store, c.id, {
      source: 'cli',
      session: 'human',
      to: 'build',
      force: true,
    });
    expect(r.job).toMatchObject({ stage: 'build', status: 'pending', mode: 'fast' });
    expect(head(c.wt)).toBe(sha);
  });
});
